#!/usr/bin/env node
// Tests home/.pi/agent/extensions/compaction-threshold.js (the /compact-at command) with a fake pi API
// and a throwaway agent directory, so it needs no pi: how a value is parsed and checked, what is saved
// in settings.json and what is left alone, the default of a model, resetting, and that the value belongs
// to one model and is still there for the next start. It also checks the compaction defaults that
// settings.json ships against the context windows of the offered Claude models, taken from a published
// pi-ai package: PI_AI_DIR is its directory. Without it that one test is skipped, except in CI.
//
// Usage: test-pi-compaction-threshold.mjs
import assert from "node:assert/strict";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const EXTENSION = join(REPO, "home/.pi/agent/extensions/compaction-threshold.js");
const SHIPPED_SETTINGS = join(REPO, "home/.pi/agent/settings.json");

const work = realpathSync(mkdtempSync(join(tmpdir(), "pi-compaction-threshold-")));
after(() => rmSync(work, { recursive: true, force: true }));

// The one thing the extension takes from Pi's package: where the agent directory is.
const pkg = join(work, "node_modules/@earendil-works/pi-coding-agent");
mkdirSync(pkg, { recursive: true });
writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", type: "module", exports: "./index.js" }));
writeFileSync(join(pkg, "index.js"), "export const getAgentDir = () => process.env.TEST_AGENT_DIR;\n");

const copy = join(work, "compaction-threshold.mjs");
copyFileSync(EXTENSION, copy);
const ext = await import(pathToFileURL(copy).href);

let counter = 0;
/** A fresh agent directory, with `settings` (an object, or raw text) as its settings.json when given. */
function agentDir(settings) {
  const dir = join(work, `agent-${++counter}`);
  mkdirSync(dir);
  if (settings !== undefined) writeFileSync(join(dir, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings, null, 2));
  process.env.TEST_AGENT_DIR = dir;
  return dir;
}
const read = (dir) => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));

const model = (provider, id, contextWindow) => ({ provider, id, contextWindow });
const claude = model("anthropic", "claude-test-big", 1000000);
const gatewayClaude = model("litellm", "claude-test-big", 1000000);
const smallClaude = model("anthropic", "claude-test-small", 200000);
const gpt = model("openai", "gpt-test", 272000);
const codexGpt = model("openai-codex", "gpt-test", 272000);

/**
 * Pi with the extension loaded and `current` selected. Like Pi, settings are read from the file again after
 * a reload (which loads the extension anew, as a new runtime), `projectOverrides` are per-model settings of the project, and `notes` collects every notification.
 */
function startPi(current, { reloadFails, reloadRefused, projectOverrides } = {}) {
  const session = { model: current, notes: [], reloads: 0 };
  const load = () => {
    const handlers = {};
    const commands = {};
    const api = {
      on: (name, fn) => (handlers[name] = fn),
      registerCommand: (name, command) => (commands[name] = command),
      getSettings: () => {
        const settings = JSON.parse(readFileSync(join(process.env.TEST_AGENT_DIR, "settings.json"), "utf8"));
        // As Pi merges a project's .pi/settings.json over the global file.
        if (projectOverrides) settings.compaction = { ...settings.compaction, modelOverrides: { ...settings.compaction?.modelOverrides, ...projectOverrides } };
        return settings;
      },
    };
    ext.default(api);
    session.command = commands["compact-at"];
    session.handlers = handlers;
    session.start = () => handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
  };
  const ctx = {
    hasUI: true,
    get model() {
      return session.model;
    },
    ui: { notify: (message, level = "info") => session.notes.push({ message, level }) },
    waitForIdle: async () => {},
    reload: async () => {
      if (reloadFails) throw new Error("reload failed");
      if (reloadRefused) return; // interactive Pi: warns by itself and resolves
      session.reloads++;
      load();
      session.start();
    },
  };
  load();
  session.run = async (args) => {
    session.notes.length = 0;
    await session.command.handler(args, ctx);
    await new Promise((resolve) => setTimeout(resolve, 400)); // the confirmation after a reload comes a moment later
    return session.notes;
  };
  return session;
}

test("a threshold is a number of tokens, with an optional k or m", () => {
  for (const [text, expected] of [["300k", 300000], ["300K", 300000], ["300000", 300000], ["1.5m", 1500000], [" 250k ", 250000], ["0.5k", 500], ["1", 1], ["1.1k", 1100]]) {
    assert.deepEqual(ext.parseThreshold(text), { tokens: expected }, text);
  }
  for (const text of ["", "abc", "k", "300kk", "1e3", "300 tokens", "-5", "-300k", "0", "0k", "0.0", "1.5", "0.0001k", "NaN", "Infinity", "2,5k", "300,000", "300_000", ".5m"]) {
    const result = ext.parseThreshold(text);
    assert.equal(typeof result.error, "string", `${JSON.stringify(text)} is rejected`);
    assert.equal(result.tokens, undefined);
  }
});

test("Claude on anthropic and litellm, and GPT on openai-codex and litellm, have a default when the window is large enough", () => {
  for (const [provider, id, contextWindow, expected] of [
    ["anthropic", "claude-x", 1000000, 300000],
    ["litellm", "claude-x", 1000000, 300000],
    ["anthropic", "claude-x", 300001, 300000],
    ["anthropic", "claude-x", 300000, undefined], // a window that is not larger keeps Pi's reserve
    ["anthropic", "claude-x", 200000, undefined],
    ["openai-codex", "gpt-x", 500000, 250000],
    ["openai-codex", "gpt-x", 272000, undefined],
    ["litellm", "gpt-x", 272000, 232000],
    ["openai", "gpt-x", 272000, undefined],
    ["openai", "claude-x", 1000000, undefined],
    ["litellm", "other", 1000000, undefined],
  ]) {
    assert.equal(ext.defaultThreshold(model(provider, id, contextWindow)), expected, `${provider}/${id} ${contextWindow}`);
  }
});

test("the command's providers are the OpenAI ones, litellm and anthropic", () => {
  assert.deepEqual([...ext.PROVIDERS].sort(), ["anthropic", "litellm", "openai", "openai-codex"]);
});

test("setting a threshold changes only that model's reserve and keeps every other setting", () => {
  const before = {
    theme: "x",
    compaction: { enabled: true, keepRecentTokens: 8000, modelOverrides: { "anthropic/other": { reserveTokens: 5, keepRecentTokens: 9 }, "anthropic/claude-test-big": { keepRecentTokens: 1234 } } },
    packages: ["a", "b"],
  };
  const frozen = structuredClone(before);
  const after = ext.withThreshold(before, claude, 250000);
  assert.deepEqual(before, frozen, "the input is not modified");
  assert.deepEqual(after, {
    ...frozen,
    compaction: { ...frozen.compaction, modelOverrides: { ...frozen.compaction.modelOverrides, "anthropic/claude-test-big": { keepRecentTokens: 1234, reserveTokens: 750000 } } },
  });
  assert.deepEqual(ext.withThreshold({}, gpt, 100000), { compaction: { modelOverrides: { "openai/gpt-test": { reserveTokens: 172000 } } } }, "missing parts are created");
});

test("dropping a saved value removes what it leaves empty, and nothing else", () => {
  const settings = { theme: "x", compaction: { keepRecentTokens: 1, modelOverrides: { "openai/gpt-test": { reserveTokens: 5 }, "openai/kept": { reserveTokens: 6 } } } };
  const dropped = ext.withThreshold(settings, gpt, undefined);
  assert.deepEqual(dropped, { theme: "x", compaction: { keepRecentTokens: 1, modelOverrides: { "openai/kept": { reserveTokens: 6 } } } });
  assert.deepEqual(ext.withThreshold(dropped, gpt, undefined), dropped, "nothing saved, nothing to do");
  const last = ext.withThreshold({ compaction: { keepRecentTokens: 1, modelOverrides: { "openai/gpt-test": { reserveTokens: 5 } } } }, gpt, undefined);
  assert.deepEqual(last, { compaction: { keepRecentTokens: 1 } });
  const withOther = ext.withThreshold({ compaction: { modelOverrides: { "openai/gpt-test": { reserveTokens: 5, keepRecentTokens: 7 } } } }, gpt, undefined);
  assert.deepEqual(withOther, { compaction: { modelOverrides: { "openai/gpt-test": { keepRecentTokens: 7 } } } });
});

test("a settings.json whose compaction part has the wrong shape is not rewritten", () => {
  for (const bad of [{ compaction: 5 }, { compaction: [] }, { compaction: { modelOverrides: "x" } }, { compaction: { modelOverrides: { "openai/gpt-test": 3 } } }]) {
    assert.throws(() => ext.withThreshold(bad, gpt, 100000), /not an object/);
    assert.throws(() => ext.withThreshold(bad, gpt, undefined), /not an object/);
  }
});

test("the threshold of a model is its window minus the reserve Pi uses for it", () => {
  assert.deepEqual(ext.resolveReserve({}, gpt), { reserve: 16384, saved: false });
  assert.deepEqual(ext.resolveReserve({ compaction: { reserveTokens: 20000 } }, gpt), { reserve: 20000, saved: false });
  const settings = { compaction: { reserveTokens: 20000, modelOverrides: { "openai/gpt-test": { reserveTokens: 70000 } } } };
  assert.deepEqual(ext.resolveReserve(settings, gpt), { reserve: 70000, saved: true });
  assert.deepEqual(ext.resolveReserve(settings, codexGpt), { reserve: 20000, saved: false }, "another provider's model of the same name is another model");
  for (const bad of ["x", -1, 1.5, null]) {
    assert.equal(ext.resolveReserve({ compaction: { modelOverrides: { "openai/gpt-test": { reserveTokens: bad } } } }, gpt).invalid, bad);
  }
});

test("the description says which threshold applies and how to change it", () => {
  const shown = (settings, m) => ext.describe(settings, m);
  assert.match(shown({ compaction: { modelOverrides: { "anthropic/claude-test-big": { reserveTokens: 700000 } } } }, claude), /300,000 tokens \(default\)/);
  assert.match(shown({ compaction: { modelOverrides: { "anthropic/claude-test-big": { reserveTokens: 800000 } } } }, claude), /200,000 tokens \(custom\)/);
  assert.match(shown({}, gpt), /255,616 tokens \(no saved value, Pi keeps 16,384 tokens free\)/);
  assert.match(shown({ compaction: { modelOverrides: { "openai/gpt-test": { reserveTokens: 72000 } } } }, gpt), /200,000 tokens \(custom\)/);
  assert.match(shown({ compaction: { modelOverrides: { "openai/gpt-test": { reserveTokens: "x" } } } }, gpt), /saved value \("x"\) is not valid/);
  assert.match(shown({ compaction: { enabled: false } }, gpt), /Auto-compaction is off/);
  const text = shown({}, claude);
  assert.match(text, /1,000,000 tokens/, "the window");
  assert.match(text, /\/compact-at reset/);
  assert.match(text, /to 300,000/, "what reset goes back to");
});

test("settings.json is written in place: a symlink stays one, other settings and the final newline stay", () => {
  const dir = agentDir();
  const target = join(work, `real-settings-${counter}.json`);
  writeFileSync(target, JSON.stringify({ theme: "x", nested: { a: [1, 2] } }, null, 2) + "\n");
  symlinkSync(target, join(dir, "settings.json"));
  ext.updateSettingsFile(join(dir, "settings.json"), (settings) => ({ ...settings, added: true }));
  assert.ok(lstatSync(join(dir, "settings.json")).isSymbolicLink());
  assert.equal(readFileSync(target, "utf8"), JSON.stringify({ theme: "x", nested: { a: [1, 2] }, added: true }, null, 2) + "\n");
  assert.ok(!existsSync(join(dir, "settings.json.lock")), "Pi's lock is released");
});

test("a missing settings.json is created; an unreadable one is left alone", () => {
  const dir = agentDir();
  ext.updateSettingsFile(join(dir, "settings.json"), (settings) => ({ ...settings, a: 1 }));
  assert.deepEqual(read(dir), { a: 1 });
  for (const text of ["{ broken", "[1]", "null", ""]) {
    const bad = agentDir(text);
    assert.throws(() => ext.updateSettingsFile(join(bad, "settings.json"), () => ({ never: true })), /not valid JSON|not a JSON object/);
    assert.equal(readFileSync(join(bad, "settings.json"), "utf8"), text, "unchanged");
    assert.ok(!existsSync(join(bad, "settings.json.lock")));
  }
});

test("while Pi holds the settings lock the file is not touched, and the failure says so", () => {
  const dir = agentDir({ theme: "x" });
  mkdirSync(join(dir, "settings.json.lock"));
  assert.throws(() => ext.updateSettingsFile(join(dir, "settings.json"), (s) => ({ ...s, y: 1 })), /busy/);
  assert.deepEqual(read(dir), { theme: "x" });
  assert.ok(existsSync(join(dir, "settings.json.lock")), "somebody else's lock is not removed");
});

test("/compact-at with no value shows the current model's threshold", async () => {
  agentDir({ compaction: { modelOverrides: { "anthropic/claude-test-big": { reserveTokens: 700000 } } } });
  const notes = await startPi(claude).run("");
  assert.equal(notes.length, 1);
  assert.match(notes[0].message, /anthropic\/claude-test-big: 300,000 tokens \(default\)/);
});

test("a new value is saved, applied by a reload, confirmed afterwards, and kept for the next start", async () => {
  const dir = agentDir({ theme: "x", compaction: { keepRecentTokens: 8000 } });
  const pi = startPi(claude);
  const notes = await pi.run("250k");
  assert.equal(pi.reloads, 1, "the running session is reloaded");
  assert.deepEqual(notes, [{ message: "Compaction threshold of anthropic/claude-test-big set to 250,000 tokens.", level: "info" }]);
  assert.deepEqual(read(dir), { theme: "x", compaction: { keepRecentTokens: 8000, modelOverrides: { "anthropic/claude-test-big": { reserveTokens: 750000 } } } });
  // The next start of Pi: a new runtime reading the same file.
  const restarted = await startPi(claude).run("");
  assert.match(restarted[0].message, /250,000 tokens \(custom\)/);
  assert.equal((await startPi(claude).run("250000")).length, 1, "a count works as well as k");
  assert.deepEqual(read(dir).compaction.modelOverrides["anthropic/claude-test-big"], { reserveTokens: 750000 });
});

test("a value the project's own settings override is reported as having no effect there", async () => {
  const dir = agentDir({});
  const notes = await startPi(claude, { projectOverrides: { "anthropic/claude-test-big": { reserveTokens: 900000 } } }).run("250k");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].level, "warning");
  assert.match(notes[0].message, /set to 250,000 tokens\. It has no effect here: .* sets 100,000 tokens\./);
  assert.deepEqual(read(dir).compaction.modelOverrides["anthropic/claude-test-big"], { reserveTokens: 750000 }, "saved for other projects");
});

test("a value belongs to the model it was set for", async () => {
  const dir = agentDir({});
  const pi = startPi(claude);
  await pi.run("200k");
  pi.model = gatewayClaude;
  await pi.run("150k");
  pi.model = gpt;
  await pi.run("100k");
  assert.deepEqual(read(dir).compaction.modelOverrides, {
    "anthropic/claude-test-big": { reserveTokens: 800000 },
    "litellm/claude-test-big": { reserveTokens: 850000 },
    "openai/gpt-test": { reserveTokens: 172000 },
  });
  for (const [m, text] of [[claude, "200,000"], [gatewayClaude, "150,000"], [gpt, "100,000"], [codexGpt, "255,616"], [smallClaude, "183,616"]]) {
    pi.model = m;
    assert.match((await pi.run(""))[0].message, new RegExp(`${text} tokens`), `${m.provider}/${m.id}`);
  }
});

test("reset restores the model's default: the shipped Claude threshold, or Pi's ordinary reserve", async () => {
  const dir = agentDir({ compaction: { modelOverrides: { "anthropic/claude-test-big": { reserveTokens: 800000 }, "openai/gpt-test": { reserveTokens: 172000 }, "openai/other": { reserveTokens: 1 } } } });
  const pi = startPi(claude);
  assert.match((await pi.run("reset"))[0].message, /reset to its default, 300,000 tokens/);
  pi.model = gpt;
  assert.match((await pi.run("RESET"))[0].message, /reset to its default, 255,616 tokens/);
  assert.deepEqual(read(dir).compaction.modelOverrides, { "anthropic/claude-test-big": { reserveTokens: 700000 }, "openai/other": { reserveTokens: 1 } });
  pi.model = smallClaude;
  await pi.run("reset");
  assert.deepEqual(read(dir).compaction.modelOverrides, { "anthropic/claude-test-big": { reserveTokens: 700000 }, "openai/other": { reserveTokens: 1 } }, "nothing to restore");
});

test("a value that is not a number, is zero or below, or does not fit the window is refused with the allowed range", async () => {
  const dir = agentDir({ theme: "x" });
  const pi = startPi(gpt);
  for (const value of ["abc", "0", "-100k", "1.5", "272001", "1", "19999", "300k", "2m", "2,5k", "100,000", "default"]) {
    const notes = await pi.run(value);
    assert.equal(notes.length, 1, value);
    assert.equal(notes[0].level, "error", value);
    assert.match(notes[0].message, /Allowed: 20,000 to 272,000 tokens/, `${value} names the range of this model's window`);
  }
  assert.equal(pi.reloads, 0, "no reload");
  assert.deepEqual(read(dir), { theme: "x" }, "nothing saved");
  assert.equal((await pi.run("272000")).at(-1).level, "info", "the whole window fits");
  assert.equal((await pi.run("20k")).at(-1).level, "info");
});

test("another provider's model, and no model, are refused", async () => {
  const dir = agentDir({});
  for (const [m, expected] of [[model("google", "gemini", 1000000), /not google\/gemini/], [undefined, /No model/]]) {
    const pi = startPi(m);
    for (const args of ["", "200k", "reset"]) {
      const notes = await pi.run(args);
      assert.equal(notes[0].level, "error");
      assert.match(notes[0].message, expected);
    }
  }
  assert.deepEqual(read(dir), {}, "nothing written");
  for (const m of [gpt, codexGpt, claude, gatewayClaude]) assert.equal((await startPi(m).run("")).at(-1).level, "info", m.provider);
});

test("a settings.json Pi could not read is reported and left as it is", async () => {
  const dir = agentDir("{ broken");
  const pi = startPi(claude);
  const notes = await pi.run("200k");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].level, "error");
  assert.match(notes[0].message, /not changed.*not valid JSON/);
  assert.equal(pi.reloads, 0);
  assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), "{ broken");
});

test("an unusable saved value never breaks the command: it is shown and can be replaced", async () => {
  const dir = agentDir({ compaction: { modelOverrides: { "openai/gpt-test": { reserveTokens: "lots" } } } });
  const pi = startPi(gpt);
  assert.match((await pi.run(""))[0].message, /not valid/);
  await pi.run("100k");
  assert.deepEqual(read(dir).compaction.modelOverrides["openai/gpt-test"], { reserveTokens: 172000 });
});

test("when the reload fails the value is still saved and the user is told how it applies", async () => {
  const dir = agentDir({});
  const pi = startPi(gpt, { reloadFails: true });
  const notes = await pi.run("100k");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].level, "warning");
  assert.match(notes[0].message, /set to 100,000 tokens.*after \/reload or a restart/);
  assert.deepEqual(read(dir).compaction.modelOverrides["openai/gpt-test"], { reserveTokens: 172000 });
  assert.equal(globalThis[Symbol.for("compact-at.pending-confirmation")], undefined, "no stale confirmation is left for a later session");
});

test("a reload that resolves without reloading is reported, and no confirmation is left behind", async () => {
  const dir = agentDir({});
  const pi = startPi(gpt, { reloadRefused: true });
  const notes = await pi.run("100k");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].level, "warning");
  assert.match(notes[0].message, /set to 100,000 tokens.*after \/reload or a restart/);
  assert.deepEqual(read(dir).compaction.modelOverrides["openai/gpt-test"], { reserveTokens: 172000 });
  pi.notes.length = 0;
  pi.start();
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(pi.notes, []);
});

test("a session start without a pending confirmation says nothing", async () => {
  agentDir({});
  const pi = startPi(gpt);
  pi.start();
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(pi.notes, []);
});

const PI_AI = process.env.PI_AI_DIR;
const skip = !PI_AI && !process.env.CI && "PI_AI_DIR is not set";

/** What the published pi-ai at PI_AI_DIR has, and the models this configuration offers on top of it. */
async function published() {
  assert.ok(PI_AI, "PI_AI_DIR names the pi-ai package to take the model metadata from");
  const dir = join(work, "node_modules/@earendil-works/pi-ai");
  if (!existsSync(dir)) symlinkSync(resolve(PI_AI), dir);
  const provider = join(work, "litellm-provider.mjs");
  copyFileSync(join(dirname(EXTENSION), "litellm-provider.js"), provider);
  mkdirSync(join(work, "lib"), { recursive: true });
  copyFileSync(join(dirname(EXTENSION), "lib/pi-catalog.js"), join(work, "lib/pi-catalog.js"));

  let litellm;
  process.env.LITELLM_BASE_URL = "https://gateway.example";
  (await import(pathToFileURL(provider).href)).default({ on: () => {}, registerProvider: (registered) => (litellm = registered.getModels()) });
  const { getBuiltinModels, getBuiltinModel } = await import(pathToFileURL(join(resolve(PI_AI), "dist/providers/all.js")).href);
  const { NOT_IN_OLDER_PI } = await import(pathToFileURL(join(work, "lib/pi-catalog.js")).href);
  const custom = JSON.parse(readFileSync(join(REPO, "home/.pi/agent/models.json"), "utf8")).providers;
  const direct = (name) => [...new Map([...getBuiltinModels(name), ...custom[name].models].map((m) => [m.id, { ...m, provider: name }])).values()];
  return { litellm, direct, custom, getBuiltinModel, NOT_IN_OLDER_PI };
}

test("settings.json gives every offered model that has a default threshold exactly that one", { skip }, async () => {
  const { litellm, direct } = await published();
  const { compaction } = JSON.parse(readFileSync(SHIPPED_SETTINGS, "utf8"));
  const expected = {};
  for (const offered of [litellm, direct("anthropic"), direct("openai-codex")]) {
    const withDefault = offered.filter((m) => ext.defaultThreshold(m) !== undefined);
    assert.ok(withDefault.length > 0);
    for (const m of withDefault) expected[`${m.provider}/${m.id}`] = { reserveTokens: m.contextWindow - ext.defaultThreshold(m) };
  }
  assert.deepEqual(compaction.modelOverrides, expected);
});

test("the copied model metadata is what Pi publishes, apart from strict tools on the 5.6 models", { skip }, async () => {
  const { custom, getBuiltinModel, NOT_IN_OLDER_PI } = await published();
  const copies = Object.entries(NOT_IN_OLDER_PI).map(([key, copy]) => [...key.split("/"), copy]);
  for (const name of ["openai-codex", "anthropic"]) for (const { id, ...copy } of custom[name].models) copies.push([name, id, copy]);
  for (const [provider, id, copy] of copies) {
    const entry = structuredClone(getBuiltinModel(provider, id));
    assert.ok(entry, `${provider}/${id} is published`);
    if (/^claude-(opus|sonnet)-5-6$/.test(id)) entry.compat.supportsStrictTools = false;
    // The fields a copy may leave out, because Pi fills them in.
    for (const field of ["id", "provider", "baseUrl", "api", "type"]) if (!(field in copy)) delete entry[field];
    assert.deepEqual(copy, entry, `${provider}/${id}`);
  }
});

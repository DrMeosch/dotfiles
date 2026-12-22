// /compact-at: shows and changes the context size at which Pi compacts the
// session, per model. It works for models of the `openai`, `openai-codex`,
// `litellm` and `anthropic` providers.
//
//   /compact-at          show the threshold of the current model
//   /compact-at 300k     compact above 300,000 context tokens (300000 works too)
//   /compact-at reset    back to the model's default
//
// This only edits Pi's own setting, `compaction.modelOverrides` in settings.json
// (keyed by provider/modelId, `reserveTokens` = context window - threshold), and
// then reloads Pi so the running session uses it. Pi's own compaction does the
// rest: the check between turns, /compact and overflow recovery all read that
// setting. The value stays in settings.json, so it survives a restart, and it
// belongs to the model it was set for.
//
// Defaults (settings.json ships them for the models Pi has today; `reset` restores
// them, also for a model added later):
//   Claude on `anthropic` or `litellm`, window above 300,000    300,000
//   GPT on `openai-codex`, window above 272,000                 250,000
//   GPT on `litellm`                                            232,000
// The last one keeps requests clear of 272,000 input tokens, above which OpenAI's
// API prices the whole request higher; Pi's count is an estimate, hence the gap.
// Any other model uses Pi's ordinary reserve (16,384 tokens, `compaction.reserveTokens`).
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const PROVIDERS = ["openai", "openai-codex", "litellm", "anthropic"];
// Pi's default for compaction.reserveTokens, used when settings.json sets none.
const PI_DEFAULT_RESERVE = 16384;
// The model families with a default of their own: a window above `above` compacts at `threshold`.
const DEFAULTS = [
  { providers: ["litellm", "anthropic"], prefix: "claude-", above: 300000, threshold: 300000 },
  { providers: ["openai-codex"], prefix: "gpt-", above: 272000, threshold: 250000 },
  { providers: ["litellm"], prefix: "gpt-", above: 232000, threshold: 232000 },
];
// A lower threshold leaves hardly any room next to the system prompt and the messages a compaction keeps.
export const MIN_THRESHOLD = 20000;
const UNITS = { "": 1, k: 1000, m: 1000000 };

const tokens = (n) => n.toLocaleString("en-US");
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const keyOf = (model) => `${model.provider}/${model.id}`;

/** The thresholds allowed for a model: up to its context window. */
export const allowedRange = (model) => `Allowed: ${tokens(MIN_THRESHOLD)} to ${tokens(model.contextWindow)} tokens, e.g. 300k or 300000.`;

/** The threshold a model has without any saved value of its own, or undefined for Pi's ordinary reserve. */
export function defaultThreshold(model) {
  return DEFAULTS.find(
    ({ providers, prefix, above }) => providers.includes(model.provider) && model.id.startsWith(prefix) && model.contextWindow > above,
  )?.threshold;
}

/** `300k`, `1.5m` or `300000` as a token count: `{ tokens }`, or `{ error }` for anything else or a count of zero or less. */
export function parseThreshold(text) {
  const match = /^(-?)(\d+(?:\.\d+)?)([km]?)$/i.exec(text.trim());
  if (!match) return { error: `"${text.trim()}" is not a token count.` };
  const value = Number(match[2]) * UNITS[match[3].toLowerCase()];
  if (match[1] === "-" || value <= 0) return { error: `${text.trim()} is not above zero.` };
  if (Math.abs(value - Math.round(value)) > 1e-6) return { error: `${text.trim()} is not a whole number of tokens.` };
  return { tokens: Math.round(value) };
}

/** The reserve Pi uses for `model` out of effective settings, or `{ invalid }` when the saved value is not one Pi accepts. */
export function resolveReserve(settings, model) {
  const compaction = settings?.compaction;
  const entry = compaction?.modelOverrides?.[keyOf(model)];
  if (entry !== undefined && !isObject(entry)) return { invalid: entry, saved: true };
  if (entry?.reserveTokens !== undefined) return isCount(entry.reserveTokens) ? { reserve: entry.reserveTokens, saved: true } : { invalid: entry.reserveTokens, saved: true };
  if (compaction?.reserveTokens !== undefined && !isCount(compaction.reserveTokens)) return { invalid: compaction.reserveTokens, saved: false };
  return { reserve: compaction?.reserveTokens ?? PI_DEFAULT_RESERVE, saved: false };
}

/**
 * `settings` with the threshold of `model` set to `threshold` tokens, or, with undefined, its saved value dropped.
 * Everything else is kept, including other fields of the model's entry. Throws when a part of the path is not an object.
 */
export function withThreshold(settings, model, threshold) {
  const next = structuredClone(settings);
  const key = keyOf(model);
  const need = (parent, name, path) => {
    if (parent[name] === undefined) return undefined;
    if (!isObject(parent[name])) throw new Error(`${path} in settings.json is not an object; fix it first.`);
    return parent[name];
  };
  let compaction = need(next, "compaction", "compaction");
  let overrides = compaction && need(compaction, "modelOverrides", "compaction.modelOverrides");
  let entry = overrides && need(overrides, key, `compaction.modelOverrides["${key}"]`);
  if (threshold === undefined) {
    if (!entry) return next;
    delete entry.reserveTokens;
    if (Object.keys(entry).length === 0) delete overrides[key];
    if (Object.keys(overrides).length === 0) delete compaction.modelOverrides;
    return next;
  }
  compaction ??= next.compaction = {};
  overrides ??= compaction.modelOverrides = {};
  entry ??= overrides[key] = {};
  entry.reserveTokens = model.contextWindow - threshold;
  return next;
}

/** What `/compact-at` with no argument shows for `model`. */
export function describe(settings, model) {
  const { reserve, invalid, saved } = resolveReserve(settings, model);
  const lines = [];
  const fallback = defaultThreshold(model);
  if (invalid !== undefined) {
    lines.push(`Compaction threshold of ${keyOf(model)}: the saved value (${JSON.stringify(invalid)}) is not valid.`);
    lines.push("Pi cannot use it. Set a new one or reset it.");
  } else {
    const threshold = model.contextWindow - reserve;
    const kind = !saved ? `no saved value, Pi keeps ${tokens(reserve)} tokens free` : threshold === fallback ? "default" : "custom";
    lines.push(`Compaction threshold of ${keyOf(model)}: ${tokens(threshold)} tokens (${kind}).`);
    if (reserve > model.contextWindow) lines.push("That is below zero, so Pi compacts before every turn.");
  }
  if (settings?.compaction?.enabled === false) lines.push("Auto-compaction is off (compaction.enabled), so nothing compacts by itself.");
  lines.push(`Context window: ${tokens(model.contextWindow)} tokens. Change: /compact-at 250k. Reset${fallback !== undefined ? ` (to ${tokens(fallback)})` : ""}: /compact-at reset.`);
  return lines.join("\n");
}

/** Run `fn` holding Pi's settings lock (a `<file>.lock` directory, as Pi's proper-lockfile makes it). */
function locked(path, fn) {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || attempt >= 25) throw new Error(`settings.json is busy (${error.code ?? error.message}); try again.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {}
  }
}

/**
 * Rewrite the global settings.json with `change(settings)`. A missing file counts as empty; a file that is not a
 * JSON object is left alone and reported. Written in place, so a symlinked settings.json stays a symlink.
 */
export function updateSettingsFile(path, change) {
  return locked(path, () => {
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    let settings = {};
    if (text !== undefined) {
      try {
        settings = JSON.parse(text.replace(/^\uFEFF/, ""));
      } catch (error) {
        throw new Error(`settings.json is not valid JSON (${error.message}); fix it first, nothing was changed.`);
      }
      if (!isObject(settings)) throw new Error("settings.json is not a JSON object; fix it first, nothing was changed.");
    }
    const next = change(settings);
    writeFileSync(path, JSON.stringify(next, null, 2) + (text?.endsWith("\n") ? "\n" : ""), "utf8");
    return { before: settings, after: next };
  });
}

// A reload clears the screen and replaces this extension, so the confirmation is handed to the new one,
// which shows it once the reload is over.
const PENDING = Symbol.for("compact-at.pending-confirmation");

export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    const pending = globalThis[PENDING];
    delete globalThis[PENDING];
    if (!pending || !ctx.hasUI) return;
    // The command writes the global settings.json, but a project's .pi/settings.json wins over it.
    const { reserve } = resolveReserve(pi.getSettings(), pending.model);
    const effective = pending.model.contextWindow - reserve;
    const [message, level] =
      effective === pending.threshold
        ? [pending.done, "info"]
        : [`${pending.done} It has no effect here: this project's .pi/settings.json sets ${reserve === undefined ? "an invalid value" : `${tokens(effective)} tokens`}.`, "warning"];
    // Pi redraws once the reload has finished, which would wipe a notification made right now.
    setTimeout(() => ctx.ui.notify(message, level), 300).unref?.();
  });

  pi.registerCommand("compact-at", {
    description: "Show or set the context size at which this model compacts (300k, 300000, or reset)",
    getArgumentCompletions: (prefix) => {
      const items = ["reset", "300k", "200k", "150k", "100k"].filter((value) => value.startsWith(prefix.trim().toLowerCase()));
      return items.length ? items.map((value) => ({ value, label: value })) : null;
    },
    handler: async (args, ctx) => {
      const say = (message, level = "info") => ctx.ui.notify(message, level);
      const model = ctx.model;
      if (!model) return say("No model is selected.", "error");
      if (!PROVIDERS.includes(model.provider)) {
        return say(`/compact-at works for ${PROVIDERS.join(", ")} models, not ${keyOf(model)}.`, "error");
      }
      const arg = args.trim();
      if (!arg) return say(describe(pi.getSettings(), model));

      let threshold;
      const reset = /^reset$/i.test(arg);
      if (reset) {
        threshold = defaultThreshold(model);
      } else {
        const parsed = parseThreshold(arg);
        if (parsed.error) return say(`${parsed.error} ${allowedRange(model)}`, "error");
        if (parsed.tokens > model.contextWindow) {
          return say(`${tokens(parsed.tokens)} is more than the context window of ${model.id}. ${allowedRange(model)}`, "error");
        }
        if (parsed.tokens < MIN_THRESHOLD) return say(`${tokens(parsed.tokens)} is too low. ${allowedRange(model)}`, "error");
        threshold = parsed.tokens;
      }

      let result;
      try {
        result = updateSettingsFile(join(getAgentDir(), "settings.json"), (settings) => withThreshold(settings, model, threshold));
      } catch (error) {
        return say(`Compaction threshold not changed: ${error.message}`, "error");
      }
      const shown = threshold ?? model.contextWindow - (resolveReserve(result.after, model).reserve ?? PI_DEFAULT_RESERVE);
      const done = `Compaction threshold of ${keyOf(model)} ${reset ? "reset to its default," : "set to"} ${tokens(shown)} tokens.`;
      // Pi reads settings when it starts and on reload: this makes the running session use the new value.
      const pending = { done, model, threshold: shown };
      globalThis[PENDING] = pending;
      let failure = "";
      try {
        await ctx.waitForIdle();
        await ctx.reload();
      } catch (error) {
        failure = ` (reload failed: ${error.message})`;
      }
      // Still pending: no new session started. Interactive Pi refuses or fails a reload without throwing.
      if (globalThis[PENDING] !== pending) return;
      delete globalThis[PENDING];
      try {
        say(`${done} It applies after /reload or a restart${failure}.`, "warning");
      } catch {
        // A reload that failed halfway leaves this context stale, with no way to notify through it.
      }
    },
  });
}

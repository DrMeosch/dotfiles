// Metadata of models that Pi's built-in catalog lacks on an older Pi, used by
// litellm-provider.js only when the running Pi's catalog has no such model, so a
// newer Pi keeps its own entry. Keys are "<catalog provider>/<model id>"; an entry
// carries no id, provider or baseUrl, which the extension fills in.
//
// The Claude entries are also in models.json under `anthropic`, which is how
// the direct provider gets them (models.json cannot be conditional); a test keeps
// the two copies equal.
//
// This folder has no index.js, so Pi does not load it as an extension.

// The GPT-6.2 entries of Pi 1.6.0's `openai` catalog (pi-ai dist/providers/data/openai.json),
// the first release that has them.
const GPT_6_2 = {
  api: "openai-responses",
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 272000,
  maxTokens: 128000,
  thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  compat: {
    supportsStrictMode: true,
    supportsOpenAIGrammarTools: true,
    supportsAdditionalTools: true,
    supportsToolSearch: true,
    supportsMidConvoSystemMessages: true,
    supportsExplicitPromptCacheMode: true,
    supportsMidConvoEffort: true,
  },
  inputLimits: {
    maxRequestBytes: 536870912,
    images: { maxPerRequest: 1500, resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } },
  },
  type: "chat",
};

// The Claude 5.6 and Fable 5.2 entries of Pi 1.11.0's `anthropic` catalog
// (pi-ai dist/providers/data/anthropic.json). Pi 1.4.0 has none of the three.
const CLAUDE = {
  api: "anthropic-messages",
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 1000000,
  maxTokens: 128000,
  promptCache: { short: 300, long: 3600 },
  inputLimits: {
    maxRequestBytes: 33554432,
    images: { maxPerRequest: 600, resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } },
  },
  type: "chat",
};
const CLAUDE_5_6 = {
  ...CLAUDE,
  thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", off: null },
  compat: {
    forceAdaptiveThinking: true,
    supportsTemperature: false,
    supportsMidConvoEffort: true,
    supportsMidConvoSystemMessages: true,
    supportsMidConvoToolChanges: true,
    // The one difference from Pi 1.11.0's entry. An older Pi lacks its fixes for strict tools on
    // these models: a tool schema Anthropic rejects fails the whole request, and the stop reason
    // `schema_enforcement_failed` is unknown.
    supportsStrictTools: false,
  },
};

export const NOT_IN_OLDER_PI = {
  // The entry of Pi 1.11.0's `openai` catalog; Pi has the model from 1.5.0 on.
  "openai/gpt-6.1-terra": {
    ...GPT_6_2,
    name: "GPT-6.1 Terra",
    thinkingLevelMap: { ...GPT_6_2.thinkingLevelMap, off: "none" },
    cost: {
      input: 1,
      output: 5,
      cacheRead: 0.05,
      cacheWrite: 1.25,
      tiers: [{ inputTokensAbove: 272000, input: 2, output: 7.5, cacheRead: 0.1, cacheWrite: 2.5 }],
    },
  },
  // The entry of Pi 1.10.0's `openai` catalog, the first release that has the model.
  "openai/gpt-6.3-astra": {
    ...GPT_6_2,
    name: "GPT-6.3 Astra",
    cost: {
      input: 8,
      output: 40,
      cacheRead: 0.4,
      cacheWrite: 10,
      tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
    },
  },
  "openai/gpt-6.2-sol": {
    ...GPT_6_2,
    name: "GPT-6.2 Sol",
    cost: {
      input: 2,
      output: 10,
      cacheRead: 0.1,
      cacheWrite: 2.5,
      tiers: [{ inputTokensAbove: 272000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }],
    },
  },
  "openai/gpt-6.2-astra": {
    ...GPT_6_2,
    name: "GPT-6.2 Astra",
    cost: {
      input: 8,
      output: 40,
      cacheRead: 0.4,
      cacheWrite: 10,
      tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
    },
  },
  "anthropic/claude-fable-5-2": {
    ...CLAUDE,
    name: "Claude Fable 5.2",
    cost: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
    thinkingLevelMap: { xhigh: "xhigh", max: "max", off: null },
    compat: {
      forceAdaptiveThinking: true,
      supportsMidConvoEffort: true,
      supportsMidConvoSystemMessages: true,
      supportsMidConvoToolChanges: true,
      supportsStrictTools: true,
      allowedFallbackModels: [{ provider: "anthropic", model: "claude-opus-5", cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } }],
    },
  },
  "anthropic/claude-opus-5-6": {
    ...CLAUDE_5_6,
    name: "Claude Opus 5.6",
    cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  "anthropic/claude-sonnet-5-6": {
    ...CLAUDE_5_6,
    name: "Claude Sonnet 5.6",
    cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  },
};

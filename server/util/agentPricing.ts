/**
 * Published OpenAI API rate table and per-request cost calculator for Benny.
 *
 * All dollar calculations derive strictly from provider-reported usage fields
 * returned on each API response (input, cached input, cache writes, output,
 * realtime audio/text tokens, or billed audio duration). Unknown models or
 * incomplete usage payloads return `costStatus: "unpriced"` with `costUsd: null`
 * rather than guessing or emitting `$0`.
 *
 * Rates verified against https://developers.openai.com/api/docs/pricing (Dec 2026).
 */

export const OPENAI_PRICING_VERSION = "2026-12-08";
export const LONG_CONTEXT_THRESHOLD_TOKENS = 272_000;

export type AgentUsageSurface =
  | "agent_chat"
  | "agent_clarify"
  | "decisions_review"
  | "voice_transcribe"
  | "voice_speak"
  | "embedding";

export interface NormalizedAgentUsage {
  surface: AgentUsageSurface;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  cacheWriteLongTokens: number;
  outputTokens: number;
  audioInputTokens: number;
  cachedAudioInputTokens: number;
  audioOutputTokens: number;
  imageInputTokens: number;
  cachedImageInputTokens: number;
  durationSeconds: number;
  hasProviderUsage: boolean;
}

export interface PricedUsageResult {
  normalizedModel: string;
  costUsd: number | null;
  costStatus: "priced" | "unpriced";
  pricingTier?: string;
}

interface TextTierRates {
  inputPerM: number;
  cachedInputPerM: number;
  cacheWrite30mPerM?: number;
  cacheWrite12hPerM?: number;
  outputPerM: number;
}

interface TextModelPricing {
  kind: "text";
  shortContext: TextTierRates;
  longContext?: TextTierRates;
}

interface RealtimeModelPricing {
  kind: "realtime";
  textInputPerM: number;
  textCachedInputPerM: number;
  textOutputPerM: number;
  audioInputPerM: number;
  audioCachedInputPerM: number;
  audioOutputPerM: number;
  imageInputPerM: number;
  imageCachedInputPerM: number;
}

interface DurationModelPricing {
  kind: "duration";
  usdPerMinute: number;
}

interface EmbeddingModelPricing {
  kind: "embedding";
  inputPerM: number;
}

type ModelPricingEntry =
  | TextModelPricing
  | RealtimeModelPricing
  | DurationModelPricing
  | EmbeddingModelPricing;

const PRICING_TABLE: Record<string, ModelPricingEntry> = {
  // Flagship & standard text / Responses / Decisions models (per 1M tokens)
  "gpt-6.1-sol": {
    kind: "text",
    shortContext: {
      inputPerM: 2.0,
      cachedInputPerM: 0.1,
      cacheWrite30mPerM: 2.5,
      cacheWrite12hPerM: 5.0,
      outputPerM: 10.0,
    },
    longContext: {
      inputPerM: 4.0,
      cachedInputPerM: 0.2,
      cacheWrite30mPerM: 5.0,
      cacheWrite12hPerM: 10.0,
      outputPerM: 15.0,
    },
  },
  "gpt-6.2-sol": {
    kind: "text",
    shortContext: {
      inputPerM: 2.0,
      cachedInputPerM: 0.1,
      cacheWrite30mPerM: 2.5,
      cacheWrite12hPerM: 5.0,
      outputPerM: 10.0,
    },
    longContext: {
      inputPerM: 4.0,
      cachedInputPerM: 0.2,
      cacheWrite30mPerM: 5.0,
      cacheWrite12hPerM: 10.0,
      outputPerM: 15.0,
    },
  },
  "gpt-6.1-terra": {
    kind: "text",
    shortContext: {
      inputPerM: 1.0,
      cachedInputPerM: 0.05,
      cacheWrite30mPerM: 1.25,
      cacheWrite12hPerM: 2.5,
      outputPerM: 5.0,
    },
    longContext: {
      inputPerM: 2.0,
      cachedInputPerM: 0.1,
      cacheWrite30mPerM: 2.5,
      cacheWrite12hPerM: 5.0,
      outputPerM: 7.5,
    },
  },
  "gpt-6.2-astra": {
    kind: "text",
    shortContext: {
      inputPerM: 8.0,
      cachedInputPerM: 0.4,
      cacheWrite30mPerM: 10.0,
      cacheWrite12hPerM: 20.0,
      outputPerM: 40.0,
    },
    longContext: {
      inputPerM: 16.0,
      cachedInputPerM: 0.8,
      cacheWrite30mPerM: 20.0,
      cacheWrite12hPerM: 40.0,
      outputPerM: 60.0,
    },
  },
  "gpt-6-astra": {
    kind: "text",
    shortContext: {
      inputPerM: 10.0,
      cachedInputPerM: 1.0,
      cacheWrite30mPerM: 12.5,
      cacheWrite12hPerM: 25.0,
      outputPerM: 50.0,
    },
    longContext: {
      inputPerM: 20.0,
      cachedInputPerM: 2.0,
      cacheWrite30mPerM: 25.0,
      cacheWrite12hPerM: 50.0,
      outputPerM: 75.0,
    },
  },
  "gpt-6-luna": {
    kind: "text",
    shortContext: {
      inputPerM: 0.1,
      cachedInputPerM: 0.01,
      cacheWrite30mPerM: 0.125,
      cacheWrite12hPerM: 0.25,
      outputPerM: 0.5,
    },
    longContext: {
      inputPerM: 0.2,
      cachedInputPerM: 0.02,
      cacheWrite30mPerM: 0.25,
      cacheWrite12hPerM: 0.5,
      outputPerM: 0.75,
    },
  },
  "gpt-5.5": {
    kind: "text",
    shortContext: {
      inputPerM: 5.0,
      cachedInputPerM: 0.5,
      outputPerM: 30.0,
    },
    longContext: {
      inputPerM: 10.0,
      cachedInputPerM: 1.0,
      outputPerM: 45.0,
    },
  },
  "gpt-5.4": {
    kind: "text",
    shortContext: {
      inputPerM: 2.5,
      cachedInputPerM: 0.25,
      outputPerM: 15.0,
    },
    longContext: {
      inputPerM: 5.0,
      cachedInputPerM: 0.5,
      outputPerM: 22.5,
    },
  },

  // Realtime voice narration models (per 1M tokens)
  "gpt-realtime-2.1-mini": {
    kind: "realtime",
    textInputPerM: 0.6,
    textCachedInputPerM: 0.06,
    textOutputPerM: 2.4,
    audioInputPerM: 10.0,
    audioCachedInputPerM: 0.3,
    audioOutputPerM: 20.0,
    imageInputPerM: 0.8,
    imageCachedInputPerM: 0.08,
  },
  "gpt-realtime-2.1": {
    kind: "realtime",
    textInputPerM: 4.0,
    textCachedInputPerM: 0.4,
    textOutputPerM: 24.0,
    audioInputPerM: 32.0,
    audioCachedInputPerM: 0.4,
    audioOutputPerM: 64.0,
    imageInputPerM: 5.0,
    imageCachedInputPerM: 0.5,
  },

  // Speech-to-text duration-billed models
  "gpt-transcribe": {
    kind: "duration",
    usdPerMinute: 0.0045,
  },
  "whisper-1": {
    kind: "duration",
    usdPerMinute: 0.006,
  },

  // Embedding models (per 1M tokens)
  "text-embedding-3-small": {
    kind: "embedding",
    inputPerM: 0.02,
  },
  "text-embedding-3-large": {
    kind: "embedding",
    inputPerM: 0.13,
  },
};

function nonNeg(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Normalize dated OpenAI model snapshot names (e.g. `gpt-6.1-sol-2026-10-01`)
 * back to their canonical pricing key while preserving unknown names.
 */
export function normalizeModelKey(model: string): string {
  const trimmed = (model || "").trim().toLowerCase();
  if (!trimmed) return "";
  if (PRICING_TABLE[trimmed]) return trimmed;
  const withoutDate = trimmed.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (PRICING_TABLE[withoutDate]) return withoutDate;
  return trimmed;
}

export function calculateAgentUsageCost(usage: NormalizedAgentUsage): PricedUsageResult {
  const normalizedModel = normalizeModelKey(usage.model);
  const pricing = PRICING_TABLE[normalizedModel];
  if (!pricing || !usage.hasProviderUsage) {
    return {
      normalizedModel: normalizedModel || usage.model || "unknown",
      costUsd: null,
      costStatus: "unpriced",
    };
  }

  if (pricing.kind === "duration") {
    if (usage.durationSeconds <= 0) {
      return { normalizedModel, costUsd: null, costStatus: "unpriced" };
    }
    // OpenAI bills duration-based transcription rounded up to whole seconds.
    const billedSeconds = Math.ceil(usage.durationSeconds);
    const costUsd = (billedSeconds / 60) * pricing.usdPerMinute;
    return {
      normalizedModel,
      costUsd,
      costStatus: "priced",
      pricingTier: "duration",
    };
  }

  if (pricing.kind === "embedding") {
    const costUsd = (nonNeg(usage.inputTokens) * pricing.inputPerM) / 1_000_000;
    return {
      normalizedModel,
      costUsd,
      costStatus: "priced",
      pricingTier: "embedding",
    };
  }

  if (pricing.kind === "realtime") {
    const textCached = Math.min(nonNeg(usage.cachedInputTokens), nonNeg(usage.inputTokens));
    const textUncached = Math.max(0, nonNeg(usage.inputTokens) - textCached);

    const audioCached = Math.min(nonNeg(usage.cachedAudioInputTokens), nonNeg(usage.audioInputTokens));
    const audioUncached = Math.max(0, nonNeg(usage.audioInputTokens) - audioCached);

    const imageCached = Math.min(nonNeg(usage.cachedImageInputTokens), nonNeg(usage.imageInputTokens));
    const imageUncached = Math.max(0, nonNeg(usage.imageInputTokens) - imageCached);

    const costUsd =
      (textUncached * pricing.textInputPerM +
        textCached * pricing.textCachedInputPerM +
        nonNeg(usage.outputTokens) * pricing.textOutputPerM +
        audioUncached * pricing.audioInputPerM +
        audioCached * pricing.audioCachedInputPerM +
        nonNeg(usage.audioOutputTokens) * pricing.audioOutputPerM +
        imageUncached * pricing.imageInputPerM +
        imageCached * pricing.imageCachedInputPerM) /
      1_000_000;

    return {
      normalizedModel,
      costUsd,
      costStatus: "priced",
      pricingTier: "realtime",
    };
  }

  // Standard text / Responses / Decisions models
  const totalInput = nonNeg(usage.inputTokens);
  const isLongContext = Boolean(pricing.longContext && totalInput > LONG_CONTEXT_THRESHOLD_TOKENS);
  const tier = isLongContext && pricing.longContext ? pricing.longContext : pricing.shortContext;

  // In OpenAI Responses & Decisions APIs, cached_tokens and cache_write_tokens
  // are both non-overlapping subsets of input_tokens.
  const cached = Math.min(nonNeg(usage.cachedInputTokens), totalInput);
  const remainingAfterCached = Math.max(0, totalInput - cached);
  const cacheWriteLong = Math.min(nonNeg(usage.cacheWriteLongTokens), remainingAfterCached);
  const remainingAfterLong = Math.max(0, remainingAfterCached - cacheWriteLong);
  const cacheWrite30m = Math.min(nonNeg(usage.cacheWriteTokens), remainingAfterLong);
  const ordinaryInput = Math.max(0, remainingAfterLong - cacheWrite30m);

  // OpenAI Decisions API does not charge for output tokens.
  const billedOutputTokens = usage.surface === "decisions_review" ? 0 : nonNeg(usage.outputTokens);

  const write30mRate = tier.cacheWrite30mPerM ?? tier.inputPerM;
  const write12hRate = tier.cacheWrite12hPerM ?? write30mRate;

  const costUsd =
    (ordinaryInput * tier.inputPerM +
      cached * tier.cachedInputPerM +
      cacheWrite30m * write30mRate +
      cacheWriteLong * write12hRate +
      billedOutputTokens * tier.outputPerM) /
    1_000_000;

  const prefix = usage.surface === "decisions_review" ? "decisions_" : "";
  return {
    normalizedModel,
    costUsd,
    costStatus: "priced",
    pricingTier: `${prefix}${isLongContext ? "long_context" : "short_context"}`,
  };
}

function emptyUsage(surface: AgentUsageSurface, model: string): NormalizedAgentUsage {
  return {
    surface,
    model,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    cacheWriteLongTokens: 0,
    outputTokens: 0,
    audioInputTokens: 0,
    cachedAudioInputTokens: 0,
    audioOutputTokens: 0,
    imageInputTokens: 0,
    cachedImageInputTokens: 0,
    durationSeconds: 0,
    hasProviderUsage: false,
  };
}

/**
 * Extract normalized usage from an OpenAI Responses API payload (preferred raw
 * payload when available, falling back to LangChain `usage_metadata`).
 */
export function extractResponsesUsage(
  rawUsage: any,
  fallbackUsageMetadata: any,
  model: string,
  surface: "agent_chat" | "agent_clarify" = "agent_chat"
): NormalizedAgentUsage {
  const base = emptyUsage(surface, model);

  if (rawUsage && typeof rawUsage === "object") {
    const inputTokens = nonNeg(rawUsage.input_tokens ?? rawUsage.prompt_tokens);
    const outputTokens = nonNeg(rawUsage.output_tokens ?? rawUsage.completion_tokens);
    const details = rawUsage.input_tokens_details || rawUsage.prompt_tokens_details || {};
    const cachedInputTokens = nonNeg(details.cached_tokens);
    const writeDetails = details.cache_write_tokens_details;
    let cacheWriteTokens = 0;
    let cacheWriteLongTokens = 0;
    if (writeDetails && typeof writeDetails === "object") {
      cacheWriteTokens = nonNeg(writeDetails.ttl_30m_tokens);
      cacheWriteLongTokens = nonNeg(writeDetails.ttl_12h_tokens);
    } else {
      cacheWriteTokens = nonNeg(details.cache_write_tokens);
    }

    if (inputTokens > 0 || outputTokens > 0) {
      return {
        ...base,
        inputTokens,
        cachedInputTokens,
        cacheWriteTokens,
        cacheWriteLongTokens,
        outputTokens,
        hasProviderUsage: true,
      };
    }
  }

  if (fallbackUsageMetadata && typeof fallbackUsageMetadata === "object") {
    const inputTokens = nonNeg(
      fallbackUsageMetadata.input_tokens ??
        fallbackUsageMetadata.promptTokens ??
        fallbackUsageMetadata.prompt_tokens
    );
    const outputTokens = nonNeg(
      fallbackUsageMetadata.output_tokens ??
        fallbackUsageMetadata.completionTokens ??
        fallbackUsageMetadata.completion_tokens
    );
    const cachedInputTokens = nonNeg(
      fallbackUsageMetadata.input_token_details?.cache_read ??
        fallbackUsageMetadata.input_tokens_details?.cached_tokens ??
        fallbackUsageMetadata.prompt_tokens_details?.cached_tokens
    );
    const cacheWriteTokens = nonNeg(
      fallbackUsageMetadata.input_token_details?.cache_creation ??
        fallbackUsageMetadata.input_tokens_details?.cache_write_tokens
    );

    if (inputTokens > 0 || outputTokens > 0) {
      return {
        ...base,
        inputTokens,
        cachedInputTokens,
        cacheWriteTokens,
        outputTokens,
        hasProviderUsage: true,
      };
    }
  }

  return base;
}

/**
 * Extract normalized usage from OpenAI Decisions API (`POST /v1/decisions`).
 */
export function extractDecisionsUsage(rawUsage: any, model: string): NormalizedAgentUsage {
  const base = emptyUsage("decisions_review", model);
  if (!rawUsage || typeof rawUsage !== "object") return base;

  const inputTokens = nonNeg(rawUsage.input_tokens);
  const details = rawUsage.input_tokens_details || {};
  const cachedInputTokens = nonNeg(details.cached_tokens);
  const writeDetails = details.cache_write_tokens_details;
  let cacheWriteTokens = 0;
  let cacheWriteLongTokens = 0;
  if (writeDetails && typeof writeDetails === "object") {
    cacheWriteTokens = nonNeg(writeDetails.ttl_30m_tokens);
    cacheWriteLongTokens = nonNeg(writeDetails.ttl_12h_tokens);
  } else {
    cacheWriteTokens = nonNeg(details.cache_write_tokens);
  }

  if (inputTokens <= 0) return base;
  return {
    ...base,
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    cacheWriteLongTokens,
    outputTokens: 0,
    hasProviderUsage: true,
  };
}

/**
 * Extract normalized usage from OpenAI Realtime API `response.done` event usage.
 */
export function extractRealtimeUsage(rawUsage: any, model: string): NormalizedAgentUsage {
  const base = emptyUsage("voice_speak", model);
  if (!rawUsage || typeof rawUsage !== "object") return base;

  const inDetails = rawUsage.input_token_details || {};
  const outDetails = rawUsage.output_token_details || {};
  const cachedDetails = inDetails.cached_tokens_details;

  const textInput = nonNeg(inDetails.text_tokens);
  const audioInput = nonNeg(inDetails.audio_tokens);
  const imageInput = nonNeg(inDetails.image_tokens);
  const fallbackInput = nonNeg(rawUsage.input_tokens);

  // If modality breakdown is absent, assign aggregate input to text (TTS sends input_text).
  const hasInputBreakdown = textInput > 0 || audioInput > 0 || imageInput > 0;
  const inputTokens = hasInputBreakdown ? textInput : fallbackInput;

  const cachedText = cachedDetails
    ? nonNeg(cachedDetails.text_tokens)
    : audioInput === 0 && imageInput === 0
      ? nonNeg(inDetails.cached_tokens)
      : 0;
  const cachedAudio = cachedDetails ? nonNeg(cachedDetails.audio_tokens) : 0;
  const cachedImage = cachedDetails ? nonNeg(cachedDetails.image_tokens) : 0;

  const textOutput = nonNeg(outDetails.text_tokens);
  const audioOutput = nonNeg(outDetails.audio_tokens);
  const fallbackOutput = nonNeg(rawUsage.output_tokens);
  // If modality breakdown is absent, assign aggregate output to audio (TTS outputs audio).
  const hasOutputBreakdown = textOutput > 0 || audioOutput > 0;

  const finalTextOut = hasOutputBreakdown ? textOutput : 0;
  const finalAudioOut = hasOutputBreakdown ? audioOutput : fallbackOutput;

  if (inputTokens + audioInput + imageInput + finalTextOut + finalAudioOut <= 0) {
    return base;
  }

  return {
    ...base,
    inputTokens,
    cachedInputTokens: cachedText,
    outputTokens: finalTextOut,
    audioInputTokens: audioInput,
    cachedAudioInputTokens: cachedAudio,
    audioOutputTokens: finalAudioOut,
    imageInputTokens: imageInput,
    cachedImageInputTokens: cachedImage,
    hasProviderUsage: true,
  };
}

/**
 * Extract normalized usage from OpenAI Audio Transcription (`gpt-transcribe`).
 */
export function extractTranscriptionUsage(rawResult: any, model: string): NormalizedAgentUsage {
  const base = emptyUsage("voice_transcribe", model);
  if (!rawResult || typeof rawResult !== "object") return base;

  const usage = rawResult.usage;
  if (usage && usage.type === "duration" && nonNeg(usage.seconds) > 0) {
    return {
      ...base,
      durationSeconds: nonNeg(usage.seconds),
      hasProviderUsage: true,
    };
  }
  if (nonNeg(rawResult.duration) > 0) {
    return {
      ...base,
      durationSeconds: nonNeg(rawResult.duration),
      hasProviderUsage: true,
    };
  }
  if (usage && usage.type === "tokens") {
    const inputTokens = nonNeg(usage.input_tokens);
    const outputTokens = nonNeg(usage.output_tokens);
    if (inputTokens > 0 || outputTokens > 0) {
      return {
        ...base,
        inputTokens: nonNeg(usage.input_token_details?.text_tokens),
        audioInputTokens: nonNeg(usage.input_token_details?.audio_tokens) || inputTokens,
        outputTokens,
        hasProviderUsage: true,
      };
    }
  }
  return base;
}

/**
 * Extract normalized usage from OpenAI Embeddings (`text-embedding-3-small`).
 */
export function extractEmbeddingUsage(rawUsage: any, model: string): NormalizedAgentUsage {
  const base = emptyUsage("embedding", model);
  if (!rawUsage || typeof rawUsage !== "object") return base;
  const inputTokens = nonNeg(rawUsage.prompt_tokens ?? rawUsage.total_tokens);
  if (inputTokens <= 0) return base;
  return {
    ...base,
    inputTokens,
    hasProviderUsage: true,
  };
}

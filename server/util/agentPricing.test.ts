import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateAgentUsageCost,
  extractDecisionsUsage,
  extractEmbeddingUsage,
  extractRealtimeUsage,
  extractResponsesUsage,
  extractTranscriptionUsage,
  normalizeModelKey,
} from "./agentPricing.js";

function assertClose(actual: number | null, expected: number, eps = 1e-12) {
  assert.notEqual(actual, null, "expected a numeric cost");
  assert.ok(
    Math.abs((actual as number) - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`
  );
}

describe("Benny exact-rate per-call pricing", () => {
  it("normalizes dated snapshot suffixes back to canonical model keys", () => {
    assert.equal(normalizeModelKey("gpt-6.1-sol-2026-10-01"), "gpt-6.1-sol");
    assert.equal(normalizeModelKey("gpt-6-luna-2026-10-22"), "gpt-6-luna");
    assert.equal(normalizeModelKey("gpt-realtime-2.1-mini-2026-07-01"), "gpt-realtime-2.1-mini");
    assert.equal(normalizeModelKey("custom-unknown-model"), "custom-unknown-model");
  });

  it("prices gpt-6.1-sol short context with cached reads and 30m/12h cache writes as subsets of input_tokens", () => {
    // 12,000 input = 4,000 cached + 3,000 30m write + 4,000 12h write + 1,000 ordinary input
    const usage = extractResponsesUsage(
      {
        input_tokens: 12_000,
        output_tokens: 500,
        input_tokens_details: {
          cached_tokens: 4_000,
          cache_write_tokens: 7_000,
          cache_write_tokens_details: {
            ttl_30m_tokens: 3_000,
            ttl_12h_tokens: 4_000,
          },
        },
      },
      undefined,
      "gpt-6.1-sol"
    );
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    assert.equal(priced.pricingTier, "short_context");
    const expected =
      (1_000 * 2.0 +
        4_000 * 0.1 +
        3_000 * 2.5 +
        4_000 * 5.0 +
        500 * 10.0) /
      1_000_000;
    assertClose(priced.costUsd, expected);
  });

  it("switches gpt-6.1-sol to long-context rates above 272K input tokens", () => {
    const usage = extractResponsesUsage(
      {
        input_tokens: 300_000,
        output_tokens: 1_000,
        input_tokens_details: { cached_tokens: 200_000, cache_write_tokens: 0 },
      },
      undefined,
      "gpt-6.1-sol"
    );
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    assert.equal(priced.pricingTier, "long_context");
    const expected = (100_000 * 4.0 + 200_000 * 0.2 + 1_000 * 15.0) / 1_000_000;
    assertClose(priced.costUsd, expected);
  });

  it("falls back to LangChain usage_metadata when raw Responses usage is unavailable", () => {
    const usage = extractResponsesUsage(
      undefined,
      {
        input_tokens: 10_000,
        output_tokens: 200,
        input_token_details: { cache_read: 6_000 },
      },
      "gpt-6.1-sol"
    );
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    const expected = (4_000 * 2.0 + 6_000 * 0.1 + 200 * 10.0) / 1_000_000;
    assertClose(priced.costUsd, expected);
  });

  it("prices Decisions API (gpt-6-luna) with 30m cache writes, cache reads, and $0 output charge", () => {
    const usage = extractDecisionsUsage(
      {
        input_tokens: 10_000,
        input_tokens_details: {
          cached_tokens: 6_000,
          cache_write_tokens: 3_000,
        },
      },
      "gpt-6-luna"
    );
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    assert.equal(priced.pricingTier, "decisions_short_context");
    // 1,000 ordinary ($0.10/M) + 6,000 cached ($0.01/M) + 3,000 30m write ($0.125/M)
    const expected = (1_000 * 0.1 + 6_000 * 0.01 + 3_000 * 0.125) / 1_000_000;
    assertClose(priced.costUsd, expected);
  });

  it("prices gpt-realtime-2.1-mini voice narration across text input, cached text, and audio output tokens", () => {
    const usage = extractRealtimeUsage(
      {
        input_tokens: 200,
        output_tokens: 1_500,
        input_token_details: {
          text_tokens: 200,
          audio_tokens: 0,
          cached_tokens: 50,
          cached_tokens_details: { text_tokens: 50, audio_tokens: 0 },
        },
        output_token_details: {
          text_tokens: 0,
          audio_tokens: 1_500,
        },
      },
      "gpt-realtime-2.1-mini"
    );
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    assert.equal(priced.pricingTier, "realtime");
    const expected = (150 * 0.6 + 50 * 0.06 + 1_500 * 20.0) / 1_000_000;
    assertClose(priced.costUsd, expected);
  });

  it("prices gpt-transcribe duration usage rounded up to whole seconds at $0.0045/min", () => {
    const usage = extractTranscriptionUsage(
      { text: "Hello Benny", usage: { type: "duration", seconds: 12.2 } },
      "gpt-transcribe"
    );
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    assert.equal(priced.pricingTier, "duration");
    // ceil(12.2) = 13 seconds -> 13/60 * 0.0045
    assertClose(priced.costUsd, (13 / 60) * 0.0045);
  });

  it("prices text-embedding-3-small at $0.02 per 1M tokens", () => {
    const usage = extractEmbeddingUsage({ prompt_tokens: 500 }, "text-embedding-3-small");
    const priced = calculateAgentUsageCost(usage);
    assert.equal(priced.costStatus, "priced");
    assertClose(priced.costUsd, (500 * 0.02) / 1_000_000);
  });

  it("marks unknown models or missing usage as unpriced instead of fabricating $0", () => {
    const unknown = extractResponsesUsage(
      { input_tokens: 1_000, output_tokens: 100 },
      undefined,
      "future-unlisted-model"
    );
    const priced = calculateAgentUsageCost(unknown);
    assert.equal(priced.costStatus, "unpriced");
    assert.equal(priced.costUsd, null);

    const missing = extractTranscriptionUsage({ text: "Hi" }, "gpt-transcribe");
    assert.equal(missing.hasProviderUsage, false);
    assert.equal(calculateAgentUsageCost(missing).costStatus, "unpriced");
  });
});

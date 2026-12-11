import { Schema, model } from "mongoose";
import type { AgentUsageSurface } from "../util/agentPricing.js";

export interface AgentUsageEventInterface {
  userId: string;
  sessionId?: string;
  surface: AgentUsageSurface;
  model: string;
  normalizedModel: string;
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
  costUsd: number | null;
  costStatus: "priced" | "unpriced";
  pricingTier?: string;
  pricingVersion: string;
  createdAt: Date;
}

const AgentUsageEventSchema = new Schema<AgentUsageEventInterface>(
  {
    userId: { type: String, required: true, index: true },
    sessionId: { type: String, index: true },
    surface: {
      type: String,
      enum: [
        "agent_chat",
        "agent_clarify",
        "decisions_review",
        "voice_transcribe",
        "voice_speak",
        "embedding",
      ],
      required: true,
      index: true,
    },
    model: { type: String, required: true },
    normalizedModel: { type: String, required: true },
    inputTokens: { type: Number, default: 0 },
    cachedInputTokens: { type: Number, default: 0 },
    cacheWriteTokens: { type: Number, default: 0 },
    cacheWriteLongTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    audioInputTokens: { type: Number, default: 0 },
    cachedAudioInputTokens: { type: Number, default: 0 },
    audioOutputTokens: { type: Number, default: 0 },
    imageInputTokens: { type: Number, default: 0 },
    cachedImageInputTokens: { type: Number, default: 0 },
    durationSeconds: { type: Number, default: 0 },
    costUsd: { type: Number, default: null },
    costStatus: {
      type: String,
      enum: ["priced", "unpriced"],
      required: true,
    },
    pricingTier: { type: String },
    pricingVersion: { type: String, required: true },
    createdAt: { type: Date, default: Date.now, index: true },
  },
  {
    versionKey: false,
  }
);

AgentUsageEventSchema.index({ userId: 1, createdAt: -1 });
AgentUsageEventSchema.index({ sessionId: 1, createdAt: -1 });

export default model<AgentUsageEventInterface>(
  "AgentUsageEvent",
  AgentUsageEventSchema
);

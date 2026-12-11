import { Schema, model } from "mongoose";

const sessionSchema = new Schema({
  sessionId: { type: String, required: true, unique: true },
  ownerId: { type: String, required: true, index: true },
  messages: { type: [Schema.Types.Mixed], default: [] },
  busyUntil: { type: Date, default: () => new Date(0) },
}, { timestamps: true });
const proposalSchema = new Schema({
  proposalId: { type: String, required: true, unique: true },
  ownerId: { type: String, required: true, index: true },
  sessionId: { type: String, required: true, index: true },
  status: { type: String, enum: ["pending", "applying", "approved", "rejected", "failed", "expired"], default: "pending" },
  expiresAt: { type: Date, required: true },
  draft: { type: Schema.Types.Mixed, required: true },
  kind: { type: String, enum: ["register_tool", "set_connection"], default: "register_tool" },
  endpointFingerprint: { type: String, required: function () { return this.kind !== "set_connection"; } },
  result: Schema.Types.Mixed,
  error: String,
}, { timestamps: true });
export const InsightsAgentSession = model("InsightsAgentSession", sessionSchema);
export const InsightsAgentProposal = model("InsightsAgentProposal", proposalSchema);

import { Schema, model } from "mongoose";

// Persisted graph continuation, not a held-open request. Never stores auth cookies.
const schema = new Schema({
  approvalId: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  sessionId: { type: String, required: true, index: true },
  status: { type: String, enum: ["pending", "running", "completed", "rejected", "expired", "failed", "superseded"], required: true },
  expiresAt: { type: Date, required: true },
  fingerprint: { type: String, required: true },
  card: { type: Schema.Types.Mixed, required: true },
  state: { type: Schema.Types.Mixed, required: true },
  result: Schema.Types.Mixed,
}, { timestamps: true });
schema.index({ sessionId: 1, userId: 1, status: 1 });
export default model("AgentApproval", schema);

import { Schema, model } from "mongoose";

// Unique reservation prevents two administrators from overwriting the same tool.
const schema = new Schema({
  name: { type: String, required: true, unique: true },
  approvalId: { type: String, required: true, unique: true },
  ownerId: { type: String, required: true },
  draft: { type: Schema.Types.Mixed, required: true },
  endpointFingerprint: { type: String, required: true },
  indexed: { type: Boolean, default: false },
}, { timestamps: true });
export default model("McpToolRegistration", schema);

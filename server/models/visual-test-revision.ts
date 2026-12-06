import { model, Schema } from 'mongoose';
import type { VisualTestConfig } from '../../shared/visual-test-config';

const schema = new Schema<{ config: VisualTestConfig; author: string; createdAt: Date }>({
  config: { type: Schema.Types.Mixed, required: true, immutable: true },
  author: { type: String, required: true, immutable: true },
  createdAt: { type: Date, default: Date.now, immutable: true },
});
export default model('VisualTestRevision', schema);

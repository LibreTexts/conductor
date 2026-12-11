import type { AgentChecklist } from "../util/agentChecklist.js";
import type { AgentAttachment } from "../util/agentAttachments.js";
import type { ApprovalCard } from "../util/agentReview.js";
// server/models/agenthistory.ts
import { Schema, model, Document } from 'mongoose';

export interface AgentStepInterface {
  stepNumber: number;
  toolType: string;
  title: string;
  serverName?: string;
  toolName?: string;
  input?: Record<string, any>;
  outputPreview?: string;
  durationMs?: number;
  status: 'completed' | 'error';
}

export interface AgentTokenUsageInterface {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  model?: string;
}

export interface AgentMessageInterface {
  checklist?: AgentChecklist;
  attachments?: AgentAttachment[];
  role: 'user' | 'agent';
  content: string;
  timestamp: Date;
  approval?: ApprovalCard;
  confidence?: number;
  feedback?: 'up' | 'down' | null;
  durationMs?: number;
  tokenUsage?: AgentTokenUsageInterface;
  steps?: AgentStepInterface[];
  sources?: Array<{
    title: string;
    slug: string;
    url: string;
  }>;
}

export interface AgentHistoryInterface extends Document {
  sessionId: string;
  userId?: string;
  is_deleted: boolean;
  messages: AgentMessageInterface[];
  metadata: {
    collectionName: string;
    totalQueries: number;
    totalTokens?: number;
    promptTokens?: number;
    completionTokens?: number;
    lastActivity: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const AgentHistorySchema = new Schema<AgentHistoryInterface>(
  {
    sessionId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: String,
      index: true,
    },
    is_deleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    messages: [
      {
        role: {
          type: String,
          enum: ['user', 'agent'],
          required: true,
        },
        content: {
          type: String,
          required: true,
        },
        attachments: [{ _id: false, id: String, name: String, size: Number, type: { type: String } }],
        timestamp: {
          type: Date,
          default: Date.now,
        },
        approval: Schema.Types.Mixed,
        checklist: Schema.Types.Mixed,
        confidence: Number,
        feedback: {
          type: String,
          enum: ['up', 'down', null],
          default: null,
        },
        durationMs: Number,
        tokenUsage: {
          promptTokens: { type: Number, default: 0 },
          completionTokens: { type: Number, default: 0 },
          totalTokens: { type: Number, default: 0 },
          cachedTokens: { type: Number, default: 0 },
          cacheWriteTokens: { type: Number, default: 0 },
          costUsd: { type: Number },
          model: { type: String },
        },
        steps: [
          {
            stepNumber: Number,
            toolType: String,
            title: String,
            serverName: String,
            toolName: String,
            input: Schema.Types.Mixed,
            outputPreview: String,
            durationMs: Number,
            status: {
              type: String,
              enum: ['completed', 'error'],
              default: 'completed',
            },
          },
        ],
        sources: [
          {
            title: String,
            slug: String,
            url: String,
          },
        ],
      },
    ],
    metadata: {
      collectionName: {
        type: String,
        default: 'kb_pages',
      },
      totalQueries: {
        type: Number,
        default: 0,
      },
      totalTokens: {
        type: Number,
        default: 0,
      },
      promptTokens: {
        type: Number,
        default: 0,
      },
      completionTokens: {
        type: Number,
        default: 0,
      },
      lastActivity: {
        type: Date,
        default: Date.now,
      },
    },
  },
  {
    timestamps: true,
  }
);

// Auto-update lastActivity on save
AgentHistorySchema.pre('save', function (next) {
  this.metadata.lastActivity = new Date();
  next();
});

export default model<AgentHistoryInterface>('AgentHistory', AgentHistorySchema);
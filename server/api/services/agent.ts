import { randomUUID } from "node:crypto";
import AgentApproval from "../../models/agentapproval.js";
import { reviewToolActions, issueExecutionPermit, actionFingerprint, type ApprovalCard } from "../../util/agentReview.js";
// server/api/services/agent.ts
import logger from "../../logger.js";
import { ChatOpenAI } from "@langchain/openai";
import { HumanMessage, AIMessage, SystemMessage, ToolMessage, BaseMessage, mapChatMessagesToStoredMessages, mapStoredMessagesToChatMessages } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import {
  StateGraph,
  END,
  START,
  MessagesAnnotation,
} from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { z } from "zod";
import AgentHistory, {
  AgentStepInterface,
  AgentTokenUsageInterface,
} from "../../models/agenthistory.js";
import User from "../../models/user.js";
import { buildSystemPrompt } from "./prompts.js";
import { mcpNetworkManager } from "../../mcp/index.js";
import { formatToolTracePreview } from "../../util/agentToolOutput.js";

export interface AgentSource {
  number: number;
  title: string;
  description: string;
  slug?: string;
  url: string;
  relevanceScore?: number;
  source: "kb" | "web";
}

export interface ScreenContextPayload {
  pathname: string;
  pageTitle: string;
  activeSection?: string;
  routeParams?: Record<string, string>;
  visibleText: string;
}

interface AgentContinuation {
  approvalId: string;
  fingerprint: string;
  messages: any[];
  steps: AgentStepInterface[];
  reviewRevisionAttempts?: number;
  rejectedProposals?: string[];
}

export interface AgentResponse {
  approval?: ApprovalCard;
  response: string;
  sources: AgentSource[];
  steps: AgentStepInterface[];
  durationMs: number;
  tokenUsage: AgentTokenUsageInterface;
  query: string;
  timestamp: string;
}

export class AgentService {
  private llm: ChatOpenAI;
  // In-memory RAM cache of session chat history to avoid MongoDB read latency on every turn
  private sessionMemoryCache = new Map<string, BaseMessage[]>();

  constructor(private readonly reviewActions = reviewToolActions) {
    this.llm = new ChatOpenAI({
      model: process.env.OPENAI_AGENT_MODEL || "gpt-6.1-sol",
      useResponsesApi: true,
      reasoning: { effort: "low" },
      openAIApiKey: process.env.OPENAI_API_KEY,
    });
  }

  /**
   * Create a new session ID in memory (does NOT write an empty document to MongoDB;
   * the MongoDB document is created lazily on the first message via upsert in saveMessages)
   */
  async createSession(_userId?: string): Promise<string> {
    const sessionId = `session_${Date.now()}_${Math.random()
      .toString(36)
      .substr(2, 9)}`;
    this.sessionMemoryCache.set(sessionId, []);
    return sessionId;
  }

  /**
   * Soft-delete a session (sets is_deleted = true so it remains in MongoDB for analytics)
   */
  async softDeleteSession(
    sessionId: string,
    userId?: string
  ): Promise<boolean> {
    this.sessionMemoryCache.delete(sessionId);
    const filter: Record<string, any> = { sessionId: { $eq: sessionId } };
    if (userId) {
      filter.userId = { $eq: userId };
    }
    const res = await AgentHistory.updateOne(filter, {
      $set: { is_deleted: true, "metadata.lastActivity": new Date() },
    });
    return res.modifiedCount > 0 || res.matchedCount > 0;
  }

  /**
   * Get non-deleted sessions for a user that actually have messages (where is_deleted is false / not true)
   */
  async getUserSessions(userId: string) {
    const docs = await AgentHistory.find({
      userId: { $eq: userId },
      is_deleted: { $ne: true },
      "messages.0": { $exists: true },
    })
      .sort({ "metadata.lastActivity": -1, updatedAt: -1 })
      .limit(30)
      .lean();

    return docs.map((doc) => {
      const firstUserMsg = doc.messages?.find(
        (m) => m.role === "user"
      )?.content;
      const title = firstUserMsg
        ? firstUserMsg.length > 48
          ? firstUserMsg.slice(0, 48) + "..."
          : firstUserMsg
        : "New conversation";

      return {
        sessionId: doc.sessionId,
        title,
        is_deleted: Boolean(doc.is_deleted),
        updatedAt: (
          doc.metadata?.lastActivity ||
          doc.updatedAt ||
          new Date()
        ).toISOString(),
        messages: (doc.messages || []).map((m) => ({
          role: m.role,
          content: m.content,
          approval: m.approval,
          feedback: m.feedback ?? null,
          durationMs: m.durationMs,
          steps: m.steps || [],
          sources: m.sources,
          timestamp: m.timestamp
            ? new Date(m.timestamp).toISOString()
            : undefined,
        })),
      };
    });
  }

  /**
   * SuperAdmin analytics across all instructors & sessions (including soft-deleted sessions)
   */
  async getAllAnalytics() {
    const docs = await AgentHistory.find({
      "messages.0": { $exists: true },
    })
      .sort({ "metadata.lastActivity": -1, updatedAt: -1 })
      .limit(200)
      .lean();

    const userUUIDs = Array.from(
      new Set(
        docs
          .map((d) => d.userId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    );

    const users =
      userUUIDs.length > 0
        ? await User.find(
            { uuid: { $in: userUUIDs } },
            {
              _id: 0,
              uuid: 1,
              firstName: 1,
              lastName: 1,
              email: 1,
              avatar: 1,
            }
          ).lean()
        : [];

    const userMap = new Map(users.map((u) => [u.uuid, u]));

    let grandTotalTokens = 0;
    let grandPromptTokens = 0;
    let grandCompletionTokens = 0;
    let grandTotalQueries = 0;
    let helpfulCount = 0;
    let unhelpfulCount = 0;
    let activeSessions = 0;
    let deletedSessions = 0;

    const instructorAgg = new Map<
      string,
      {
        userId: string;
        name: string;
        email: string;
        avatar?: string;
        sessionCount: number;
        activeSessionCount: number;
        deletedSessionCount: number;
        queryCount: number;
        totalTokens: number;
        promptTokens: number;
        completionTokens: number;
        helpfulCount: number;
        unhelpfulCount: number;
        lastActiveAt: string;
      }
    >();

    const formattedSessions = docs.map((doc) => {
      const u = doc.userId ? userMap.get(doc.userId) : undefined;
      const userName = u
        ? `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.email || u.uuid
        : doc.userId || "Unknown Instructor";
      const userEmail = u?.email || "";
      const userAvatar = u?.avatar || "";
      const userKey = doc.userId || "anonymous";

      if (doc.is_deleted) {
        deletedSessions += 1;
      } else {
        activeSessions += 1;
      }

      const firstUserMsg = doc.messages?.find(
        (m) => m.role === "user"
      )?.content;
      const title = firstUserMsg
        ? firstUserMsg.length > 56
          ? firstUserMsg.slice(0, 56) + "..."
          : firstUserMsg
        : "Untitled conversation";

      let sessionPromptTokens = 0;
      let sessionCompletionTokens = 0;
      let sessionTotalTokens = 0;
      let sessionQueries = 0;
      let sessionHelpful = 0;
      let sessionUnhelpful = 0;

      const messages = (doc.messages || []).map((m, idx) => {
        if (m.role === "user") {
          sessionQueries += 1;
        }
        if (m.feedback === "up") {
          helpfulCount += 1;
          sessionHelpful += 1;
        } else if (m.feedback === "down") {
          unhelpfulCount += 1;
          sessionUnhelpful += 1;
        }

        const hasRecordedTokens =
          m.role === "agent" &&
          m.tokenUsage &&
          typeof m.tokenUsage.totalTokens === "number" &&
          m.tokenUsage.totalTokens > 0;

        const tokenUsage = hasRecordedTokens ? m.tokenUsage : undefined;

        if (tokenUsage) {
          sessionPromptTokens += tokenUsage.promptTokens || 0;
          sessionCompletionTokens += tokenUsage.completionTokens || 0;
          sessionTotalTokens += tokenUsage.totalTokens || 0;
        }

        return {
          role: m.role,
          content: m.content,
          feedback: m.feedback ?? null,
          durationMs: m.durationMs,
          tokenUsage,
          steps: m.steps || [],
          sources: m.sources || [],
          timestamp: m.timestamp
            ? new Date(m.timestamp).toISOString()
            : undefined,
        };
      });

      // Prefer stored metadata totals only when exact metadata tokens were recorded in MongoDB
      if (
        doc.metadata?.totalTokens &&
        doc.metadata.totalTokens > sessionTotalTokens
      ) {
        sessionTotalTokens = doc.metadata.totalTokens;
        sessionPromptTokens = doc.metadata.promptTokens || 0;
        sessionCompletionTokens = doc.metadata.completionTokens || 0;
      }

      grandTotalTokens += sessionTotalTokens;
      grandPromptTokens += sessionPromptTokens;
      grandCompletionTokens += sessionCompletionTokens;
      grandTotalQueries += sessionQueries;

      const updatedAtIso = (
        doc.metadata?.lastActivity ||
        doc.updatedAt ||
        doc.createdAt ||
        new Date()
      ).toISOString();

      const existingInst = instructorAgg.get(userKey);
      if (!existingInst) {
        instructorAgg.set(userKey, {
          userId: userKey,
          name: userName,
          email: userEmail,
          avatar: userAvatar,
          sessionCount: 1,
          activeSessionCount: doc.is_deleted ? 0 : 1,
          deletedSessionCount: doc.is_deleted ? 1 : 0,
          queryCount: sessionQueries,
          totalTokens: sessionTotalTokens,
          promptTokens: sessionPromptTokens,
          completionTokens: sessionCompletionTokens,
          helpfulCount: sessionHelpful,
          unhelpfulCount: sessionUnhelpful,
          lastActiveAt: updatedAtIso,
        });
      } else {
        existingInst.sessionCount += 1;
        if (doc.is_deleted) {
          existingInst.deletedSessionCount += 1;
        } else {
          existingInst.activeSessionCount += 1;
        }
        existingInst.queryCount += sessionQueries;
        existingInst.totalTokens += sessionTotalTokens;
        existingInst.promptTokens += sessionPromptTokens;
        existingInst.completionTokens += sessionCompletionTokens;
        existingInst.helpfulCount += sessionHelpful;
        existingInst.unhelpfulCount += sessionUnhelpful;
        if (updatedAtIso > existingInst.lastActiveAt) {
          existingInst.lastActiveAt = updatedAtIso;
        }
      }

      return {
        sessionId: doc.sessionId,
        userId: userKey,
        userName,
        userEmail,
        userAvatar,
        title,
        is_deleted: Boolean(doc.is_deleted),
        queryCount: sessionQueries,
        messageCount: messages.length,
        totalTokens: sessionTotalTokens,
        promptTokens: sessionPromptTokens,
        completionTokens: sessionCompletionTokens,
        helpfulCount: sessionHelpful,
        unhelpfulCount: sessionUnhelpful,
        createdAt: (doc.createdAt || new Date()).toISOString(),
        updatedAt: updatedAtIso,
        messages,
      };
    });

    const instructors = Array.from(instructorAgg.values()).sort(
      (a, b) => b.totalTokens - a.totalTokens
    );

    return {
      summary: {
        totalSessions: docs.length,
        activeSessions,
        deletedSessions,
        totalQueries: grandTotalQueries,
        totalTokens: grandTotalTokens,
        promptTokens: grandPromptTokens,
        completionTokens: grandCompletionTokens,
        uniqueInstructors: instructors.length,
        helpfulCount,
        unhelpfulCount,
      },
      instructors,
      sessions: formattedSessions,
    };
  }

  /**
   * Record user thumbs-up / thumbs-down reaction on a specific message in a session
   */
  async recordMessageFeedback(
    sessionId: string,
    messageIndex: number,
    feedback: "up" | "down" | null
  ): Promise<boolean> {
    const res = await AgentHistory.updateOne(
      { sessionId: { $eq: sessionId } },
      {
        $set: {
          [`messages.${messageIndex}.feedback`]: feedback,
          "metadata.lastActivity": new Date(),
        },
      }
    );
    return res.modifiedCount > 0 || res.matchedCount > 0;
  }

  /**
   * Load chat history from in-memory RAM cache first; fallback to MongoDB only on cache miss
   */
  private async loadChatHistory(sessionId: string): Promise<BaseMessage[]> {
    const cached = this.sessionMemoryCache.get(sessionId);
    if (cached) {
      return cached;
    }

    const session = await AgentHistory.findOne({
      sessionId: { $eq: sessionId },
      is_deleted: { $ne: true },
    });

    if (!session || !session.messages || session.messages.length === 0) {
      this.sessionMemoryCache.set(sessionId, []);
      return [];
    }

    const loaded = session.messages.map((msg: any) => {
      if (msg.role === "user") {
        return new HumanMessage(msg.content);
      } else {
        return new AIMessage(msg.content);
      }
    });

    this.sessionMemoryCache.set(sessionId, loaded);
    return loaded;
  }

  /**
   * Save messages to in-memory RAM cache immediately and persist to MongoDB via upsert
   */
  private async saveMessages(
    sessionId: string,
    userMessage: string,
    aiMessage: string,
    userId?: string,
    extra?: {
      durationMs?: number;
      tokenUsage?: AgentTokenUsageInterface;
      steps?: AgentStepInterface[];
      sources?: AgentSource[];
      approval?: ApprovalCard;
    }
  ) {
    const existing = this.sessionMemoryCache.get(sessionId) || [];
    this.sessionMemoryCache.set(sessionId, [
      ...existing,
      new HumanMessage(userMessage),
      new AIMessage(aiMessage),
    ]);

    const setFields: Record<string, any> = {
      "metadata.lastActivity": new Date(),
    };
    if (userId) {
      setFields.userId = userId;
    }

    const promptTokens = extra?.tokenUsage?.promptTokens || 0;
    const completionTokens = extra?.tokenUsage?.completionTokens || 0;
    const totalTokens = extra?.tokenUsage?.totalTokens || 0;

    await AgentHistory.updateOne(
      { sessionId: { $eq: sessionId } },
      {
        $push: {
          messages: [
            { role: "user", content: userMessage },
            {
              role: "agent",
              content: aiMessage,
              approval: extra?.approval,
              durationMs: extra?.durationMs,
              tokenUsage: extra?.tokenUsage,
              steps: extra?.steps || [],
              sources: (extra?.sources || []).map((s) => ({
                title: s.title,
                slug: s.slug || "",
                url: s.url,
              })),
            },
          ],
        },
        $set: setFields,
        $inc: {
          "metadata.totalQueries": 1,
          "metadata.totalTokens": totalTokens,
          "metadata.promptTokens": promptTokens,
          "metadata.completionTokens": completionTokens,
        },
        $setOnInsert: {
          sessionId,
          is_deleted: false,
          "metadata.collectionName": "kb_pages",
        },
      },
      { upsert: true }
    );
  }

  /**
   * Navigator Tool 1: `suggest_tools`
   */
  private createSuggestToolsTool(
    stepsLog: AgentStepInterface[],
    onStep?: (step: AgentStepInterface) => void
  ) {
    const enabledServers = mcpNetworkManager.getEnabledServers();
    const serverListText =
      enabledServers.length > 0
        ? enabledServers
            .map((s) => `- "${s.name}": ${s.description}`)
            .join("\n")
        : "(All MCP servers are currently disconnected in the Information Network)";

    return new DynamicStructuredTool({
      name: "suggest_tools",
      description: `Discover the most relevant MCP tools for your task using semantic vector search over the Qdrant 'mcp_tools' collection.
When you need data from an MCP server below, start by calling 'suggest_tools', then call 'get_tool_info' on the selected tools, and finally call 'invoke_tools'. (You do not need to call 'suggest_tools' if 'read_current_screen' or 'get_current_user_info' alone answers the request.)

Available MCP Servers:
${serverListText}`,
      schema: z.object({
        tool_intents: z
          .array(
            z.object({
              intent: z
                .string()
                .describe(
                  'Plain description of the core action you want to take, e.g. "I want to list the user\'s Conductor projects"'
                ),
              tag: z
                .string()
                .describe("Unique short identifier for this intent"),
              server_names: z
                .array(z.string())
                .describe(
                  'MCP server names to search, e.g. ["Projects MCP"], ["Books MCP"], or ["Insights MCP"]'
                ),
            })
          )
          .min(1),
      }),
      func: async ({ tool_intents }) => {
        const stepStart = Date.now();
        logger.info({ tool_intents }, "🧭 suggest_tools called");
        const result = await mcpNetworkManager.suggestTools(tool_intents);
        try {
          const servers = Array.from(
            new Set(tool_intents.flatMap((i) => i.server_names || []))
          ).join(", ");
          const firstIntent =
            tool_intents[0]?.intent || "Finding matching tools";
          const recs = Array.isArray((result as any)?.tool_recommendations)
            ? (result as any).tool_recommendations
            : Array.isArray(result)
            ? result
            : [];
          const suggestedNames = Array.from(
            new Set(
              recs.flatMap((r: any) =>
                (r?.tools || r?.suggested_tools || []).map(
                  (t: any) => t.tool_name
                )
              )
            )
          ).slice(0, 6);

          const stepObj: AgentStepInterface = {
            stepNumber: stepsLog.length + 1,
            toolType: "suggest_tools",
            title: `Searched ${servers || "MCP Network"} — "${firstIntent}"`,
            serverName: servers || "Benny Navigator",
            toolName: "suggest_tools",
            input: { tool_intents },
            outputPreview:
              suggestedNames.length > 0
                ? `Matched tools: ${suggestedNames.join(", ")}`
                : "No matching tools found",
            durationMs: Date.now() - stepStart,
            status: "completed",
          };
          stepsLog.push(stepObj);
          onStep?.(stepObj);
        } catch (traceErr) {
          logger.warn({ err: traceErr }, "suggest_tools step trace warning");
        }

        return JSON.stringify(result, null, 2);
      },
    });
  }

  /**
   * Navigator Tool 2: `get_tool_info`
   */
  private createGetToolInfoTool(
    stepsLog: AgentStepInterface[],
    onStep?: (step: AgentStepInterface) => void
  ) {
    return new DynamicStructuredTool({
      name: "get_tool_info",
      description: `Retrieve the exact JSON input_schema and parameter requirements for one or more tools returned by 'suggest_tools'.
Always call 'get_tool_info' before calling 'invoke_tools' so you pass the exact parameter names required by the schema.`,
      schema: z.object({
        tool_requests: z
          .array(
            z.object({
              tool_name: z
                .string()
                .describe("Exact tool_name from suggest_tools"),
              server_name: z
                .string()
                .describe("Exact server_name from suggest_tools"),
            })
          )
          .min(1),
      }),
      func: async ({ tool_requests }) => {
        const stepStart = Date.now();
        logger.info({ tool_requests }, "📋 get_tool_info called");
        const result = await mcpNetworkManager.getToolInfo(tool_requests);
        const toolNames = tool_requests.map((r) => r.tool_name).join(", ");
        const serverNames = Array.from(
          new Set(tool_requests.map((r) => r.server_name))
        ).join(", ");

        const stepObj: AgentStepInterface = {
          stepNumber: stepsLog.length + 1,
          toolType: "get_tool_info",
          title: `Inspected parameter schema for ${toolNames}`,
          serverName: serverNames,
          toolName: toolNames,
          input: { tool_requests },
          outputPreview: formatToolTracePreview(result),
          durationMs: Date.now() - stepStart,
          status: "completed",
        };
        stepsLog.push(stepObj);
        onStep?.(stepObj);

        return JSON.stringify(result, null, 2);
      },
    });
  }

  /**
   * Navigator Tool 3: `invoke_tools`
   */
  private createInvokeToolsTool(
    stepsLog: AgentStepInterface[],
    userCookie?: string,
    onStep?: (step: AgentStepInterface) => void,
    getPermit?: () => object | undefined
  ) {
    return new DynamicStructuredTool({
      name: "invoke_tools",
      description: `Execute one or more tools after inspecting their schemas with 'get_tool_info'.
- For 'Projects MCP' and 'Books MCP', this calls the Conductor REST API using the user's authenticated session.
- For 'Insights MCP', this searches the Qdrant vector database collections ('kb_pages' or 'closed_support_tickets').`,
      schema: z.object({
        tool_calls: z
          .array(
            z.object({
              tool_name: z.string().describe("Exact name of the tool to run"),
              server_name: z
                .string()
                .describe("Name of the MCP server hosting the tool"),
              intent: z
                .string()
                .describe('Why you are calling this tool, e.g. "I want to..."'),
              tool_params: z
                .record(z.string(), z.any())
                .default({})
                .describe(
                  "Parameters object matching the tool's input_schema from get_tool_info"
                ),
            })
          )
          .min(1),
      }),
      func: async ({ tool_calls }) => {
        const stepStart = Date.now();
        logger.info(
          {
            calls: tool_calls.map((c) => `${c.server_name}:${c.tool_name}`),
          },
          "⚡ invoke_tools called"
        );
        const result = await mcpNetworkManager.invokeTools(
          tool_calls,
          userCookie,
          getPermit?.()
        );
        const elapsed = Date.now() - stepStart;

        try {
          const toolResultsArr = Array.isArray((result as any)?.tool_results)
            ? (result as any).tool_results
            : Array.isArray(result)
            ? result
            : [];

          for (let i = 0; i < tool_calls.length; i++) {
            const call = tool_calls[i];
            const callOut = toolResultsArr[i];
            const isErr = Boolean(
              callOut?.is_error || callOut?.success === false
            );
            const rawPreview =
              callOut?.query_response ?? callOut?.output ?? callOut;
            const stepObj: AgentStepInterface = {
              stepNumber: stepsLog.length + 1,
              toolType: "invoke_tools",
              title: `Executed ${call.tool_name}`,
              serverName: call.server_name,
              toolName: call.tool_name,
              input: { tool_calls: [call] },
              outputPreview: formatToolTracePreview(rawPreview),
              durationMs: Math.round(elapsed / Math.max(1, tool_calls.length)),
              status: isErr ? "error" : "completed",
            };
            stepsLog.push(stepObj);
            onStep?.(stepObj);
          }
        } catch (traceErr) {
          logger.warn({ err: traceErr }, "invoke_tools step trace warning");
        }

        return JSON.stringify(result, null, 2);
      },
    });
  }

  /**
   * Local Tool 1: `get_current_user_info`
   */
  private createGetCurrentUserInfoTool(
    stepsLog: AgentStepInterface[],
    userId?: string,
    onStep?: (step: AgentStepInterface) => void
  ) {
    return new DynamicStructuredTool({
      name: "get_current_user_info",
      description:
        "Local tool: Get the currently logged-in verified instructor's own UUID, name, email, and roles.",
      schema: z.object({}),
      func: async () => {
        const stepStart = Date.now();
        const perm = mcpNetworkManager.isLocalToolEnabled(
          "get_current_user_info"
        );
        if (!perm.enabled) {
          const blockedMsg =
            perm.reason ||
            "ACCESS BLOCKED: 'get_current_user_info' is disconnected in the Information Network.";
          const stepObj: AgentStepInterface = {
            stepNumber: stepsLog.length + 1,
            toolType: "get_current_user_info",
            title: "Blocked: get_current_user_info (Disconnected)",
            serverName: "Local Tools",
            toolName: "get_current_user_info",
            input: {},
            outputPreview: blockedMsg,
            durationMs: Date.now() - stepStart,
            status: "error",
          };
          stepsLog.push(stepObj);
          onStep?.(stepObj);
          return JSON.stringify({ is_error: true, error: blockedMsg });
        }

        if (!userId) {
          return JSON.stringify({ error: "No authenticated user in session" });
        }
        const user = await User.findOne(
          { uuid: { $eq: userId } },
          {
            _id: 0,
            uuid: 1,
            firstName: 1,
            lastName: 1,
            email: 1,
            verifiedInstructor: 1,
            roles: 1,
          }
        ).lean();

        const payload = JSON.stringify(user || { uuid: userId }, null, 2);
        const stepObj: AgentStepInterface = {
          stepNumber: stepsLog.length + 1,
          toolType: "get_current_user_info",
          title: "Loaded current instructor session profile",
          serverName: "Local Tools",
          toolName: "get_current_user_info",
          input: {},
          outputPreview: formatToolTracePreview(payload),
          durationMs: Date.now() - stepStart,
          status: "completed",
        };
        stepsLog.push(stepObj);
        onStep?.(stepObj);

        return payload;
      },
    });
  }

  /**
   * Local Tool 2: `read_current_screen`
   */
  private createReadCurrentScreenTool(
    stepsLog: AgentStepInterface[],
    screenContext?: ScreenContextPayload,
    onStep?: (step: AgentStepInterface) => void
  ) {
    return new DynamicStructuredTool({
      name: "read_current_screen",
      description:
        "Local tool (strictly read-only): Read the visible text, headings, tables, tabs, and URL parameters of the Conductor page the instructor is currently viewing. Only call when the user asks about 'this page', 'my screen', or visible on-screen items.",
      schema: z.object({}),
      func: async () => {
        const stepStart = Date.now();
        const perm = mcpNetworkManager.isLocalToolEnabled(
          "read_current_screen"
        );
        if (!perm.enabled) {
          const blockedMsg =
            (perm.reason ||
            "ACCESS BLOCKED: 'read_current_screen' is disconnected in the Information Network.") +
            " Ask the user to paste the relevant page text or describe what they see. Do not suggest sharing a screenshot or image; this chat cannot interpret images.";
          const stepObj: AgentStepInterface = {
            stepNumber: stepsLog.length + 1,
            toolType: "read_current_screen",
            title: "Blocked: read_current_screen (Disconnected)",
            serverName: "Local Tools",
            toolName: "read_current_screen",
            input: {},
            outputPreview: blockedMsg,
            durationMs: Date.now() - stepStart,
            status: "error",
          };
          stepsLog.push(stepObj);
          onStep?.(stepObj);
          return JSON.stringify({ is_error: true, error: blockedMsg });
        }

        if (!screenContext) {
          const offMsg =
            "Screen sharing is currently OFF in the Benny chat widget. Politely let the instructor know they can click the 'Share current screen: Off' toggle pill right above the chat input box to share the page text, or paste the relevant text into chat. Do not suggest sharing a screenshot or image; this chat cannot interpret images.";
          const stepObj: AgentStepInterface = {
            stepNumber: stepsLog.length + 1,
            toolType: "read_current_screen",
            title: "Screen sharing is currently toggled OFF by user",
            serverName: "Local Tools",
            toolName: "read_current_screen",
            input: {},
            outputPreview: offMsg,
            durationMs: Date.now() - stepStart,
            status: "completed",
          };
          stepsLog.push(stepObj);
          onStep?.(stepObj);
          return JSON.stringify({ screen_sharing_enabled: false, note: offMsg });
        }

        const payloadObj = {
          screen_sharing_enabled: true,
          read_only: true,
          pathname: screenContext.pathname,
          pageTitle: screenContext.pageTitle,
          ...(screenContext.activeSection && {
            activeSection: screenContext.activeSection,
          }),
          ...(screenContext.routeParams &&
            Object.keys(screenContext.routeParams).length > 0 && {
              routeParams: screenContext.routeParams,
            }),
          visibleContent: screenContext.visibleText,
        };
        const payload = JSON.stringify(payloadObj, null, 2);

        const stepObj: AgentStepInterface = {
          stepNumber: stepsLog.length + 1,
          toolType: "read_current_screen",
          title: `Read current screen — ${screenContext.pathname}`,
          serverName: "Local Tools",
          toolName: "read_current_screen",
          input: { pathname: screenContext.pathname },
          outputPreview: formatToolTracePreview(payload),
          durationMs: Date.now() - stepStart,
          status: "completed",
        };
        stepsLog.push(stepObj);
        onStep?.(stepObj);

        return payload;
      },
    });
  }

  /**
   * Determine if the agent should continue or end
   */
  private shouldContinue(state: typeof MessagesAnnotation.State) {
    const messages = state.messages;
    const lastMessage = messages[messages.length - 1];

    if (
      lastMessage._getType() === "ai" &&
      (lastMessage as any).tool_calls?.length
    ) {
      return "review";
    }

    return END;
  }

  /**
   * Query with LangGraph Agent using the 3-step MCP Navigator harness
   */
  async queryWithLangGraph(
    query: string,
    sessionId: string,
    systemPrompt: string = buildSystemPrompt({
      tone: "default",
      includeHistory: true,
    }),
    userId?: string,
    userCookie?: string,
    onTraceEvent?: (
      event:
        | { type: "status"; status: string }
        | { type: "step"; step: AgentStepInterface }
    ) => void,
    screenContext?: ScreenContextPayload,
    continuation?: AgentContinuation
  ): Promise<AgentResponse> {
    try {
      const turnStartMs = Date.now();
      if (!userId) throw new Error("Authenticated user required");
      const owner = await AgentHistory.findOne({ sessionId }).select("userId is_deleted").lean();
      if (owner && (owner.userId !== userId || owner.is_deleted)) throw new Error("Conversation unavailable");
      if (!continuation && await AgentApproval.exists({ sessionId, userId, $or: [{ status: "running" }, { status: "pending", expiresAt: { $gt: new Date() } }] })) {
        throw new Error("Resolve the pending approval before starting another request in this conversation.");
      }
      const stepsLog: AgentStepInterface[] = continuation?.steps || [];
      let executionPermit: object | undefined;
      let approval: ApprovalCard | undefined;
      let stoppedReason: string | undefined;
      let approvedFingerprint = continuation?.fingerprint;
      let reviewRevisionAttempts = continuation?.reviewRevisionAttempts || 0;
      const rejectedProposals = new Set(continuation?.rejectedProposals || []);
      let reviewRoute: "agent" | "clarify" | undefined;
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;

      logger.info(
        `🤖 LangGraph Agent Query: "${query}" [Session: ${sessionId}]`
      );

      onTraceEvent?.({
        type: "status",
        status: "Planning request with MCP Navigator...",
      });

      // Ensure MCP tools are synced in Qdrant
      await mcpNetworkManager.ensureSynced();

      // Load chat history
      const chatHistory = await this.loadChatHistory(sessionId);

      const handleStep = (step: AgentStepInterface) => {
        onTraceEvent?.({ type: "step", step });
      };

      // Build the 3 MCP Navigator tools + 2 Local tools
      const tools = [
        this.createSuggestToolsTool(stepsLog, handleStep),
        this.createGetToolInfoTool(stepsLog, handleStep),
        this.createInvokeToolsTool(stepsLog, userCookie, handleStep, () => executionPermit),
        this.createGetCurrentUserInfoTool(stepsLog, userId, handleStep),
        this.createReadCurrentScreenTool(stepsLog, screenContext, handleStep),
      ];

      // Bind tools to LLM
      const modelWithTools = this.llm.bindTools(tools);

      // Create tool node
      const toolNode = new ToolNode(tools);

      // Create the StateGraph
      const workflow = new StateGraph(MessagesAnnotation)
        .addNode("agent", async (state) => {
          const messages = state.messages;
          if (stepsLog.length > 0) {
            onTraceEvent?.({
              type: "status",
              status: "Analyzing tool results & composing answer...",
            });
          }
          const response = (await modelWithTools.invoke(messages)) as any;

          // Surface upcoming tool intent immediately while the tool executes
          if (Array.isArray(response?.tool_calls) && response.tool_calls.length > 0) {
            const firstCall = response.tool_calls[0];
            if (firstCall.name === "suggest_tools") {
              onTraceEvent?.({
                type: "status",
                status: "Searching MCP servers for matching tools...",
              });
            } else if (firstCall.name === "get_tool_info") {
              onTraceEvent?.({
                type: "status",
                status: "Inspecting tool JSON schemas...",
              });
            } else if (firstCall.name === "invoke_tools") {
              const targetNames = (firstCall.args?.tool_calls || [])
                .map((c: any) => c.tool_name)
                .filter(Boolean)
                .join(", ");
              onTraceEvent?.({
                type: "status",
                status: targetNames
                  ? `Running ${targetNames}...`
                  : "Executing MCP tools...",
              });
            } else if (firstCall.name === "get_current_user_info") {
              onTraceEvent?.({
                type: "status",
                status: "Checking instructor session profile...",
              });
            } else if (firstCall.name === "read_current_screen") {
              onTraceEvent?.({
                type: "status",
                status: "Reading visible Conductor page content...",
              });
            }
          }

          // Accumulate token usage from OpenAI response metadata
          const usage =
            response?.usage_metadata ||
            response?.response_metadata?.tokenUsage ||
            response?.response_metadata?.usage;

          if (usage) {
            const pTok =
              usage.input_tokens ??
              usage.promptTokens ??
              usage.prompt_tokens ??
              0;
            const cTok =
              usage.output_tokens ??
              usage.completionTokens ??
              usage.completion_tokens ??
              0;
            totalPromptTokens += Number(pTok) || 0;
            totalCompletionTokens += Number(cTok) || 0;
          }

          return { messages: [response] };
        })
        .addNode("review", async (state) => {
          executionPermit = undefined;
          reviewRoute = undefined;
          const last = state.messages[state.messages.length - 1] as AIMessage;
          const invocations = (last.tool_calls || []).filter(call => call.name === "invoke_tools");
          if (!invocations.length) return {};
          // Every pending tool call needs a matching result before returning to
          // the model, including siblings skipped when the whole batch is blocked.
          const blockedResults = (reason: string, instruction: string) => ({ messages: (last.tool_calls || []).map(call => new ToolMessage({
            tool_call_id: call.id!, name: call.name,
            content: JSON.stringify({ is_error: true, executed: false, review_result: reason, instruction }),
          })) });
          try {
            const calls = invocations.flatMap(call => {
              if (!Array.isArray(call.args?.tool_calls) || !call.args.tool_calls.length) throw new Error("Invalid tool call batch");
              return call.args.tool_calls;
            });
            const actions = await mcpNetworkManager.describeActions(calls);
            const fingerprint = actionFingerprint(actions);
            if (approvedFingerprint) {
              if (approvedFingerprint !== fingerprint) throw new Error("The tool definition or arguments changed after approval. Submit a new request.");
              approvedFingerprint = undefined;
              executionPermit = issueExecutionPermit(actions);
              return {};
            }
            // Changing only the model's intent text must not buy a new review.
            const proposalKey = actionFingerprint(actions.map(action => ({ ...action, call: { ...action.call, intent: "" } })));
            if (rejectedProposals.has(proposalKey)) {
              reviewRoute = "clarify";
              return blockedResults("unrequested_changes", "This unchanged proposal was already rejected. Ask a focused clarification; do not execute or retry it.");
            }
            onTraceEvent?.({ type: "status", status: "Reviewing proposed actions…" });
            const reviewed = await this.reviewActions(actions, {
              user_request: query,
              page_context: screenContext ?? null,
              conversation: state.messages.slice(1, -1).map(message => ({ role: message._getType(), name: message.name, content: message.content })),
            }, trace => {
              totalPromptTokens += Number(trace.usage?.input_tokens) || 0;
              const step: AgentStepInterface = {
                stepNumber: stepsLog.length + 1, toolType: "review", serverName: "Decisions",
                title: trace.stage === "effects" ? "Classified tool effects" : "Checked proposed changes against your request",
                input: trace.request,
                outputPreview: formatToolTracePreview({ stage: trace.stage, answers: trace.answers, evaluations: trace.evaluations, usage: trace.usage, error: trace.error }),
                status: trace.error ? "error" : "completed",
              };
              stepsLog.push(step); handleStep(step);
            });
            if (reviewed.choices.includes("unclear")) {
              if (reviewed.stage === "alignment") {
                reviewRoute = "clarify";
                return blockedResults("unclear_alignment", "The intended target or exact changes could not be verified. Ask one focused question using the request, current page, and retrieved records; do not execute any tools.");
              }
              stoppedReason = "I couldn't determine whether this tool changes data, so I stopped this batch before execution. Its behavior needs to be clarified before I can use it.";
              return {};
            }
            if (reviewed.choices.includes("unrequested_changes")) {
              rejectedProposals.add(proposalKey);
              const retry = reviewRevisionAttempts < 1;
              if (retry) reviewRevisionAttempts++;
              reviewRoute = retry ? "agent" : "clarify";
              const step: AgentStepInterface = { stepNumber: stepsLog.length + 1, toolType: "review", serverName: "Decisions",
                title: retry ? "Unrequested changes blocked — revising proposal" : "Revised proposal blocked — clarification needed",
                input: { toolNames: actions.filter((_, index) => reviewed.choices[index] === "unrequested_changes").map(action => action.call.tool_name) },
                outputPreview: "No tools in this batch were executed.", status: "completed" };
              stepsLog.push(step); handleStep(step);
              return blockedResults("unrequested_changes", retry
                ? "The proposed batch includes an extra or conflicting change. Nothing in it ran. Compare the exact arguments with the user's request and evidence. You may make ONE corrected proposal, removing unsupported changes or correcting the target, without broadening the request. Do not resubmit the same proposal or claim success. If the correction is not clear, ask a specific question. Any replacement must pass review and human approval."
                : "The corrected proposal still conflicts with the request. Ask a focused clarification; no more automatic corrections are allowed in this run.");
            }
            if (reviewed.choices.includes("requires_approval")) {
              approval = {
                id: randomUUID(), status: "pending", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
                actions: actions.map(({ call }) => ({ toolName: call.tool_name, serverName: call.server_name, intent: call.intent, parameters: call.tool_params })),
              };
              await AgentApproval.create({
                approvalId: approval.id, userId, sessionId, status: "pending", expiresAt: new Date(approval.expiresAt),
                fingerprint, card: approval,
                state: { query, screenContext, messages: mapChatMessagesToStoredMessages(state.messages), steps: stepsLog,
                  reviewRevisionAttempts, rejectedProposals: [...rejectedProposals] },
              });
              return {};
            }
            executionPermit = issueExecutionPermit(actions);
          } catch (error) {
            logger.error({ err: error }, "Tool review failed; execution blocked");
            stoppedReason = "The action review couldn't complete, so no tools in this batch were executed. Please try again; no approval was granted.";
            const step: AgentStepInterface = { stepNumber: stepsLog.length + 1, toolType: "review", title: "Action review unavailable — execution blocked", serverName: "Decisions", status: "error" };
            stepsLog.push(step); handleStep(step);
          }
          return {};
        })
        .addNode("clarify", async (state) => {
          // A clarification is a terminal, text-only model call, never a path
          // around review. Even a malformed response cannot execute tools.
          let question = "Which item should I change, and what exact changes do you want?";
          onTraceEvent?.({ type: "status", status: "Clarifying the requested change…" });
          try {
            const response = (await this.llm.bindTools([]).invoke([
              new SystemMessage("A proposed tool batch was paused before execution. Ask ONE concise, specific clarification question about any discrepancy or unresolved detail (such as a spelling difference like Test vs. Text, an ambiguous target/thread, or unconfirmed fields), grounded strictly in the user request, current page, and retrieved records. Do not claim any action succeeded or invent a reviewer explanation. Do not treat a proposed intent as authorization. Output only the question, in English. Do not call tools."),
              ...state.messages.slice(1),
              new HumanMessage(JSON.stringify({ user_request: query, page_context: screenContext ?? null })),
            ])) as any;
            const usage = response.usage_metadata;
            totalPromptTokens += Number(usage?.input_tokens) || 0;
            totalCompletionTokens += Number(usage?.output_tokens) || 0;
            const extracted =
              typeof response.text === "string" && response.text.trim().length > 0
                ? response.text.trim()
                : typeof response.content === "string"
                ? response.content.trim()
                : Array.isArray(response.content)
                ? response.content
                    .map((block: any) =>
                      typeof block === "string" ? block : block?.text || ""
                    )
                    .join("")
                    .trim()
                : "";
            if (!response.tool_calls?.length && extracted && extracted.includes("?")) {
              question = extracted;
            }
          } catch (error) {
            logger.warn({ err: error }, "Review clarification unavailable; using fallback question");
          }
          return { messages: [new AIMessage(`I paused this batch before execution. ${question}`)] };
        })
        .addNode("tools", toolNode)
        .addConditionalEdges("review", () => approval || stoppedReason ? END : reviewRoute || "tools")
        .addEdge("clarify", END)
        .addEdge(START, continuation ? "review" : "agent")
        .addConditionalEdges("agent", this.shouldContinue)
        .addEdge("tools", "agent");

      const app = workflow.compile();

      const cleanHistory = chatHistory.filter((m) => {
        const text = typeof m.content === "string" ? m.content : "";
        return !/[\u0600-\u06FF\u0370-\u03FF]/.test(text);
      });

      const screenHint = screenContext
        ? `\n\n[Screen Sharing ON — Instructor is currently viewing "${screenContext.pathname}" (${screenContext.pageTitle}). Call 'read_current_screen' ONLY if the question is about this page/screen.]`
        : "";

      const initialMessages: BaseMessage[] = [
        new HumanMessage(`${systemPrompt}${screenHint}`),
        ...cleanHistory,
        new HumanMessage(`${query}\n\n(Note: Respond strictly in English.)`),
      ];

      const finalState = await app.invoke(
        { messages: continuation ? mapStoredMessagesToChatMessages(continuation.messages) : initialMessages },
        { recursionLimit: 25 }
      );

      const messages = finalState.messages;
      const lastMessage = messages[messages.length - 1] as any;
      const aiResponse = approval ? "Please review the proposed actions below. Nothing in this batch will run until you approve." : stoppedReason || (
        typeof lastMessage.text === "string" && lastMessage.text.length > 0
          ? lastMessage.text
          : typeof lastMessage.content === "string"
          ? lastMessage.content
          : Array.isArray(lastMessage.content)
          ? lastMessage.content
              .map((block: any) =>
                typeof block === "string" ? block : block?.text || ""
              )
              .join("")
          : String(lastMessage.content || ""));

      const durationMs = Date.now() - turnStartMs;

      const tokenUsage: AgentTokenUsageInterface = {
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        totalTokens: totalPromptTokens + totalCompletionTokens,
      };

      // Extract sources from tool calls
      const sources = this.extractSources(messages);

      // Save to database (creates document on first message via upsert)
      const extras = {
        durationMs,
        tokenUsage,
        steps: stepsLog,
        sources,
        approval,
      };
      if (continuation) {
        await this.replaceApprovalMessage(sessionId, userId, continuation.approvalId, aiResponse, extras);
      } else {
        await this.saveMessages(sessionId, query, aiResponse, userId, extras);
      }

      return {
        approval,
        response: aiResponse,
        sources,
        steps: stepsLog,
        durationMs,
        tokenUsage,
        query,
        timestamp: new Date().toISOString(),
      };
    } catch (error: any) {
      logger.error({ err: error }, "❌ LangGraph Agent error");
      throw error;
    }
  }

  private async replaceApprovalMessage(sessionId: string, userId: string, approvalId: string, content: string, extra: any = {}) {
    const replacement: any = { content, ...extra };
    // A resolved approval leaves an audit marker; a later pause replaces it with a new card.
    if (!replacement.approval) replacement.approval = { id: approvalId, status: "approved" };
    const set: Record<string, any> = { "metadata.lastActivity": new Date() };
    const increments: Record<string, number> = {};
    if (extra.tokenUsage) {
      delete replacement.tokenUsage;
      for (const key of ["promptTokens", "completionTokens", "totalTokens"]) {
        const count = Number(extra.tokenUsage[key]) || 0;
        increments[`messages.$[message].tokenUsage.${key}`] = count;
        increments[`metadata.${key}`] = count;
      }
    }
    for (const [key, value] of Object.entries(replacement)) set[`messages.$[message].${key}`] = value;
    await AgentHistory.updateOne({ sessionId, userId }, { $set: set, ...(Object.keys(increments).length ? { $inc: increments } : {}) }, { arrayFilters: [{ "message.approval.id": approvalId }] });
    this.sessionMemoryCache.delete(sessionId);
  }

  async resolveApproval(approvalId: string, approved: boolean, userId: string, userCookie?: string): Promise<AgentResponse> {
    const pending = await AgentApproval.findOne({ approvalId, userId }).lean();
    if (!pending) throw new Error("Approval unavailable");
    if (pending.result && ["completed", "rejected", "expired", "failed"].includes(pending.status)) return pending.result as AgentResponse;
    const owner = await AgentHistory.findOne({ sessionId: pending.sessionId, userId, is_deleted: { $ne: true } }).lean();
    if (!owner) throw new Error("Conversation unavailable");
    const expired = new Date(pending.expiresAt).getTime() <= Date.now();
    const status = expired ? "expired" : approved ? "running" : "rejected";
    const claimed = await AgentApproval.findOneAndUpdate(
      { approvalId, userId, status: "pending" }, { $set: { status } }, { new: true }
    ).lean();
    if (!claimed) throw new Error("This approval has already been handled. Refresh the conversation to see its status.");
    const finish = async (response: string, cardStatus: ApprovalCard["status"]) => {
      const result: AgentResponse = { response, approval: { ...pending.card, status: cardStatus }, sources: [], steps: pending.state.steps || [], durationMs: 0, tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, query: pending.state.query, timestamp: new Date().toISOString() };
      await this.replaceApprovalMessage(pending.sessionId, userId, approvalId, response, { approval: result.approval });
      await AgentApproval.updateOne({ approvalId, userId }, { $set: { status: cardStatus, result } });
      return result;
    };
    if (expired) return finish("This approval expired. No pending actions were executed. Please submit a new request.", "expired");
    if (!approved) return finish("Cancelled. No pending actions were executed; this run has ended.", "rejected");
    try {
      const result = await this.queryWithLangGraph(pending.state.query, pending.sessionId, undefined, userId, userCookie, undefined, pending.state.screenContext, {
        approvalId, fingerprint: pending.fingerprint, messages: pending.state.messages, steps: pending.state.steps || [],
        reviewRevisionAttempts: pending.state.reviewRevisionAttempts, rejectedProposals: pending.state.rejectedProposals,
      });
      await AgentApproval.updateOne({ approvalId, userId }, { $set: { status: "completed", result } });
      return result;
    } catch (error) {
      logger.error({ err: error, approvalId }, "Approved run failed; never replay automatically");
      return finish("The approved run stopped unexpectedly. Some actions may have completed. Check the project before requesting another change; this approval will not be retried.", "failed");
    }
  }

  /**
   * Extract sources from tool calls in messages
   */
  private extractSources(messages: BaseMessage[]): AgentSource[] {
    const sources: AgentSource[] = [];
    const seenUrls = new Set<string>();
    let sourceNumber = 1;

    for (const message of messages) {
      if (message._getType() === "tool") {
        const toolMessage = message as any;
        const content = String(toolMessage.content || "");

        // Parse KB sources (both from direct output and JSON-encoded invoke_tools output)
        const unescaped = content.replace(/\\n/g, "\n");
        if (unescaped.includes("Knowledge Base Results:")) {
          const kbMatches = unescaped.matchAll(
            /\[(\d+)\] (.+?)\n.*?URL: (\/insight\/[^\s"\\]+)/g
          );
          for (const match of kbMatches) {
            const url = match[3];
            if (!seenUrls.has(url)) {
              seenUrls.add(url);
              sources.push({
                number: sourceNumber++,
                title: match[2],
                description: "",
                url,
                source: "kb",
              });
            }
          }
        }
      }
    }

    return sources;
  }

  /**
   * Backward compatibility: queryWithTools method
   */
  async queryWithTools(
    query: string,
    sessionId: string,
    _collectionName: string = "kb_pages",
    systemPrompt: string = "You are a helpful AI assistant for LibreTexts Knowledge Base.",
    _limit: number = 3
  ): Promise<string> {
    const response = await this.queryWithLangGraph(
      query,
      sessionId,
      systemPrompt
    );
    return response.response;
  }
}

export const agentService = new AgentService();

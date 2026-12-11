import { createChecklistSchema, CHECKLIST_DESCRIPTION } from "../util/agentChecklist.js";
import { currentTimeSchema, waitSchema, CURRENT_TIME_DESCRIPTION, WAIT_DESCRIPTION } from "../util/agentTime.js";
import { attachmentBetaEnabled, isAttachmentTool, ATTACHMENT_BETA_DISABLED_MESSAGE, prepareAttachmentActionSchema } from "../util/agentAttachments.js";
import { InsightsAgentProposal } from "../models/insightsagent.js";
import McpToolRegistration from "../models/mcptoolregistration.js";
import { scrollAll } from "./endpoint-search.js";
import { isConnectionFailure, ToolNetworkUnavailableError } from "./network-unavailable.js";
import { findEndpoint } from "./endpoint-inventory.js";
import { materializeTool, validateDraft } from "./registry-definition.js";
import { parseHttpToolInput } from "./http-input.js";
import { consumeExecutionPermit, type ProposedToolCall, type ReviewedAction } from "../util/agentReview.js";
import axios from "axios";
import { QdrantClient } from "@qdrant/js-client-rest";
import logger from "../logger.js";
import { formatToolOutput } from "../util/agentToolOutput.js";
import { qdrantService } from "../api/services/qdrant.js";
import { z } from "zod";
import {
  computeContentHash,
  deterministicUuid,
  defineMcpTool,
  toolInputSchema,
  MCP_TOOLS_COLLECTION,
  McpServerDefinition,
  McpServerName,
  McpToolDefinition,
} from "./types.js";
import { BOOTSTRAP_SERVERS, BOOTSTRAP_TOOLS } from "./bootstrap.js";

export * from "./types.js";

const qdrantUrl =
  process.env.QDRANT_URL || process.env.QDRANT_HOST || "http://localhost:6333";

const qdrantClient = new QdrantClient({
  url: qdrantUrl,
  apiKey: process.env.QDRANT_API_KEY,
  port: Number(process.env.QDRANT_PORT) || 443,
});

export const MCP_SERVERS = BOOTSTRAP_SERVERS.map(server => ({ ...server }));

export const LOCAL_TOOLS_SERVER: McpServerDefinition = {
  id: "local_tools",
  name: "Local Tools",
  description:
    "Built-in session & current-screen context tools bound directly to Benny without an external HTTP or vector round-trip.",
  icon: "local",
  enabled: true,
};

export const LOCAL_TOOLS_CATALOG: McpToolDefinition[] = [
  defineMcpTool({ name: "create_checklist", server_name: "Local Tools", description: CHECKLIST_DESCRIPTION, execution_type: "local_session", method: "LOCAL", route: "session://checklist", zodSchema: createChecklistSchema, is_local_tool: true }),
  defineMcpTool({ name: "get_current_time", server_name: "Local Tools", description: CURRENT_TIME_DESCRIPTION, execution_type: "local_session", method: "LOCAL", route: "session://current_time", zodSchema: currentTimeSchema, is_local_tool: true }),
  defineMcpTool({ name: "wait", server_name: "Local Tools", description: WAIT_DESCRIPTION, execution_type: "local_session", method: "LOCAL", route: "session://wait", zodSchema: waitSchema, is_local_tool: true }),
  defineMcpTool({ name: "search_conversation_memory", server_name: "Local Tools", description: "Search historical messages in the current user's conversation. No cross-user access or embeddings.", execution_type: "local_session", method: "LOCAL", route: "session://memory", zodSchema: z.object({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(4).default(4), startIndex: z.number().int().min(0).optional() }), is_local_tool: true }),
  defineMcpTool({ name: "list_attachment_actions", server_name: "Local Tools", description: "Discover available file actions and their required destination parameters. File contents stay outside the model.", execution_type: "local_session", method: "LOCAL", route: "session://attachment_actions", zodSchema: z.object({}), is_local_tool: true }),
  defineMcpTool({ name: "prepare_attachment_action", server_name: "Local Tools", description: "Prepare a connected file action using attachment references and validated destination parameters. Files are uploaded by the browser after user confirmation, never read by the model.", execution_type: "local_session", method: "LOCAL", route: "session://prepare_attachment_action", zodSchema: prepareAttachmentActionSchema, is_local_tool: true }),
  defineMcpTool({
    name: "get_current_user_info",
    server_name: "Local Tools",
    description: `Read the currently logged-in verified instructor's own UUID, name, email, and Conductor roles from the active session.

**When to use:** Whenever the user asks about their own account/roles or when you need their UUID.`,
    execution_type: "local_session",
    method: "LOCAL",
    route: "session://current_user",
    zodSchema: z.object({}),
    is_local_tool: true,
  }),
  defineMcpTool({
    name: "read_current_screen",
    server_name: "Local Tools",
    description: `Read the visible text, headings, tables, tabs, and URL parameters of the Conductor page the instructor is currently viewing (strictly read-only; requires the instructor to toggle "Share Screen" ON in the chat widget).

**When to use:** When the instructor asks about "this page", "my screen", or content visible on screen (such as project discussions, tasks, peer reviews, or accessibility tables) that has no dedicated MCP tool.`,
    execution_type: "local_screen",
    method: "LOCAL",
    route: "dom://current_screen",
    zodSchema: z.object({}),
    is_local_tool: true,
  }),
];

export const MCP_TOOLS_CATALOG = BOOTSTRAP_TOOLS.map(tool => ({ ...tool }));

const ALL_NETWORK_SERVERS: McpServerDefinition[] = [
  ...MCP_SERVERS,
  LOCAL_TOOLS_SERVER,
];

const ALL_MANAGED_TOOLS: McpToolDefinition[] = [
  ...MCP_TOOLS_CATALOG,
  ...LOCAL_TOOLS_CATALOG,
];

export class McpNetworkManager {
  constructor(private readonly client: QdrantClient = qdrantClient) {}
  private syncPromise: Promise<void> | null = null;
  private synced = false;
  private lastStateSyncAt = 0;
  private unavailableUntil = 0;
  private unavailableError: ToolNetworkUnavailableError | null = null;

  private connectionError(error: unknown): unknown {
    if (!isConnectionFailure(error)) return error;
    this.unavailableError = new ToolNetworkUnavailableError(error);
    this.unavailableUntil = Date.now() + this.unavailableError.retryAfterSeconds * 1000;
    // Re-read persisted switches after recovery, especially if a write's outcome is unknown.
    this.lastStateSyncAt = 0;
    return this.unavailableError;
  }

  async ensureSynced(): Promise<void> {
    if (this.syncPromise) return this.syncPromise;
    if (this.unavailableError && Date.now() < this.unavailableUntil) throw this.unavailableError;
    if (this.synced && Date.now() - this.lastStateSyncAt < 3000) return;
    this.syncPromise = (this.synced ? this.refreshEnabledStateFromQdrant() : this._doSync())
      .then(() => { this.synced = true; this.lastStateSyncAt = Date.now(); this.unavailableError = null; })
      .catch(error => { throw this.connectionError(error); })
      .finally(() => { this.syncPromise = null; });
    return this.syncPromise;
  }

  private async refreshEnabledStateFromQdrant(): Promise<void> {
    const points = await scrollAll(this.client, MCP_TOOLS_COLLECTION);
    const registrations = await McpToolRegistration.find({ indexed: true }).lean();
    const approvedDefinitions = new Map(registrations.map(record => [record.approvalId, record]));
    const tools: McpToolDefinition[] = [];
    const servers: McpServerDefinition[] = BOOTSTRAP_SERVERS.map(s => ({ ...s }));
    for (const point of points) {
      const p = point.payload || {};
      const seed = BOOTSTRAP_TOOLS.find(t => t.id === String(point.id));
      if (p.is_local_tool) {
        const local = LOCAL_TOOLS_CATALOG.find(t => t.id === String(point.id));
        if (local) { local.enabled = p.enabled !== false; local.server_enabled = p.server_enabled !== false; }
        continue;
      }
      try {
        let tool: McpToolDefinition;
        if (p.registryVersion === 1) {
          const registration = approvedDefinitions.get(p.approvalId);
          if (!registration) continue;
          const endpoint = findEndpoint(registration.draft?.endpointId);
          tool = materializeTool(registration.draft);
          tool.endpoint_fingerprint = registration.endpointFingerprint;
          if (tool.id !== String(point.id)) throw new Error("Registry ID mismatch");
          // Definition drift must go through a new review; never execute an old approval on a new endpoint.
          tool.enabled = p.enabled !== false && endpoint?.fingerprint === registration.endpointFingerprint;
        } else {
          if (!seed || p.name !== seed.name || p.route !== seed.route || p.method !== seed.method) continue;
          tool = { ...seed, description: typeof p.description === "string" ? p.description : seed.description,
            input_schema: toolInputSchema(seed), enabled: p.enabled !== false };
        }
        tool.server_enabled = p.server_enabled !== false;
        tools.push(tool);
        if (!servers.some(s => s.name === tool.server_name)) servers.push({ id: deterministicUuid(tool.server_name),
          name: tool.server_name, description: String(p.draft?.serverDescription || "Custom Conductor tools"), icon: "insights", enabled: true });
      } catch (err) { logger.warn({ toolId: point.id, err }, "Ignoring an unsupported MCP registry entry"); }
    }
    for (const server of servers) {
      const members = tools.filter(t => t.server_name === server.name);
      server.enabled = members.length ? members.every(t => t.server_enabled) : server.enabled;
    }
    LOCAL_TOOLS_SERVER.enabled = LOCAL_TOOLS_CATALOG.every(t => t.server_enabled);
    MCP_SERVERS.splice(0, MCP_SERVERS.length, ...servers);
    MCP_TOOLS_CATALOG.splice(0, MCP_TOOLS_CATALOG.length, ...tools);
    ALL_NETWORK_SERVERS.splice(0, ALL_NETWORK_SERVERS.length, ...servers, LOCAL_TOOLS_SERVER);
    ALL_MANAGED_TOOLS.splice(0, ALL_MANAGED_TOOLS.length, ...tools, ...LOCAL_TOOLS_CATALOG);
    this.lastStateSyncAt = Date.now();
  }

  private async _doSync(): Promise<void> {
    const collections = await this.client.getCollections();
    if (!collections.collections.some(c => c.name === MCP_TOOLS_COLLECTION)) {
      await this.client.createCollection(MCP_TOOLS_COLLECTION, { vectors: { size: 1536, distance: "Cosine" } });
    }
    const existing = new Set((await scrollAll(this.client, MCP_TOOLS_COLLECTION)).map(p => String(p.id)));
    // Bootstrap is migration/default data only. Never overwrite persisted descriptions,
    // reset connections, or prune tools just because they are absent from a source file.
    for (const tool of [...BOOTSTRAP_TOOLS, ...LOCAL_TOOLS_CATALOG]) {
      if (existing.has(tool.id)) continue;
      const vector = tool.is_local_tool ? [1, ...Array<number>(1535).fill(0)]
        : await qdrantService.generateEmbeddings(`${tool.server_name} - ${tool.name}: ${tool.description}`);
      await this.client.upsert(MCP_TOOLS_COLLECTION, { wait: true, points: [{ id: tool.id, vector, payload: {
        name: tool.name, server_name: tool.server_name, description: tool.description,
        execution_type: tool.execution_type, method: tool.method, route: tool.route,
        input_schema: toolInputSchema(tool), enabled: tool.enabled, server_enabled: tool.server_enabled,
        is_local_tool: Boolean(tool.is_local_tool), contentHash: computeContentHash(tool),
      } }] });
    }
    // Recover an interrupted registration without asking the agent to invent a new definition.
    const pending = await McpToolRegistration.find({ indexed: false }).lean();
    for (const record of pending) {
      const approval = await InsightsAgentProposal.findOne({ proposalId: record.approvalId, status: "applying", expiresAt: { $gt: new Date() } });
      if (!approval) continue;
      try {
        const tool = await this.indexRegistration(record);
        approval.status = "approved";
        approval.result = { name: tool.name, serverName: tool.server_name, route: tool.route, method: tool.method };
        await approval.save();
      } catch (err) { logger.error({ err, name: record.name }, "Could not recover MCP registration"); }
    }
    await this.refreshEnabledStateFromQdrant();
  }

  private async indexRegistration(record: any) {
    const { draft, endpoint } = validateDraft(record.draft);
    if (endpoint.fingerprint !== record.endpointFingerprint) throw new Error("Endpoint changed since approval. Create a new proposal.");
    const tool = materializeTool(draft);
    const vector = await qdrantService.generateEmbeddings(`${draft.serverName} - ${draft.name}: ${draft.description}`);
    const server = MCP_SERVERS.find(s => s.name === draft.serverName);
    await this.client.upsert(MCP_TOOLS_COLLECTION, { wait: true, points: [{ id: tool.id, vector, payload: {
      registryVersion: 1, draft, endpointFingerprint: endpoint.fingerprint, approvalId: record.approvalId,
      name: tool.name, server_name: tool.server_name, description: tool.description, execution_type: tool.execution_type,
      method: tool.method, route: tool.route, input_schema: tool.input_schema,
      enabled: true, server_enabled: server?.enabled !== false, is_local_tool: false,
    } }] });
    await McpToolRegistration.updateOne({ approvalId: record.approvalId }, { $set: { indexed: true } });
    return tool;
  }

  async registerApprovedTool(raw: unknown, fingerprint: string, approvalId: string, ownerId: string) {
    await this.ensureSynced();
    const { draft, endpoint } = validateDraft(raw);
    if (endpoint.fingerprint !== fingerprint) throw new Error("Endpoint changed since the proposal. Request a new proposal.");
    let record: any = await McpToolRegistration.findOne({ approvalId }).lean();
    if (!record) {
      if (ALL_MANAGED_TOOLS.some(t => t.name === draft.name)) throw new Error("A tool with this name already exists.");
      record = await McpToolRegistration.create({ name: draft.name, approvalId, ownerId, draft, endpointFingerprint: fingerprint });
    }
    const tool = await this.indexRegistration(record);
    await this.refreshEnabledStateFromQdrant();
    return { name: tool.name, serverName: tool.server_name, route: tool.route, method: tool.method };
  }

  /**
   * Return the full Information Network state for the SuperAdmin UI
   */
  async getNetworkState() {
    await this.ensureSynced();

    const servers = MCP_SERVERS.map((srv) => {
      const tools = MCP_TOOLS_CATALOG.filter((t) => t.server_name === srv.name);
      const activeToolCount = tools.filter(
        (t) => srv.enabled && t.enabled
      ).length;

      return {
        ...srv,
        toolCount: tools.length,
        activeToolCount,
        tools: tools.map((t) => ({
          id: t.id,
          name: t.name,
          server_name: t.server_name,
          description: t.description,
          execution_type: t.execution_type,
          method: t.method,
          route: t.route,
          input_schema: t.input_schema,
          enabled: t.enabled,
          effectiveEnabled: srv.enabled && t.enabled,
        })),
      };
    });

    const localActiveCount = LOCAL_TOOLS_CATALOG.filter(
      (t) => LOCAL_TOOLS_SERVER.enabled && t.enabled && (attachmentBetaEnabled() || !isAttachmentTool(t.name))
    ).length;

    const localServer = {
      ...LOCAL_TOOLS_SERVER,
      toolCount: LOCAL_TOOLS_CATALOG.length,
      activeToolCount: localActiveCount,
      tools: LOCAL_TOOLS_CATALOG.map((t) => ({
        id: t.id,
        name: t.name,
        server_name: t.server_name,
        description: t.description,
        execution_type: t.execution_type,
        method: t.method,
        route: t.route,
        input_schema: t.input_schema,
        enabled: t.enabled,
        effectiveEnabled: LOCAL_TOOLS_SERVER.enabled && t.enabled && (attachmentBetaEnabled() || !isAttachmentTool(t.name)),
        betaPaused: isAttachmentTool(t.name) && !attachmentBetaEnabled(),
        unavailableReason: isAttachmentTool(t.name) && !attachmentBetaEnabled() ? ATTACHMENT_BETA_DISABLED_MESSAGE : undefined,
      })),
    };

    return {
      agent: {
        name: "Benny AI Agent",
        model: "gpt-6.1-sol",
        role: "Verified Instructor Assistant",
      },
      navigator: {
        name: "Benny MCP Navigator",
        metaTools: ["suggest_tools", "get_tool_info", "invoke_tools"],
        localTools: LOCAL_TOOLS_CATALOG.filter(t => attachmentBetaEnabled() || !isAttachmentTool(t.name)).map((t) => t.name),
      },
      localServer,
      servers,
    };
  }

  /**
   * Connect or disconnect an entire MCP server (or "Local Tools") immediately in Qdrant + memory
   */
  async setServerEnabled(serverName: McpServerName | string, enabled: boolean) {
    await this.ensureSynced();

    const server = ALL_NETWORK_SERVERS.find((s) => s.name === serverName);
    if (!server) {
      throw new Error(`Unknown server: ${serverName}`);
    }

    const affectedPointIds: string[] = [];

    for (const tool of ALL_MANAGED_TOOLS) {
      if (tool.server_name === serverName) {
        affectedPointIds.push(tool.id);
      }
    }

    if (affectedPointIds.length > 0) {
      try {
        await this.client.setPayload(MCP_TOOLS_COLLECTION, {
          wait: true,
          points: affectedPointIds,
          payload: {
            server_enabled: enabled,
          },
        });
        this.lastStateSyncAt = Date.now();
      } catch (err) {
        logger.error(
          { err, serverName },
          "Failed to update server_enabled in Qdrant"
        );
        throw this.connectionError(err);
      }
    }
    server.enabled = enabled;
    for (const tool of ALL_MANAGED_TOOLS) if (tool.server_name === serverName) tool.server_enabled = enabled;

    return this.getNetworkState();
  }

  /**
   * Connect or disconnect a single MCP or Local tool immediately in Qdrant + memory
   */
  async setToolEnabled(toolName: string, enabled: boolean) {
    await this.ensureSynced();

    const tool = ALL_MANAGED_TOOLS.find((t) => t.name === toolName);
    if (!tool) {
      throw new Error(`Unknown tool: ${toolName}`);
    }

    if (enabled && tool.endpoint_id && findEndpoint(tool.endpoint_id)?.fingerprint !== tool.endpoint_fingerprint) {
      throw new Error("This endpoint changed since registration. A new tool definition review is required.");
    }
    try {
      await this.client.setPayload(MCP_TOOLS_COLLECTION, {
        wait: true,
        points: [tool.id],
        payload: {
          enabled,
        },
      });
      this.lastStateSyncAt = Date.now();
    } catch (err) {
      logger.error({ err, toolName }, "Failed to update tool enabled in Qdrant");
      throw this.connectionError(err);
    }
    tool.enabled = enabled;

    return this.getNetworkState();
  }

  /**
   * Check whether a built-in Local Tool is currently connected in the Information Network
   */
  isLocalToolEnabled(
    toolName: "create_checklist" | "get_current_time" | "wait" | "get_current_user_info" | "read_current_screen" | "search_conversation_memory" | "prepare_attachment_action" | "list_attachment_actions"
  ): { enabled: boolean; reason?: string } {
    if (isAttachmentTool(toolName) && !attachmentBetaEnabled()) return { enabled: false, reason: ATTACHMENT_BETA_DISABLED_MESSAGE };
    if (!LOCAL_TOOLS_SERVER.enabled) {
      return {
        enabled: false,
        reason:
          "ACCESS BLOCKED: 'Local Tools' is disconnected in the Information Network. Tell the user that Local Tools access is currently disabled by an administrator.",
      };
    }
    const tool = LOCAL_TOOLS_CATALOG.find((t) => t.name === toolName);
    if (!tool || !tool.server_enabled) {
      return {
        enabled: false,
        reason:
          "ACCESS BLOCKED: 'Local Tools' is disconnected in the Information Network. Tell the user that Local Tools access is currently disabled by an administrator.",
      };
    }
    if (!tool.enabled) {
      return {
        enabled: false,
        reason: `ACCESS BLOCKED: Local tool '${toolName}' is disconnected in the Information Network. Tell the user that '${toolName}' is currently disabled by an administrator.`,
      };
    }
    return { enabled: true };
  }

  /**
   * Get only currently connected MCP servers
   */
  getEnabledServers(): McpServerDefinition[] {
    return MCP_SERVERS.filter((s) => s.enabled);
  }

  /**
   * Step 1: `suggest_tools` — Semantic Vector Search over `mcp_tools` in Qdrant,
   * strictly isolated to connected MCP servers and connected tools.
   */
  async suggestTools(
    toolIntents: Array<{
      intent: string;
      tag: string;
      server_names: string[];
    }>
  ) {
    await this.ensureSynced();

    const enabledServerNames = new Set(
      MCP_SERVERS.filter((s) => s.enabled).map((s) => s.name as string)
    );

    const recommendations: Array<{
      tag: string;
      disconnected_servers?: string[];
      tools: Array<{
        tool_name: string;
        server_name: string;
        tool_description: string;
        score?: number;
      }>;
    }> = [];

    for (const item of toolIntents) {
      const requestedServers =
        item.server_names && item.server_names.length > 0
          ? item.server_names
          : Array.from(enabledServerNames);

      const activeRequestedServers = requestedServers.filter((s) =>
        enabledServerNames.has(s)
      );
      const disconnectedRequestedServers = requestedServers.filter(
        (s) => !enabledServerNames.has(s)
      );

      if (activeRequestedServers.length === 0) {
        recommendations.push({
          tag: item.tag,
          disconnected_servers: disconnectedRequestedServers,
          tools: [],
        });
        continue;
      }

      try {
        const queryVector = await qdrantService.generateEmbeddings(item.intent);

        const searchRes = await this.client.search(MCP_TOOLS_COLLECTION, {
          vector: queryVector,
          limit: 20,
          with_payload: true,
        });

        const matchedTools = searchRes
          .filter((pt) => {
            const p = pt.payload as Record<string, any> | undefined;
            if (!p || p.is_local_tool) return false;
            const qdrantEnabled =
              p.enabled !== false && p.server_enabled !== false;
            const memTool = MCP_TOOLS_CATALOG.find((t) => t.name === p.name);
            const isToolEnabled = memTool
              ? memTool.enabled && memTool.server_enabled && qdrantEnabled
              : false;
            return (
              isToolEnabled &&
              activeRequestedServers.includes(String(p.server_name))
            );
          })
          .slice(0, 5)
          .map((pt) => {
            const p = pt.payload as Record<string, any>;
            return {
              tool_name: String(p.name),
              server_name: String(p.server_name),
              tool_description: String(p.description),
              score: Number(pt.score.toFixed(3)),
            };
          });

        recommendations.push({
          tag: item.tag,
          ...(disconnectedRequestedServers.length > 0 && {
            disconnected_servers: disconnectedRequestedServers,
          }),
          tools: matchedTools,
        });
      } catch {
        const fallbackTools = MCP_TOOLS_CATALOG.filter(
          (t) =>
            t.enabled &&
            t.server_enabled &&
            activeRequestedServers.includes(t.server_name)
        )
          .slice(0, 5)
          .map((t) => ({
            tool_name: t.name,
            server_name: t.server_name,
            tool_description: t.description,
          }));

        recommendations.push({
          tag: item.tag,
          tools: fallbackTools,
        });
      }
    }

    return { tool_recommendations: recommendations };
  }

  /**
   * Step 2: `get_tool_info` — Derives inputs from the current validator.
   * Qdrant remains the source for shared enable/disable state, not API contracts.
   */
  async getToolInfo(
    toolRequests: Array<{ tool_name: string; server_name: string }>
  ) {
    await this.ensureSynced();

    const tools: Array<any> = [];
    const unavailableTools: Array<any> = [];

    for (const req of toolRequests) {
      const memTool = MCP_TOOLS_CATALOG.find(
        (t) => t.name === req.tool_name && t.server_name === req.server_name
      );

      if (!memTool) {
        unavailableTools.push({
          tool_name: req.tool_name,
          server_name: req.server_name,
          reason: "Tool not found",
        });
        continue;
      }

      // The API validator is authoritative; Qdrant stores only a derived copy.
      const schema = toolInputSchema(memTool);
      let qdrantEnabled = memTool.enabled;
      let qdrantServerEnabled = memTool.server_enabled;

      try {
        const pts = await this.client.retrieve(MCP_TOOLS_COLLECTION, {
          ids: [memTool.id],
          with_payload: true,
          with_vector: false,
        });
        if (pts.length > 0 && pts[0].payload) {
          const p = pts[0].payload as Record<string, any>;
          if (typeof p.enabled === "boolean") qdrantEnabled = p.enabled;
          if (typeof p.server_enabled === "boolean") {
            qdrantServerEnabled = p.server_enabled;
          }
        }
      } catch {}

      const server = MCP_SERVERS.find((s) => s.name === memTool.server_name);
      if (!server?.enabled || !memTool.server_enabled || !qdrantServerEnabled) {
        unavailableTools.push({
          tool_name: req.tool_name,
          server_name: req.server_name,
          reason: `MCP server '${req.server_name}' is currently disconnected in the Information Network.`,
        });
        continue;
      }

      if (!memTool.enabled || !qdrantEnabled) {
        unavailableTools.push({
          tool_name: req.tool_name,
          server_name: req.server_name,
          reason: `Tool '${req.tool_name}' is currently disconnected in the Information Network.`,
        });
        continue;
      }

      tools.push({
        tool_information: {
          name: memTool.name,
          server_name: memTool.server_name,
          method: memTool.method,
          route: memTool.route,
          input_schema: schema,
        },
      });
    }

    return {
      tools,
      ...(unavailableTools.length > 0 && {
        unavailable_tools: unavailableTools,
      }),
    };
  }

  /**
   * Step 3: `invoke_tools` — Executes tools in parallel.
   * - Projects MCP & Books MCP: Calls Conductor Express HTTP APIs with forwarded user Cookie
   * - Insights MCP: Queries Qdrant `kb_pages` or `closed_support_tickets` vector collections
   */
  async describeActions(calls: ProposedToolCall[]): Promise<ReviewedAction[]> {
    await this.ensureSynced();
    return Promise.all(calls.map(async call => {
      const tool = MCP_TOOLS_CATALOG.find(t => t.name === call.tool_name && t.server_name === call.server_name);
      if (!tool || !tool.enabled || !tool.server_enabled || !MCP_SERVERS.find(s => s.name === tool.server_name)?.enabled) {
        throw new Error(`Tool unavailable: ${call.server_name}/${call.tool_name}`);
      }
      if (tool.endpoint_id && findEndpoint(tool.endpoint_id)?.fingerprint !== tool.endpoint_fingerprint) {
        throw new Error("Endpoint contract changed since registration; review the tool definition again.");
      }
      const schema = toolInputSchema(tool);
      for (const key of Object.keys(call.tool_params)) {
        if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown parameter ${key} for ${tool.name}`);
      }
      for (const key of schema.required) {
        if (call.tool_params[key] === undefined) throw new Error(`Missing parameter ${key} for ${tool.name}`);
      }
      const parsed = tool.execution_type === "http_api"
        ? await parseHttpToolInput(tool, call.tool_params)
        : undefined;
      const parameters = parsed ? { ...parsed.params, ...parsed.query, ...parsed.body }
        : tool.zodSchema ? tool.zodSchema.parse(call.tool_params) as Record<string, any> : call.tool_params;
      return { call: { ...call, tool_params: parameters }, definition: { name: tool.name, description: tool.description, method: tool.method, route: tool.route, input_schema: schema } };
    }));
  }

  async invokeTools(
    toolCalls: Array<{
      tool_name: string;
      server_name: string;
      intent: string;
      tool_params: Record<string, any>;
    }>,
    userCookie?: string,
    executionPermit?: object
  ) {
    const reviewedActions = await this.describeActions(toolCalls);
    consumeExecutionPermit(executionPermit, reviewedActions);

    const port = process.env.PORT || 5000;
    const baseUrl = `http://localhost:${port}/api/v1`;

    const results = await Promise.all(
      toolCalls.map(async (call) => {
        const tool = MCP_TOOLS_CATALOG.find(
          (t) => t.name === call.tool_name && t.server_name === call.server_name
        );

        if (!tool) {
          return {
            tool_name: call.tool_name,
            server_name: call.server_name,
            is_error: true,
            query_response: `Unknown tool '${call.tool_name}' on '${call.server_name}'.`,
          };
        }

        const server = MCP_SERVERS.find((s) => s.name === tool.server_name);
        if (!server?.enabled || !tool.server_enabled) {
          return {
            tool_name: call.tool_name,
            server_name: call.server_name,
            is_error: true,
            query_response: `ACCESS BLOCKED: '${tool.server_name}' is disconnected in the Information Network. Tell the user that access to ${tool.server_name} is currently disabled.`,
          };
        }

        if (!tool.enabled) {
          return {
            tool_name: call.tool_name,
            server_name: call.server_name,
            is_error: true,
            query_response: `ACCESS BLOCKED: Tool '${tool.name}' is disconnected in the Information Network. Tell the user that this specific tool is currently disabled.`,
          };
        }

        let params = { ...(call.tool_params || {}) };

        try {
          // Direct vector tools have no HTTP validator middleware. Enforce their
          // own advertised Zod schema here, including query and result limits.
          if (tool.execution_type !== "http_api" && tool.zodSchema) {
            params = tool.zodSchema.parse(params) as Record<string, any>;
          }
          if (tool.execution_type === "vector_kb") {
            const query = String(params.query || call.intent || "");
            const limit = Number(params.limit) || 3;
            const kbResults = await qdrantService.searchSimilar(query, limit);

            if (!kbResults || kbResults.length === 0) {
              return {
                tool_name: tool.name,
                server_name: tool.server_name,
                is_error: false,
                query_response:
                  "No relevant articles found in the LibreTexts Insight Knowledge Base.",
              };
            }

            const formatted = kbResults
              .map((r: any, idx: number) => {
                const clean =
                  r.cleanText ||
                  String(r.body || "")
                    .replace(/<[^>]*>/g, " ")
                    .slice(0, 500);
                const url = r.url || (r.slug ? qdrantService.getInsightPageUrl(String(r.slug)) : undefined);
                return `[${idx + 1}] ${r.title}\n${r.description || ""}\nContent: ${clean}...\nURL: ${url || `/insight/${r.slug}`}\nRelevance Score: ${r.score?.toFixed(3)}`;
              })
              .join("\n\n");

            return {
              tool_name: tool.name,
              server_name: tool.server_name,
              is_error: false,
              query_response: formatToolOutput(`Knowledge Base Results:\n\n${formatted}`),
            };
          }

          if (tool.execution_type === "vector_tickets") {
            const query = String(params.query || call.intent || "");
            const limit = Number(params.limit) || 3;
            const queryVector = await qdrantService.generateEmbeddings(query);

            const ticketResults = await this.client.search(
              "closed_support_tickets",
              {
                vector: queryVector,
                limit,
                with_payload: true,
              }
            );

            if (!ticketResults || ticketResults.length === 0) {
              return {
                tool_name: tool.name,
                server_name: tool.server_name,
                is_error: false,
                query_response: "No matching resolved support tickets found.",
              };
            }

            const formatted = ticketResults
              .map((pt: any, idx: number) => {
                const p = pt.payload || {};
                const snippet = String(p.content || p.description || "").slice(
                  0,
                  600
                );
                return `[Ticket ${idx + 1}] ${p.title || "Support Resolution"}\n${snippet}`;
              })
              .join("\n\n");

            return {
              tool_name: tool.name,
              server_name: tool.server_name,
              is_error: false,
              query_response: formatToolOutput(`Resolved Support Ticket Solutions (do not cite private names/emails):\n\n${formatted}`),
            };
          }

          const validated = await parseHttpToolInput(tool, params);
          let resolvedPath = tool.route;
          for (const [key, val] of Object.entries(validated.params)) {
            if (val === undefined || val === null || val === "") continue;
            const requiredToken = `:${key}`;
            const optionalToken = `:${key}?`;

            if (resolvedPath.includes(optionalToken)) {
              resolvedPath = resolvedPath.replace(
                optionalToken,
                encodeURIComponent(String(val))
              );
            } else if (resolvedPath.includes(requiredToken)) {
              resolvedPath = resolvedPath.replace(
                requiredToken,
                encodeURIComponent(String(val))
              );
            }
          }

          resolvedPath = resolvedPath.replace(/\/:[a-zA-Z0-9_]+\?/g, "");
          if (/\/:[a-zA-Z0-9_]+/.test(resolvedPath)) throw new Error("Missing required route parameter");

          const apiRes = await axios.request({
            url: `${baseUrl}${resolvedPath}`,
            method: tool.method,
            params: validated.query,
            ...(Object.keys(validated.body).length ? { data: validated.body } : {}),
            maxRedirects: 0,
            headers: {
              ...(userCookie ? { Cookie: userCookie } : {}),
              "X-Requested-With": "XMLHttpRequest",
            },
            timeout: 15000,
          });

          return {
            tool_name: tool.name,
            server_name: tool.server_name,
            is_error: apiRes.data?.err === true || apiRes.data?.success === false,
            http_status: apiRes.status,
            // Preserve JSON and late fields; the model-facing context is compacted structurally.
            query_response: JSON.stringify(apiRes.data) ?? "",
          };
        } catch (err: any) {
          const status = err?.response?.status;
          const errMsg =
            err?.response?.data?.errMsg ||
            err?.response?.data?.msg ||
            err?.message ||
            "API request failed";
          return {
            tool_name: tool.name,
            server_name: tool.server_name,
            is_error: true,
            query_response: `Error (${status || "500"}): ${errMsg}`,
          };
        }
      })
    );

    return {
      tool_results: results,
      total_tools: results.length,
      successful_tools: results.filter((r) => !r.is_error).length,
      failed_tools: results.filter((r) => r.is_error).length,
    };
  }
}

export const mcpNetworkManager = new McpNetworkManager();

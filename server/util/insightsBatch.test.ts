import { afterEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { z } from "zod";
import { ChatOpenAI } from "@langchain/openai";
import { AIMessage } from "@langchain/core/messages";
import { registerApiRouter } from "../mcp/endpoint-inventory.js";
import { withEndpointValidator } from "../mcp/endpoint-metadata.js";
import { resolveConnectionTarget } from "../mcp/connection-draft.js";

process.env.OPENAI_API_KEY ||= "test-only-not-a-real-key";
const { runInsightsAgent, readInsightsSession, decideInsightsProposal } = await import("../api/services/insights-agent.js");
const { InsightsAgentProposal, InsightsAgentSession } = await import("../models/insightsagent.js");
const { mcpNetworkManager } = await import("../mcp/index.js");
afterEach(() => mock.restoreAll());

const network = () => ({ servers: [
  { name: "Projects MCP", enabled: true, tools: [{ name: "projects_read", enabled: true }] },
  { name: "Books MCP", enabled: false, tools: [{ name: "books_get_license_report", enabled: false }] },
], localServer: { name: "Local Tools", enabled: true, tools: [] } });
function setup() {
  const proposals: any[] = [];
  const session: any = { sessionId: "session", ownerId: "admin", messages: [] };
  const state = network();
  mock.method(InsightsAgentSession, "create", async () => session);
  mock.method(InsightsAgentSession, "findOneAndUpdate", () => ({ lean: async () => session } as any));
  mock.method(InsightsAgentSession, "findOne", () => ({ sort: () => ({ lean: async () => session }) } as any));
  mock.method(InsightsAgentSession, "updateOne", async (_filter: any, update: any) => {
    if (update.$push) session.messages.push(...(update.$push.messages.$each || [update.$push.messages]));
    return {} as any;
  });
  mock.method(InsightsAgentProposal, "findOne", () => ({ lean: async () => null } as any));
  mock.method(InsightsAgentProposal, "find", () => ({ lean: async () => proposals } as any));
  mock.method(InsightsAgentProposal, "create", async (data: any) => {
    const saved = { ...data, status: "pending", save: async () => {} };
    proposals.push(saved); return saved;
  });
  mock.method(InsightsAgentProposal, "findOneAndUpdate", async (query: any, update: any) => {
    const target = proposals.find(p => p.proposalId === query.proposalId && p.ownerId === query.ownerId && query.status.$in.includes(p.status) && p.expiresAt > query.expiresAt.$gt);
    if (!target) return null;
    Object.assign(target, update.$set); return target;
  });
  mock.method(mcpNetworkManager, "ensureSynced", async () => {});
  mock.method(mcpNetworkManager, "getNetworkState", async () => state as any);
  const register = mock.method(mcpNetworkManager, "registerApprovedTool", async (draft: any) => ({ name: draft.name, serverName: draft.serverName, method: "POST", route: "/test" }));
  const serverSwitch = mock.method(mcpNetworkManager, "setServerEnabled", async (name: string, enabled: boolean) => {
    state.servers.find(s => s.name === name)!.enabled = enabled; return state as any;
  });
  const toolSwitch = mock.method(mcpNetworkManager, "setToolEnabled", async (name: string, enabled: boolean) => {
    state.servers.flatMap(s => s.tools).find(t => t.name === name)!.enabled = enabled; return state as any;
  });
  return { proposals, session, state, register, serverSwitch, toolSwitch };
}
function scriptedModel(turns: ({ name: string; args: any }[] | Error)[]) {
  let index = 0;
  mock.method(ChatOpenAI.prototype, "bindTools", () => ({ invoke: async () => {
    const calls = turns[index++];
    if (calls instanceof Error) throw calls;
    return calls ? new AIMessage({ content: "", tool_calls: calls.map((call, i) => ({ ...call, id: `call-${index}-${i}`, type: "tool_call" as const })) }) : new AIMessage("Review the separate task cards below.");
  } } as any));
}

it("prepares two tools and two connection tasks across turns, with no execution before individual approval", async () => {
  const ctx = setup();
  const router = express.Router();
  for (const route of ["/one", "/two"]) router.post(route, withEndpointValidator((_req: any, _res: any, next: any) => next(), { zodSchema: z.object({ body: z.object({ title: z.string() }) }) }), function handler() {});
  const entries = registerApiRouter(router);
  const draft = (index: number) => ({ endpointId: entries[index].id, name: `projects_create_${index}`, serverName: "Projects MCP", serverDescription: "Project authoring tools.", description: "Create a new record with the provided title." });
  scriptedModel([
    [{ name: "get_endpoint", args: { endpointId: entries[0].id } }, { name: "get_endpoint", args: { endpointId: entries[1].id } }],
    [{ name: "propose_tool", args: draft(0) }],
    [{ name: "propose_tool", args: draft(1) }, { name: "propose_disconnect", args: { targetType: "server", targetName: "Projects MCP" } }],
    [{ name: "propose_reconnect", args: { targetType: "tool", targetName: "books_get_license_report" } }],
  ]);
  const result = await runInsightsAgent("admin", { message: "Create two tools, disconnect Projects MCP, and reconnect the Books license tool." });
  const cards = result.message.proposals;
  assert.equal(cards.length, 4);
  assert.equal(new Set(cards.map(p => p.id)).size, 4);
  assert.ok(cards.every(p => p.status === "pending"));
  assert.equal(ctx.register.mock.callCount() + ctx.serverSwitch.mock.callCount() + ctx.toolSwitch.mock.callCount(), 0);
  const restored = await readInsightsSession("admin");
  assert.equal(restored.messages.at(-1).proposals.length, 4);
  await decideInsightsProposal("admin", cards[0].id, true);
  await decideInsightsProposal("admin", cards[1].id, false);
  assert.equal(ctx.register.mock.callCount(), 1);
  assert.equal(ctx.proposals[2].status, "pending");
  await decideInsightsProposal("admin", cards[2].id, true);
  assert.equal(ctx.state.servers[0].enabled, false);
  assert.equal(ctx.state.servers[0].tools[0].enabled, true);
  const reconnect = await decideInsightsProposal("admin", cards[3].id, true);
  assert.equal(ctx.state.servers[1].tools[0].enabled, true);
  assert.equal(ctx.state.servers[1].enabled, false);
  assert.equal(reconnect.result.effectiveEnabled, false);
  assert.equal(ctx.serverSwitch.mock.callCount(), 1);
  assert.equal(ctx.toolSwitch.mock.callCount(), 1);
});

it("keeps saved tasks reviewable when model generation is interrupted", async () => {
  setup();
  scriptedModel([[{ name: "propose_disconnect", args: { targetType: "server", targetName: "Projects MCP" } }], new Error("model unavailable")]);
  const result = await runInsightsAgent("admin", { message: "Disconnect Projects MCP and reconnect Books MCP" });
  assert.equal(result.message.proposals.length, 1);
  assert.match(result.message.content, /couldn't finish/);
});

it("deduplicates identical connection tasks and rejects a conflicting switch without losing other tasks", async () => {
  setup();
  scriptedModel([[{ name: "propose_disconnect", args: { targetType: "server", targetName: "Projects MCP" } }], [
    { name: "propose_disconnect", args: { targetType: "server", targetName: "Projects MCP" } },
    { name: "propose_reconnect", args: { targetType: "server", targetName: "Projects MCP" } },
    { name: "propose_reconnect", args: { targetType: "server", targetName: "Books MCP" } },
  ]]);
  const result = await runInsightsAgent("admin", { message: "Conflicting actions" });
  assert.equal(result.message.proposals.length, 2);
  assert.equal(result.message.steps.filter(s => s.status === "error").length, 1);
});

it("restores legacy single proposals and orphaned tasks without duplicating cards", async () => {
  const ctx = setup();
  const draft = { targetType: "server", targetName: "Projects MCP", serverName: "Projects MCP", enabled: false };
  ctx.proposals.push({ proposalId: "old", kind: "set_connection", status: "pending", draft, expiresAt: new Date(Date.now() + 10000) }, { proposalId: "orphan", kind: "set_connection", status: "pending", draft, expiresAt: new Date(Date.now() + 10000) });
  ctx.session.messages.push({ role: "assistant", content: "Old proposal", proposalId: "old" });
  const result = await readInsightsSession("admin");
  assert.deepEqual(result.messages.flatMap((m: any) => m.proposals || []).map((p: any) => p.id), ["old", "orphan"]);
});

it("reports connection persistence failures and does not mark the task approved", async () => {
  const ctx = setup();
  ctx.proposals.push({ proposalId: "connection", ownerId: "admin", kind: "set_connection", status: "pending", draft: { targetType: "server", targetName: "Projects MCP", serverName: "Projects MCP", enabled: false }, expiresAt: new Date(Date.now() + 10000), save: async () => {} });
  ctx.serverSwitch.mock.mockImplementation(async () => { throw new Error("Qdrant unavailable"); });
  const result = await decideInsightsProposal("admin", "connection", true);
  assert.equal(result.status, "failed");
  assert.match(result.error!, /Qdrant unavailable/);
});

it("rejects invented connection targets and supports Local Tools explicitly", () => {
  assert.throws(() => resolveConnectionTarget({ targetType: "server", targetName: "Invented MCP" }, false, network()), /not found/);
  assert.equal(resolveConnectionTarget({ targetType: "server", targetName: "Local Tools" }, false, network()).serverName, "Local Tools");
});

it("sends screenshots as visual input but persists only their names and never replays image bytes", async () => {
  const { session } = setup();
  const sharp = (await import("sharp")).default;
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } }).png().toBuffer();
  const image = { name: "screen.png", dataUrl: `data:image/png;base64,${png.toString("base64")}` };
  const invocations: any[] = [];
  mock.method(ChatOpenAI.prototype, "bindTools", () => ({ invoke: async (messages: any[]) => { invocations.push([...messages]); return new AIMessage("The screenshot shows a table."); } }) as any);
  await runInsightsAgent("admin", { message: "Explain this", screenshots: [image] });
  assert.equal(invocations[0].at(-1).content[1].type, "image_url");
  assert.deepEqual(session.messages[0].screenshots, [{ name: "screen.png" }]);
  assert.equal(JSON.stringify(session.messages).includes("base64"), false);
  await runInsightsAgent("admin", { message: "What next?" });
  assert.equal(JSON.stringify(invocations[1]).includes("base64"), false);
  assert.ok(invocations[1].some((m: any) => typeof m.content === "string" && m.content.includes("image contents are no longer available")));
});

it("answers spending requests with read-only local tools even when the MCP index is unavailable", async () => {
  const ctx = setup();
  const { default: AgentHistory } = await import("../models/agenthistory.js");
  const { default: AgentUsageEvent } = await import("../models/agentusageevent.js");
  const { default: User } = await import("../models/user.js");
  mock.method(mcpNetworkManager, "ensureSynced", async () => { throw new Error("Qdrant unavailable"); });
  mock.method(AgentHistory, "aggregate", () => ({ option: async () => [{ userId: "usage-user", name: "Sample User", email: "sample@example.test" }] }) as any);
  mock.method(AgentUsageEvent, "aggregate", (pipeline: any) => ({ option: async () => pipeline.some((stage: any) => stage.$facet)
    ? [{ totals: [{ trackedCostUsd: 3, tokens: 5000, calls: 4, unpricedCalls: 0 }], byModelAndSurface: [], timeSeries: [{ _id: new Date().toISOString().slice(0, 10), costUsd: 3, calls: 4, unpricedCalls: 0 }] }]
    : [{ createdAt: new Date() }] }) as any);
  mock.method(User, "findOne", () => ({ lean: async () => ({ firstName: "Sample", lastName: "User", email: "sample@example.test" }) }) as any);
  scriptedModel([
    [{ name: "find_usage_users", args: { query: "sample@example.test" } }],
    [{ name: "get_usage_report", args: { scope: "user", userId: "usage-user", period: "this_month", projectToPeriodEnd: true } }],
  ]);
  const result = await runInsightsAgent("admin", { message: "What has Sample User spent this month?" });
  assert.equal(result.message.steps.length, 2);
  assert.ok(result.message.steps.every(step => step.status === "completed"));
  assert.equal(JSON.parse(result.message.steps[1].outputPreview).trackedCostUsd, 3);
  assert.equal(result.message.proposals.length, 0);
  assert.equal(result.message.usageCharts?.[0].status, "ready");
  assert.equal(result.message.usageCharts?.[0].totalUsd, 3);
  assert.equal(ctx.session.messages.at(-1).usageCharts[0].totalUsd, 3);
  const loaded = await readInsightsSession("admin", result.sessionId);
  assert.equal((loaded.messages.at(-1) as any).usageCharts[0].totalUsd, 3);
  assert.equal(ctx.register.mock.callCount(), 0);
  assert.equal(ctx.serverSwitch.mock.callCount(), 0);
  assert.equal(ctx.toolSwitch.mock.callCount(), 0);
});

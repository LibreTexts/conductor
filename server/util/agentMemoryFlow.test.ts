import { afterEach, it, mock } from "node:test";
import assert from "node:assert/strict";
process.env.OPENAI_API_KEY = "test-not-a-real-key";
process.env.QDRANT_URL = "http://127.0.0.1:1";
const { AgentService } = await import("../api/services/agent.js");
const { default: History } = await import("../models/agenthistory.js");
const { default: Approval } = await import("../models/agentapproval.js");
const { mcpNetworkManager: network } = await import("../mcp/index.js");
const { AIMessage } = await import("@langchain/core/messages");
const originalAttachmentFlag = process.env.BENNY_ATTACHMENTS_BETA;
afterEach(() => { mock.restoreAll(); if (originalAttachmentFlag === undefined) delete process.env.BENNY_ATTACHMENTS_BETA; else process.env.BENNY_ATTACHMENTS_BETA = originalAttachmentFlag; });
const chain = (value: any): any => ({ sort: () => chain(value), select: () => chain(value), lean: async () => value, then: (yes: any, no: any) => Promise.resolve(value).then(yes, no) });
function setup() {
  process.env.BENNY_ATTACHMENTS_BETA = "true";
  const own = { sessionId: "own-session", userId: "user-a", is_deleted: false, messages: [{ role: "user", content: "Physics project ABC_12-345" }, { role: "agent", content: "An old answer" }] };
  const filters: any[] = [];
  mock.method(History, "findOne", (filter: any) => { filters.push(filter); return chain(own); });
  mock.method(History, "updateOne", async () => ({ matchedCount: 1 }));
  mock.method(Approval, "exists", async () => null);
  mock.method(Approval, "findOne", () => chain(null));
  mock.method(network, "ensureSynced", async () => {});
  mock.method(network, "isLocalToolEnabled", () => ({ enabled: true }));
  return { own, filters };
}
it("binds memory search to the authenticated user/current session and honors network disable", async () => {
  const { filters } = setup();
  let tools: any[] = [];
  const service = new AgentService();
  (service as any).llm = { bindTools: (bound: any[]) => { tools = bound; return { invoke: async () => new AIMessage("Ready") }; } };
  await service.queryWithLangGraph("Hi", "own-session", undefined, "user-a");
  const memory = tools.find(t => t.name === "search_conversation_memory");
  const result = JSON.parse(await memory.invoke({ query: "ABC_12-345" }));
  assert.equal(result.matches[0].messageIndex, 0);
  assert.deepEqual(filters.at(-1), { sessionId: { $eq: "own-session" }, userId: { $eq: "user-a" }, is_deleted: { $ne: true } });
  const before = filters.length;
  mock.method(network, "isLocalToolEnabled", () => ({ enabled: false, reason: "Disconnected" }));
  assert.equal(JSON.parse(await memory.invoke({ query: "ABC_12-345" })).is_error, true);
  assert.equal(filters.length, before);
});
it("rejects a session belonging to another user before any model call", async () => {
  setup();
  const service = new AgentService();
  await assert.rejects(service.queryWithLangGraph("Hi", "own-session", undefined, "user-b"), /Conversation unavailable/);
});
it("prepares the upload UI through a local tool without reading files or executing an MCP write", async () => {
  setup();
  const service = new AgentService();
  const attachment = { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "book.pdf", size: 40000, type: "application/pdf" };
  let calls = 0;
  (service as any).llm = { bindTools: () => ({ invoke: async () => ++calls === 1
    ? new AIMessage({ content: "", tool_calls: [{ id: "prepare", name: "prepare_attachment_action", args: { actionId: "project_assets", parameters: { projectID: "abcdefghij" }, attachmentIDs: [attachment.id] }, type: "tool_call" }] })
    : new AIMessage("Check the upload card.") }) };
  const result = await service.queryWithLangGraph("Attach this file to project abcdefghij", "own-session", undefined, "user-a", undefined, undefined, undefined, undefined, [attachment]);
  assert.equal(result.attachmentAction?.actionId, "project_assets");
  assert.deepEqual(result.attachmentAction?.attachments, [attachment]);
  assert.equal(result.steps.length, 1);
  assert.match(result.steps[0].outputPreview!, /"uploaded":false/);
});

it("saves attachment metadata on its original message without repeating it on clarification turns", async () => {
  const { own } = setup();
  const file = { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "book.pdf", size: 100, type: "application/pdf" };
  const writes: any[] = [];
  mock.method(History, "updateOne", async (_filter: any, update: any) => { if (update.$push) writes.push(update.$push.messages); return { matchedCount: 1 }; });
  const service = new AgentService();
  (service as any).llm = { bindTools: () => ({ invoke: async () => new AIMessage("Which project?") }) };
  await service.queryWithLangGraph("Attach this", "own-session", undefined, "user-a", undefined, undefined, undefined, undefined, [file]);
  assert.deepEqual(writes[0][0].attachments, [file]);
  (own.messages[0] as any).attachments = [file];
  await service.queryWithLangGraph("The biology project", "own-session", undefined, "user-a", undefined, undefined, undefined, undefined, [file]);
  assert.deepEqual(writes[1][0].attachments, []);
  const doc = new History({ sessionId: "metadata", messages: [{ role: "user", content: "Attached", attachments: [file] }] });
  assert.equal(doc.messages[0].attachments?.[0].id, file.id);
});

it("does not bind attachment tools while beta is disabled and rejects stale file manifests", async () => {
  setup(); delete process.env.BENNY_ATTACHMENTS_BETA;
  let tools: any[] = [], calls = 0;
  const service = new AgentService();
  (service as any).llm = { bindTools: (bound: any[]) => { tools = bound; return { invoke: async () => { calls++; return new AIMessage("Ready"); } }; } };
  await service.queryWithLangGraph("Hi", "own-session", undefined, "user-a");
  assert.ok(tools.some(t => t.name === "search_conversation_memory"));
  assert.ok(!tools.some(t => ["list_attachment_actions", "prepare_attachment_action"].includes(t.name)));
  const before = calls;
  await assert.rejects(service.queryWithLangGraph("Attach", "own-session", undefined, "user-a", undefined, undefined, undefined, undefined, [{ id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "a.pdf", size: 1, type: "application/pdf" }]), /temporarily disabled/);
  assert.equal(calls, before);
});

it("binds current time and wait in Benny and stores their trace without requiring write approval", async () => {
  setup();
  let calls = 0;
  const service = new AgentService();
  const statuses: string[] = [];
  (service as any).llm = { bindTools: (tools: any[]) => {
    assert.ok(tools.some(tool => tool.name === "get_current_time"));
    assert.ok(tools.some(tool => tool.name === "wait"));
    return { invoke: async () => ++calls === 1
      ? new AIMessage({ content: "", tool_calls: [
        { id: "time", name: "get_current_time", args: { timeZone: "UTC" }, type: "tool_call" },
        { id: "pause", name: "wait", args: { seconds: 1, reason: "User requested a pause" }, type: "tool_call" },
      ] })
      : new AIMessage("Wait completed.") };
  } };
  const result = await service.queryWithLangGraph("What time is it? Then wait one second.", "own-session", undefined, "user-a", undefined, event => { if (event.type === "status") statuses.push(event.status); });
  assert.equal(result.approval, undefined);
  assert.equal(result.steps.filter(step => step.status === "completed").length, 2);
  assert.ok(result.steps.some(step => step.toolName === "get_current_time"));
  assert.ok(result.steps.some(step => step.toolName === "wait" && step.durationMs! >= 950));
  assert.ok(statuses.some(status => status.startsWith("Waiting 1 second")));
  assert.equal(calls, 2);
});

it("cancels a waiting turn without issuing another model call", async () => {
  setup();
  const controller = new AbortController();
  let calls = 0;
  const service = new AgentService();
  (service as any).llm = { bindTools: () => ({ invoke: async () => {
    calls++;
    return new AIMessage({ content: "", tool_calls: [{ id: "pause", name: "wait", args: { seconds: 10, reason: "Requested pause" }, type: "tool_call" }] });
  } }) };
  await assert.rejects(service.queryWithLangGraph("Wait ten seconds", "own-session", undefined, "user-a", undefined,
    event => { if (event.type === "status" && event.status.startsWith("Waiting")) controller.abort(); },
    undefined, undefined, [], controller.signal));
  assert.equal(calls, 1);
});

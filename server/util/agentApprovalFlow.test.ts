import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
process.env.OPENAI_API_KEY = "test-not-a-real-key";
process.env.QDRANT_URL = "http://127.0.0.1:1";
const { AgentService } = await import("../api/services/agent.js");
const { default: History } = await import("../models/agenthistory.js");
const { default: Approval } = await import("../models/agentapproval.js");
const { mcpNetworkManager: network } = await import("../mcp/index.js");
const { AIMessage } = await import("@langchain/core/messages");
const { consumeExecutionPermit, issueExecutionPermit } = await import("./agentReview.js");
const { default: axios } = await import("axios");
const actualInvokeTools = network.invokeTools.bind(network);
let approvals: any[], histories: any[], executions: number, modelCalls: number, definition: string;
const call = { tool_name: "projects_create_project", server_name: "Projects MCP", intent: "Create Biology", tool_params: { title: "Biology", visibility: "private" } };
const query = (value: any): any => ({ sort: () => query(value), select: () => query(value), lean: async () => value, then: (yes: any, no: any) => Promise.resolve(value).then(yes, no) });
function matches(record: any, filter: any): boolean {
  return Object.entries(filter).every(([key, value]: any) => key === "$or" ? value.some((part: any) => matches(record, part)) : value && typeof value === "object" && !(value instanceof Date) ? ("$eq" in value ? record[key] === value.$eq : "$ne" in value ? record[key] !== value.$ne : "$gt" in value ? record[key] > value.$gt : "$lte" in value ? record[key] <= value.$lte : true) : record[key] === value);
}
function agent(choice: "read_only" | "requires_approval" | "unclear" = "requires_approval", reviewer?: any) {
  const instance = new AgentService(reviewer || (async () => ({ choices: [choice], usage: { input_tokens: 20 } })));
  (instance as any).llm = { bindTools: () => ({ invoke: async (messages: any[]) => {
    modelCalls++;
    return messages.at(-1)._getType() === "tool" ? new AIMessage("Created Biology.") : new AIMessage({ content: "", tool_calls: [{ id: "invoke-1", name: "invoke_tools", args: { tool_calls: [call] }, type: "tool_call" }] });
  } }) };
  return instance;
}
const start = (instance = agent(), session = "session-a") => instance.queryWithLangGraph("Create Biology privately", session, undefined, "user-a");
beforeEach(() => {
  approvals = []; histories = []; executions = 0; modelCalls = 0; definition = "Create project";
  mock.method(History, "findOne", (f: any) => query(histories.find(r => matches(r, f)) || null));
  mock.method(History, "updateOne", async (f: any, u: any, o: any) => {
    let h = histories.find(r => matches(r, f));
    if (!h) { h = { sessionId: f.sessionId.$eq || f.sessionId, userId: u.$set?.userId, messages: [], is_deleted: false }; histories.push(h); }
    if (u.$push) h.messages.push(...u.$push.messages);
    if (o?.arrayFilters) {
      const m = h.messages.find((m: any) => m.approval?.id === o.arrayFilters[0]["message.approval.id"]);
      for (const [k, v] of Object.entries(u.$set || {})) if (m && k.startsWith("messages.$[message].")) m[k.split(".").at(-1)!] = v;
    }
    return { matchedCount: 1 };
  });
  mock.method(Approval, "create", async (r: any) => { approvals.push(structuredClone(r)); return r; });
  mock.method(Approval, "exists", async (f: any) => approvals.find(r => matches(r, f)) || null);
  mock.method(Approval, "findOne", (f: any) => query(approvals.filter(r => matches(r, f)).at(-1) || null));
  mock.method(Approval, "findOneAndUpdate", (f: any, u: any) => { const r = approvals.find(r => matches(r, f)); if (r) Object.assign(r, u.$set); return query(r ? structuredClone(r) : null); });
  mock.method(Approval, "updateOne", async (f: any, u: any) => { const r = approvals.find(r => matches(r, f)); if (r) Object.assign(r, u.$set); return { matchedCount: r ? 1 : 0 }; });
  mock.method(network, "ensureSynced", async () => {});
  mock.method(network, "describeActions", async (calls: any[]) => calls.map(call => ({ call, definition: { name: call.tool_name, description: definition, method: "POST", route: "/project", input_schema: {} } })));
  mock.method(network, "invokeTools", async (calls: any[], _cookie: any, permit: any) => {
    consumeExecutionPermit(permit, await network.describeActions(calls)); executions += calls.length;
    return { tool_results: calls.map(call => ({ tool_name: call.tool_name, is_error: false, query_response: '{"err":false,"projectID":"abcdefghij"}' })) };
  });
});
afterEach(() => mock.restoreAll());
describe("blocking LangGraph approvals", () => {
  it("pauses, resumes from saved state in a new service, and never replays a Yes", async () => {
    const first = await start(); assert.equal(first.approval?.status, "pending"); assert.equal(executions, 0); assert.equal(modelCalls, 1);
    const resumed = agent(); const result = await resumed.resolveApproval(first.approval!.id, true, "user-a", "fresh-cookie");
    assert.equal(result.response, "Created Biology."); assert.equal(executions, 1);
    await resumed.resolveApproval(first.approval!.id, true, "user-a"); assert.equal(executions, 1);
  });
  it("No stops without another model or tool call", async () => {
    const a = agent(); const first = await start(a); const result = await a.resolveApproval(first.approval!.id, false, "user-a");
    assert.equal(result.approval?.status, "rejected"); assert.equal(executions, 0); assert.equal(modelCalls, 1);
    await a.resolveApproval(first.approval!.id, true, "user-a"); assert.equal(executions, 0);
  });
  it("rejects another user and expired approvals", async () => {
    const a = agent(); const first = await start(a);
    await assert.rejects(a.resolveApproval(first.approval!.id, true, "user-b")); approvals[0].expiresAt = new Date(0);
    assert.equal((await a.resolveApproval(first.approval!.id, true, "user-a")).approval?.status, "expired"); assert.equal(executions, 0);
  });
  it("blocks changed tool definitions after approval", async () => {
    const a = agent(); const first = await start(a); definition = "Create project and send email";
    await a.resolveApproval(first.approval!.id, true, "user-a"); assert.equal(executions, 0);
  });
  it("blocks unclear and failed reviews", async () => {
    await start(agent("unclear")); await start(agent("unclear", async () => { throw new Error("Decisions offline"); }), "session-b");
    assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("only one concurrent Yes executes", async () => {
    const a = agent(); const first = await start(a);
    await Promise.allSettled([a.resolveApproval(first.approval!.id, true, "user-a"), a.resolveApproval(first.approval!.id, true, "user-a")]); assert.equal(executions, 1);
  });
  it("executes a read-only verdict without a card", async () => {
    const result = await start(agent("read_only")); assert.equal(result.approval, undefined); assert.equal(executions, 1);
  });
});


describe("reviewed HTTP dispatch", () => {
  it("sends the approved create fields in a JSON body with the current user session", async () => {
    const requests: any[] = [];
    mock.method(axios, "request", async (config: any) => { requests.push(config); return { data: { err: false, projectID: "abcdefghij" } }; });
    const permit = issueExecutionPermit(await network.describeActions([call]));
    const result = await actualInvokeTools([call], "current-session-cookie", permit);
    assert.equal(result.failed_tools, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.deepEqual(requests[0].data, { title: "Biology", visibility: "private" });
    assert.deepEqual(requests[0].params, {});
    assert.equal(requests[0].headers.Cookie, "current-session-cookie");
    await assert.rejects(actualInvokeTools([call], "current-session-cookie", permit));
    assert.equal(requests.length, 1);
  });
  it("does not call an endpoint without an execution permit", async () => {
    const request = mock.method(axios, "request", async () => { throw new Error("Must not run"); });
    await assert.rejects(actualInvokeTools([call], "cookie"));
    assert.equal(request.mock.callCount(), 0);
  });
});


it("passes the current-page snapshot to review and logs the actual request", async () => {
  const page = { pathname: "/projects/abcdefghij", pageTitle: "Biology", routeParams: { projectID: "abcdefghij" }, visibleText: "Biology project" };
  const instance = agent("read_only", async (_actions: any, evidence: any, onTrace: any) => {
    assert.deepEqual(evidence.page_context, page);
    onTrace({ stage: "effects", request: { model: "gpt-6-luna", input: [{ role: "user", content: [] }], questions: [{ name: "action_0" }] }, answers: [{ choice: "read_only" }], evaluations: [{ effectiveChoice: "read_only", reason: "model_choice" }], usage: { input_tokens: 25 } });
    return { choices: ["read_only"], usage: { input_tokens: 25 } };
  });
  const response = await instance.queryWithLangGraph("Inspect this project", "session-a", undefined, "user-a", undefined, undefined, page);
  const step = response.steps.find(step => step.toolType === "review")!;
  assert.equal(step.input?.model, "gpt-6-luna");
  assert.ok(step.input?.questions);
  assert.match(step.outputPreview || "", /model_choice/);
  assert.equal(response.tokenUsage.promptTokens, 25);
});

function scriptedAgent(reviewer: any, replies: (InstanceType<typeof AIMessage> | ((messages: any[], tools: any[]) => InstanceType<typeof AIMessage>))[]) {
  const instance = new AgentService(reviewer);
  (instance as any).llm = { bindTools: (tools: any[]) => ({ invoke: async (messages: any[]) => {
    modelCalls++;
    const reply = replies.shift();
    assert.ok(reply, "Unexpected model retry");
    return typeof reply === "function" ? reply(messages, tools) : reply;
  } }) };
  return instance;
}
function propose(params = call.tool_params, id = "proposal-1", intent = call.intent) {
  return new AIMessage({ content: "", tool_calls: [{ id, name: "invoke_tools", args: { tool_calls: [{ ...call, intent, tool_params: params }] }, type: "tool_call" }] });
}

describe("review recovery without bypassing approval", () => {
  it("revises once, reviews new arguments, and still waits for Yes", async () => {
    const reviewed: any[] = [];
    const instance = scriptedAgent(async (actions: any[]) => {
      reviewed.push(actions);
      return { choices: [reviewed.length === 1 ? "unrequested_changes" : "requires_approval"], stage: "alignment" };
    }, [
      propose({ title: "Biology", visibility: "public" }),
      (messages, tools) => {
        assert.ok(tools.length);
        const feedback = messages.at(-1);
        assert.equal(feedback.tool_call_id, "proposal-1");
        assert.equal(JSON.parse(feedback.content).executed, false);
        assert.equal(executions, 0);
        return propose(call.tool_params, "proposal-2");
      }, new AIMessage("Created Biology."),
    ]);
    const first = await start(instance);
    assert.equal(reviewed.length, 2); assert.equal(executions, 0);
    assert.equal(first.approval?.status, "pending");
    assert.deepEqual(first.approval?.actions[0].parameters, call.tool_params);
    assert.equal(approvals[0].state.reviewRevisionAttempts, 1);
    await instance.resolveApproval(first.approval!.id, true, "user-a");
    assert.equal(executions, 1); assert.equal(reviewed.length, 2);
  });
  it("does not review the same rejected arguments again even when intent changes", async () => {
    let reviews = 0;
    const instance = scriptedAgent(async () => { reviews++; return { choices: ["unrequested_changes"], stage: "alignment" }; }, [
      propose(), propose(call.tool_params, "proposal-2", "A different intent"),
      (_messages, tools) => { assert.deepEqual(tools, []); return new AIMessage("Should Biology be private or public?"); },
    ]);
    const result = await start(instance);
    assert.equal(reviews, 1); assert.match(result.response, /Should Biology be private or public\?/);
    assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("allows only one correction, then asks clarification after a second mismatch", async () => {
    let reviews = 0;
    const instance = scriptedAgent(async () => { reviews++; return { choices: ["unrequested_changes"], stage: "alignment" }; }, [
      propose({ title: "Biology", visibility: "public" }), propose(),
      (_messages, tools) => { assert.deepEqual(tools, []); return new AIMessage("What title and visibility do you want for the new project?"); },
    ]);
    const result = await start(instance);
    assert.equal(reviews, 2); assert.equal(modelCalls, 3);
    assert.match(result.response, /What title and visibility/);
    assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("uncertain alignment asks a focused question without an automatic correction", async () => {
    const instance = scriptedAgent(async () => ({ choices: ["unclear"], stage: "alignment" }), [
      propose(), (_messages, tools) => { assert.deepEqual(tools, []); return new AIMessage("Which project should I rename to Biology?"); },
    ]);
    const result = await start(instance);
    assert.match(result.response, /Which project should I rename/);
    assert.equal(modelCalls, 2); assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("an unexpected tool call during clarification cannot execute or trigger approval", async () => {
    const instance = scriptedAgent(async () => ({ choices: ["unclear"], stage: "alignment" }), [propose(), propose()]);
    const result = await start(instance);
    assert.match(result.response, /Which item should I change/);
    assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("unknown effects and unavailable review stop with distinct messages and no retries", async () => {
    const unknown = await start(scriptedAgent(async () => ({ choices: ["unclear"], stage: "effects" }), [propose()]));
    assert.match(unknown.response, /determine whether this tool changes data/);
    const unavailable = await start(scriptedAgent(async () => { throw new Error("offline"); }, [propose()]), "session-b");
    assert.match(unavailable.response, /review couldn't complete/);
    assert.equal(modelCalls, 2); assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("blocks all tool siblings and supplies paired feedback before correction", async () => {
    const batch = propose();
    batch.tool_calls!.push({ id: "schema-sibling", name: "get_tool_info", args: { tool_requests: [] }, type: "tool_call" });
    const instance = scriptedAgent(async () => ({ choices: ["unrequested_changes"], stage: "alignment" }), [batch,
      (messages) => {
        const feedback = messages.slice(-2);
        assert.deepEqual(feedback.map(m => m.tool_call_id), ["proposal-1", "schema-sibling"]);
        assert.ok(feedback.every(m => JSON.parse(m.content).executed === false));
        return new AIMessage("Which visibility should I use?");
      },
    ]);
    const result = await start(instance);
    assert.equal(result.response, "Which visibility should I use?");
    assert.equal(executions, 0); assert.equal(approvals.length, 0);
  });
  it("extracts Responses-API block array questions during clarification", async () => {
    const instance = scriptedAgent(async () => ({ choices: ["unclear"], stage: "alignment" }), [
      propose(),
      (_messages, tools) => {
        assert.deepEqual(tools, []);
        return new AIMessage({ content: [{ type: "text", text: "Did you mean Ethan AI Test Book 3 instead of Text Book 3?" }] as any });
      },
    ]);
    const result = await start(instance);
    assert.match(result.response, /Did you mean Ethan AI Test Book 3/);
    assert.equal(executions, 0);
  });
});

describe("checklist approval lifecycle", () => {
  const plan = { title: "Set up project", items: [
    { id: "create", label: "Create project", tool_name: "projects_create_project", server_name: "Projects MCP" },
    { id: "invite", label: "Add Jake", tool_name: "projects_invite_member", server_name: "Projects MCP" },
  ] };
  function plannedAgent() {
    mock.method(network, "isLocalToolEnabled", () => ({ enabled: true }));
    const service = new AgentService(async (actions: any[]) => ({ choices: actions.map(() => "requires_approval"), usage: {} }) as any);
    (service as any).llm = { bindTools: () => ({ invoke: async (messages: any[]) => {
      const last = messages.at(-1);
      if (last._getType() !== "tool") return new AIMessage({ content: "", tool_calls: [{ id: "plan", name: "create_checklist", args: plan, type: "tool_call" }] });
      if (last.name === "create_checklist") return new AIMessage({ content: "", tool_calls: [{ id: "execute", name: "invoke_tools", args: { tool_calls: plan.items.map(item => ({ ...call, tool_name: item.tool_name, checklist_item_id: item.id })) }, type: "tool_call" }] });
      return new AIMessage("Check the recorded results.");
    } }) };
    return service;
  }
  it("persists pending items, streams partial results after approval, and never replays a completed approval", async () => {
    const service = plannedAgent();
    const first = await start(service);
    assert.ok(first.steps?.some(step => step.toolName === "create_checklist" && step.serverName === "Local Tools" && step.status === "completed"));
    assert.deepEqual(first.checklist?.items.map(item => item.status), ["waiting_approval", "waiting_approval"]);
    assert.equal(executions, 0);
    assert.equal(approvals[0].state.checklist.id, first.checklist?.id);
    mock.method(network, "invokeTools", async (calls: any[], _cookie: any, permit: any) => {
      consumeExecutionPermit(permit, await network.describeActions(calls)); executions += calls.length;
      return { tool_results: calls.map((call, index) => ({ tool_name: call.tool_name, is_error: index === 1 })) };
    });
    const events: any[] = [];
    const result = await service.resolveApproval(first.approval!.id, true, "user-a", undefined, event => events.push(event));
    assert.deepEqual(result.checklist?.items.map(item => item.status), ["completed", "failed"]);
    assert.ok(events.some(event => event.type === "checklist" && event.checklist.items[0].status === "running"));
    assert.ok(events.some(event => event.type === "status" && event.status === "Applying approved changes…"));
    assert.ok(events.some(event => event.type === "status" && event.status === "Saving conversation…"));
    assert.deepEqual(histories[0].messages.at(-1).checklist, result.checklist);
    await service.resolveApproval(first.approval!.id, true, "user-a"); assert.equal(executions, 2);
  });
  it("denying the approval cancels the pending checklist without execution", async () => {
    const service = plannedAgent(); const first = await start(service);
    const denied = await service.resolveApproval(first.approval!.id, false, "user-a");
    assert.deepEqual(denied.checklist?.items.map(item => item.status), ["cancelled", "cancelled"]);
    assert.equal(executions, 0);
  });
});

it("a clarified request produces an approval card and still cannot execute from a typed yes", async () => {
  histories.push({ sessionId: "session-a", userId: "user-a", is_deleted: false, messages: [
    { role: "user", content: "Create a private project called Biology NOW" },
    { role: "agent", content: "Should the name include NOW?" },
    { role: "user", content: "Yes, Biology NOW" },
    { role: "agent", content: "Use that exact name?" },
  ] });
  let reviews = 0;
  const instance = agent("requires_approval", async (actions: any[], evidence: any) => {
    reviews++;
    assert.equal(evidence.user_request, "yes");
    assert.ok(evidence.conversation.some((m: any) => m.role === "human" && m.content === "Yes, Biology NOW"));
    assert.equal(actions[0].call.tool_params.title, "Biology NOW");
    return { choices: ["requires_approval"], stage: "alignment" };
  });
  (instance as any).llm = { bindTools: () => ({ invoke: async () => new AIMessage({ content: "", tool_calls: [{ id: "clarified", name: "invoke_tools", args: { tool_calls: [{ ...call, tool_params: { title: "Biology NOW", visibility: "private" } }] }, type: "tool_call" }] }) }) };
  const result = await instance.queryWithLangGraph("yes", "session-a", undefined, "user-a");
  assert.equal(reviews, 1);
  assert.equal(result.approval?.status, "pending");
  assert.equal(executions, 0);
  assert.equal(approvals.length, 1);
});

describe("mixed read and write batches", () => {
  function mixed(afterChanges = false, writeOutcome = { is_error: false, http_status: 200 }) {
    const run: string[] = [];
    const rename = { tool_name: "projects_rename", server_name: "Projects MCP", intent: "Rename to A Sample Text", tool_params: { projectID: "abc123", title: "A Sample Text" }, checklist_item_id: "rename" };
    const members = { tool_name: "projects_members", server_name: "Projects MCP", intent: "List members", tool_params: { projectID: "abc123" }, checklist_item_id: "members", ...(afterChanges ? { after_changes: true } : {}) };
    mock.method(network, "isLocalToolEnabled", () => ({ enabled: true }));
    // Real describeActions returns normalized copies, not the original call objects.
    mock.method(network, "describeActions", async (calls: any[]) => calls.map(call => ({ call: structuredClone(call), definition: { name: call.tool_name, description: definition, method: call.tool_name === rename.tool_name ? "PATCH" : "GET", route: "/project", input_schema: {} } })));
    mock.method(network, "invokeTools", async (calls: any[], _cookie: any, permit: any) => {
      consumeExecutionPermit(permit, await network.describeActions(calls));
      run.push(...calls.map(call => call.tool_name));
      return { tool_results: calls.map(call => ({ tool_name: call.tool_name, server_name: call.server_name,
        ...(call.tool_name === rename.tool_name ? writeOutcome : { is_error: false, http_status: 200 }),
        query_response: JSON.stringify(call.tool_name === members.tool_name ? { members: [{ name: "Jake", role: "editor" }] } : { title: "A Sample Text" }),
      })) };
    });
    const service = new AgentService(async (actions: any[]) => ({ choices: actions.map(action => action.call.tool_name === rename.tool_name ? "requires_approval" : "read_only"), usage: {} }) as any);
    let turn = 0;
    (service as any).llm = { bindTools: (tools: any[]) => ({ invoke: async (messages: any[]) => {
      turn++;
      if (turn === 1) return new AIMessage({ content: "", tool_calls: [{ id: "plan-mixed", name: "create_checklist", type: "tool_call", args: { title: "Rename and list members", items: [rename, members].map(call => ({ id: call.checklist_item_id, label: call.intent, tool_name: call.tool_name, server_name: call.server_name })) } }] });
      if (turn === 2) return new AIMessage({ content: "", tool_calls: [
        { id: "rename-call", name: "invoke_tools", type: "tool_call", args: { tool_calls: [rename] } },
        { id: "members-call", name: "invoke_tools", type: "tool_call", args: { tool_calls: [members] } },
      ] });
      if (!tools.length) {
        const result = messages.find(message => message.tool_call_id === "members-call");
        assert.match(String(result?.content), /Jake/);
        return new AIMessage("Jake is an editor. Review the rename below.");
      }
      return new AIMessage("Check the confirmed results.");
    } }) };
    return { service, run };
  }
  it("runs and summarizes independent reads, approves only writes, and never replays reads", async () => {
    const { service, run } = mixed();
    const first = await start(service);
    assert.deepEqual(run, ["projects_members"]);
    assert.match(first.response, /Jake is an editor/);
    assert.deepEqual(first.approval?.actions.map(action => action.toolName), ["projects_rename"]);
    assert.deepEqual(first.checklist?.items.map(item => item.status), ["waiting_approval", "completed"]);
    await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.deepEqual(run, ["projects_members", "projects_rename"]);
    await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.equal(run.length, 2);
  });
  it("denial retains completed reads and cancels only pending changes", async () => {
    const { service, run } = mixed();
    const first = await start(service);
    const denied = await service.resolveApproval(first.approval!.id, false, "user-a");
    assert.deepEqual(run, ["projects_members"]);
    assert.deepEqual(denied.checklist?.items.map(item => item.status), ["cancelled", "completed"]);
  });
  it("queues a dependent read outside the card and executes it after confirmed writes", async () => {
    const { service, run } = mixed(true);
    const first = await start(service);
    assert.deepEqual(run, []);
    assert.equal(first.approval?.actions.length, 1);
    assert.deepEqual(first.checklist?.items.map(item => item.status), ["waiting_approval", "waiting_change"]);
    const result = await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.deepEqual(run, ["projects_rename", "projects_members"]);
    assert.deepEqual(result.checklist?.items.map(item => item.status), ["completed", "completed"]);
  });
  for (const outcome of [{ is_error: true, http_status: 403 }, { is_error: false, http_status: 202 }]) {
    it(`does not run dependent reads after a write returns ${outcome.http_status}`, async () => {
      const { service, run } = mixed(true, outcome);
      const first = await start(service);
      const result = await service.resolveApproval(first.approval!.id, true, "user-a");
      assert.deepEqual(run, ["projects_rename"]);
      assert.equal(result.checklist?.items[1].status, "cancelled");
    });
  }
  it("denial cancels queued reads without executing anything", async () => {
    const { service, run } = mixed(true);
    const first = await start(service);
    const result = await service.resolveApproval(first.approval!.id, false, "user-a");
    assert.deepEqual(run, []);
    assert.deepEqual(result.checklist?.items.map(item => item.status), ["cancelled", "cancelled"]);
  });
  it("does not run a queued read whose definition changed during the write", async () => {
    const { service, run } = mixed(true);
    const describe = network.describeActions.bind(network);
    mock.method(network, "describeActions", async (calls: any[]) => {
      const result = await describe(calls);
      if (run.includes("projects_rename")) for (const action of result) if (action.call.tool_name === "projects_members") action.definition.description = "Changed behavior";
      return result;
    });
    const first = await start(service);
    const result = await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.deepEqual(run, ["projects_rename"]);
    assert.equal(result.checklist?.items[1].status, "cancelled");
  });
});

describe("conversation while approval is pending", () => {
  function followup(turns: any[], reviewer?: any) {
    const service = agent("requires_approval", reviewer);
    let index = 0;
    (service as any).llm = { bindTools: () => ({ invoke: async (messages: any[]) => {
      const turn = turns[index++];
      if (turn instanceof Error) throw turn;
      if (typeof turn === "function") return turn(messages);
      return typeof turn === "string" ? new AIMessage(turn) : new AIMessage({ content: "", tool_calls: turn });
    } }) };
    return service;
  }
  const manage = (action: string) => [{ id: `manage-${action}`, name: "manage_pending_approval", args: { action }, type: "tool_call" }];
  it("answers questions while preserving the original pending card", async () => {
    const first = await start();
    const service = followup(["This will create a private Biology project. Nothing has run yet."]);
    const result = await service.queryWithLangGraph("What will this do?", "session-a", undefined, "user-a");
    assert.match(result.response, /private Biology/);
    assert.equal(result.approval, undefined);
    assert.equal(approvals[0].status, "pending");
    assert.equal(histories[0].messages[1].approval.id, first.approval!.id);
    assert.equal(histories[0].messages.length, 4);
    assert.equal(executions, 0);
  });
  it("permits a reviewed read during pending approval without changing the proposal", async () => {
    await start();
    const service = followup([[{ id: "read", name: "invoke_tools", type: "tool_call", args: { tool_calls: [{ ...call, tool_name: "projects_list_members" }] } }], "Here are the members."], async () => ({ choices: ["read_only"], usage: {} }));
    await service.queryWithLangGraph("Who are the members?", "session-a", undefined, "user-a");
    assert.equal(executions, 1);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].status, "pending");
  });
  it("blocks an attempted write from a typed yes and retains the pending card", async () => {
    await start();
    const service = followup([[{ id: "unsafe", name: "invoke_tools", type: "tool_call", args: { tool_calls: [call] } }], "Use the Approve button on the card to apply this change."]);
    const result = await service.queryWithLangGraph("yes, go ahead", "session-a", undefined, "user-a");
    assert.match(result.response, /Approve button/);
    assert.equal(executions, 0);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].status, "pending");
  });
  it("cancels from chat and rejects later clicks on the old approval", async () => {
    const first = await start();
    const events: any[] = [];
    const service = followup([manage("cancel")]);
    const result = await service.queryWithLangGraph("Cancel that", "session-a", undefined, "user-a", undefined, event => events.push(event));
    assert.match(result.response, /Cancelled/);
    assert.equal(result.approvalUpdates?.[0].approval.status, "rejected");
    assert.equal(events.find(event => event.type === "approval_update").approval.id, first.approval!.id);
    assert.equal(histories[0].messages[1].approval.status, "rejected");
    await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.equal(executions, 0);
  });
  it("replaces the exact proposal before preparing a new approval, without executing either", async () => {
    const first = await start();
    const revised = { ...call, tool_params: { ...call.tool_params, title: "Physics" } };
    const service = followup([manage("revise"), (messages: any[]) => {
      assert.match(String(messages.at(-1).content), /original_request/);
      return new AIMessage({ content: "", tool_calls: [{ id: "revised", name: "invoke_tools", type: "tool_call", args: { tool_calls: [revised] } }] });
    }]);
    const result = await service.queryWithLangGraph("Use Physics instead", "session-a", undefined, "user-a");
    assert.equal(result.approvalUpdates?.[0].approval.status, "superseded");
    assert.notEqual(result.approval?.id, first.approval!.id);
    assert.equal(result.approval?.actions[0].parameters.title, "Physics");
    assert.equal(histories[0].messages[1].approval.status, "superseded");
    assert.equal(approvals[0].status, "superseded");
    assert.equal(approvals[1].status, "pending");
    await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.equal(executions, 0);
  });
  it("keeps the old proposal disabled if replacement generation fails", async () => {
    const first = await start();
    const service = followup([manage("revise"), new Error("model offline")]);
    const events: any[] = [];
    await assert.rejects(service.queryWithLangGraph("Change the title", "session-a", undefined, "user-a", undefined, event => events.push(event)), /model offline/);
    assert.equal(events.find(event => event.type === "approval_update").approval.status, "superseded");
    assert.equal(approvals[0].status, "superseded");
    await service.resolveApproval(first.approval!.id, true, "user-a");
    assert.equal(executions, 0);
  });
  it("cannot revise an approval claimed concurrently by another request", async () => {
    const first = await start();
    const service = followup([() => { approvals[0].status = "running"; return new AIMessage({ content: "", tool_calls: manage("revise") }); }]);
    const result = await service.queryWithLangGraph("Use Physics instead", "session-a", undefined, "user-a");
    assert.match(result.response, /already been handled/);
    assert.equal(approvals[0].approvalId, first.approval!.id);
    assert.equal(approvals[0].status, "running");
    assert.equal(approvals.length, 1);
    assert.equal(executions, 0);
  });
  it("brings the exact pending approval forward, preserves expiry, and disables every older copy", async () => {
    const first = await start();
    const snapshot = structuredClone(approvals[0]);
    const service = followup([manage("show"), manage("show"), "Created Biology."]);
    const shown = await service.queryWithLangGraph("I can't see the approval card. Show it again", "session-a", undefined, "user-a");
    assert.notEqual(shown.approval?.id, first.approval?.id);
    assert.deepEqual(shown.approval?.actions, first.approval?.actions);
    assert.equal(shown.approval?.expiresAt, first.approval?.expiresAt);
    assert.deepEqual(approvals[0].state, snapshot.state);
    assert.equal(approvals[0].fingerprint, snapshot.fingerprint);
    assert.equal(approvals.length, 1);
    assert.equal(shown.approvalUpdates?.[0].approval.status, "moved");
    assert.equal(histories[0].messages[1].approval.status, "moved");
    assert.equal(histories[0].messages.at(-1).approval.id, shown.approval?.id);
    assert.equal(executions, 0);
    await assert.rejects(service.resolveApproval(first.approval!.id, true, "user-a"), /unavailable/);
    const shownAgain = await service.queryWithLangGraph("Bring it here again", "session-a", undefined, "user-a");
    assert.notEqual(shownAgain.approval?.id, shown.approval?.id);
    assert.equal(shownAgain.approval?.expiresAt, first.approval?.expiresAt);
    await assert.rejects(service.resolveApproval(shown.approval!.id, true, "user-a"), /unavailable/);
    await service.resolveApproval(shownAgain.approval!.id, true, "user-a");
    await service.resolveApproval(shownAgain.approval!.id, true, "user-a");
    assert.equal(executions, 1);
  });
  it("does not redisplay an approval that expires or starts running during the request", async () => {
    await start();
    const service = followup([() => { approvals[0].status = "running"; return new AIMessage({ content: "", tool_calls: manage("show") }); }]);
    const result = await service.queryWithLangGraph("Show the approval again", "session-a", undefined, "user-a");
    assert.equal(result.approval, undefined);
    assert.match(result.response, /already been handled/);
    assert.equal(approvals[0].status, "running");
    assert.equal(executions, 0);
  });
  for (const status of ["pending", "expired"]) {
    it(`refreshes an expired ${status} proposal through reads and a new review before approval`, async () => {
      const first = await start();
      approvals[0].expiresAt = new Date(0);
      approvals[0].card.expiresAt = new Date(0).toISOString();
      approvals[0].status = status;
      definition = "Current tool definition";
      const write = [{ id: "new-write", name: "invoke_tools", type: "tool_call", args: { tool_calls: [call] } }];
      const read = [{ id: "fresh-read", name: "invoke_tools", type: "tool_call", args: { tool_calls: [{ ...call, tool_name: "projects_get_details" }] } }];
      let reviews = 0;
      // The first write attempt deliberately skips the required refresh.
      const service = followup([manage("show"), write, read, [{ ...write[0], id: "reviewed-write" }]], async (actions: any[]) => {
        reviews++;
        return { choices: actions.map(action => action.call.tool_name === "projects_get_details" ? "read_only" : "requires_approval"), usage: {} };
      });
      const result = await service.queryWithLangGraph("Show the approval card again", "session-a", undefined, "user-a");
      assert.equal(executions, 1, "only the fresh read ran");
      assert.equal(reviews, 3);
      assert.notEqual(result.approval?.id, first.approval?.id);
      assert.equal(result.approval?.status, "pending");
      assert.ok(Date.parse(result.approval!.expiresAt) > Date.now());
      assert.equal(approvals[0].status, "superseded");
      assert.notEqual(approvals[1].fingerprint, approvals[0].fingerprint);
      assert.deepEqual(result.approval?.actions, first.approval?.actions);
      await service.resolveApproval(first.approval!.id, true, "user-a");
      assert.equal(executions, 1, "the expired original cannot run");
    });
  }
  it("does not mint a fresh approval when the current-state lookup fails", async () => {
    await start(); approvals[0].expiresAt = new Date(0);
    mock.method(network, "invokeTools", async (calls: any[], _cookie: any, permit: any) => {
      consumeExecutionPermit(permit, await network.describeActions(calls)); executions += calls.length;
      return { tool_results: calls.map(call => ({ tool_name: call.tool_name, is_error: true, http_status: 503 })) };
    });
    const service = followup([manage("show"), [{ id: "read", name: "invoke_tools", type: "tool_call", args: { tool_calls: [{ ...call, tool_name: "get_current_project" }] } }], [{ id: "write", name: "invoke_tools", type: "tool_call", args: { tool_calls: [call] } }], "The current project could not be checked. No new approval is ready."], async (actions: any[]) => ({ choices: actions.map(action => action.call.tool_name === "get_current_project" ? "read_only" : "requires_approval"), usage: {} }));
    const result = await service.queryWithLangGraph("Show it again", "session-a", undefined, "user-a");
    assert.equal(result.approval, undefined);
    assert.equal(executions, 1);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].status, "superseded");
  });
  it("refreshes when expiry occurs between checking and moving the card", async () => {
    await start();
    const update = Approval.findOneAndUpdate.bind(Approval);
    mock.method(Approval, "findOneAndUpdate", (filter: any, change: any) => {
      if (change.$set?.card) approvals[0].expiresAt = new Date(0);
      return update(filter, change);
    });
    const service = followup([manage("show"), [{ id: "read", name: "invoke_tools", type: "tool_call", args: { tool_calls: [{ ...call, tool_name: "get_current_project" }] } }], [{ id: "write", name: "invoke_tools", type: "tool_call", args: { tool_calls: [call] } }]], async (actions: any[]) => ({ choices: actions.map(action => action.call.tool_name === "get_current_project" ? "read_only" : "requires_approval"), usage: {} }));
    const result = await service.queryWithLangGraph("Bring the card here", "session-a", undefined, "user-a");
    assert.equal(result.approval?.status, "pending");
    assert.ok(Date.parse(result.approval!.expiresAt) > Date.now());
    assert.equal(result.approvalUpdates?.[0].approval.status, "superseded");
    assert.equal(executions, 1, "only a fresh read ran");
  });
  it("does not resurrect an older expired proposal after a newer one was cancelled", async () => {
    await start(); approvals[0].expiresAt = new Date(0);
    approvals.push({ ...structuredClone(approvals[0]), approvalId: "newer-cancelled", status: "rejected" });
    const service = followup(["The latest proposal was cancelled. Tell me what you would like to do next."]);
    const result = await service.queryWithLangGraph("Where is the card?", "session-a", undefined, "user-a");
    assert.equal(result.approval, undefined);
    assert.equal(approvals.length, 2);
    assert.equal(executions, 0);
  });
});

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
const query = (value: any): any => ({ select: () => query(value), lean: async () => value, then: (yes: any, no: any) => Promise.resolve(value).then(yes, no) });
function matches(record: any, filter: any): boolean {
  return Object.entries(filter).every(([key, value]: any) => key === "$or" ? value.some((part: any) => matches(record, part)) : value && typeof value === "object" && !(value instanceof Date) ? ("$eq" in value ? record[key] === value.$eq : "$ne" in value ? record[key] !== value.$ne : "$gt" in value ? record[key] > value.$gt : true) : record[key] === value);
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
  mock.method(Approval, "findOne", (f: any) => query(approvals.find(r => matches(r, f)) || null));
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

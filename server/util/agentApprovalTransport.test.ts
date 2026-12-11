import { it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";

process.env.OPENAI_API_KEY = "test-not-a-real-key";
process.env.QDRANT_URL = "http://127.0.0.1:1";
const { default: middleware } = await import("../middleware.js");
const { AgentApprovalValidator } = await import("../api/validators/kb.js");
const { default: kb } = await import("../api/kb.js");
const { agentService } = await import("../api/services/agent.js");

afterEach(() => mock.restoreAll());

function request(query: unknown = {}) {
  return {
    query, params: { approvalId: "ae2827fb-fadf-4419-a80a-f8bf1fe65881" },
    body: { approved: true }, headers: { cookie: "session-cookie" },
    user: { decoded: { uuid: "user-a" } },
  } as any;
}

function response() {
  return {
    statusCode: 200, headersSent: false, writableEnded: false, destroyed: false,
    headers: {} as Record<string, string>, chunks: [] as string[], body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    setHeader(name: string, value: string) { this.headers[name] = value; },
    flushHeaders() { this.headersSent = true; },
    write(chunk: string) { this.chunks.push(chunk); },
    send(body: unknown) { this.body = body; return this; },
    end() { this.writableEnded = true; return this; },
  };
}

for (const stream of [undefined, "false", "true"]) {
  it(`preserves approval transport through validation (stream=${stream})`, async () => {
    const req = request(stream === undefined ? {} : { stream });
    const res = response();
    let nextCalled = false;
    await middleware.validateZod(AgentApprovalValidator)(req, res as any, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.deepEqual(req.query, stream === undefined ? {} : { stream });
    const resolve = mock.method(agentService, "resolveApproval", async (...[_id, _approved, _user, _cookie, onStep]: Parameters<typeof agentService.resolveApproval>) => {
      if (onStep) onStep({ type: "status", status: "Working" });
      return { response: "Done", tokenUsage: { total_tokens: 123 } } as any;
    });
    await kb.resolveAgentApprovalHandler(req, res as any);
    assert.equal(resolve.mock.callCount(), 1);
    assert.deepEqual(resolve.mock.calls[0].arguments.slice(0, 4), [req.params.approvalId, true, "user-a", "session-cookie"]);
    if (stream === "true") {
      assert.match(res.headers["Content-Type"], /text\/event-stream/);
      const events = res.chunks.map(chunk => JSON.parse(chunk.slice(6).trim()));
      assert.deepEqual(events.map(event => event.type), ["status", "done"]);
      assert.equal(events[1].response, "Done");
      assert.equal(events[1].tokenUsage, undefined);
      assert.equal(res.writableEnded, true);
    } else {
      assert.deepEqual(res.body, { err: false, response: "Done" });
      assert.equal(res.chunks.length, 0);
    }
  });
}

it("handles an absent query object and service rejection without an unhandled rejection", async () => {
  const req = request();
  delete req.query;
  const res = response();
  mock.method(agentService, "resolveApproval", async () => { throw new Error("Approval expired"); });
  await kb.resolveAgentApprovalHandler(req, res as any);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.err, true);
});

it("rejects malformed stream flags before resolving an approval", async () => {
  const req = request({ stream: ["true", "false"] });
  const res = response();
  let nextCalled = false;
  await middleware.validateZod(AgentApprovalValidator)(req, res as any, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 400);
});

it("returns actionable 503 responses for unavailable capabilities and network switches", async () => {
  const { mcpNetworkManager } = await import("../mcp/index.js");
  const { ToolNetworkUnavailableError } = await import("../mcp/network-unavailable.js");
  mock.method(mcpNetworkManager, "ensureSynced", async () => { throw new ToolNetworkUnavailableError(new Error("connection reset")); });
  for (const handler of [kb.getAgentCapabilitiesHandler, kb.getAgentNetworkHandler, kb.toggleAgentNetworkServerHandler, kb.toggleAgentNetworkToolHandler]) {
    const req = request();
    req.body = { serverName: "Local Tools", toolName: "read_current_screen", enabled: true };
    const res = response();
    await handler(req, res as any);
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["Retry-After"], "5");
    assert.equal(res.body.code, "TOOL_NETWORK_UNAVAILABLE");
    assert.match(res.body.errMsg, /refresh/);
    if (handler === kb.getAgentCapabilitiesHandler) {
      assert.equal(res.body.screenSharing.enabled, false);
      assert.equal(res.body.attachments.enabled, false);
    }
  }
});

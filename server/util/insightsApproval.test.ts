import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.OPENAI_API_KEY ||= "test-only-not-a-real-key";
const { decideInsightsProposal } = await import("../api/services/insights-agent.js");
const { InsightsAgentProposal, InsightsAgentSession } = await import("../models/insightsagent.js");
const { mcpNetworkManager } = await import("../mcp/index.js");

afterEach(() => mock.restoreAll());
function candidate(status = "applying") {
  return { proposalId: "proposal", ownerId: "admin", sessionId: "session", status,
    draft: { endpointId: "missing-in-unit-test", name: "books_create_book", serverName: "Books MCP" },
    endpointFingerprint: "fingerprint", expiresAt: new Date(Date.now() + 10000), save: async () => {} } as any;
}
describe("Insights tool approval boundary", () => {
  it("claims only the owner's pending, unexpired proposal and registers the stored definition", async () => {
    const proposal = candidate();
    mock.method(InsightsAgentProposal, "findOneAndUpdate", async (query: any, update: any) => {
      assert.equal(query.ownerId, "admin"); assert.deepEqual(query.status.$in, ["pending", "failed"]);
      assert.ok(query.expiresAt.$gt instanceof Date); assert.equal(update.$set.status, "applying");
      return proposal;
    });
    const register = mock.method(mcpNetworkManager, "registerApprovedTool", async (...args: any[]) => {
      assert.deepEqual(args, [proposal.draft, "fingerprint", "proposal", "admin"]);
      return { name: "books_create_book", serverName: "Books MCP", method: "POST", route: "/commons/book" };
    });
    mock.method(InsightsAgentSession, "updateOne", async () => ({} as any));
    const result = await decideInsightsProposal("admin", "proposal", true);
    assert.equal(result.status, "approved"); assert.equal(register.mock.callCount(), 1);
  });
  it("denial never registers or executes anything", async () => {
    mock.method(InsightsAgentProposal, "findOneAndUpdate", async (_query: any, update: any) => {
      assert.equal(update.$set.status, "rejected"); return candidate("rejected");
    });
    const register = mock.method(mcpNetworkManager, "registerApprovedTool", async () => { throw new Error("Must not run"); });
    assert.equal((await decideInsightsProposal("admin", "proposal", false)).status, "rejected");
    assert.equal(register.mock.callCount(), 0);
  });
  it("rejects foreign, expired or concurrently claimed proposals", async () => {
    mock.method(InsightsAgentProposal, "findOneAndUpdate", async () => null);
    mock.method(InsightsAgentProposal, "findOne", () => ({ lean: async () => null } as any));
    const register = mock.method(mcpNetworkManager, "registerApprovedTool", async () => { throw new Error("Must not run"); });
    await assert.rejects(decideInsightsProposal("different-admin", "proposal", true), /expired|not yours/);
    assert.equal(register.mock.callCount(), 0);
  });
  it("replayed approvals return the recorded result without a second write", async () => {
    mock.method(InsightsAgentProposal, "findOneAndUpdate", async () => null);
    mock.method(InsightsAgentProposal, "findOne", () => ({ lean: async () => candidate("approved") } as any));
    const register = mock.method(mcpNetworkManager, "registerApprovedTool", async () => { throw new Error("Must not run"); });
    assert.equal((await decideInsightsProposal("admin", "proposal", true)).status, "approved");
    assert.equal(register.mock.callCount(), 0);
  });
  it("reports registration failure instead of claiming the tool was created", async () => {
    const proposal = candidate();
    mock.method(InsightsAgentProposal, "findOneAndUpdate", async () => proposal);
    mock.method(mcpNetworkManager, "registerApprovedTool", async () => { throw new Error("Endpoint changed since proposal"); });
    const result = await decideInsightsProposal("admin", "proposal", true);
    assert.equal(result.status, "failed"); assert.match(result.error!, /Endpoint changed/);
  });
  it("all admin routes use authenticated superadmin middleware", () => {
    const source = readFileSync(new URL("../api.js", import.meta.url), "utf8");
    assert.match(source, /const insightsAdminAuth = \[authAPI.verifyRequest, authAPI.getUserAttributes, authAPI.checkHasRoleMiddleware\("libretexts", "superadmin", true\)\]/);
    const routes = source.split("\n").filter(line => line.includes('router.route("/agent/admin/'));
    assert.equal(routes.length, 6);
    assert.ok(routes.every(line => line.includes("...insightsAdminAuth")));
  });
});

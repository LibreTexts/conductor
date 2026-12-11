import { afterEach, it, mock } from "node:test";
import assert from "node:assert/strict";
process.env.OPENAI_API_KEY ||= "test-only-not-a-real-key";
const { AgentService } = await import("../api/services/agent.js");
const { default: History } = await import("../models/agenthistory.js");
const { default: User } = await import("../models/user.js");
afterEach(() => mock.restoreAll());
const chain = (value: any): any => ({ sort: () => chain(value), limit: () => chain(value), lean: async () => value });
it("includes a requested old session beyond the latest 200, bound to the chosen instructor", async () => {
  const date = new Date("2026-12-01T00:00:00Z");
  const makeSession = (sessionId: string) => ({ sessionId, userId: "target-user", is_deleted: false,
    messages: [{ role: "user", content: "Hello", timestamp: date }], metadata: { totalQueries: 1, lastActivity: date }, createdAt: date, updatedAt: date });
  const find = mock.method(History, "find", (_query: any) => chain(Array.from({ length: 201 }, (_, i) => makeSession(`recent-${i}`))));
  const findOld = mock.method(History, "findOne", (_query: any) => chain(makeSession("old-session")));
  mock.method(User, "find", () => chain([]));
  const result = await new AgentService().getAllAnalytics("target-user", "old-session");
  assert.equal((find.mock.calls[0].arguments[0] as any).userId, "target-user");
  assert.deepEqual(findOld.mock.calls[0].arguments[0], { sessionId: "old-session", userId: "target-user" });
  assert.equal(result.sessions.length, 200);
  assert.ok(result.sessions.some(session => session.sessionId === "old-session"));
  assert.ok(result.sessions.every(session => session.userId === "target-user"));
  assert.equal(result.summary.hasMoreSessions, true);
});

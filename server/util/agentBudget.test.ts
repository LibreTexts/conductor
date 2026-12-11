import { it, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import User from "../models/user.js";
import Usage from "../models/agentusageevent.js";
import { budgetMonth, monthlyBennyUsage, reconcileBennyBudget } from "./agentBudget.js";
import { requireBennyAccess, updateBennyAccess, accessInput } from "../api/agent-access.js";
import { recordAgentUsageEvent, getAggregatedUsageCosts } from "../api/services/agent-usage.js";
import { extractResponsesUsage } from "./agentPricing.js";

const uuid = "1bb3d4dc-f993-4ddf-b46a-77aa178ee020";
let account: any, events: any[], lastPipeline: any[];
const originalDb = Usage.db;
const now = new Date("2026-12-08T12:00:00Z");
const response = () => ({ statusCode: 200, body: undefined as any, status(n: number) { this.statusCode = n; return this; }, send(body: any) { this.body = body; return this; } });
function matches(filter: any) {
  return Object.entries(filter).every(([key, value]: any) => {
    const actual = key.split(".").reduce((obj: any, part: string) => obj?.[part], account);
    return value && typeof value === "object" ? "$ne" in value ? actual !== value.$ne : actual === value.$eq : actual === value;
  });
}
beforeEach(() => {
  account = { uuid, bennyAccess: { suspended: false } }; events = [];
  mock.method(User, "findOne", () => ({ lean: async () => structuredClone(account) }) as any);
  mock.method(User, "updateOne", async (filter: any, update: any) => {
    if (!matches(filter)) return { matchedCount: 0 } as any;
    for (const [key, value] of Object.entries(update.$set)) account.bennyAccess[key.split(".")[1]] = value;
    return { matchedCount: 1 } as any;
  });
  mock.method(User, "findOneAndUpdate", (_filter: any, update: any) => {
    account.bennyAccess = update.$set.bennyAccess;
    return { lean: async () => structuredClone(account) } as any;
  });
  mock.method(Usage, "aggregate", async (pipeline: any[]) => {
    lastPipeline = pipeline;
    const match = pipeline[0].$match;
    const selected = events.filter(e => e.userId === match.userId && e.createdAt >= match.createdAt.$gte && e.createdAt < match.createdAt.$lt && e.createdAt <= match.createdAt.$lte);
    return [{ costUsd: selected.reduce((sum, e) => sum + (e.costStatus === "priced" ? e.costUsd : 0), 0), tokens: selected.reduce((sum, e) => sum + e.inputTokens + e.outputTokens + (e.audioInputTokens || 0) + (e.audioOutputTokens || 0) + (e.imageInputTokens || 0), 0), calls: selected.length }];
  });
});
afterEach(() => { (Usage as any).db = originalDb; mock.restoreAll(); });

it("counts this month's complete ledger across sessions, excludes future/other-user events, and does not double-count cached tokens", async () => {
  const event = { userId: uuid, costUsd: 5, costStatus: "priced", inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, createdAt: now };
  events = [
    { ...event, sessionId: "session-a" }, { ...event, sessionId: "deleted-session-b", surface: "voice_speak", audioOutputTokens: 50 },
    { ...event, userId: "someone-else" }, { ...event, createdAt: new Date("2026-11-30T23:59:59Z") },
    { ...event, createdAt: new Date("2026-12-09T00:00:00Z") },
  ];
  assert.deepEqual(await monthlyBennyUsage(uuid, now), { costUsd: 10, tokens: 290, calls: 2 });
  assert.equal(lastPipeline[0].$match.sessionId, undefined);
  assert.equal(budgetMonth(new Date("2027-01-01T00:00:00Z")).key, "2027-01");
  assert.equal(budgetMonth(now).end.toISOString(), "2027-01-01T00:00:00.000Z");
});

it("suspends exactly at $10 and above, but not below", async () => {
  assert.equal((await reconcileBennyBudget(uuid, 9.9999, now))?.bennyAccess?.suspended, false);
  const suspended = await reconcileBennyBudget(uuid, 10, now);
  assert.equal(suspended?.bennyAccess?.suspended, true);
  assert.equal(suspended?.bennyAccess?.source, "monthly_budget");
  assert.match(suspended!.bennyAccess!.reason, /\$10.*2026-12/);
  assert.equal((await reconcileBennyBudget(uuid, 12, now))?.bennyAccess?.suspended, true);
});

it("rolls automatic suspensions over to a fresh month but preserves manual suspensions", async () => {
  await reconcileBennyBudget(uuid, 10, now);
  assert.equal((await reconcileBennyBudget(uuid, 0, new Date("2027-01-01T00:00:00Z")))?.bennyAccess?.suspended, false);
  account.bennyAccess = { suspended: true, source: "manual", reason: "Repeated spam" };
  const manual = await reconcileBennyBudget(uuid, 12, new Date("2027-01-01T00:00:00Z"));
  assert.equal(manual?.bennyAccess?.suspended, true);
  assert.equal(manual?.bennyAccess?.reason, "Repeated spam");
});

it("admin restoration waives only the current month and manual reasons are required", async () => {
  await reconcileBennyBudget(uuid, 10, now);
  const res = response();
  await updateBennyAccess({ params: { userId: uuid }, body: { suspended: false, reason: "Approved extra work" }, user: { decoded: { uuid: "admin" } } } as any, res as any);
  const actualNow = new Date();
  assert.equal(res.body.access.budgetOverrideMonth, budgetMonth(actualNow).key);
  assert.equal((await reconcileBennyBudget(uuid, 15, actualNow))?.bennyAccess?.suspended, false);
  const nextMonth = budgetMonth(actualNow).end;
  assert.equal((await reconcileBennyBudget(uuid, 10, nextMonth))?.bennyAccess?.suspended, true);
  assert.equal(accessInput.safeParse({ params: { userId: uuid }, body: { suspended: true, reason: " " } }).success, false);
});

it("keeps admin reasons private while explaining budget pauses and blocking new paid requests", async () => {
  let next = 0;
  events = [{ userId: uuid, costUsd: 10, costStatus: "priced", inputTokens: 1, outputTokens: 1, createdAt: new Date() }];
  const res = response();
  await requireBennyAccess({ user: { decoded: { uuid } } } as any, res as any, () => { next++; });
  assert.equal(res.statusCode, 403); assert.equal(next, 0);
  assert.match(res.body.errMsg, /spending limit/);
  account.bennyAccess = { suspended: true, source: "manual", reason: "Repeated spam" };
  const manual = response();
  await requireBennyAccess({ user: { decoded: { uuid } } } as any, manual as any, () => { next++; });
  assert.doesNotMatch(manual.body.errMsg, /Repeated spam/);
  assert.match(manual.body.errMsg, /suspended by a LibreTexts administrator/);
  assert.equal(account.bennyAccess.reason, "Repeated spam");
});

it("usage recording automatically suspends the user when a completed call crosses the limit", async () => {
  (Usage as any).db = { readyState: 1 };
  events = [{ userId: uuid, costUsd: 9.999999, costStatus: "priced", inputTokens: 1, outputTokens: 1, createdAt: new Date() }];
  mock.method(Usage, "create", async (event: any) => { events.push(event); return event; });
  const usage = extractResponsesUsage({ input_tokens: 1000, output_tokens: 1000 }, undefined, "gpt-6.1-sol", "agent_chat");
  const result = await recordAgentUsageEvent({ userId: uuid, sessionId: "another-session" }, usage);
  assert.ok(result.costUsd! > 0);
  assert.equal(account.bennyAccess.suspended, true);
});

it("reports month-only tokens and calls separately from historical totals", async () => {
  (Usage as any).db = { readyState: 1 };
  mock.method(Usage, "aggregate", async () => [{ _id: { userId: uuid, surface: "agent_chat" }, costUsd: 12, monthCostUsd: 2, monthTokens: 200, monthEventCount: 2, eventCount: 12, unpricedCount: 0, inputTokens: 1000, cachedInputTokens: 500, cacheWriteTokens: 0, outputTokens: 200, audioOutputTokens: 0, durationSeconds: 0, lastEventAt: now }]);
  const totals = await getAggregatedUsageCosts(undefined, now);
  assert.equal(totals.monthTokens, 200); assert.equal(totals.monthEventCount, 2);
  assert.equal(totals.monthTrackedCostUsd, 2); assert.equal(totals.trackedCostUsd, 12);
  assert.equal(totals.byUser.get(uuid)?.monthTokens, 200);
});

it("scopes instructor cost totals to the selected user while preserving the full ledger", async () => {
  (Usage as any).db = { readyState: 1 };
  const pipelines: any[] = [];
  mock.method(Usage, "aggregate", async (pipeline: any) => { pipelines.push(pipeline); return []; });
  await getAggregatedUsageCosts(["selected-session"], now, uuid);
  assert.deepEqual(pipelines[0][0].$match, { userId: uuid, createdAt: { $lte: now } });
});

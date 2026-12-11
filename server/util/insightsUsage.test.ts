import { afterEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findInsightsUsers, getInsightsUsage, insightsUsageSchema, insightsUsageWindow, usageProjection } from "../api/services/insights-usage.js";
import AgentUsageEvent from "../models/agentusageevent.js";
import AgentHistory from "../models/agenthistory.js";
import User from "../models/user.js";

afterEach(() => mock.restoreAll());
const now = new Date("2026-12-10T12:00:00.000Z");
const input = (period: string, extra = {}) => insightsUsageSchema.parse({ scope: "user", userId: "user-1", period, ...extra });

it("uses UTC calendar weeks, months and years, including year boundaries", () => {
  assert.equal(insightsUsageWindow(input("this_week"), now).start?.toISOString(), "2026-12-07T00:00:00.000Z");
  assert.equal(insightsUsageWindow(input("this_month"), now).start?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(insightsUsageWindow(input("year_to_date"), now).periodEnd?.toISOString(), "2027-01-01T00:00:00.000Z");
  const jan = insightsUsageWindow(input("this_week"), new Date("2027-01-01T01:00:00Z"));
  assert.equal(jan.start?.toISOString(), "2026-12-28T00:00:00.000Z");
  const leap = insightsUsageWindow(input("this_month"), new Date("2024-02-29T12:00:00Z"));
  assert.equal(leap.periodEnd?.toISOString(), "2024-03-01T00:00:00.000Z");
  assert.equal(insightsUsageWindow(input("all_time"), now).start, undefined);
});
it("validates exclusive custom dates and never queries future spending", () => {
  assert.throws(() => input("custom", { startDate: "2026-02-30" }));
  assert.throws(() => insightsUsageWindow(input("custom"), now));
  assert.throws(() => insightsUsageWindow(input("custom", { startDate: "2026-12-10", endDate: "2026-12-01" }), now));
  assert.throws(() => insightsUsageWindow(input("this_month", { startDate: "2026-12-01" }), now));
  assert.throws(() => insightsUsageWindow(input("all_time", { projectToPeriodEnd: true }), now));
  const range = insightsUsageWindow(input("custom", { startDate: "2026-12-01", endDate: "2027-01-01" }), now);
  assert.equal(range.end.toISOString(), now.toISOString());
  assert.equal(insightsUsageWindow(input("custom", { startDate: "2026-11-01", endDate: "2026-12-01" }), now).end.toISOString(), "2026-12-01T00:00:00.000Z");
});
it("calculates projections deterministically and suppresses them for incomplete prices or short periods", () => {
  const start = new Date("2026-12-01T00:00:00Z"), end = new Date("2026-12-11T00:00:00Z"), monthEnd = new Date("2027-01-01T00:00:00Z");
  const result = usageProjection(2, start, end, monthEnd, 0);
  assert.equal(result.status, "estimate");
  assert.equal(result.dailyRateUsd, 0.2);
  assert.equal(result.projectedTotalUsd, 6.2);
  assert.equal(result.projectedAdditionalUsd, 4.2);
  assert.equal(usageProjection(2, start, end, monthEnd, 1).status, "unavailable");
  assert.equal(usageProjection(2, start, new Date("2026-12-01T12:00:00Z"), monthEnd, 0).status, "unavailable");
});
function ledger(totals: Record<string, unknown> = { trackedCostUsd: 1.234567, tokens: 1234, calls: 5, cachedInputTokens: 900, unpricedCalls: 0 }) {
  const pipelines: any[][] = [];
  mock.method(AgentUsageEvent, "aggregate", (pipeline: any) => {
    pipelines.push(pipeline);
    return { option: async () => pipeline.some((s: any) => s.$facet) ? [{ totals: [totals], byModelAndSurface: [], timeSeries: [{ _id: "2026-12-02", costUsd: totals.trackedCostUsd, calls: totals.calls, unpricedCalls: totals.unpricedCalls }] }] : pipeline.some((s: any) => s.$group?.costUsd) ? [{ costUsd: 3, unpricedCalls: 0 }] : [{ createdAt: new Date("2026-12-02T00:00:00Z") }] } as any;
  });
  mock.method(User, "findOne", (_filter: any, fields: any) => {
    assert.equal(fields.password, undefined);
    return { lean: async () => ({ firstName: "Sample", lastName: "User", email: "sample@example.test", bennyAccess: { suspended: false, budgetOverrideMonth: "2026-12" } }) } as any;
  });
  return pipelines;
}
it("uses persisted costs and the full user ledger, with no session cap or cache double counting", async () => {
  const pipelines = ledger();
  const result = await getInsightsUsage(input("this_month", { projectToPeriodEnd: true }), now);
  assert.equal(result.trackedCostUsd, 1.234567);
  assert.equal(result.chart.status, "ready");
  assert.equal(result.chart.points.at(-1)?.cumulativeUsd, result.trackedCostUsd);
  assert.equal(result.tokens, 1234);
  assert.equal(result.cachedInputTokens, 900);
  assert.equal(result.budget?.currentMonthWaived, true);
  assert.equal(result.projection?.status, "estimate");
  assert.deepEqual(pipelines[0][0].$match, { userId: "user-1", createdAt: { $gte: new Date("2026-12-01T00:00:00Z"), $lt: now } });
  const aggregateText = JSON.stringify(pipelines[0]);
  assert.ok(!aggregateText.includes('"sessionId"'));
  assert.ok(!aggregateText.includes('"is_deleted"'));
  const tokenExpression = pipelines[0][1].$facet.totals[0].$group.tokens;
  assert.ok(!JSON.stringify(tokenExpression).includes('cachedInputTokens'));
  assert.match(result.costBasis, /Not a provider invoice/);
});
it("requires an explicit scope and keeps unpriced usage visible", async () => {
  await assert.rejects(() => getInsightsUsage(insightsUsageSchema.parse({ scope: "user", period: "all_time" }), now));
  await assert.rejects(() => getInsightsUsage(input("all_time", { scope: "all_users" }), now));
  const pipelines = ledger({ trackedCostUsd: 2, tokens: 500, calls: 3, cachedInputTokens: 10, unpricedCalls: 1 });
  const result = await getInsightsUsage(insightsUsageSchema.parse({ scope: "all_users", period: "this_month", projectToPeriodEnd: true }), now);
  assert.equal(pipelines[0][0].$match.userId, undefined);
  assert.equal(result.unpricedCalls, 1);
  assert.equal(result.projection?.status, "unavailable");
});
it("does not project zero spend when the period has no recorded usage", async () => {
  ledger({ trackedCostUsd: 0, tokens: 0, calls: 0, cachedInputTokens: 0, unpricedCalls: 0 });
  const result = await getInsightsUsage(input("this_month", { projectToPeriodEnd: true }), now);
  assert.equal(result.projection?.status, "unavailable");
});
it("searches across complete histories and usage without returning raw accounts or transcripts", async () => {
  let captured: any[] = [];
  mock.method(AgentHistory, "aggregate", (pipeline: any) => {
    captured = pipeline;
    return { option: async () => Array.from({ length: 21 }, (_, index) => ({ userId: String(index), name: "", email: "demo@example.test", matchedSessionId: "old-session" })) } as any;
  });
  const result = await findInsightsUsers({ query: "demo.*" });
  assert.equal(result.users.length, 20);
  assert.equal(result.hasMore, true);
  assert.equal(result.users[0].name, "demo@example.test");
  assert.ok(captured.some(stage => stage.$unionWith));
  assert.equal(captured.find(stage => stage.$group).$group.matchedSessionId.$max.$cond[0].$regexMatch.regex, "demo\\.\\*");
  assert.deepEqual(captured.find(stage => stage.$lookup).$lookup.pipeline[0].$project, { _id: 0, firstName: 1, lastName: 1, email: 1 });
  const routes = readFileSync(new URL("../api.js", import.meta.url), "utf8");
  assert.match(routes, /\/agent\/admin\/users\/search"\)\.get\(\.\.\.insightsAdminAuth/);
  assert.match(routes, /const insightsAdminAuth = .*checkHasRoleMiddleware\("libretexts", "superadmin", true\)/);
});
it("validates dynamic forecast horizons and returns monthly chart data from the ledger", async () => {
  for (const extra of [{ forecastThroughMonth: "2026-11" }, { forecastThroughMonth: "2032-01" }, { forecastStartMonth: "2027-01" }, { forecastThroughMonth: "2027-12", projectToPeriodEnd: true }]) {
    assert.throws(() => insightsUsageWindow(input("this_month", extra), now));
  }
  const pipelines = ledger();
  const result = await getInsightsUsage(input("this_month", { forecastStartMonth: "2027-01", forecastThroughMonth: "2027-12", chartView: "period" }), now);
  assert.equal(result.chart.monthlyForecast?.months.length, 12);
  assert.equal(result.chart.monthlyForecast?.months.at(-1)?.month, "2027-12");
  assert.equal(result.chart.monthlyLimit, undefined);
  assert.equal(result.chart.projection, undefined);
  assert.equal(result.chart.defaultView, "period");
  assert.ok(pipelines.some(p => p.some(s => s.$group?.costUsd)));
  const current = await getInsightsUsage(input("this_week", { forecastThroughMonth: "2027-12" }), now);
  assert.equal(current.chart.monthlyForecast?.months[0].recordedUsd, 3);
  assert.equal(current.chart.interval, "month");
  assert.equal(current.chart.start, "2026-12-01T00:00:00.000Z");
  assert.equal(current.chart.end, "2028-01-01T00:00:00.000Z");
});

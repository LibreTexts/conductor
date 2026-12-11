import { it } from "node:test";
import assert from "node:assert/strict";
import { buildInsightsUsageChart } from "./insightsUsageChart.js";
const report = () => ({ scope: "user", userId: "user-1", user: { name: "Sample User", email: "sample@example.test" }, period: "this_month", startInclusive: "2026-12-01T00:00:00.000Z", endExclusive: "2026-12-03T12:00:00.000Z", asOf: "2026-12-03T12:00:00.000Z", trackedCostUsd: 2, calls: 3, unpricedCalls: 0,
  projection: { status: "estimate", projectedTotalUsd: 24.8, dailyRateUsd: 0.8 }, budget: { monthlyLimitUsd: 10, currentMonthWaived: false } });
const rows = () => [{ _id: "2026-12-01", costUsd: 0.5, calls: 1, unpricedCalls: 0 }, { _id: "2026-12-03", costUsd: 1.5, calls: 2, unpricedCalls: 0 }];
it("fills inactive days, reconciles totals, and starts projection after the observed partial day", () => {
  const chart = buildInsightsUsageChart(report(), rows(), "day", new Date("2027-01-01T00:00:00Z"));
  assert.equal(chart.status, "ready");
  assert.deepEqual(chart.points.map(p => p.costUsd), [0.5, 0, 1.5]);
  assert.deepEqual(chart.points.map(p => p.cumulativeUsd), [0.5, 0.5, 2]);
  assert.equal(chart.points[1].calls, 0);
  assert.equal(chart.points.at(-1)?.end, chart.end);
  assert.equal(chart.projection?.totalUsd, 24.8);
  assert.equal(chart.monthlyLimit?.usd, 10);
});
it("never applies an individual's monthly limit to combined users or other periods", () => {
  assert.equal(buildInsightsUsageChart({ ...report(), scope: "all_users", budget: null }, rows(), "day").monthlyLimit, undefined);
  assert.equal(buildInsightsUsageChart({ ...report(), period: "year_to_date" }, rows(), "day").monthlyLimit, undefined);
  assert.equal(buildInsightsUsageChart({ ...report(), budget: { monthlyLimitUsd: 10, currentMonthWaived: true } }, rows(), "day").monthlyLimit?.waived, true);
});
it("keeps unknown prices visible and omits unavailable projections", () => {
  const chart = buildInsightsUsageChart({ ...report(), unpricedCalls: 1, projection: { status: "unavailable", reason: "Unknown costs" } }, [{ ...rows()[0], unpricedCalls: 1 }, rows()[1]], "day");
  assert.equal(chart.unpricedCalls, 1);
  assert.equal(chart.projection, undefined);
  assert.equal(chart.projectionUnavailable, "Unknown costs");
});
it("does not invent data when the series is missing, truncated or inconsistent", () => {
  assert.equal(buildInsightsUsageChart(report(), [], "day").status, "unavailable");
  assert.equal(buildInsightsUsageChart(report(), [rows()[0]], "day").status, "unavailable");
  assert.equal(buildInsightsUsageChart(report(), Array.from({ length: 1201 }, () => rows()[0]), "day").status, "unavailable");
  assert.equal(buildInsightsUsageChart({ ...report(), calls: 0, trackedCostUsd: 0 }, [], "day").status, "empty");
});
it("uses monthly buckets for all-time reports and handles year rollover and leap February", () => {
  const chart = buildInsightsUsageChart({ ...report(), period: "all_time", startInclusive: null, endExclusive: "2024-03-01T00:00:00Z", projection: null }, [
    { _id: "2023-12-01", costUsd: 0.5, calls: 1, unpricedCalls: 0 }, { _id: "2024-02-01", costUsd: 1.5, calls: 2, unpricedCalls: 0 },
  ], "month");
  assert.equal(chart.status, "ready");
  assert.deepEqual(chart.points.map(p => p.start.slice(0, 10)), ["2023-12-01", "2024-01-01", "2024-02-01"]);
  assert.equal(chart.points.at(-1)?.end, "2024-03-01T00:00:00.000Z");
});

it("forecasts each calendar month with partial current month, leap years and distinct totals", async () => {
  const { buildMonthlyUsageForecast } = await import("./insightsUsageChart.js");
  const base = { costUsd: 2, calls: 3, unpricedCalls: 0, baselineStart: new Date("2026-12-01T00:00:00Z"), baselineEnd: new Date("2026-12-11T00:00:00Z"), now: new Date("2026-12-11T00:00:00Z"), currentMonthCostUsd: 3, startMonth: "2026-12", throughMonth: "2028-02" };
  const result = buildMonthlyUsageForecast(base);
  assert.equal(result.data?.months.length, 15);
  assert.equal(result.data?.months[0].recordedUsd, 3);
  assert.equal(result.data?.months[0].projectedUsd, 4.2);
  assert.equal(result.data?.months[0].totalUsd, 7.2);
  assert.equal(result.data?.months[2].totalUsd, 5.6);
  assert.equal(result.data?.months.at(-1)?.totalUsd, 5.8);
  const futureOnly = buildMonthlyUsageForecast({ ...base, startMonth: "2027-01", throughMonth: "2027-12" });
  assert.equal(futureOnly.data?.months.length, 12);
  assert.equal(futureOnly.data?.months[0].recordedUsd, 0);
  for (const override of [{ calls: 0 }, { unpricedCalls: 1 }, { baselineStart: new Date("2026-12-10T23:00:00Z") }]) {
    assert.equal(buildMonthlyUsageForecast({ ...base, ...override }).status, "unavailable");
  }
});

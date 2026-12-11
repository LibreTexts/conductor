import type { InsightsUsageChart } from "../../shared/insights-usage-chart.js";

export interface UsageBucket { _id: string; costUsd: number; calls: number; unpricedCalls: number }
interface ChartReport {
  scope: string; userId?: string; user: { name: string; email: string } | null;
  period: string; startInclusive: string | null; endExclusive: string; asOf: string;
  trackedCostUsd: number; calls: number; unpricedCalls: number;
  projection: { status: string; projectedTotalUsd?: number; dailyRateUsd?: number; reason?: string } | null;
  budget: { monthlyLimitUsd: number; currentMonthWaived: boolean } | null;
}
export function buildInsightsUsageChart(report: ChartReport, rows: UsageBucket[], interval: "day" | "month", periodEnd?: Date): InsightsUsageChart {
  const end = new Date(report.endExclusive);
  const start = new Date(report.startInclusive || (rows[0]?._id ? `${rows[0]._id}T00:00:00.000Z` : report.endExclusive));
  const chart: InsightsUsageChart = {
    id: `${report.scope}:${report.userId || "all"}:${report.period}:${report.startInclusive || "all"}:${report.endExclusive}`,
    title: report.scope === "all_users" ? "All users · Benny spending" : `${report.user?.name || report.user?.email || report.userId} · Benny spending`,
    period: report.period, interval, start: start.toISOString(), end: end.toISOString(), asOf: report.asOf,
    totalUsd: report.trackedCostUsd, unpricedCalls: report.unpricedCalls, status: report.calls ? "ready" : "empty", points: [],
    ...(report.period === "this_month" && report.scope === "user" && report.budget ? { monthlyLimit: { usd: report.budget.monthlyLimitUsd, waived: report.budget.currentMonthWaived } } : {}),
  };
  if (!report.calls) return chart;
  // Never chart a partial time series as if it were the complete report.
  if (rows.length > 1200 || !rows.length) return { ...chart, status: "unavailable", reason: "Choose a shorter date range to view the spending chart." };
  const buckets = new Map(rows.map(row => [row._id, row]));
  const cursor = new Date(start);
  cursor.setUTCHours(0, 0, 0, 0);
  if (interval === "month") cursor.setUTCDate(1);
  let cumulativeUsd = 0;
  while (cursor < end && chart.points.length <= 1200) {
    const bucket = buckets.get(cursor.toISOString().slice(0, 10));
    const next = new Date(cursor);
    if (interval === "month") next.setUTCMonth(next.getUTCMonth() + 1);
    else next.setUTCDate(next.getUTCDate() + 1);
    cumulativeUsd += bucket?.costUsd || 0;
    chart.points.push({ start: new Date(Math.max(cursor.getTime(), start.getTime())).toISOString(), end: new Date(Math.min(next.getTime(), end.getTime())).toISOString(),
      costUsd: bucket?.costUsd || 0, cumulativeUsd, calls: bucket?.calls || 0, unpricedCalls: bucket?.unpricedCalls || 0 });
    cursor.setTime(next.getTime());
  }
  if (chart.points.length > 1200) return { ...chart, status: "unavailable", points: [], reason: "Choose a shorter date range to view the spending chart." };
  if (Math.abs(cumulativeUsd - report.trackedCostUsd) > 0.000001) return { ...chart, status: "unavailable", points: [], reason: "The chart data could not be reconciled with the report total. Request a fresh report." };
  if (report.projection?.status === "estimate" && periodEnd && report.projection.projectedTotalUsd !== undefined && report.projection.dailyRateUsd !== undefined) {
    chart.projection = { end: periodEnd.toISOString(), totalUsd: report.projection.projectedTotalUsd, dailyRateUsd: report.projection.dailyRateUsd };
  } else if (report.projection?.status === "unavailable") chart.projectionUnavailable = report.projection.reason;
  return chart;
}

/** Deterministic calendar-month forecast. Current month includes actual MTD plus only its remaining time. */
export function buildMonthlyUsageForecast(input: {
  costUsd: number; calls: number; unpricedCalls: number; baselineStart: Date; baselineEnd: Date; now: Date;
  currentMonthCostUsd: number; startMonth: string; throughMonth: string;
}): { status: "estimate" | "unavailable"; reason?: string; data?: NonNullable<InsightsUsageChart["monthlyForecast"]>; method: string } {
  const method = "Recorded baseline cost divided by elapsed baseline calendar days. Future months use their actual UTC day counts; current month uses recorded month-to-date cost plus the remaining time. Assumes unchanged spending rate, ignores future caps/suspensions and pricing changes; incomplete tracking can understate spending.";
  const elapsedDays = (input.baselineEnd.getTime() - input.baselineStart.getTime()) / 86400000;
  if (!input.calls || input.unpricedCalls || elapsedDays < 1) return { status: "unavailable", method,
    reason: !input.calls ? "No recorded baseline usage." : input.unpricedCalls ? "Some baseline or current-month calls have unknown costs." : "At least 24 hours of baseline data is required." };
  const dailyRateUsd = input.costUsd / elapsedDays;
  const months: NonNullable<InsightsUsageChart["monthlyForecast"]>["months"] = [];
  const cursor = new Date(`${input.startMonth}-01T00:00:00Z`);
  while (cursor.toISOString().slice(0, 7) <= input.throughMonth && months.length < 61) {
    const next = new Date(cursor); next.setUTCMonth(next.getUTCMonth() + 1);
    const month = cursor.toISOString().slice(0, 7);
    const recordedUsd = month === input.now.toISOString().slice(0, 7) ? input.currentMonthCostUsd : 0;
    const projectedUsd = dailyRateUsd * Math.max(0, next.getTime() - Math.max(cursor.getTime(), input.now.getTime())) / 86400000;
    months.push({ month, recordedUsd, projectedUsd, totalUsd: recordedUsd + projectedUsd });
    cursor.setTime(next.getTime());
  }
  return { status: "estimate", method, data: { baselineStart: input.baselineStart.toISOString(), baselineEnd: input.baselineEnd.toISOString(), dailyRateUsd, months } };
}

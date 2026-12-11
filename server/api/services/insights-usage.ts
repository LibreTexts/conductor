import { buildInsightsUsageChart, buildMonthlyUsageForecast } from "../../util/insightsUsageChart.js";
import { z } from "zod";
import AgentHistory from "../../models/agenthistory.js";
import AgentUsageEvent from "../../models/agentusageevent.js";
import User from "../../models/user.js";
import { usageTokenTotalExpression, BENNY_MONTHLY_LIMIT_USD, budgetMonth } from "../../util/agentBudget.js";

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const insightsUserSearchSchema = z.object({ query: z.string().trim().min(1).max(160) }).strict();

/** Search identities and session IDs across the complete history and usage ledger.
 * Return only identity fields, never passwords, session contents, or raw account records. */
export async function findInsightsUsers(input: z.infer<typeof insightsUserSearchSchema>) {
  const { query } = insightsUserSearchSchema.parse(input);
  const pattern = escapeRegex(query);
  const rows = await AgentHistory.aggregate([
    { $project: { userId: 1, sessionId: 1 } },
    { $unionWith: { coll: AgentUsageEvent.collection.name, pipeline: [{ $project: { userId: 1, sessionId: 1 } }] } },
    { $group: { _id: { $ifNull: ["$userId", "anonymous"] }, matchedSessionId: { $max: { $cond: [
      { $regexMatch: { input: { $ifNull: ["$sessionId", ""] }, regex: pattern, options: "i" } }, "$sessionId", "",
    ] } } } },
    { $lookup: { from: User.collection.name, localField: "_id", foreignField: "uuid", pipeline: [
      { $project: { _id: 0, firstName: 1, lastName: 1, email: 1 } },
    ], as: "account" } },
    { $set: { account: { $arrayElemAt: ["$account", 0] } } },
    { $project: { _id: 0, userId: "$_id", matchedSessionId: 1,
      name: { $trim: { input: { $concat: [{ $ifNull: ["$account.firstName", ""] }, " ", { $ifNull: ["$account.lastName", ""] }] } } },
      email: { $ifNull: ["$account.email", ""] },
    } },
    { $match: { $or: ["userId", "name", "email"].map(field => ({ [field]: { $regex: pattern, $options: "i" } })).concat([{ matchedSessionId: { $ne: "" } }] as any) } },
    { $sort: { name: 1, userId: 1 } }, { $limit: 21 },
  ]).option({ maxTimeMS: 5000 });
  return { users: rows.slice(0, 20).map(row => ({ ...row, name: row.name || row.email || (row.userId === "anonymous" ? "Unknown Instructor" : row.userId) })),
    hasMore: rows.length > 20, note: "If multiple users match, choose the correct account before requesting its spending. Refine the search if hasMore is true." };
}

export const insightsUsageSchema = z.object({
  scope: z.enum(["user", "all_users"]),
  userId: z.string().trim().min(1).max(160).optional(),
  period: z.enum(["this_week", "this_month", "year_to_date", "all_time", "custom"]),
  startDate: z.string().date().optional().describe("Custom inclusive start date, YYYY-MM-DD, UTC."),
  endDate: z.string().date().optional().describe("Custom exclusive end date, YYYY-MM-DD, UTC."),
  projectToPeriodEnd: z.boolean().default(false),
  forecastThroughMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("For monthly forecasts through a requested month, inclusive YYYY-MM, e.g. 2027-12. Uses period as the observed baseline. Up to 60 future months."),
  forecastStartMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("Optional first forecast month YYYY-MM; defaults to current UTC month. Must be current or future."),
  chartInterval: z.enum(["day", "month"]).optional().describe("Requested chart grouping; default chosen from the date range."),
  chartView: z.enum(["period", "cumulative"]).optional().describe("Period shows each day/month separately; cumulative shows running total. Monthly forecasts default to period."),
}).strict();

export function insightsUsageWindow(input: z.infer<typeof insightsUsageSchema>, now = new Date()) {
  let start: Date | undefined;
  let periodEnd: Date | undefined;
  if (input.period === "this_week") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
    periodEnd = new Date(start.getTime() + 7 * 86400000);
  } else if (input.period === "this_month") {
    ({ start, end: periodEnd } = budgetMonth(now));
  } else if (input.period === "year_to_date") {
    start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    periodEnd = new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1));
  } else if (input.period === "custom") {
    if (!input.startDate || !input.endDate) throw new Error("Supply startDate and exclusive endDate for a custom period.");
    start = new Date(`${input.startDate}T00:00:00.000Z`);
    periodEnd = new Date(`${input.endDate}T00:00:00.000Z`);
    if (start >= periodEnd || start >= now) throw new Error("The start must precede the end and the current time.");
  }
  if (input.period !== "custom" && (input.startDate || input.endDate)) throw new Error("Dates are only accepted for a custom period.");
  if (input.projectToPeriodEnd && ["all_time", "custom"].includes(input.period)) throw new Error("Projection requires this_week, this_month or year_to_date.");
  if (input.forecastStartMonth && !input.forecastThroughMonth) throw new Error("forecastStartMonth requires forecastThroughMonth.");
  if (input.forecastThroughMonth) {
    const current = budgetMonth(now).key;
    const first = input.forecastStartMonth || current;
    const last = input.forecastThroughMonth;
    const horizon = (Number(last.slice(0, 4)) - now.getUTCFullYear()) * 12 + Number(last.slice(5)) - now.getUTCMonth() - 1;
    if (first < current || last < first || horizon > 60) throw new Error("Forecast months must run from the current or a future month through at most 60 months ahead.");
    if (input.projectToPeriodEnd) throw new Error("Use forecastThroughMonth or projectToPeriodEnd, not both.");
  }
  return { start, end: periodEnd && periodEnd < now ? periodEnd : now, periodEnd };
}

export function usageProjection(costUsd: number, start: Date, end: Date, periodEnd: Date, unpricedCalls: number) {
  const elapsedDays = (end.getTime() - start.getTime()) / 86400000;
  if (elapsedDays < 1 || unpricedCalls > 0) return { status: "unavailable", reason: unpricedCalls ? "Some recorded calls have unknown costs." : "At least 24 hours of the period must have elapsed." };
  const dailyRateUsd = costUsd / elapsedDays;
  return { status: "estimate", dailyRateUsd, projectedTotalUsd: dailyRateUsd * ((periodEnd.getTime() - start.getTime()) / 86400000),
    projectedAdditionalUsd: dailyRateUsd * ((periodEnd.getTime() - end.getTime()) / 86400000),
    method: "Recorded period cost / elapsed calendar days × total calendar days. Assumes the same average spending rate; ignores future suspensions, budget caps, and changes in usage or pricing. Not a bill or guaranteed spend." };
}

export async function getInsightsUsage(raw: z.infer<typeof insightsUsageSchema>, now = new Date()) {
  const input = insightsUsageSchema.parse(raw);
  if ((input.scope === "user") !== Boolean(input.userId)) throw new Error("Provide exactly one userId for user scope; omit it for all_users.");
  const { start, end, periodEnd } = insightsUsageWindow(input, now);
  const interval = input.chartInterval || (input.period === "all_time" || (start && end.getTime() - start.getTime() > 366 * 86400000) ? "month" : "day");
  const identity = input.scope === "user" ? { userId: input.userId } : {};
  const match = { ...identity, createdAt: { ...(start ? { $gte: start } : {}), $lt: end } };
  const [aggregation, firstRows, account, currentMonthRows] = await Promise.all([
    AgentUsageEvent.aggregate([{ $match: match }, { $facet: {
      totals: [{ $group: { _id: null, trackedCostUsd: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0] } },
        tokens: { $sum: usageTokenTotalExpression }, calls: { $sum: 1 },
        cachedInputTokens: { $sum: { $ifNull: ["$cachedInputTokens", 0] } },
        unpricedCalls: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, 0, 1] } },
        firstEventAt: { $min: "$createdAt" }, lastEventAt: { $max: "$createdAt" },
      } }],
      timeSeries: [{ $group: { _id: { $dateToString: { date: "$createdAt", format: interval === "month" ? "%Y-%m-01" : "%Y-%m-%d", timezone: "UTC" } },
        costUsd: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0] } },
        calls: { $sum: 1 }, unpricedCalls: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, 0, 1] } },
      } }, { $sort: { _id: 1 } }, { $limit: 1201 }],
      byModelAndSurface: [{ $group: { _id: { model: "$model", surface: "$surface", pricingVersion: "$pricingVersion" }, calls: { $sum: 1 }, tokens: { $sum: usageTokenTotalExpression },
        trackedCostUsd: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0] } },
        unpricedCalls: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, 0, 1] } },
      } }, { $sort: { trackedCostUsd: -1, "_id.model": 1, "_id.surface": 1 } }, { $limit: 101 }],
    } }]).option({ maxTimeMS: 5000 }),
    AgentUsageEvent.aggregate([{ $match: { ...identity, createdAt: { $lt: end } } }, { $sort: { createdAt: 1 } }, { $limit: 1 }, { $project: { _id: 0, createdAt: 1 } }]).option({ maxTimeMS: 5000 }),
    input.scope === "user" && input.userId !== "anonymous" ? User.findOne({ uuid: input.userId }, { _id: 0, uuid: 1, firstName: 1, lastName: 1, email: 1, bennyAccess: 1 }).lean() : null,
    input.forecastThroughMonth ? AgentUsageEvent.aggregate([
      { $match: { ...identity, createdAt: { $gte: budgetMonth(now).start, $lt: now } } },
      { $group: { _id: null, costUsd: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0] } },
        unpricedCalls: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, 0, 1] } } } },
    ]).option({ maxTimeMS: 5000 }) : [],
  ]);
  const result = aggregation[0] || {};
  const { _id, ...totals } = result.totals?.[0] || { trackedCostUsd: 0, tokens: 0, calls: 0, cachedInputTokens: 0, unpricedCalls: 0 };
  const report = { scope: input.scope, userId: input.userId, user: account ? { name: `${account.firstName || ""} ${account.lastName || ""}`.trim(), email: account.email } : null,
    period: input.period, timezone: "UTC", weekStartsOn: "Monday", startInclusive: start?.toISOString() || null, endExclusive: end.toISOString(), asOf: now.toISOString(),
    ...totals, firstRecordedUsageAt: firstRows[0]?.createdAt || null,
    byModelAndSurface: (result.byModelAndSurface || []).slice(0, 100), breakdownTruncated: result.byModelAndSurface?.length > 100,
    costBasis: "Persisted per-call calculated USD costs using recorded usage and the rate version at the time. Not a provider invoice. Unpriced calls and activity before cost tracking are excluded from dollars, not assumed free. Cached input is already included in total tokens.",
    coverageNote: "All matching usage events across every session, including deleted sessions. No ledger rows means no recorded spending, not proof of no historical usage. Projections can understate spending when tracking is incomplete.",
    budget: account ? { monthlyLimitUsd: BENNY_MONTHLY_LIMIT_USD, suspended: !!account.bennyAccess?.suspended, currentMonthWaived: account.bennyAccess?.budgetOverrideMonth === budgetMonth(now).key } : null,
    projection: input.projectToPeriodEnd && start && periodEnd ? totals.calls ? usageProjection(totals.trackedCostUsd, start, end, periodEnd, totals.unpricedCalls) : { status: "unavailable", reason: "No usage recorded for this period." } : null,
  };
  const chart = buildInsightsUsageChart(report, result.timeSeries || [], interval, periodEnd);
  chart.defaultView = input.chartView;
  chart.id += `:${interval}:${input.chartView || "auto"}`;
  if (input.forecastThroughMonth) {
    const baselineStart = start || (firstRows[0]?.createdAt ? new Date(firstRows[0].createdAt) : end);
    const forecast = buildMonthlyUsageForecast({ costUsd: totals.trackedCostUsd, calls: totals.calls,
      unpricedCalls: totals.unpricedCalls + (currentMonthRows[0]?.unpricedCalls || 0), baselineStart, baselineEnd: end, now,
      currentMonthCostUsd: currentMonthRows[0]?.costUsd || 0, startMonth: input.forecastStartMonth || budgetMonth(now).key, throughMonth: input.forecastThroughMonth });
    chart.id += `:forecast:${input.forecastStartMonth || budgetMonth(now).key}:${input.forecastThroughMonth}`;
    chart.title = chart.title.replace("Benny spending", "Monthly spending forecast");
    chart.monthlyLimit = undefined;
    chart.projection = undefined;
    chart.monthlyForecast = forecast.data;
    chart.interval = "month";
    chart.points = [];
    chart.start = `${input.forecastStartMonth || budgetMonth(now).key}-01T00:00:00.000Z`;
    const forecastEnd = new Date(`${input.forecastThroughMonth}-01T00:00:00Z`);
    forecastEnd.setUTCMonth(forecastEnd.getUTCMonth() + 1);
    chart.end = forecastEnd.toISOString();
    chart.defaultView = input.chartView || "period";
    chart.status = forecast.data ? "ready" : "unavailable";
    chart.reason = forecast.reason;
    return { ...report, forecast, chart };
  }
  return { ...report, chart };
}

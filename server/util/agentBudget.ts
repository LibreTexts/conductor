import User from "../models/user.js";
import AgentUsageEvent from "../models/agentusageevent.js";

export const BENNY_MONTHLY_LIMIT_USD = 10;
export const usageTokenTotalExpression = { $add: ["inputTokens", "outputTokens", "audioInputTokens", "audioOutputTokens", "imageInputTokens"].map(field => ({ $ifNull: [`$${field}`, 0] })) };
export function budgetMonth(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { key: start.toISOString().slice(0, 7), start, end };
}

// Use the complete usage ledger, never the paginated session list. Cached input
// is already included in inputTokens and must not be added a second time.
export async function monthlyBennyUsage(userId: string, now = new Date()) {
  const { start, end } = budgetMonth(now);
  const [row] = await AgentUsageEvent.aggregate([
    { $match: { userId, createdAt: { $gte: start, $lt: end, $lte: now } } },
    { $group: { _id: null,
      costUsd: { $sum: { $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0] } },
      tokens: { $sum: usageTokenTotalExpression },
      calls: { $sum: 1 },
    } },
  ]);
  return { costUsd: row?.costUsd || 0, tokens: row?.tokens || 0, calls: row?.calls || 0 };
}

export async function reconcileBennyBudget(userId: string, costUsd: number, now = new Date()) {
  const { key } = budgetMonth(now);
  const readUser = () => User.findOne({ uuid: { $eq: userId } }, { bennyAccess: 1 }).lean();
  let user = await readUser();
  if (!user) return null;
  // Only automatic suspensions expire. These predicates preserve concurrent
  // manual suspensions and a superadmin's explicit waiver for this month.
  if (user.bennyAccess?.suspended && user.bennyAccess.source === "monthly_budget" && user.bennyAccess.budgetMonth !== key) {
    await User.updateOne({ uuid: userId, "bennyAccess.suspended": true,
    "bennyAccess.source": "monthly_budget", "bennyAccess.budgetMonth": { $ne: key } },
  { $set: { "bennyAccess.suspended": false, "bennyAccess.reason": "New monthly budget period.", "bennyAccess.updatedAt": now, "bennyAccess.updatedBy": "system" } });
    user = await readUser();
  }
  if (costUsd >= BENNY_MONTHLY_LIMIT_USD && !user?.bennyAccess?.suspended && user?.bennyAccess?.budgetOverrideMonth !== key) {
    await User.updateOne({ uuid: userId, "bennyAccess.suspended": { $ne: true }, "bennyAccess.budgetOverrideMonth": { $ne: key } },
      { $set: { "bennyAccess.suspended": true, "bennyAccess.source": "monthly_budget", "bennyAccess.budgetMonth": key,
        "bennyAccess.reason": `Monthly Benny spending limit of $10 reached for ${key} (UTC). Access resets next month unless an administrator restores it sooner.`,
        "bennyAccess.updatedAt": now, "bennyAccess.updatedBy": "system" } });
    user = await readUser();
  }
  return user;
}

export function bennySuspensionMessage(access?: { reason?: string; source?: string }) {
  return access?.source === "monthly_budget"
    ? "Your Benny access is paused because the $10 monthly spending limit has been reached. Access resets next month. Contact support for help."
    : "Your Benny access has been suspended by a LibreTexts administrator. Contact support for help.";
}

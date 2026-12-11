import { AsyncLocalStorage } from "node:async_hooks";
import AgentUsageEvent from "../../models/agentusageevent.js";
import logger from "../../logger.js";
import { monthlyBennyUsage, reconcileBennyBudget, usageTokenTotalExpression } from "../../util/agentBudget.js";
import {
  OPENAI_PRICING_VERSION,
  calculateAgentUsageCost,
  type AgentUsageSurface,
  type NormalizedAgentUsage,
  type PricedUsageResult,
} from "../../util/agentPricing.js";

export interface AgentUsageContext {
  userId: string;
  sessionId?: string;
}

const usageContextStorage = new AsyncLocalStorage<AgentUsageContext>();

export function runWithAgentUsageContext<T>(
  context: AgentUsageContext,
  fn: () => Promise<T>
): Promise<T> {
  return usageContextStorage.run(context, fn);
}

export function getAgentUsageContext(): AgentUsageContext | undefined {
  return usageContextStorage.getStore();
}

export interface RecordedUsageCost extends PricedUsageResult {
  usage: NormalizedAgentUsage;
}

/**
 * Price a normalized provider usage payload and persist it to `AgentUsageEvent`.
 * Never throws on database failure so user-facing chat/voice calls remain resilient.
 */
export async function recordAgentUsageEvent(
  context: { userId?: string; sessionId?: string },
  usage: NormalizedAgentUsage
): Promise<RecordedUsageCost> {
  const priced = calculateAgentUsageCost(usage);
  const userId = context.userId?.trim() || "anonymous";

  if (!usage.hasProviderUsage || AgentUsageEvent.db.readyState !== 1) {
    return { ...priced, usage };
  }

  try {
    await AgentUsageEvent.create({
      userId,
      sessionId: context.sessionId,
      surface: usage.surface,
      model: usage.model || priced.normalizedModel,
      normalizedModel: priced.normalizedModel,
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheWriteLongTokens: usage.cacheWriteLongTokens,
      outputTokens: usage.outputTokens,
      audioInputTokens: usage.audioInputTokens,
      cachedAudioInputTokens: usage.cachedAudioInputTokens,
      audioOutputTokens: usage.audioOutputTokens,
      imageInputTokens: usage.imageInputTokens,
      cachedImageInputTokens: usage.cachedImageInputTokens,
      durationSeconds: usage.durationSeconds,
      costUsd: priced.costUsd,
      costStatus: priced.costStatus,
      pricingTier: priced.pricingTier,
      pricingVersion: OPENAI_PRICING_VERSION,
      createdAt: new Date(),
    });
    if (userId !== "anonymous") {
      const monthly = await monthlyBennyUsage(userId);
      await reconcileBennyBudget(userId, monthly.costUsd);
    }
  } catch (err) {
    logger.warn(
      { err, userId, sessionId: context.sessionId, surface: usage.surface, model: usage.model },
      "Failed to persist usage or reconcile Benny monthly budget"
    );
  }

  return { ...priced, usage };
}

export interface SurfaceCostBreakdown {
  chatUsd: number;
  decisionsUsd: number;
  voiceTranscribeUsd: number;
  voiceSpeakUsd: number;
  embeddingUsd: number;
  chatCalls: number;
  decisionsCalls: number;
  voiceTranscribeCalls: number;
  voiceSpeakCalls: number;
  embeddingCalls: number;
  transcriptionSeconds: number;
}

export interface UserUsageCostSummary {
  userId: string;
  trackedCostUsd: number;
  monthTrackedCostUsd: number;
  monthTokens: number;
  monthEventCount: number;
  trackedEventCount: number;
  unpricedEventCount: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  audioOutputTokens: number;
  lastEventAt: string;
  breakdown: SurfaceCostBreakdown;
}

export interface SessionUsageCostSummary {
  sessionId: string;
  trackedCostUsd: number;
  trackedEventCount: number;
  unpricedEventCount: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  breakdown: SurfaceCostBreakdown;
}

export interface AggregatedUsageCosts {
  pricingVersion: string;
  monthStartUtc: string;
  trackedCostUsd: number;
  monthTrackedCostUsd: number;
  monthTokens: number;
  monthEventCount: number;
  trackedEventCount: number;
  unpricedEventCount: number;
  totalInputTokens: number;
  totalCachedInputTokens: number;
  totalCacheWriteTokens: number;
  totalOutputTokens: number;
  totalAudioOutputTokens: number;
  breakdown: SurfaceCostBreakdown;
  byUser: Map<string, UserUsageCostSummary>;
  bySession: Map<string, SessionUsageCostSummary>;
}

function emptyBreakdown(): SurfaceCostBreakdown {
  return {
    chatUsd: 0,
    decisionsUsd: 0,
    voiceTranscribeUsd: 0,
    voiceSpeakUsd: 0,
    embeddingUsd: 0,
    chatCalls: 0,
    decisionsCalls: 0,
    voiceTranscribeCalls: 0,
    voiceSpeakCalls: 0,
    embeddingCalls: 0,
    transcriptionSeconds: 0,
  };
}

function accumulateSurface(
  target: SurfaceCostBreakdown,
  surface: AgentUsageSurface,
  costUsd: number,
  calls: number,
  durationSeconds: number
) {
  switch (surface) {
    case "agent_chat":
    case "agent_clarify":
      target.chatUsd += costUsd;
      target.chatCalls += calls;
      break;
    case "decisions_review":
      target.decisionsUsd += costUsd;
      target.decisionsCalls += calls;
      break;
    case "voice_transcribe":
      target.voiceTranscribeUsd += costUsd;
      target.voiceTranscribeCalls += calls;
      target.transcriptionSeconds += durationSeconds;
      break;
    case "voice_speak":
      target.voiceSpeakUsd += costUsd;
      target.voiceSpeakCalls += calls;
      break;
    case "embedding":
      target.embeddingUsd += costUsd;
      target.embeddingCalls += calls;
      break;
  }
}

/**
 * Aggregate exact-rate usage costs across all recorded `AgentUsageEvent` rows
 * by user and by session (both all-time and current UTC calendar month).
 */
export async function getAggregatedUsageCosts(
  sessionIds?: string[],
  now = new Date(),
  userId?: string
): Promise<AggregatedUsageCosts> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const byUser = new Map<string, UserUsageCostSummary>();
  const bySession = new Map<string, SessionUsageCostSummary>();
  const totalBreakdown = emptyBreakdown();

  let trackedCostUsd = 0;
  let monthTrackedCostUsd = 0;
  let trackedEventCount = 0;
  let unpricedEventCount = 0;
  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalOutputTokens = 0;
  let totalAudioOutputTokens = 0;

  if (AgentUsageEvent.db.readyState !== 1) {
    return {
      pricingVersion: OPENAI_PRICING_VERSION,
      monthStartUtc: monthStart.toISOString(),
      trackedCostUsd,
      monthTrackedCostUsd,
      monthTokens: 0,
      monthEventCount: 0,
      trackedEventCount,
      unpricedEventCount,
      totalInputTokens,
      totalCachedInputTokens,
      totalCacheWriteTokens,
      totalOutputTokens,
      totalAudioOutputTokens,
      breakdown: totalBreakdown,
      byUser,
      bySession,
    };
  }

  try {
    const userRows: Array<{
      _id: { userId: string; surface: AgentUsageSurface };
      costUsd: number;
      monthCostUsd: number;
      monthTokens: number;
      monthEventCount: number;
      eventCount: number;
      unpricedCount: number;
      inputTokens: number;
      cachedInputTokens: number;
      cacheWriteTokens: number;
      outputTokens: number;
      audioOutputTokens: number;
      durationSeconds: number;
      lastEventAt: Date;
    }> = await AgentUsageEvent.aggregate([
      { $match: { ...(userId ? { userId } : {}), createdAt: { $lte: now } } },
      {
        $group: {
          _id: { userId: "$userId", surface: "$surface" },
          costUsd: {
            $sum: {
              $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0],
            },
          },
          monthCostUsd: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$costStatus", "priced"] },
                    { $gte: ["$createdAt", monthStart] },
                  ],
                },
                { $ifNull: ["$costUsd", 0] },
                0,
              ],
            },
          },
          monthTokens: { $sum: { $cond: [{ $gte: ["$createdAt", monthStart] }, usageTokenTotalExpression, 0] } },
          monthEventCount: { $sum: { $cond: [{ $gte: ["$createdAt", monthStart] }, 1, 0] } },
          eventCount: { $sum: 1 },
          unpricedCount: {
            $sum: { $cond: [{ $eq: ["$costStatus", "unpriced"] }, 1, 0] },
          },
          inputTokens: { $sum: { $ifNull: ["$inputTokens", 0] } },
          cachedInputTokens: { $sum: { $ifNull: ["$cachedInputTokens", 0] } },
          cacheWriteTokens: {
            $sum: {
              $add: [
                { $ifNull: ["$cacheWriteTokens", 0] },
                { $ifNull: ["$cacheWriteLongTokens", 0] },
              ],
            },
          },
          outputTokens: { $sum: { $ifNull: ["$outputTokens", 0] } },
          audioOutputTokens: { $sum: { $ifNull: ["$audioOutputTokens", 0] } },
          durationSeconds: { $sum: { $ifNull: ["$durationSeconds", 0] } },
          lastEventAt: { $max: "$createdAt" },
        },
      },
    ]);

    for (const row of userRows) {
      const userId = row._id.userId || "anonymous";
      const surface = row._id.surface;
      const lastIso = (row.lastEventAt || now).toISOString();

      let entry = byUser.get(userId);
      if (!entry) {
        entry = {
          userId,
          trackedCostUsd: 0,
          monthTrackedCostUsd: 0,
          monthTokens: 0,
          monthEventCount: 0,
          trackedEventCount: 0,
          unpricedEventCount: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          audioOutputTokens: 0,
          lastEventAt: lastIso,
          breakdown: emptyBreakdown(),
        };
        byUser.set(userId, entry);
      }

      entry.trackedCostUsd += row.costUsd;
      entry.monthTrackedCostUsd += row.monthCostUsd;
      entry.monthTokens += row.monthTokens || 0;
      entry.monthEventCount += row.monthEventCount || 0;
      entry.trackedEventCount += row.eventCount;
      entry.unpricedEventCount += row.unpricedCount;
      entry.inputTokens += row.inputTokens;
      entry.cachedInputTokens += row.cachedInputTokens;
      entry.cacheWriteTokens += row.cacheWriteTokens;
      entry.outputTokens += row.outputTokens;
      entry.audioOutputTokens += row.audioOutputTokens;
      if (lastIso > entry.lastEventAt) entry.lastEventAt = lastIso;
      accumulateSurface(entry.breakdown, surface, row.costUsd, row.eventCount, row.durationSeconds);

      trackedCostUsd += row.costUsd;
      monthTrackedCostUsd += row.monthCostUsd;
      trackedEventCount += row.eventCount;
      unpricedEventCount += row.unpricedCount;
      totalInputTokens += row.inputTokens;
      totalCachedInputTokens += row.cachedInputTokens;
      totalCacheWriteTokens += row.cacheWriteTokens;
      totalOutputTokens += row.outputTokens;
      totalAudioOutputTokens += row.audioOutputTokens;
      accumulateSurface(totalBreakdown, surface, row.costUsd, row.eventCount, row.durationSeconds);
    }

    if (sessionIds && sessionIds.length > 0) {
      const sessionRows: Array<{
        _id: { sessionId: string; surface: AgentUsageSurface };
        costUsd: number;
        eventCount: number;
        unpricedCount: number;
        cachedInputTokens: number;
        cacheWriteTokens: number;
        durationSeconds: number;
      }> = await AgentUsageEvent.aggregate([
        { $match: { sessionId: { $in: sessionIds } } },
        {
          $group: {
            _id: { sessionId: "$sessionId", surface: "$surface" },
            costUsd: {
              $sum: {
                $cond: [{ $eq: ["$costStatus", "priced"] }, { $ifNull: ["$costUsd", 0] }, 0],
              },
            },
            eventCount: { $sum: 1 },
            unpricedCount: {
              $sum: { $cond: [{ $eq: ["$costStatus", "unpriced"] }, 1, 0] },
            },
            cachedInputTokens: { $sum: { $ifNull: ["$cachedInputTokens", 0] } },
            cacheWriteTokens: {
              $sum: {
                $add: [
                  { $ifNull: ["$cacheWriteTokens", 0] },
                  { $ifNull: ["$cacheWriteLongTokens", 0] },
                ],
              },
            },
            durationSeconds: { $sum: { $ifNull: ["$durationSeconds", 0] } },
          },
        },
      ]);

      for (const row of sessionRows) {
        const sessionId = row._id.sessionId;
        if (!sessionId) continue;
        let entry = bySession.get(sessionId);
        if (!entry) {
          entry = {
            sessionId,
            trackedCostUsd: 0,
            trackedEventCount: 0,
            unpricedEventCount: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            breakdown: emptyBreakdown(),
          };
          bySession.set(sessionId, entry);
        }
        entry.trackedCostUsd += row.costUsd;
        entry.trackedEventCount += row.eventCount;
        entry.unpricedEventCount += row.unpricedCount;
        entry.cachedInputTokens += row.cachedInputTokens;
        entry.cacheWriteTokens += row.cacheWriteTokens;
        accumulateSurface(entry.breakdown, row._id.surface, row.costUsd, row.eventCount, row.durationSeconds);
      }
    }
  } catch (err) {
    logger.warn({ err }, "Failed to aggregate AgentUsageEvent costs");
  }

  return {
    pricingVersion: OPENAI_PRICING_VERSION,
    monthStartUtc: monthStart.toISOString(),
    trackedCostUsd,
    monthTrackedCostUsd,
    monthTokens: [...byUser.values()].reduce((sum, user) => sum + user.monthTokens, 0),
    monthEventCount: [...byUser.values()].reduce((sum, user) => sum + user.monthEventCount, 0),
    trackedEventCount,
    unpricedEventCount,
    totalInputTokens,
    totalCachedInputTokens,
    totalCacheWriteTokens,
    totalOutputTokens,
    totalAudioOutputTokens,
    breakdown: totalBreakdown,
    byUser,
    bySession,
  };
}

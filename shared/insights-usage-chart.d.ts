/** Server-computed chart payload, persisted with an Insights assistant message. */
export interface InsightsUsageChart {
  id: string;
  title: string;
  period: string;
  interval: "day" | "month";
  start: string;
  end: string;
  asOf: string;
  totalUsd: number;
  unpricedCalls: number;
  status: "ready" | "empty" | "unavailable";
  reason?: string;
  points: Array<{
    start: string;
    end: string;
    costUsd: number;
    cumulativeUsd: number;
    calls: number;
    unpricedCalls: number;
  }>;
  defaultView?: "period" | "cumulative";
  monthlyForecast?: {
    baselineStart: string; baselineEnd: string; dailyRateUsd: number;
    months: Array<{ month: string; recordedUsd: number; projectedUsd: number; totalUsd: number }>;
  };
  projection?: { end: string; totalUsd: number; dailyRateUsd: number };
  projectionUnavailable?: string;
  monthlyLimit?: { usd: number; waived: boolean };
}

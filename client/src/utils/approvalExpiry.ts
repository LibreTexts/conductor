import { useEffect, useState } from "react";
import type { AgentApprovalCard } from "../api";

export function isPendingApproval(approval: AgentApprovalCard | undefined, now = Date.now()) {
  return approval?.status === "pending" && Date.parse(approval.expiresAt) > now;
}

/** Re-render at expiry, and recheck when returning to a suspended/background tab. */
export function useApprovalClock(approvals: (AgentApprovalCard | undefined)[]) {
  const [clockVersion, tick] = useState(0);
  const now = Date.now();
  const nextExpiry = approvals.reduce((next, approval) =>
    isPendingApproval(approval, now) ? Math.min(next, Date.parse(approval!.expiresAt)) : next,
  Infinity);

  useEffect(() => {
    const refresh = () => tick(value => value + 1);
    const timer = Number.isFinite(nextExpiry)
      ? window.setTimeout(refresh, Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now())))
      : undefined;
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [nextExpiry, clockVersion]);
  return now;
}

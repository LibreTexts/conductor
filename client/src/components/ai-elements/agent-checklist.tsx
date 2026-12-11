import { useState } from "react";
import { Card, Collapsible } from "@libretexts/davis-react";
import { IconCheck, IconCircle, IconClock, IconClockX, IconLoader2, IconAlertCircle, IconX, IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { AgentChecklist as Checklist } from "../../api";
const states = {
  pending: { label: "Not started", Icon: IconCircle, color: "text-slate-400" },
  waiting_approval: { label: "Awaiting approval", Icon: IconClock, color: "text-amber-700" },
  expired: { label: "Approval expired", Icon: IconClockX, color: "text-slate-500" },
  waiting_change: { label: "Read after change", Icon: IconClock, color: "text-slate-500" },
  running: { label: "Running", Icon: IconLoader2, color: "text-primary motion-safe:animate-spin" },
  completed: { label: "Confirmed", Icon: IconCheck, color: "text-emerald-700" },
  failed: { label: "Failed", Icon: IconX, color: "text-red-700" },
  uncertain: { label: "Check outcome", Icon: IconAlertCircle, color: "text-amber-700" },
  cancelled: { label: "Cancelled", Icon: IconX, color: "text-slate-500" },
};
export function AgentChecklist({ checklist, approvalExpired = false }: { checklist: Checklist; approvalExpired?: boolean }) {
  const [open, setOpen] = useState(true);
  const Chevron = open ? IconChevronDown : IconChevronRight;
  const complete = checklist.items.filter(item => item.status === "completed").length;
  return <Card variant="outline" padding="sm" className="w-full min-w-0 text-sm">
    <Collapsible open={open} onOpenChange={setOpen}>
      <Collapsible.Trigger className="flex w-full min-w-0 items-center justify-between gap-3 text-left">
        <span className="min-w-0 break-words font-semibold">{checklist.title}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-slate-500">{complete}/{checklist.items.length} confirmed<Chevron size={14} aria-hidden="true" /></span>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <ol aria-label="Task checklist" className="m-0! mt-3! list-none! space-y-3 p-0!">
          {checklist.items.map(item => {
            const timedOut = approvalExpired && (item.status === "waiting_approval" || item.status === "waiting_change");
            const state = timedOut ? states.expired : states[item.status] || states.uncertain;
            return <li key={item.id} className="flex items-start gap-2">
              <state.Icon size={16} className={`mt-0.5 shrink-0 ${state.color}`} aria-hidden="true" />
              <div className="min-w-0 flex-1"><div className="break-words text-xs font-medium">{item.label}</div>
                <div className="text-xs text-slate-500">{state.label}</div>
                {item.detail && !timedOut && item.status !== "completed" && <p className="m-0! mt-1! break-words text-xs text-slate-500">{item.detail}</p>}
              </div>
            </li>;
          })}
        </ol>
        {approvalExpired && checklist.items.some(item => item.status === "waiting_approval" || item.status === "waiting_change") && <p className="mb-0! mt-3! text-xs text-slate-500">Ask Benny to refresh this proposal.</p>}
      </Collapsible.Content>
    </Collapsible>
  </Card>;
}

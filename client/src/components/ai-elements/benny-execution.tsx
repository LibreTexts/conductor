import { memo, useEffect, useState, type ReactNode } from "react";
import { IconBolt, IconClock, IconHourglass, IconListCheck, IconCheck, IconCompass, IconDeviceDesktop, IconFileCode, IconLoader2, IconShieldCheck, IconUserCheck, IconX } from "@tabler/icons-react";
import type { AgentApprovalCard } from "../../api";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@libretexts/davis-react";
import { Button, Card, Collapsible } from "@libretexts/davis-react";
import "./benny-execution.css";
import { isPendingApproval, useApprovalClock } from "../../utils/approvalExpiry";

// Davis presentation components consume Benny's existing execution and approval events.
export interface ExecutionStep {
  stepNumber: number;
  toolType: string;
  title: string;
  serverName?: string;
  toolName?: string;
  input?: Record<string, unknown>;
  outputPreview?: string;
  durationMs?: number;
  status: "completed" | "error";
}
function formatOutput(raw: string) {
  try { return JSON.stringify(JSON.parse(raw), null, 2); }
  catch { return raw; }
}

export const Tool = memo(function Tool({ step }: { step: ExecutionStep }) {
  const Icon = step.status === "error" ? IconX : ({ suggest_tools: IconCompass, get_tool_info: IconFileCode,
    create_checklist: IconListCheck, get_current_time: IconClock, wait: IconHourglass, read_current_screen: IconDeviceDesktop, get_current_user_info: IconUserCheck, review: IconShieldCheck }[step.toolType] || IconBolt);
  const label = ({ suggest_tools: "Discover", get_tool_info: "Schema", read_current_screen: "Screen",
    create_checklist: "Checklist", get_current_user_info: "Session", get_current_time: "Time", wait: "Wait", review: "Review" }[step.toolType] || "Tool");
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger className="py-1" aria-label={`${label}: ${step.title}`}>
        <TraceLine status={step.status === "error" ? "error" : undefined}>
          <TraceIcon><Icon /></TraceIcon>
          <TraceTitle title={step.title}>{step.title}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span className="rounded bg-slate-100 px-2 py-0.5">{label}</span>
          {step.serverName && <span>{step.serverName}</span>}
          {step.durationMs !== undefined && <span>{step.durationMs}ms</span>}
          <span>{step.status === "error" ? "Failed" : "Completed"}</span>
        </div>
        {step.toolName && <div className="break-all font-mono text-xs">{step.toolName}</div>}
        {step.input && Object.keys(step.input).length > 0 && <div>
          <div className="mb-1 text-xs font-semibold text-slate-600">Inputs</div>
          <pre className="benny-trace-pre rounded-lg border border-slate-200 bg-slate-50 text-slate-700">{JSON.stringify(step.input, null, 2)}</pre>
        </div>}
        {step.outputPreview && <div>
          <div className="mb-1 text-xs font-semibold text-slate-600">Output</div>
          <pre className="benny-trace-pre rounded-lg border border-slate-200 bg-slate-50 text-slate-700">{formatOutput(step.outputPreview)}</pre>
        </div>}
        {!step.input && !step.outputPreview && <p className="text-xs">No additional details recorded.</p>}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
});

export function ChainOfThought({ steps, durationMs, running = false, status, waiting = false, defaultExpanded }: {
  steps: ExecutionStep[]; durationMs?: number; running?: boolean; status?: string; waiting?: boolean; defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean | undefined>(defaultExpanded);
  // Keep the ticking clock inside the live trace; do not render the entire
  // transcript, Markdown, and composer once per second while waiting.
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    if (!running) return;
    const started = performance.now();
    setElapsedSec(0);
    const timer = window.setInterval(() => setElapsedSec(Math.floor((performance.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const liveSeconds = durationMs === undefined ? elapsedSec : Math.floor(durationMs / 1000);
  const open = expanded ?? running;
  const failed = steps.some(step => step.status === "error");
  const label = running ? `Working${liveSeconds ? ` · ${liveSeconds}s` : "…"}`
    : waiting ? `Awaiting approval · ${steps.length} steps`
    : `${failed ? "Finished" : "Completed"} ${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  return (
    <Trace className="benny-execution w-full">
      <TraceCollapsible open={open} onOpenChange={setExpanded}>
        <TraceCollapsibleTrigger className="py-1" aria-label={label}>
          <TraceLine status={running ? "running" : failed ? "error" : undefined}>
            <TraceIcon>{running ? <IconLoader2 className="benny-loading-spinner" /> : waiting ? <IconShieldCheck /> : failed ? <IconX /> : <IconCheck />}</TraceIcon>
            <TraceTitle className="font-medium">{label}</TraceTitle>
            {!running && durationMs !== undefined && <span className="shrink-0 text-xs tabular-nums">{Math.max(1, Math.round(durationMs / 1000))}s</span>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent forceMount hidden={!open}>
          <Trace>
            {steps.map((step, index) => <Tool key={`${step.stepNumber}-${index}`} step={step} />)}
            {!running && steps.length === 0 && <p className="text-xs">Answered without tool calls.</p>}
            {running && <TraceLine status="running" role="status"><TraceIcon><IconLoader2 className="benny-loading-spinner" /></TraceIcon><TraceTitle className="whitespace-normal">{status || "Preparing response…"}</TraceTitle></TraceLine>}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export function Confirmation({ approval, busy, processing, progress, error, onDecision, now: sharedNow }: {
  approval: AgentApprovalCard; busy: boolean; processing: boolean; error?: string | null;
  progress?: string;
  now?: number;
  onDecision: (id: string, approved: boolean) => void;
}) {
  const ownNow = useApprovalClock([approval]);
  const now = sharedNow ?? ownNow;
  const expires = Date.parse(approval.expiresAt);
  const expired = !isPendingApproval(approval, now);
  if (approval.status !== "pending") {
    const labels = { approved: "Action approved", rejected: "Action cancelled", expired: "Approval expired", failed: "Action could not complete", superseded: "Replaced by an updated request", moved: "Approval moved to a newer message" };
    return <div className="flex items-center gap-2 text-xs text-slate-500" role="status"><IconShieldCheck size={15} />{labels[approval.status]}</div>;
  }
  const actionLabel = (name: string) => {
    const label = name.replace(/^(projects|books|insights)_/, "").replaceAll("_", " ");
    return label.charAt(0).toUpperCase() + label.slice(1);
  };
  const firstAction = approval.actions[0];
  const title = approval.actions.length === 1 && firstAction
    ? `${actionLabel(firstAction.toolName)}?` : `Approve ${approval.actions.length} actions?`;
  return (
    <ActionDecisionCard
      title={title}
      description={processing ? <span role="status" aria-live="polite">{progress || "Processing…"}</span> : expired ? "Approval expired. Ask Benny to refresh this proposal."
        : approval.actions.length === 1 ? firstAction?.intent : "Review the proposed changes before proceeding."}
      processing={processing} error={error}
      actions={<>
        <Button type="button" disabled={busy} onClick={() => onDecision(approval.id, false)} variant="outline" size="sm">Deny</Button>
        <Button type="button" disabled={busy || expired} onClick={() => onDecision(approval.id, true)} variant="primary" size="sm">{processing ? "Processing…" : "Approve"}</Button>
      </>}
      details={<>
            {approval.actions.map((action, index) => <div key={index} className="benny-confirmation-action">
              {approval.actions.length > 1 && <div className="benny-confirmation-title">{actionLabel(action.toolName)}</div>}
              <p className="benny-confirmation-full-intent">{action.intent}</p>
              <div className="benny-confirmation-tool">{action.serverName} · {action.toolName}</div>
              <dl>
                {Object.entries(action.parameters).map(([key, value]) => <div key={key}>
                  <dt>{key}</dt>
                  <dd>{typeof value === "string" ? value || "(empty — clear this field)" : JSON.stringify(value, null, 2)}</dd>
                </div>)}
              </dl>
            </div>)}
            {Number.isFinite(expires) && <div className="benny-confirmation-expiry">Expires {new Date(expires).toLocaleTimeString()}.</div>}
      </>}
    />
  );
}

// Shared Davis presentation; each action keeps its own authenticated transport.
export function ActionDecisionCard({ title, description, actions, details, processing = false, error, label = "Action approval" }: {
  title: string; description?: ReactNode; actions: ReactNode; details: ReactNode;
  processing?: boolean; error?: string | null; label?: string;
}) {
  return <div role="region" aria-label={label} aria-busy={processing} className="w-full min-w-0">
    <Card variant="outline" padding="none" className="benny-confirmation">
      <div className="benny-confirmation-header">
        <IconShieldCheck className="benny-confirmation-icon" aria-hidden="true" />
        <div className="benny-confirmation-copy">
          <div className="benny-confirmation-title">{title}</div>
          <div className="benny-confirmation-description">{description}</div>
        </div>
        <div className="benny-confirmation-actions">{actions}</div>
      </div>
      <Collapsible className="benny-confirmation-details">
        <Collapsible.Trigger className="davis-disclosure-trigger"><span aria-hidden="true">›</span> View details</Collapsible.Trigger>
        <Collapsible.Content><div className="benny-confirmation-detail-body">{details}</div></Collapsible.Content>
      </Collapsible>
      {error && <p role="alert" className="benny-confirmation-error">{error}</p>}
    </Card>
  </div>;
}

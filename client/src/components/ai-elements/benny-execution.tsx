import { useEffect, useState } from "react";
import { IconBolt, IconCheck, IconCompass, IconDeviceDesktop, IconFileCode, IconLoader2, IconShieldCheck, IconUserCheck, IconX } from "@tabler/icons-react";
import type { AgentApprovalCard } from "../../api";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "../ui/trace";
import { Card } from "@libretexts/davis-react";
import "./benny-execution.css";

// shadcn AI Elements patterns, adapted to Benny's existing events and approval API.
// https://ui.shadcn.com/docs/ai-elements/radix/chain-of-thought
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

export function Tool({ step }: { step: ExecutionStep }) {
  const Icon = step.status === "error" ? IconX : ({ suggest_tools: IconCompass, get_tool_info: IconFileCode,
    read_current_screen: IconDeviceDesktop, get_current_user_info: IconUserCheck, review: IconShieldCheck }[step.toolType] || IconBolt);
  const label = ({ suggest_tools: "Discover", get_tool_info: "Schema", read_current_screen: "Screen",
    get_current_user_info: "Session", review: "Review" }[step.toolType] || "Tool");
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
}

export function ChainOfThought({ steps, durationMs, running = false, status, waiting = false }: {
  steps: ExecutionStep[]; durationMs?: number; running?: boolean; status?: string; waiting?: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? running;
  const failed = steps.some(step => step.status === "error");
  const label = running ? `Working${durationMs ? ` · ${Math.floor(durationMs / 1000)}s` : "…"}`
    : waiting ? `Awaiting approval · ${steps.length} steps`
    : `${failed ? "Finished" : "Completed"} ${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  return (
    <Trace className="benny-execution w-full">
      <TraceCollapsible open={open} onOpenChange={setExpanded}>
        <TraceCollapsibleTrigger className="py-1" aria-label={label}>
          <TraceLine status={running ? "running" : failed ? "error" : undefined}>
            <TraceIcon>{running ? <IconLoader2 className="animate-spin motion-reduce:animate-none" /> : waiting ? <IconShieldCheck /> : failed ? <IconX /> : <IconCheck />}</TraceIcon>
            <TraceTitle className="font-medium">{label}</TraceTitle>
            {!running && durationMs !== undefined && <span className="shrink-0 text-xs tabular-nums">{Math.max(1, Math.round(durationMs / 1000))}s</span>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent forceMount hidden={!open}>
          <Trace>
            {steps.map((step, index) => <Tool key={`${step.stepNumber}-${index}`} step={step} />)}
            {!running && steps.length === 0 && <p className="text-xs">Answered without tool calls.</p>}
            {running && <TraceLine status="running" role="status"><TraceIcon><IconLoader2 /></TraceIcon><TraceTitle className="whitespace-normal">{status || "Preparing response…"}</TraceTitle></TraceLine>}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export function Confirmation({ approval, busy, processing, error, onDecision }: {
  approval: AgentApprovalCard; busy: boolean; processing: boolean; error?: string | null;
  onDecision: (id: string, approved: boolean) => void;
}) {
  const [now, setNow] = useState(Date.now());
  const expires = Date.parse(approval.expiresAt);
  useEffect(() => {
    if (approval.status !== "pending" || !Number.isFinite(expires)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [approval.id, approval.status, expires]);
  const expired = !Number.isFinite(expires) || expires <= now;
  if (approval.status !== "pending") {
    const labels = { approved: "Action approved", rejected: "Action cancelled", expired: "Approval expired", failed: "Action could not complete" };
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
    <div role="region" aria-label="Action approval" aria-busy={processing} className="w-full min-w-0">
      <Card variant="outline" padding="none" className="benny-confirmation">
        <div className="benny-confirmation-header">
          <IconShieldCheck className="benny-confirmation-icon" aria-hidden="true" />
          <div className="benny-confirmation-copy">
            <div className="benny-confirmation-title">{title}</div>
            <p className="benny-confirmation-description" title={firstAction?.intent}>
              {expired ? "Approval expired. Submit a new request to continue."
                : approval.actions.length === 1 ? firstAction?.intent : "Review the proposed changes before proceeding."}
            </p>
          </div>
          <div className="benny-confirmation-actions">
            <button type="button" disabled={busy} onClick={() => onDecision(approval.id, false)} className="benny-confirmation-deny">Deny</button>
            <button type="button" disabled={busy || expired} onClick={() => onDecision(approval.id, true)} className="benny-confirmation-approve">{processing ? "Processing…" : "Approve"}</button>
          </div>
        </div>
        <details className="benny-confirmation-details">
          <summary><span aria-hidden="true">›</span> View details</summary>
          <div className="benny-confirmation-detail-body">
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
          </div>
        </details>
        {error && <p role="alert" className="benny-confirmation-error">{error}</p>}
      </Card>
    </div>
  );
}

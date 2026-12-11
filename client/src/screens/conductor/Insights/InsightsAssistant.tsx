import UsageChart from "./UsageChart";
import type { InsightsUsageChart } from "../../../../../shared/insights-usage-chart";
import { ChatDraft, useChatDraft } from "../../../components/ai-elements/chat-draft";
import { prepareInsightsScreenshot, type InsightsScreenshot } from "./screenshots";
import { Button, IconButton, Collapsible, Textarea, Input } from "@libretexts/davis-react";
import { useEffect, useRef, useState } from "react";
import { IconPhoto, IconArrowUp, IconArrowUpRight, IconBook2, IconBraces, IconCheck, IconChevronDown, IconChevronLeft, IconChevronRight, IconLoader2, IconPlugConnected, IconPlugConnectedX, IconPlus, IconRefresh, IconShieldCheck, IconSparkles, IconStack2, IconX } from "@tabler/icons-react";
import { AgentMarkdown } from "../../../components/ai-elements/agent-markdown";
import api from "../../../api";
import { ChainOfThought, Confirmation, type ExecutionStep } from "../../../components/ai-elements/benny-execution";
import { ConversationScroll } from "../../../components/ai-elements/conversation-scroll";
import "./insights-assistant.css";

interface RegistrationProposal {
  kind?: "register_tool";
  id: string; status: "pending" | "approved" | "rejected" | "failed" | "expired"; expiresAt: string;
  draft: { name: string; serverName: string; description: string; endpointId: string; serverDescription: string;
    generatedInput?: { schemaJson: string; bindings: { name: string; in: string }[]; limitations: string[] } };
  generatedSchema?: unknown;
  endpoint: { method: string; route: string; input_schema: unknown; handler: string } | null;
  error?: string;
}
interface ConnectionProposal extends Omit<RegistrationProposal, "kind" | "draft"> {
  kind: "set_connection";
  draft: { targetType: "server" | "tool"; targetName: string; serverName: string; enabled: boolean };
  description: string;
  result?: { effectiveEnabled: boolean };
}
type Proposal = RegistrationProposal | ConnectionProposal;
interface Message { usageCharts?: InsightsUsageChart[]; screenshots?: Array<{ name: string; dataUrl?: string }>; role: "user" | "assistant"; content: string; steps?: ExecutionStep[]; durationMs?: number; proposal?: Proposal; proposals?: Proposal[] }
const cardsFor = (message: Message) => message.proposals || (message.proposal ? [message.proposal] : []);
function errorText(error: any) { return error?.response?.data?.errMsg || error?.message || "Request failed. Please try again."; }

export default function InsightsAssistant({ onRegistered, onClose, onNetworkChanged, obscured = false }: {
  onRegistered: (serverName: string, toolName: string) => void; onClose: () => void;
  obscured?: boolean; onNetworkChanged?: () => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [sessionId, setSessionId] = useState<string>();
  const draft = useChatDraft();
  const setInput = draft.set;
  const [screenshots, setScreenshots] = useState<InsightsScreenshot[]>([]);
  const [preparingImages, setPreparingImages] = useState(false);
  const preparingRef = useRef(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deciding, setDeciding] = useState<string>();
  const [error, setError] = useState("");
  const [inventory, setInventory] = useState<{ total: number; supported: number; aiDraftable?: number; collection: string }>();
  const [indexing, setIndexing] = useState(false);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    const next = messages.flatMap(cardsFor).filter(p => p.status === "pending").map(p => Date.parse(p.expiresAt)).filter(time => time > Date.now()).sort((a, b) => a - b)[0];
    if (!next) return;
    const timer = window.setTimeout(() => setClock(Date.now()), next - Date.now() + 1);
    return () => window.clearTimeout(timer);
  }, [messages, clock]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    Promise.all([api.getInsightsAgentSession(), api.getInsightsEndpointStatus()]).then(([session, status]) => {
      if (!mounted.current) return;
      setMessages(session.messages || []); setSessionId(session.sessionId || undefined); setInventory(status);
    }).catch(e => { if (mounted.current) setError(errorText(e)); }).finally(() => { if (mounted.current) setLoading(false); });
    return () => { mounted.current = false; };
  }, []);
  const pending = messages.flatMap(cardsFor).some(p => p.status === "pending" && Date.parse(p.expiresAt) > Math.max(clock, Date.now()));
  const addScreenshots = async (files: File[]) => {
    if (!files.length || busy || loading || pending || preparingRef.current) return;
    if (screenshots.length + files.length > 3) { setError("Attach up to three screenshots per message."); return; }
    preparingRef.current = true; setPreparingImages(true); setError("");
    try {
      const prepared = await Promise.all(files.map(prepareInsightsScreenshot));
      if (mounted.current) setScreenshots(previous => [...previous, ...prepared]);
    } catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { preparingRef.current = false; if (mounted.current) setPreparingImages(false); }
  };
  const send = async (text = draft.get()) => {
    if ((!text.trim() && !screenshots.length) || busy || loading || pending || preparingRef.current) return;
    const attached = screenshots;
    setBusy(true); setError(""); setInput(""); setScreenshots([]);
    setMessages(previous => [...previous, { role: "user", content: text, ...(attached.length ? { screenshots: attached } : {}) }]);
    try {
      const result = await api.sendInsightsAgentMessage(text, sessionId, attached.length ? attached : undefined);
      if (!mounted.current) return;
      setSessionId(result.sessionId); setMessages(previous => [...previous, result.message]);
    } catch (e) {
      if (mounted.current) { setError(errorText(e)); setInput(text); setScreenshots(attached); setMessages(previous => previous.slice(0, -1)); }
    } finally { if (mounted.current) setBusy(false); }
  };
  const decide = async (id: string, approved: boolean) => {
    if (deciding) return;
    setDeciding(id); setError("");
    try {
      const result = await api.decideInsightsTool(id, approved);
      if (!mounted.current) return;
      setMessages(previous => previous.map(message => ({ ...message,
        proposals: cardsFor(message).map(proposal => proposal.id === id ? result.proposal : proposal),
      })));
      if (result.proposal.status === "approved") onNetworkChanged?.();
      if (result.proposal.error) setError(result.proposal.error);
    } catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { if (mounted.current) setDeciding(undefined); }
  };
  const reindex = async () => {
    setIndexing(true); setError("");
    try {
      await api.reindexInsightsEndpoints();
      const status = await api.getInsightsEndpointStatus();
      if (mounted.current) setInventory(status);
    }
    catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { if (mounted.current) setIndexing(false); }
  };

  return <aside className="insights-assistant" aria-label="Insights administrator assistant" style={obscured ? { visibility: "hidden" } : undefined}>
    <header className="insights-assistant-header">
      <div className="insights-assistant-symbol"><IconSparkles size={22} stroke={1.6} /></div>
      <div className="min-w-0 flex-1"><div className="insights-assistant-eyebrow">BENNY WORKSPACE</div><h2>Insights assistant</h2></div>
      <span className="insights-assistant-admin" title="Only accessible to superadmins"><IconShieldCheck size={13} />Admin</span>
      <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm" type="button" title="New conversation" aria-label="New Insights conversation" disabled={busy || !!deciding || pending || preparingImages} onClick={() => { setSessionId(undefined); setMessages([]); setInput(""); setScreenshots([]); setError(""); }} icon={<IconPlus size={18} />} />
      <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm" type="button" title="Close" aria-label="Close Insights assistant" onClick={onClose} icon={<IconX size={18} />} />
    </header>
    <div className="insights-assistant-inventory">
      <Collapsible className="insights-assistant-inventory-disclosure"><Collapsible.Trigger className="davis-disclosure-trigger"><IconStack2 size={15} /><span>Endpoint inventory</span><span className="insights-assistant-inventory-count">{inventory?.total ?? "…"}</span><IconChevronDown size={14} className="insights-assistant-chevron" /></Collapsible.Trigger><Collapsible.Content>
        <div className="insights-assistant-stats">
          <div><strong>{inventory?.total ?? "—"}</strong><span>Endpoints</span></div>
          <div><strong>{inventory?.supported ?? "—"}</strong><span>Ready for tools</span></div>
          <div><strong>{inventory?.aiDraftable ?? "—"}</strong><span>AI schema drafts</span></div>
        </div>
      </Collapsible.Content></Collapsible>
      <div className="insights-assistant-inventory-sync"><IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm" type="button" aria-label="Sync endpoint catalog" tooltip="Rebuild endpoint search index and refresh counts" disabled={indexing} onClick={reindex} icon={<IconRefresh size={16} className={indexing ? "animate-spin" : ""} />} /></div>
    </div>
    <ConversationScroll resetKey={sessionId || "new"} followOutput className="insights-assistant-conversation" contentClassName="gap-6">
      {loading ? <div className="insights-assistant-empty"><IconLoader2 className="animate-spin" size={22} /><p>Loading your workspace…</p></div>
        : !messages.length ? <div className="insights-assistant-empty">
          <div className="insights-assistant-welcome-icon"><IconSparkles size={28} stroke={1.4} /></div>
          <span className="insights-assistant-eyebrow">BENNY TOOLS &amp; USAGE</span><h3>Explore Benny’s tools and spending.</h3>
          <p>Ask about a user’s spending, estimate future usage, or describe a capability to prepare a tool for approval.</p>
          <Button variant="ghost" size="sm" onClick={() => send("Find the endpoint for creating a book for a project, and help me create a tool for Benny.")}><IconBook2 size={20} /><span><strong>Create books for projects</strong><small>Find an endpoint and draft a tool</small></span><IconArrowUpRight size={17} /></Button>
          <Button variant="ghost" size="sm" onClick={() => send("How much have all users spent on Benny this month, and what is the projected total by month end?")}><IconSparkles size={20} /><span><strong>Explore spending</strong><small>Recorded costs and a month-end estimate</small></span><IconArrowUpRight size={17} /></Button>
          <Button variant="ghost" size="sm" onClick={() => send("What project tools does Benny already have? Show their schemas.")}><IconBraces size={20} /><span><strong>Explore existing tools</strong><small>Inspect capabilities and input schemas</small></span><IconArrowUpRight size={17} /></Button>
        </div> : messages.map((message, index) => <div key={index} className={`insights-assistant-message ${message.role}`}>
          {message.role === "assistant" && <div className="insights-assistant-message-label"><IconSparkles size={13} />Insights</div>}
          {message.steps?.length ? <ChainOfThought steps={message.steps} durationMs={message.durationMs} waiting={cardsFor(message).some(p => p.status === "pending")} /> : null}
          {message.screenshots?.length ? <div className="insights-screenshot-previews">{message.screenshots.map((shot, i) => <div key={i}>
            {shot.dataUrl ? <img src={shot.dataUrl} alt={`Attached screenshot: ${shot.name}`} /> : <span>{shot.name} · screenshot not retained</span>}
          </div>)}</div> : null}
          <div className="insights-assistant-prose"><AgentMarkdown>{message.content}</AgentMarkdown></div>
          {message.usageCharts?.map(chart => <UsageChart key={chart.id} chart={chart} />)}
          {cardsFor(message).length > 0 && <TaskProposalStack proposals={cardsFor(message)} deciding={deciding} onDecision={decide} onShow={onRegistered} />}
        </div>)}
      {busy && <div className="insights-assistant-thinking" role="status"><IconLoader2 size={16} className="animate-spin" /> Checking your request…</div>}
    </ConversationScroll>
    <footer className="insights-assistant-footer">
      {error && <p role="alert" className="insights-assistant-error">{error}</p>}
      {pending && <p className="insights-assistant-hint">Review each pending task to continue.</p>}
      <Input ref={imageInput} type="file" name="insights-screenshots" label="Choose screenshots" className="sr-only" multiple accept="image/png,image/jpeg,image/webp"
        disabled={busy || loading || pending || preparingImages} onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ""; void addScreenshots(files); }} />
      {screenshots.length > 0 && <div className="insights-screenshot-previews">{screenshots.map((shot, index) => <div key={index}>
        <img src={shot.dataUrl} alt={`Screenshot preview: ${shot.name}`} />
        <IconButton size="sm" aria-label={`Remove screenshot ${index + 1}`} disabled={busy || preparingImages} icon={<IconX size={14} />} onClick={() => setScreenshots(previous => previous.filter((_, i) => i !== index))} />
      </div>)}</div>}
      <ChatDraft draft={draft}>{({ field, hasText }) => <form onSubmit={e => { e.preventDefault(); void send(); }}>
        <Textarea name="insights-message" label="Message Insights assistant" labelClassName="sr-only" textareaClassName="insights-draft-field" aria-label="Message Insights assistant" placeholder="Ask about spending, tools, or paste a screenshot…" rows={2} {...field}
          disabled={busy || loading || pending} maxLength={6000}
          onPaste={e => {
            const images = Array.from(e.clipboardData.items).filter(item => item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter((file): file is File => !!file);
            if (!images.length) return;
            if (!e.clipboardData.getData("text/plain")) e.preventDefault();
            void addScreenshots(images);
          }}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <div className="insights-assistant-composer-bottom"><Button variant="ghost" size="sm" icon={<IconPhoto size={16} />} disabled={busy || loading || pending || preparingImages || screenshots.length >= 3} onClick={() => imageInput.current?.click()}>{preparingImages ? "Preparing…" : "Screenshot"}</Button><IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="primary" size="sm" type="submit" aria-label="Send to Insights assistant" disabled={(!hasText && !screenshots.length) || busy || loading || pending || preparingImages} icon={busy ? <IconLoader2 size={18} className="animate-spin" /> : <IconArrowUp size={18} />} /></div>
      </form>}</ChatDraft>
      <p className="insights-assistant-hint">Paste with ⌘V / Ctrl+V. Screenshots are sent to AI for this message, but aren’t saved in chat history.</p>
      <p className="insights-assistant-footnote"><IconShieldCheck size={12} />Each change needs your approval.</p>
    </footer>
  </aside>;
}

// Carousel-style navigation with a layered deck. Only the foreground task is
// mounted, so a hidden card can never receive focus or an approval click.
function TaskProposalStack({ proposals, deciding, onDecision, onShow }: {
  proposals: Proposal[]; deciding?: string;
  onDecision: (id: string, approved: boolean) => void;
  onShow: (server: string, tool: string) => void;
}) {
  const isPending = (proposal: Proposal) => proposal.status === "pending" && Date.parse(proposal.expiresAt) > Date.now();
  const [activeId, setActiveId] = useState(() => (proposals.find(isPending) || proposals[0]).id);
  const index = Math.max(0, proposals.findIndex(proposal => proposal.id === activeId));
  const active = proposals[index];
  const previous = useRef({ id: active.id, status: active.status });
  const panel = useRef<HTMLDivElement>(null);
  const focusNext = useRef(false);
  const pendingCount = proposals.filter(isPending).length;
  const reviewedCount = proposals.filter(p => p.status === "approved" || p.status === "rejected").length;
  const failedCount = proposals.filter(p => p.status === "failed").length;

  useEffect(() => {
    const before = previous.current;
    previous.current = { id: active.id, status: active.status };
    if (before.id !== active.id || !["pending", "failed"].includes(before.status) || !["approved", "rejected"].includes(active.status)) return;
    const next = [...proposals.slice(index + 1), ...proposals.slice(0, index)].find(isPending);
    if (next) {
      focusNext.current = !!panel.current?.contains(document.activeElement) || document.activeElement === document.body;
      setActiveId(next.id);
    }
  }, [active.id, active.status, index, proposals]);

  useEffect(() => {
    if (focusNext.current) { panel.current?.focus({ preventScroll: true }); focusNext.current = false; }
  }, [activeId]);

  if (proposals.length === 1) return <TaskProposalCard proposal={active} busy={!!deciding} processing={deciding === active.id} onDecision={onDecision} onShow={onShow} />;

  const progress = pendingCount ? `${pendingCount} pending` : failedCount ? `${failedCount} need attention` : reviewedCount === proposals.length ? "All reviewed" : `${reviewedCount} reviewed`;
  return <section className="insights-task-stack" aria-label="Task approvals" aria-roledescription="carousel">
    <div className="insights-task-stack-toolbar">
      <div className="insights-task-stack-counter" aria-live="polite" aria-atomic="true"><IconStack2 size={15} aria-hidden="true" /><span>Task {index + 1} <span className="insights-task-stack-total">of {proposals.length}</span></span></div>
      <span className="insights-task-stack-progress" data-complete={reviewedCount === proposals.length}>{progress}</span>
      <div className="insights-task-stack-navigation">
        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm" type="button" aria-label="Previous task" title="Previous task" disabled={!!deciding || index === 0} onClick={() => setActiveId(proposals[index - 1].id)} icon={<IconChevronLeft size={16} />} />
        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm" type="button" aria-label="Next task" title="Next task" disabled={!!deciding || index === proposals.length - 1} onClick={() => setActiveId(proposals[index + 1].id)} icon={<IconChevronRight size={16} />} />
      </div>
    </div>
    <div className="insights-task-stack-deck" data-layers={Math.min(proposals.length - 1, 2)}>
      <div key={active.id} ref={panel} className="insights-task-stack-front" role="group" aria-roledescription="slide" aria-label={`Task ${index + 1} of ${proposals.length}`} tabIndex={-1}>
        <TaskProposalCard proposal={active} busy={!!deciding} processing={deciding === active.id} onDecision={onDecision} onShow={onShow} />
      </div>
    </div>
  </section>;
}


function TaskProposalCard({ proposal, busy, processing, onDecision, onShow }: {
  proposal: Proposal; busy: boolean; processing: boolean;
  onDecision: (id: string, approved: boolean) => void;
  onShow: (server: string, tool: string) => void;
}) {
  if (proposal.kind === "set_connection") {
    const { draft } = proposal;
    const Icon = draft.enabled ? IconPlugConnected : IconPlugConnectedX;
    return <div className="insights-assistant-proposal">
      <div className="insights-assistant-proposal-heading"><span>CONNECTION CHANGE</span><span data-status={proposal.status}>{proposal.status === "pending" ? "Review needed" : proposal.status === "approved" ? "Updated" : proposal.status}</span></div>
      <div className="insights-assistant-tool-title"><Icon size={17} /><strong>{draft.enabled ? "Reconnect" : "Disconnect"} {draft.targetName}</strong></div>
      <p className="insights-assistant-group">{draft.targetType === "server" ? "Entire MCP group" : `Individual tool · ${draft.serverName}`}</p>
      <p>{proposal.description}</p>
      <Confirmation approval={{ id: proposal.id, status: proposal.status, expiresAt: proposal.expiresAt,
        actions: [{ toolName: `${draft.enabled ? "reconnect" : "disconnect"}_${draft.targetType === "server" ? "mcp" : "tool"}`, serverName: draft.serverName,
          intent: proposal.description, parameters: { ...draft } }] }}
        busy={busy} processing={processing} onDecision={onDecision} />
      {proposal.status === "approved" && draft.enabled && proposal.result?.effectiveEnabled === false && <p>The tool switch is on, but its MCP group is disconnected.</p>}
      {proposal.error && proposal.status === "failed" && <p role="alert" className="insights-assistant-error">{proposal.error}</p>}
      {proposal.status === "failed" && Date.parse(proposal.expiresAt) > Date.now() && <Button variant="ghost" size="sm" className="insights-assistant-show" disabled={busy} onClick={() => onDecision(proposal.id, true)}>Retry change</Button>}
    </div>;
  }
  return <div className="insights-assistant-proposal">
            <div className="insights-assistant-proposal-heading"><span>TOOL DEFINITION</span><span data-status={proposal.status}>{({ pending: "Review needed", approved: "Registered", rejected: "Cancelled", failed: "Needs attention", expired: "Expired" })[proposal.status]}</span></div>
            <div className="insights-assistant-tool-title"><IconBraces size={16} /><code>{proposal.draft.name}</code></div>
            <div className="insights-assistant-route"><span>{proposal.endpoint?.method}</span><code>{proposal.endpoint?.route}</code></div>
            <p className="insights-assistant-group">{proposal.draft.serverName}</p>
            <p>{proposal.draft.description}</p>
            <Collapsible><Collapsible.Trigger className="davis-disclosure-trigger">{proposal.draft.generatedInput ? "AI-drafted input schema" : "Input schema"}</Collapsible.Trigger><Collapsible.Content><pre>{JSON.stringify(proposal.generatedSchema || proposal.endpoint?.input_schema, null, 2)}</pre></Collapsible.Content></Collapsible>
            {proposal.draft.generatedInput && <>
              <Collapsible><Collapsible.Trigger className="davis-disclosure-trigger">Request field mapping</Collapsible.Trigger><Collapsible.Content><pre>{JSON.stringify(proposal.draft.generatedInput.bindings, null, 2)}</pre></Collapsible.Content></Collapsible>
              <p>Generated from endpoint code. The backend’s original validation and permissions still apply.</p>
              {proposal.draft.generatedInput.limitations.length > 0 && <ul>{proposal.draft.generatedInput.limitations.map((item, i) => <li key={i}>{item}</li>)}</ul>}
            </>}
            <Confirmation approval={{ id: proposal.id, status: proposal.status, expiresAt: proposal.expiresAt,
              actions: [{ toolName: "create_tool", serverName: proposal.draft.serverName,
                intent: `Register ${proposal.draft.name} for Benny. This does not execute the endpoint.`,
                parameters: { ...proposal.draft, method: proposal.endpoint?.method, route: proposal.endpoint?.route } }] }}
              busy={busy} processing={processing} onDecision={onDecision} />
            {proposal.status === "failed" && Date.parse(proposal.expiresAt) > Date.now() && <Button variant="ghost" size="sm" className="insights-assistant-show" disabled={busy} onClick={() => onDecision(proposal.id, true)}>Retry registration</Button>}
            {proposal.status === "approved" && <Button variant="ghost" size="sm" className="insights-assistant-show" onClick={() => onShow(proposal!.draft.serverName, proposal!.draft.name)}><IconCheck size={14} /> Show in network</Button>}
          </div>;
}

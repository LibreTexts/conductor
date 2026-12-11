import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, IconButton, Input, Link } from "@libretexts/davis-react";
import { IconPaperclip, IconX } from "@tabler/icons-react";
import api, { AgentAttachment, AgentAttachmentAction } from "../../api";
import { ActionDecisionCard } from "./benny-execution";

export interface SelectedAgentFile { metadata: AgentAttachment; file: File; sent?: boolean }
interface AttachmentProps {
  files: SelectedAgentFile[]; onFilesChange: (files: SelectedAgentFile[]) => void;
  request?: AgentAttachmentAction; onRequestChange: (request?: AgentAttachmentAction) => void;
  disabled: boolean; onBusyChange: (busy: boolean) => void;
}

export function AgentAttachmentPicker({ files, onFilesChange, onRequestChange, disabled, children, resetKey, enabled = true }: Omit<AttachmentProps, "onBusyChange"> & { children?: ReactNode; resetKey?: string; enabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [showFiles, setShowFiles] = useState(false);
  useEffect(() => { setError(""); setShowFiles(false); }, [resetKey]);
  const drafts = files.filter(file => !file.sent);
  const visibleFiles = showFiles ? files : drafts;
  const change = (next: SelectedAgentFile[]) => {
    onFilesChange(next); onRequestChange(undefined); setError("");
  };
  if (!enabled) return <div className="mb-2 flex items-center gap-1">{children}</div>;
  return <div className="mb-2 space-y-2 text-xs">
    <Input ref={input} type="file" name="benny-files" label="Choose attachments" multiple className="sr-only" disabled={disabled}
      onChange={event => {
        const incoming = Array.from(event.target.files || []);
        event.target.value = "";
        if (incoming.length + files.length > 5 || incoming.some(f => !f.size || f.size > 100_000_000 || f.name.length > 255)) {
          setError("Choose up to five nonempty files, at most 100 MB each, with names under 256 characters."); return;
        }
        // Metadata only. Never call FileReader, text(), arrayBuffer(), or an embedding API.
        change([...files, ...incoming.map(file => ({ file, metadata: { id: crypto.randomUUID(), name: file.name, size: file.size, type: file.type } }))]);
      }} />
    <div className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Message tools">
      <IconButton type="button" variant="ghost" size="sm" aria-label="Attach files" title="Attach files — Benny sees names and sizes, not contents" iconClassName="items-center justify-center [&>svg]:shrink-0" disabled={disabled} onClick={() => input.current?.click()} icon={<IconPaperclip size={18} />} />
      {files.length > 0 && <Button type="button" variant="ghost" size="sm" aria-expanded={showFiles} aria-label={`${files.length} ${files.length === 1 ? "file" : "files"} available in this conversation`} title="Review files available for follow-up requests" onClick={() => setShowFiles(previous => !previous)}>{files.length} {files.length === 1 ? "file" : "files"}</Button>}
      {children}
    </div>
    {visibleFiles.length > 0 && <>
      <ul aria-label="Available attachments" className="list-none! m-0! max-h-28 overflow-y-auto p-0!">{visibleFiles.map(({ metadata: file, sent }) => <li key={file.id} className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2 py-1">
        <span className="min-w-0 truncate" title={file.name}>{file.name} · {file.size < 1_000_000 ? `${Math.max(1, Math.round(file.size / 1000))} KB` : `${(file.size / 1_000_000).toFixed(1)} MB`}{sent ? " · Available" : ""}</span>
        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" size="sm" variant="ghost" aria-label={`Remove ${file.name}`} disabled={disabled} icon={<IconX size={14} />} onClick={() => change(files.filter(f => f.metadata.id !== file.id))} />
      </li>)}</ul>
      <p className="m-0! text-xs text-slate-500">Names and sizes only. Files stay available for follow-up requests until uploaded or this page reloads.</p>
    </>}
    {error && <Alert variant="error" message={error} dismissible onDismiss={() => setError("")} />}
  </div>;
}

export function AgentAttachmentConfirmation({ files, onFilesChange, request, onRequestChange, disabled, onBusyChange }: AttachmentProps) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uploaded, setUploaded] = useState<AgentAttachmentAction["destination"]>();
  const [cancelled, setCancelled] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  // A newly prepared action must not inherit the previous card's error/disabled state.
  const [previousRequest, setPreviousRequest] = useState(request);
  if (request !== previousRequest) {
    setPreviousRequest(request);
    if (request) { setError(""); setUploaded(undefined); setCancelled(false); setUncertain(false); }
  }
  const selected = request?.attachments.map(a => files.find(f => f.metadata.id === a.id));
  const ready = !!selected?.length && selected.every(Boolean);
  async function upload() {
    if (!request || !ready || disabled || inFlight.current || uncertain) return;
    inFlight.current = true; setBusy(true); onBusyChange(true); setError("");
    try {
      const form = new FormData();
      selected!.forEach(f => form.append(request.fileField, f!.file));
      const result = await api.uploadAgentAttachments(request.actionId, request.parameters, form);
      if (result.data.err) throw { response: { status: result.status, data: result.data } };
      setUploaded(request.destination);
      onFilesChange(files.filter(f => !request.attachments.some(a => a.id === f.metadata.id)));
      onRequestChange(undefined);
    } catch (failure: any) {
      // Only definite pre-storage rejections allow a manual retry.
      const status = failure?.response?.status;
      const rejected = [400, 401, 403, 404, 413, 415, 422, 429].includes(status);
      const detail = typeof failure?.response?.data?.errMsg === "string" ? failure.response.data.errMsg : "";
      setUncertain(!rejected);
      setError(rejected
        ? `${detail || "The upload was rejected."} Your files are still attached; fix the issue and try again.`
        : `${detail ? `${detail} ` : ""}Upload could not be confirmed. Check the destination before trying again to avoid duplicates. Your files are still attached.`);
    } finally { inFlight.current = false; setBusy(false); onBusyChange(false); }
  }
  return <>
    {request && <ActionDecisionCard label="File action approval" title={`${request.label}?`} processing={busy} error={error || (!ready ? "These files are no longer available on this page. Select them again and ask Benny to prepare a new upload." : undefined)}
      description={<>{request.attachments.length} {request.attachments.length === 1 ? "file" : "files"} · <Link href={request.destination.href} external className="text-xs! leading-relaxed!">{request.destination.label}</Link></>}
      actions={<>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { onRequestChange(undefined); setCancelled(true); setError(""); }}>Cancel</Button>
        <Button size="sm" disabled={disabled || busy || !ready || uncertain} loading={busy} onClick={upload}>{request.label}</Button>
      </>}
      details={<>
        <ul className="m-0! list-none! space-y-1 p-0!">{request.attachments.map(file => <li key={file.id} className="break-all text-xs">{file.name} · {Math.max(1, Math.round(file.size / 1000))} KB</li>)}</ul>
        <p className="mt-2! text-xs text-slate-500">Only these files will be uploaded. Benny cannot read their contents.</p>
        <Link href={request.destination.href} external className="text-xs!">{request.destination.label}</Link>
      </>}
    />}
    {uploaded && <p role="status" className="text-xs text-slate-600">Uploaded to <Link href={uploaded.href} external className="text-xs!">{uploaded.label}</Link>. Benny did not read the files.</p>}
    {!request && cancelled && <p role="status" className="text-xs text-slate-500">Upload cancelled. Your files are still available.</p>}
  </>;
}

// Combined surface for isolated consumers; the chat places these in separate areas.
export function AgentAttachments(props: AttachmentProps) {
  const [busy, setBusy] = useState(false);
  return <>
    <AgentAttachmentPicker {...props} disabled={props.disabled || busy} />
    <AgentAttachmentConfirmation {...props} onBusyChange={value => { setBusy(value); props.onBusyChange(value); }} />
  </>;
}

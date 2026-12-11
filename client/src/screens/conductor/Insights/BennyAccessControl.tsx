import { useState } from "react";
import { Alert, Button, Input, Modal, Text } from "@libretexts/davis-react";
import api from "../../../api";

export interface BennyAccess {
  source?: "manual" | "monthly_budget";
  budgetMonth?: string;
  budgetOverrideMonth?: string;
  suspended: boolean;
  updatedAt?: string;
  updatedBy?: string;
  reason?: string;
}

export function BennySuspensionBanner({ access }: { access?: BennyAccess }) {
  if (!access?.suspended) return null;
  return <Alert variant="warning" asHeading="p" className="mb-3"
    title={access.source === "monthly_budget" ? "Benny paused · Monthly limit reached" : "Benny suspended · Administrator decision"}
    message={access.reason || "Access was suspended by an administrator."} />;
}

export default function BennyAccessControl({ userId, name, access, onChange }: {
  userId: string; name: string; access?: BennyAccess; onChange: (access: BennyAccess) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const suspended = access?.suspended === true;
  async function save() {
    setSaving(true); setError("");
    try {
      const result = await api.setBennyAccess(userId, !suspended, reason);
      if (result.err) throw new Error();
      onChange(result.access);
      window.dispatchEvent(new Event("benny-network-changed"));
      setOpen(false);
    } catch {
      setError("Could not update access. Please try again.");
    } finally { setSaving(false); }
  }
  return <div className="mt-3 border-t border-slate-200 pt-3" onClick={event => event.stopPropagation()}>
    <div className="flex items-center justify-between gap-2">
      <Text size="sm" weight="semibold">Benny: {suspended ? "Suspended" : "Access enabled"}</Text>
      <Button size="sm" variant="outline" onClick={() => { setError(""); setReason(""); setOpen(true); }}>
        {suspended ? "Restore access" : "Suspend access"}
      </Button>
    </div>
    {access?.updatedAt && <Text size="xs" color="muted">
      Updated {new Date(access.updatedAt).toLocaleString()}{access.reason ? ` · ${access.reason}` : ""}
    </Text>}
    {!suspended && access?.budgetOverrideMonth === new Date().toISOString().slice(0, 7) && <Text size="xs" color="muted">Monthly limit waived by an administrator for {access.budgetOverrideMonth} (UTC).</Text>}
    <Modal open={open} onClose={() => { if (!saving) setOpen(false); }} size="sm">
      <Modal.Header>
        <Modal.Title className="text-xl! leading-tight! m-0!">{suspended ? "Restore access to Benny" : "Suspend access to Benny"}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div className="flex flex-col gap-5">
          <div>
            <p className="m-0! text-xs font-medium uppercase tracking-wide text-slate-500">Account</p>
            <p className="mt-1! mb-0! text-base font-semibold text-slate-900 break-words">{name}</p>
          </div>
          <p className="m-0! text-sm leading-6 text-slate-600">{suspended
            ? "Allow this user to use Benny again."
            : "Pause this user’s new chats, voice requests, and approved actions. Requests already running may finish."}</p>
          {suspended && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-600">
            Restoring access also waives the $10 spending limit for the rest of this month (UTC). The limit applies again next month.
          </div>}
          <div>
            <Input name={`benny-access-reason-${userId}`} label={suspended ? "Admin note (optional)" : "Admin reason (required)"}
              placeholder={suspended ? "Add a note for other administrators" : "Why are you suspending access?"}
              value={reason} maxLength={500} onChange={event => setReason(event.target.value)} />
            <p className="mt-2! mb-0! text-xs text-slate-500">Visible only to superadmins in Insights.</p>
          </div>
          {error && <p role="alert" className="m-0! text-sm text-red-700">{error}</p>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
        <Button disabled={saving || (!suspended && !reason.trim())} onClick={save}>{saving ? "Saving…" : suspended ? "Restore access" : "Suspend access"}</Button>
      </Modal.Footer>
    </Modal>
  </div>;
}

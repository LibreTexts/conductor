import { useEffect, useState } from "react";
import { Card, Text } from "@libretexts/davis-react";
import api from "../../../api";

type Billing = { status: "available" | "not_configured"; amount?: number; projectId?: string; start: string; end: string; fetchedAt?: string };
export default function BennyBilling({ refresh }: { refresh: boolean }) {
  const [billing, setBilling] = useState<Billing | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (refresh) return;
    let cancelled = false;
    api.getAgentBilling().then(result => {
      if (cancelled) return;
      if (result.err) throw new Error();
      setBilling(result.billing); setError(false);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [refresh]);
  return <Card variant="outline" padding="md" className="mb-6 bg-white">
    <Text weight="semibold">OpenAI-reported spend · this month (UTC)</Text>
    {error ? <p role="status">Billing unavailable. Refresh to try again.</p>
      : !billing ? <p role="status">Loading billing…</p>
      : billing.status === "not_configured" ? <>
        <p className="font-semibold">Billing not connected</p>
        <Text size="sm" color="muted">Connect OpenAI billing to show provider-reported dollars. Per-user token totals do not provide an exact dollar charge.</Text>
      </> : <>
        <p className="my-2 text-2xl font-bold" title={`Provider total: ${billing.amount} USD`}>
          {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(billing.amount!)}
        </p>
        <Text size="sm" color="muted">Project {billing.projectId} · {new Date(billing.start).toLocaleDateString("en-US", { timeZone: "UTC" })} to {new Date(billing.end).toLocaleDateString("en-US", { timeZone: "UTC" })} (UTC)</Text>
        <Text size="sm" color="muted">All OpenAI usage in this project, including any other apps using it. Reporting may lag; this is not a final invoice or a per-user charge.</Text>
        <Text size="xs" color="muted">Last checked {new Date(billing.fetchedAt!).toLocaleString()} · cached for up to 5 minutes</Text>
      </>}
  </Card>;
}

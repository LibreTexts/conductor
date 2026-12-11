import { useEffect, useState } from "react";
import { Button, Input, Text } from "@libretexts/davis-react";
import { IconSearch } from "@tabler/icons-react";
import api from "../../../api";

type SearchUser = Awaited<ReturnType<typeof api.searchInsightsUsers>>["users"][number];
export default function InstructorSearch({ onSelect, disabled = false }: { onSelect: (user: SearchUser) => void; disabled?: boolean }) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<SearchUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setUsers([]); setError(""); setHasMore(false);
    if (!query.trim()) { setBusy(false); return; }
    setBusy(true);
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.searchInsightsUsers(query.trim());
        if (cancelled) return;
        if (result.err) throw new Error(result.errMsg || "Search failed.");
        setUsers(result.users); setHasMore(result.hasMore);
      } catch {
        if (!cancelled) setError("Could not search instructors. Please try again.");
      } finally { if (!cancelled) setBusy(false); }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query]);
  return <div className="mb-4">
    <Input name="instructorSearch" label="Find instructor" labelClassName="sr-only" aria-label="Find instructor" placeholder="Search by name, email, user ID or session ID…" value={query}
      onChange={event => setQuery(event.target.value)} maxLength={160} leftIcon={<IconSearch size={18} />} />
    {query.trim() && <div className="mt-2 rounded-lg border border-slate-200 p-3">
      <div role="status"><Text size="sm" color="muted">{busy ? "Searching all recorded users and sessions…" : error || (users.length ? `${users.length} matching instructors${hasMore ? " shown. Refine your search to find more." : "."}` : "No matching instructors found.")}</Text></div>
      {!!users.length && <ul aria-label="Matching instructors" className="m-0! mt-2! max-h-72 list-none! space-y-1 overflow-y-auto p-0!">
        {users.map(user => <li key={user.userId}><Button variant="ghost" fullWidth disabled={disabled} className="justify-start text-left" onClick={() => { onSelect(user); setQuery(""); }}>
          <span className="min-w-0 break-all"><strong>{user.name}</strong>{user.email && <span> · {user.email}</span>}<span className="block text-xs text-slate-500">User ID: {user.userId}{user.matchedSessionId ? ` · Session: ${user.matchedSessionId}` : ""}</span></span>
        </Button></li>)}
      </ul>}
    </div>}
  </div>;
}

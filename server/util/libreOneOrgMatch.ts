export type ConductorOrgNames = {
  name: string;
  shortName?: string;
  abbreviation?: string;
  aliases?: string[];
};

export type LibreOneOrgCandidate = {
  id: number;
  name: string;
  aliases?: { alias: string }[];
};

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Picks the LibreOne org that exactly matches one of a Conductor org's names.
 * LibreOne's org search is a `%like%` query, so candidates are noisy: only a
 * single distinct exact match counts. Returns null when none or several match.
 */
export function matchLibreOneOrg<T extends LibreOneOrgCandidate>(
  org: ConductorOrgNames,
  candidates: T[]
): T | null {
  const names = new Set(
    [org.name, org.shortName, org.abbreviation, ...(org.aliases ?? [])]
      .filter((n): n is string => !!n && !!n.trim())
      .map(norm)
  );
  const matches = new Map<number, T>();
  for (const c of candidates) {
    const cNames = [c.name, ...(c.aliases ?? []).map((a) => a.alias)].filter(Boolean).map(norm);
    if (cNames.some((n) => names.has(n))) matches.set(c.id, c);
  }
  return matches.size === 1 ? [...matches.values()][0] : null;
}

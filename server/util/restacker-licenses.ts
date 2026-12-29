import { areLicenseKeysCompatible } from "./license-compatibility.js";
import { LICENSE_VERSIONS, normalizeLicenseKey } from "./license-versions.js";
import type { LicenseTarget } from "./book-scan.js";

/** The Restacker's license rules, free of I/O: conflicts, tags, and what a license plan writes. */

export type RestackerLicenseLike = { label: string; raw: string; version?: string };

export const EMPTY_LICENSE: RestackerLicenseLike = { label: "", raw: "" };

/** Strips the "license:" prefix the API adds → "license:ccby" → "ccby" */
export function parseLicenseKey(license?: RestackerLicenseLike): string | undefined {
  if (!license?.label) return undefined;
  // Retired identifiers still on library pages read as their current license ("gnu" → GPL).
  return normalizeLicenseKey(license.label.replace(/^license:/, ""));
}

export function parseLicenseVersion(version?: string): string | undefined {
  if (!version) return undefined;
  const v = version.replace(/^licenseversion:/, "");
  return v.replace(/^(\d)(\d)$/, "$1.$2");
}

/**
 * Returns true/false if compatibility is known, or null if either license is
 * unrecognized. Mirrors client areLicensesCompatible(licenseAdption, licenseOrigin);
 * both read shared/license-compatibility.json.
 */
export function areLicensesCompatible(
  licenseAdption?: RestackerLicenseLike,
  licenseOrigin?: RestackerLicenseLike,
): boolean | null {
  const keyAdption = parseLicenseKey(licenseAdption);
  const keyOrigin = parseLicenseKey(licenseOrigin);
  if (!keyAdption || !keyOrigin) return null;
  return areLicenseKeysCompatible(
    keyAdption,
    parseLicenseVersion(licenseAdption?.version),
    keyOrigin,
    parseLicenseVersion(licenseOrigin?.version),
  );
}

export function formatVersionDigits(version?: string): string | undefined {
  if (!version) return undefined;
  if (version.includes(".")) {
    const [major, minor] = version.split(".");
    return `${major}${minor}`;
  }
  return version;
}

/** Same shape as client buildLicenseFromDraft — used for proposed-license checks. */
export function buildLicenseFromDraft(
  license: string,
  version?: string,
): RestackerLicenseLike {
  if (!license) return EMPTY_LICENSE;
  // Licenses without versions (Mixed, Public Domain, ...) never carry one.
  const versionDigits = LICENSE_VERSIONS[license] ? formatVersionDigits(version) : undefined;
  return {
    label: license,
    raw: versionDigits ?? "",
    version: versionDigits,
  };
}

export type LicenseConflict = {
  role: string;
  license: RestackerLicenseLike;
  pageTitle?: string;
};

/**
 * Mirrors client getProposedLicenseCompliance for a page (or book-cover) license change.
 * Returns only definitive incompatibilities (compatible === false).
 */
export function findLicenseConflicts(params: {
  field: "book" | "page";
  proposedLicense: RestackerLicenseLike;
  bookLicense?: RestackerLicenseLike;
  sourceLicense?: RestackerLicenseLike;
  contentLicenses?: RestackerLicenseLike[];
  /** Required for book-wide checks: other pages' current page licenses. */
  allPages?: { title: string; pageLicense?: RestackerLicenseLike }[];
  /** For book-wide checks: the book's main page, whose content is the book's own. */
  bookMainPage?: { title: string; contentLicenses?: RestackerLicenseLike[] };
}): LicenseConflict[] {
  const {
    field,
    proposedLicense,
    bookLicense,
    sourceLicense,
    contentLicenses,
    allPages,
    bookMainPage,
  } = params;
  const conflicts: LicenseConflict[] = [];

  // Book license applies book-wide: proposed book ↔ each page license
  if (field === "book") {
    for (const page of allPages ?? []) {
      if (
        areLicensesCompatible(
          proposedLicense,
          page.pageLicense ?? EMPTY_LICENSE,
        ) === false
      ) {
        conflicts.push({
          role: "page",
          license: page.pageLicense ?? EMPTY_LICENSE,
          pageTitle: page.title,
        });
      }
    }
    // Book (adapting) ↔ each content license on the book's main page
    (bookMainPage?.contentLicenses ?? []).forEach((license, index) => {
      if (areLicensesCompatible(proposedLicense, license) === false) {
        conflicts.push({ role: `content ${index + 1}`, license, pageTitle: bookMainPage?.title });
      }
    });
    return conflicts;
  }

  const pageLicense = proposedLicense;
  const effectiveBookLicense = bookLicense ?? EMPTY_LICENSE;

  // 1. Book (adapting) ↔ Page (original)
  if (
    areLicensesCompatible(effectiveBookLicense, pageLicense) === false
  ) {
    conflicts.push({ role: "book", license: effectiveBookLicense });
  }

  // 2. Page ↔ Source — exact license+version match (client behavior). Versions only count
  // for licenses issued in versions, so a stray tag on e.g. Public Domain is ignored.
  const pageKey = parseLicenseKey(pageLicense);
  const sourceKey = parseLicenseKey(sourceLicense);
  if (sourceKey) {
    const pageVersion = parseLicenseVersion(pageLicense.version);
    const sourceVersion = parseLicenseVersion(sourceLicense?.version);
    const compatible =
      pageKey?.toLowerCase() === sourceKey.toLowerCase() &&
      (!LICENSE_VERSIONS[sourceKey] || (pageVersion ?? "") === (sourceVersion ?? ""));
    if (!compatible && sourceLicense) {
      conflicts.push({ role: "source", license: sourceLicense });
    }
  }

  // 3. Page ↔ each Content license
  (contentLicenses ?? []).forEach((license, index) => {
    if (areLicensesCompatible(pageLicense, license) === false) {
      conflicts.push({ role: `content ${index + 1}`, license });
    }
  });

  return conflicts;
}

/** The library tags for a license: `license:`… on a page, `booklicense:`… for the whole book. */
export function buildLicenseTags(
  license: string,
  version?: string,
  target: LicenseTarget = "page",
): string[] {
  if (!license) return [];
  const prefix = target === "book" ? "booklicense" : "license";
  const tags = [`${prefix}:${license}`];
  const versionDigits = formatVersionDigits(version);
  // Clear ("") and licenses without versions (Mixed, Public Domain, ...) never keep one.
  if (versionDigits && LICENSE_VERSIONS[license]) {
    tags.push(`${prefix}version:${versionDigits}`);
  }
  return tags;
}

/**
 * The book license: the book main page's `booklicense:` tags. A book without them has no
 * book license; the main page's own license is never used in its place.
 */
export function bookLicenseOf(
  mainPage?: { bookLicense?: RestackerLicenseLike },
): RestackerLicenseLike | undefined {
  return mainPage?.bookLicense?.label ? mainPage.bookLicense : undefined;
}

export function toRestackerLicense(
  license: string,
  version?: string,
): { label: string; raw: string; version?: string } | undefined {
  if (!license) return undefined;
  const versionDigits = LICENSE_VERSIONS[license] ? formatVersionDigits(version) : undefined;
  const versionTag = versionDigits
    ? `licenseversion:${versionDigits}`
    : "";
  return {
    label: `license:${license}`,
    raw: versionTag,
    version: versionTag || undefined,
  };
}

/**
 * URL substrings that identify core pages which must always be Public Domain.
 * Mirrors PUBLIC_DOMAIN_PAGE_SUFFIXES in client/src/components/projects/Restacker/index.tsx
 */
export const PUBLIC_DOMAIN_PAGE_SUFFIXES = [
  "00%3A_Front_Matter/02%3A_InfoPage",
  "00%3A_Front_Matter/03%3A_Table_of_Contents",
  "00%3A_Front_Matter/04%3A_Licensing",
  "zz%3A_Back_Matter/10%3A_Index",
  "zz%3A_Back_Matter/30%3A_Detailed_Licensing",
];

export type BulkLicenseSkipReason =
  | "not-found"
  | "structural"
  | "unchanged"
  | "no-access"
  | "conflict";

/** A page's skip decision, reported back to the client. */
export type LicenseSkip = {
  pageID: string;
  reason: BulkLicenseSkipReason;
  conflicts?: LicenseConflict[];
};

/** One page's license write in a background license job. */
export type LicenseJobUpdate = {
  pageID: string;
  licenseTags: string[];
  storedLicense: RestackerLicenseLike | undefined;
  /** The page's own license (default), or the book license on the book's main page. */
  target?: LicenseTarget;
};

type LicensedPage = {
  title: string;
  url?: string;
  license?: RestackerLicenseLike;
  bookLicense?: RestackerLicenseLike;
  sourceLicense?: RestackerLicenseLike;
  contentLicense?: RestackerLicenseLike[];
};

/**
 * Decides what applying a license plan writes. When `bookConflicts` isn't empty the book
 * license would break something compliant today, and the caller must refuse the whole plan.
 */
export function planLicenseUpdates(params: {
  assignments: { pageID: string; license: string; version?: string }[];
  book?: { license: string; version?: string };
  bookCoverId: string;
  pagesById: Map<string, LicensedPage>;
  /** Pages the library lists in the book today. */
  bookPageIDs: Set<string>;
}): {
  updates: LicenseJobUpdate[];
  finalUpdates: LicenseJobUpdate[];
  skipped: LicenseSkip[];
  bookConflicts: LicenseConflict[];
} {
  const { assignments, book, bookCoverId, pagesById, bookPageIDs } = params;
  const currentBook = bookLicenseOf(pagesById.get(bookCoverId));
  const proposedBook = book ? buildLicenseFromDraft(book.license, book.version) : undefined;
  const bookChanges =
    !!proposedBook &&
    ((parseLicenseKey(currentBook) ?? "") !== (parseLicenseKey(proposedBook) ?? "") ||
      (parseLicenseVersion(currentBook?.version) ?? "") !==
        (parseLicenseVersion(proposedBook.version) ?? ""));
  const effectiveBook = (bookChanges ? proposedBook : currentBook) ?? EMPTY_LICENSE;

  const skipped: LicenseSkip[] = [];
  const updates: LicenseJobUpdate[] = [];
  /** Each page's license once the plan is applied. */
  const finalLicenses = new Map(
    [...pagesById].map(([id, entry]) => [id, entry.license]),
  );
  const seen = new Set<string>();

  for (const { pageID, license, version } of assignments) {
    if (seen.has(pageID)) continue;
    seen.add(pageID);
    const page = pagesById.get(pageID);
    if (!page) {
      skipped.push({ pageID, reason: "not-found" });
      continue;
    }
    if (
      PUBLIC_DOMAIN_PAGE_SUFFIXES.some((s) => page.url?.includes(s)) &&
      license !== "publicdomain"
    ) {
      skipped.push({ pageID, reason: "structural" });
      continue;
    }
    const proposedLicense = buildLicenseFromDraft(license, version);
    if (
      (parseLicenseKey(page.license) ?? "") === license &&
      (parseLicenseVersion(page.license?.version) ?? "") ===
        (parseLicenseVersion(proposedLicense.version) ?? "")
    ) {
      skipped.push({ pageID, reason: "unchanged" });
      continue;
    }
    if (!bookPageIDs.has(pageID)) {
      skipped.push({ pageID, reason: "no-access" });
      continue;
    }
    const conflicts = findLicenseConflicts({
      field: "page",
      proposedLicense,
      bookLicense: effectiveBook,
      sourceLicense: page.sourceLicense,
      contentLicenses: page.contentLicense,
    });
    if (conflicts.length > 0) {
      skipped.push({ pageID, reason: "conflict", conflicts });
      continue;
    }
    const storedLicense = toRestackerLicense(license, version);
    finalLicenses.set(pageID, storedLicense);
    updates.push({
      pageID,
      licenseTags: buildLicenseTags(license, version),
      storedLicense,
    });
  }

  const finalUpdates: LicenseJobUpdate[] = [];
  const bookConflicts: LicenseConflict[] = [];
  if (book && bookChanges && proposedBook) {
    // Pages the plan leaves in conflict may conflict with any book license; only refuse
    // a book license that breaks a page that is fine today. The pages above were checked
    // against this book, so refusing it refuses the whole plan rather than half-applying it.
    // Every page, the book's main page included, is checked against the book license.
    for (const [id, entry] of pagesById) {
      const finalLicense = finalLicenses.get(id);
      if (
        areLicensesCompatible(proposedBook, finalLicense ?? EMPTY_LICENSE) === false &&
        areLicensesCompatible(currentBook ?? EMPTY_LICENSE, entry.license ?? EMPTY_LICENSE) !==
          false
      ) {
        bookConflicts.push({
          role: "page",
          license: finalLicense ?? EMPTY_LICENSE,
          pageTitle: entry.title,
        });
      }
    }
    // The main page's content is the book's own, so the book license must accept it too.
    const mainPage = pagesById.get(bookCoverId);
    for (const license of mainPage?.contentLicense ?? []) {
      if (
        areLicensesCompatible(proposedBook, license) === false &&
        areLicensesCompatible(currentBook ?? EMPTY_LICENSE, license) !== false
      ) {
        bookConflicts.push({ role: "content", license, pageTitle: mainPage?.title });
      }
    }
    finalUpdates.push({
      pageID: bookCoverId,
      licenseTags: buildLicenseTags(book.license, book.version, "book"),
      storedLicense: toRestackerLicense(book.license, book.version),
      target: "book",
    });
  }
  return { updates, finalUpdates, skipped, bookConflicts };
}

/**
 * Runs `write` (which resolves to whether it succeeded) over `updates`, a few at a time, then
 * over `finalUpdates` one by one. Any failed page skips `finalUpdates`: the book license was
 * checked against the pages' new licenses, so it can't go in without them.
 */
export async function runLicenseUpdates<T>(
  updates: T[],
  finalUpdates: T[],
  concurrency: number,
  write: (update: T) => Promise<boolean>,
): Promise<{ updated: number; failed: number }> {
  let updated = 0;
  let failed = 0;
  const run = async (update: T) => {
    if (await write(update)) updated += 1;
    else failed += 1;
  };
  const queue = [...updates];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await run(next);
    }),
  );
  if (failed === 0) {
    for (const update of finalUpdates) await run(update);
  }
  return { updated, failed };
}

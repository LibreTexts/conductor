import type { RestackerTocLicense } from "../../../types/Book";
import { getLicenseVersionOptions, normalizeLicenseKey } from "../../util/LicenseOptions";
import licenseCompatibilityData from "../../../../../shared/license-compatibility.json";

type CompatibilityCell = boolean | { adapting: string[]; original: string[] };

/**
 * License compatibility matrix, shared with the server (server/util/license-compatibility.ts)
 * and taken from the licensing team's Restacker-License-Compatibility sheet.
 * Indexed [adapting][original]: may a work under the row license include or adapt
 * material under the column license? A cell is true/false, or names the only version
 * keys (e.g. "30" for 3.0) for which it may. Licenses it doesn't list are unknown.
 */
const LICENSE_COMPATIBILITY_MATRIX = licenseCompatibilityData.matrix as Record<
  string,
  Record<string, CompatibilityCell>
>;

export type LicenseRole =
  | "book"
  | "page"
  | "source"
  | `content:${number}`;

export type LicensePairCompliance = {
  licenseAdption: { role: LicenseRole; key: string; version?: string };
  licenseOrigin: {
    role: LicenseRole;
    key: string;
    version?: string;
    /** Present when the origin is a specific page (e.g. book↔page book-wide check). */
    pageTitle?: string;
  };
  compatible: boolean | null;
};

/** A license that is issued in versions (e.g. CC BY) but has no version tagged. */
export type MissingLicenseVersion = { role: LicenseRole; key: string };

export type LicenseComplianceResult = {
  compliant: boolean;
  pairs: LicensePairCompliance[];
  incompatiblePairs: LicensePairCompliance[];
  unknownPairs: LicensePairCompliance[];
  missingVersions: MissingLicenseVersion[];
  /**
   * The book has no license. Reported once, on the book's main page (where the book
   * license is set), so the whole book isn't flagged for it.
   */
  missingBookLicense: boolean;
};

/** Strips the "license:" prefix the API adds → "license:ccby" → "ccby" */
export function parseLicenseKey(license?: RestackerTocLicense): string | undefined {
  if (!license?.label) return undefined;
  // Retired identifiers still on library pages read as their current license ("gnu" → GPL).
  return normalizeLicenseKey(license.label.replace(/^license:/, ""));
}

/**
 * True when the license is one that is issued in versions but none is tagged.
 * Licenses without versions (Public Domain, All Rights Reserved, ...) never are.
 */
export function isLicenseVersionMissing(license?: RestackerTocLicense): boolean {
  const key = parseLicenseKey(license);
  if (!key) return false;
  return (
    getLicenseVersionOptions(key).length > 0 &&
    !parseLicenseVersion(license?.version)
  );
}

function findMissingVersions(
  licenses: [LicenseRole, RestackerTocLicense | undefined][],
): MissingLicenseVersion[] {
  return licenses
    .filter(([, license]) => isLicenseVersionMissing(license))
    .map(([role, license]) => ({ role, key: parseLicenseKey(license) ?? "" }));
}

/** "4.0" or "40" → "40", the version-key form the matrix uses. */
const toVersionKey = (version: string) => version.replace(".", "");

/**
 * Whether a work under `licenseAdption` may include material under `licenseOrigin`.
 * Returns null when either license is unknown.
 *
 * The lookup below is duplicated in `areLicenseKeysCompatible`
 * (server/util/license-compatibility.ts), which the server's checks use. Both read the same
 * shared/license-compatibility.json; keep the two lookups in step when changing either.
 */
export function areLicensesCompatible(
  licenseAdption?: RestackerTocLicense,
  licenseOrigin?: RestackerTocLicense,
): boolean | null {
  const keyAdption = parseLicenseKey(licenseAdption);
  const keyOrigin = parseLicenseKey(licenseOrigin);

  if (!keyAdption || !keyOrigin) return null;

  const cell = LICENSE_COMPATIBILITY_MATRIX[keyAdption]?.[keyOrigin];
  if (cell === undefined) {
    // The CK-12 license only combines with itself, even with an unlisted license.
    if (keyAdption === "ck12" || keyOrigin === "ck12") return false;
    return null;
  }
  if (cell === false) return false;

  const versionAdption = parseLicenseVersion(licenseAdption?.version);
  const versionOrigin = parseLicenseVersion(licenseOrigin?.version);
  // A missing version is reported separately (missingVersions).
  if (!versionAdption || !versionOrigin) return true;

  if (cell === true) {
    return parseFloat(versionAdption) >= parseFloat(versionOrigin);
  }
  return (
    cell.adapting.includes(toVersionKey(versionAdption)) &&
    cell.original.includes(toVersionKey(versionOrigin))
  );
}

function makePair(
  roleAdption: LicenseRole,
  licenseAdption: RestackerTocLicense,
  roleOrigin  : LicenseRole,
  licenseOrigin: RestackerTocLicense,
): LicensePairCompliance | null {
  const keyAdption = parseLicenseKey(licenseAdption);
  const keyOrigin = parseLicenseKey(licenseOrigin);
  if (!keyAdption || !keyOrigin) return null;
  return {
    licenseAdption: {
      role: roleAdption,
      key: keyAdption,
      version: parseLicenseVersion(licenseAdption.version) ?? licenseAdption.version,
    },
    licenseOrigin: {
      role: roleOrigin,
      key: keyOrigin,
      version: parseLicenseVersion(licenseOrigin.version) ?? licenseOrigin.version,
    },
    compatible: areLicensesCompatible(licenseAdption, licenseOrigin),
  };
}

/** Options for a page's compliance check. */
export type LicenseComplianceOptions = {
  /**
   * The book's main page: its content counts as content of the book itself, so the book
   * license must be compatible with each of its content licenses too.
   */
  bookMainPage?: boolean;
};

export const getLicenseCompliance = (
  bookLicense: RestackerTocLicense,
  pageLicense: RestackerTocLicense,
  sourceLicense: RestackerTocLicense,
  contentLicenses: RestackerTocLicense[],
  options: LicenseComplianceOptions = {},
): LicenseComplianceResult => {
  const pairs: LicensePairCompliance[] = [];

  // 1. Book (adapting) ↔ Page (original)
  const bookPage = makePair("book", bookLicense, "page", pageLicense);
  if (bookPage) pairs.push(bookPage);

  // 2. Page ↔ Source — must be an exact license+version match. Versions only count for
  // licenses issued in versions, so a stray tag on e.g. Public Domain is ignored.
  const pageKey = parseLicenseKey(pageLicense);
  const sourceKey = parseLicenseKey(sourceLicense);
  const pageVersion = parseLicenseVersion(pageLicense.version);
  const sourceVersion = parseLicenseVersion(sourceLicense.version);
  if (sourceKey) {
    const compatible =
      pageKey?.toLowerCase() === sourceKey?.toLowerCase() &&
      (getLicenseVersionOptions(sourceKey).length === 0 ||
        (pageVersion ?? "") === (sourceVersion ?? ""));
    pairs.push({
      licenseAdption: {
        role: "page",
        key: pageKey ?? "",
        version: pageVersion,
      },
      licenseOrigin: {
        role: "source",
        key: sourceKey,
        version: sourceVersion,
      },
      compatible,
    });
  }

  // 3. Page ↔ each Content license
  contentLicenses.forEach((contentLicense, index) => {
    const pageContent = makePair("page", pageLicense, `content:${index}`, contentLicense);
    if (pageContent) pairs.push(pageContent);
  });

  // 4. Book (adapting) ↔ each Content license of the book's main page
  if (options.bookMainPage) {
    pairs.push(...getBookContentPairs(bookLicense, contentLicenses));
  }

  const incompatiblePairs = pairs.filter((pair) => pair.compatible === false);
  const unknownPairs = pairs.filter((pair) => pair.compatible === null);
  const missingVersions = findMissingVersions([
    ["book", bookLicense],
    ["page", pageLicense],
    ["source", sourceLicense],
    ...contentLicenses.map(
      (license, index): [LicenseRole, RestackerTocLicense] => [
        `content:${index}`,
        license,
      ],
    ),
  ]);

  const missingBookLicense = !!options.bookMainPage && !parseLicenseKey(bookLicense);

  return {
    compliant:
      incompatiblePairs.length === 0 && missingVersions.length === 0 && !missingBookLicense,
    pairs,
    incompatiblePairs,
    unknownPairs,
    missingVersions,
    missingBookLicense,
  };
};

const EMPTY_LICENSE: RestackerTocLicense = { label: "", raw: "" };

/** Book (adapting) ↔ each content license on the book's main page. */
export function getBookContentPairs(
  bookLicense: RestackerTocLicense,
  contentLicenses: RestackerTocLicense[],
): LicensePairCompliance[] {
  return contentLicenses.flatMap((contentLicense, index) => {
    const pair = makePair("book", bookLicense, `content:${index}`, contentLicense);
    return pair ? [pair] : [];
  });
}

export function isLicenseNonCompliant(
  bookLicense?: RestackerTocLicense,
  pageLicense?: RestackerTocLicense,
  sourceLicense?: RestackerTocLicense,
  contentLicenses?: RestackerTocLicense[],
  options?: LicenseComplianceOptions,
): boolean {
  const result = getLicenseCompliance(
    bookLicense ?? EMPTY_LICENSE,
    pageLicense ?? EMPTY_LICENSE,
    sourceLicense ?? EMPTY_LICENSE,
    contentLicenses ?? [],
    options,
  );
  return !result.compliant;
}

export function formatLicenseRole(role: LicenseRole): string {
  if (role === "book") return "Book";
  if (role === "page") return "Page";
  if (role === "source") return "Source";
  if (role.startsWith("content:")) {
    return `Content ${Number(role.split(":")[1]) + 1}`;
  }
  return role;
}

export function getLicenseByRole(
  role: LicenseRole,
  licenses: {
    bookLicense?: RestackerTocLicense;
    pageLicense?: RestackerTocLicense;
    sourceLicense?: RestackerTocLicense;
    contentLicenses?: RestackerTocLicense[];
  },
): RestackerTocLicense | undefined {
  if (role === "book") return licenses.bookLicense;
  if (role === "page") return licenses.pageLicense;
  if (role === "source") return licenses.sourceLicense;
  if (role.startsWith("content:")) {
    return licenses.contentLicenses?.[Number(role.split(":")[1])];
  }
  return undefined;
}


export function buildLicenseFromDraft(
  license: string,
  version?: string,
): RestackerTocLicense {
  if (!license) return { label: "", raw: "" };
  const versionDigits = formatVersionDigits(version);
  return {
    label: license,
    raw: versionDigits ?? "",
    version: versionDigits,
  };
}

export function getProposedLicenseCompliance(
  field: "book" | "page",
  row: {
    title?: string;
    pageLicense?: RestackerTocLicense;
    sourceLicense?: RestackerTocLicense;
    contentLicenses?: RestackerTocLicense[];
  },
  bookLicense: RestackerTocLicense | undefined,
  proposedLicense: string,
  proposedVersion?: string,
  /** When changing the book license, pass all TOC rows to check every page. */
  allRows?: {
    title: string;
    pageLicense?: RestackerTocLicense;
    sourceLicense?: RestackerTocLicense;
    contentLicenses?: RestackerTocLicense[];
    isBookMainPage?: boolean;
  }[],
): LicenseComplianceResult {
  const proposed = buildLicenseFromDraft(proposedLicense, proposedVersion);

  // Book license applies book-wide: page is original, book is adapting
  if (field === "book" && allRows?.length) {
    const pairs: LicensePairCompliance[] = [];
    for (const r of allRows) {
      const pair = makePair(
        "book",
        proposed,
        "page",
        r.pageLicense ?? EMPTY_LICENSE,
      );
      if (!pair) continue;
      pairs.push({
        ...pair,
        licenseOrigin: {
          ...pair.licenseOrigin,
          pageTitle: r.title,
        },
      });
      // The main page's content is the book's own content.
      if (r.isBookMainPage) {
        for (const contentPair of getBookContentPairs(proposed, r.contentLicenses ?? [])) {
          pairs.push({
            ...contentPair,
            licenseOrigin: { ...contentPair.licenseOrigin, pageTitle: r.title },
          });
        }
      }
    }

    const incompatiblePairs = pairs.filter((pair) => pair.compatible === false);
    const unknownPairs = pairs.filter((pair) => pair.compatible === null);

    const missingBookLicense = !parseLicenseKey(proposed);
    return {
      compliant: incompatiblePairs.length === 0 && !missingBookLicense,
      pairs,
      incompatiblePairs,
      unknownPairs,
      missingVersions: [],
      missingBookLicense,
    };
  }

  return getLicenseCompliance(
    field === "book" ? proposed : (bookLicense ?? EMPTY_LICENSE),
    field === "page" ? proposed : (row.pageLicense ?? EMPTY_LICENSE),
    row.sourceLicense ?? EMPTY_LICENSE,
    row.contentLicenses ?? [],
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

export const  parseLicenseVersion =(version?: string): string | undefined=> {
    if (!version) return undefined;
    const v = version.replace(/^licenseversion:/, "");
    return v.replace(/^(\d)(\d)$/, "$1.$2");
  }
/** URL substrings that identify core pages which must always be Public Domain. */
export const PUBLIC_DOMAIN_PAGE_SUFFIXES = [
  "00%3A_Front_Matter/02%3A_InfoPage",
  "00%3A_Front_Matter/03%3A_Table_of_Contents",
  "00%3A_Front_Matter/04%3A_Licensing",
  "zz%3A_Back_Matter/10%3A_Index",
  "zz%3A_Back_Matter/30%3A_Detailed_Licensing",
];

export function isStructuralPage(url?: string): boolean {
  return PUBLIC_DOMAIN_PAGE_SUFFIXES.some((s) => url?.includes(s));
}

export type BulkLicenseSkipReason = "structural" | "unchanged" | "conflict";

/**
 * Decides whether a bulk license change should skip a page. Only Source and
 * Content conflicts block the change (the book license is reviewed separately).
 * Mirrors bulkUpdateRestackerLicense in server/api/restacker.ts.
 */
export function getBulkLicenseSkip(
  row: {
    url?: string;
    pageLicense?: RestackerTocLicense;
    sourceLicense?: RestackerTocLicense;
    contentLicenses?: RestackerTocLicense[];
  },
  proposedLicense: string,
  proposedVersion?: string,
): { reason: BulkLicenseSkipReason; conflicts: LicensePairCompliance[] } | null {
  if (isStructuralPage(row.url) && proposedLicense !== "publicdomain") {
    return { reason: "structural", conflicts: [] };
  }
  const proposed = buildLicenseFromDraft(proposedLicense, proposedVersion);
  if (
    (parseLicenseKey(row.pageLicense) ?? "") === proposedLicense &&
    (parseLicenseVersion(row.pageLicense?.version) ?? "") ===
      (parseLicenseVersion(proposed.version) ?? "")
  ) {
    return { reason: "unchanged", conflicts: [] };
  }
  if (!proposedLicense) return null;
  const conflicts = getLicenseCompliance(
    EMPTY_LICENSE,
    proposed,
    row.sourceLicense ?? EMPTY_LICENSE,
    row.contentLicenses ?? [],
  ).incompatiblePairs.filter(
    (pair) =>
      pair.licenseAdption.role !== "book" && pair.licenseOrigin.role !== "book",
  );
  return conflicts.length > 0 ? { reason: "conflict", conflicts } : null;
}

/**
 * Expands a selection of page IDs to include every descendant page.
 * `rows` must be a depth-first flattening of the TOC (as produced by flattenToc).
 */
export function expandWithDescendants<T extends { id: string; depth: number }>(
  rows: T[],
  selectedIds: Set<string>,
): Set<string> {
  const result = new Set<string>();
  let ancestorDepth: number | null = null;
  for (const row of rows) {
    if (ancestorDepth !== null && row.depth <= ancestorDepth) {
      ancestorDepth = null;
    }
    if (selectedIds.has(row.id)) {
      result.add(row.id);
      if (ancestorDepth === null) ancestorDepth = row.depth;
    } else if (ancestorDepth !== null) {
      result.add(row.id);
    }
  }
  return result;
}

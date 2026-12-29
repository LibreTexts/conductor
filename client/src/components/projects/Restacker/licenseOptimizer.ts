import type { RestackerTocLicense } from "../../../types/Book";
import { getLicenseVersionOptions } from "../../util/LicenseOptions";
import licenseVersions from "../../../../../shared/license-versions.json";
import {
  areLicensesCompatible,
  buildLicenseFromDraft,
  formatVersionDigits,
  getLicenseCompliance,
  isLicenseVersionMissing,
  isStructuralPage,
  parseLicenseKey,
  parseLicenseVersion,
  type LicensePairCompliance,
} from "./util";

/**
 * Whole-book license planner for the Restacker.
 *
 * Read as an integer program, the variables are one license (key + version) for the book
 * and one for each page. The constraints are the compliance rules in
 * getLicenseCompliance. Pages are linked only through the book license: every rule is
 * book↔page, page↔source or page↔content, and source and content licenses are fixed
 * inputs. So once a book license is fixed, each page can be optimized on its own.
 * Trying every candidate book license gives the exact optimum, with no solver needed:
 * about 36 book candidates × 36 page candidates × N pages, using cached compatibility
 * lookups.
 */

/** A license as the optimizer handles it: version is in digit form ("40"), or undefined. */
export type LicenseChoice = { license: string; version?: string };

export type OptimizerRow = {
  id: string;
  title: string;
  url?: string;
  pageLicense?: RestackerTocLicense;
  sourceLicense?: RestackerTocLicense;
  contentLicenses?: RestackerTocLicense[];
  /** The book's main page: its content licenses must also be compatible with the book. */
  isBookMainPage?: boolean;
  /** Nesting level in the table of contents, for indenting the page in a plan. */
  depth?: number;
};

export type LicenseObjective = "fewest-changes" | "most-permissive" | "weighted";

export const LICENSE_OBJECTIVES: {
  id: LicenseObjective;
  label: string;
  description: string;
}[] = [
  {
    id: "fewest-changes",
    label: "Fewest changes",
    description:
      "Resolves conflicts while changing as few licenses as possible. The current book license is kept when that costs no extra changes.",
  },
  {
    id: "most-permissive",
    label: "Most permissive",
    description:
      "Resolves conflicts with the most preferred licenses it can (CC BY, then CC BY-SA, …; Public Domain and Mixed last) for the book and for each page that has to change. Pages that already comply are never changed.",
  },
  {
    id: "weighted",
    label: "Balanced",
    description:
      "Weighs the number of changes against how open the new licenses are. Pages that already comply are never changed.",
  },
];

/**
 * Licenses the planner may propose for a page. Others (ARR, GNU, CK-12, …) are only ever
 * kept, never introduced. The book may also be proposed Mixed (see BOOK_ONLY_CHOICES).
 */
export const PROPOSABLE_LICENSE_KEYS = [
  "publicdomain",
  "ccby",
  "ccbysa",
  "ccbync",
  "ccbyncsa",
  "ccbynd",
  "ccbyncnd",
] as const;

/**
 * LibreTexts' license preference, lower first: the CC licenses from most to least open, then
 * Public Domain and Mixed (book only), which are least preferred. Anything unlisted (All Rights
 * Reserved, GNU, CK-12, none) ranks last and is never proposed.
 */
export const LICENSE_RESTRICTIVENESS: Record<string, number> = {
  ccby: 0,
  ccbysa: 1,
  ccbync: 2,
  ccbyncsa: 3,
  ccbynd: 4,
  ccbyncnd: 5,
  publicdomain: 6,
  mixed: 7,
};
const UNRANKED_RESTRICTIVENESS = 9;

/**
 * Licenses only the book may be proposed. A Mixed (collection) book accepts every known
 * page license, so it is offered as a whole-book fix but never put on a page.
 */
export const BOOK_ONLY_CHOICES: LicenseChoice[] = [{ license: "mixed" }];

/** Weights for the "weighted" objective (cost = change·changes + bookChange·book + restrict·Σrank). */
export const DEFAULT_PLAN_WEIGHTS = { change: 3, bookChange: 5, restrict: 1 };
export type PlanWeights = typeof DEFAULT_PLAN_WEIGHTS;

export type LicenseChangeReason = "structural" | "source" | "compatible";

export type LicensePlanPageChange = {
  id: string;
  title: string;
  depth?: number;
  from?: RestackerTocLicense;
  to: LicenseChoice;
  reason: LicenseChangeReason;
};

export type LicensePlanUnresolved = {
  id: string;
  title: string;
  depth?: number;
  /**
   * "content": its Source or Content licenses can't be combined under one license, or its
   * Source license isn't one that can be set.
   * "no-source": it has neither, so its own license is never changed and is left for review.
   */
  reason: "content" | "no-source";
  /** The page's own license is one issued in versions but has none tagged. */
  missingVersion: boolean;
  /** The incompatibilities that remain under the plan's book license. */
  conflicts: LicensePairCompliance[];
};

export type LicensePlan = {
  /** Every objective that produced this exact plan. */
  objectives: LicenseObjective[];
  book: { from?: RestackerTocLicense; to: LicenseChoice; changed: boolean };
  changes: LicensePlanPageChange[];
  unresolvable: LicensePlanUnresolved[];
};

const EMPTY_LICENSE: RestackerTocLicense = { label: "", raw: "" };

function versionDigits(license?: RestackerTocLicense): string | undefined {
  if (!license?.version) return undefined;
  return formatVersionDigits(parseLicenseVersion(license.version) ?? license.version);
}

/** Normalizes a stored license; drops a version on a license that isn't issued in versions. */
export function toLicenseChoice(license?: RestackerTocLicense): LicenseChoice {
  const key = parseLicenseKey(license) ?? "";
  if (!key || getLicenseVersionOptions(key).length === 0) return { license: key };
  return { license: key, version: versionDigits(license) };
}

export function toTocLicense(choice: LicenseChoice): RestackerTocLicense {
  return buildLicenseFromDraft(choice.license, choice.version);
}

const choiceId = (c: LicenseChoice) => `${c.license}@${c.version ?? ""}`;

export const isSameLicenseChoice = (a: LicenseChoice, b: LicenseChoice) =>
  choiceId(a) === choiceId(b);

function restrictiveness(c: LicenseChoice): number {
  return LICENSE_RESTRICTIVENESS[c.license] ?? UNRANKED_RESTRICTIVENESS;
}

/** Tie-breaker only: newer license versions are preferred. */
function versionScore(c: LicenseChoice): number {
  return c.version ? parseFloat(parseLicenseVersion(c.version) ?? "0") || 0 : 0;
}

/** Every license the planner may propose, each issued version separately. */
export const PROPOSABLE_CHOICES: LicenseChoice[] = PROPOSABLE_LICENSE_KEYS.flatMap(
  (license) => {
    const versions = getLicenseVersionOptions(license) as { key: string }[];
    return versions.length === 0
      ? [{ license }]
      : versions.map((v) => ({ license, version: v.key }));
  },
);

function uniqueChoices(choices: LicenseChoice[]): LicenseChoice[] {
  const seen = new Set<string>();
  return choices.filter((c) => {
    const id = choiceId(c);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The only license a page may have, when a rule fixes it: core pages must be Public
 * Domain, and a page with a source must match that source exactly.
 */
export function getPinnedLicense(
  row: Pick<OptimizerRow, "url" | "sourceLicense">,
): { choice: LicenseChoice; reason: Exclude<LicenseChangeReason, "compatible"> } | null {
  if (isStructuralPage(row.url)) {
    return { choice: { license: "publicdomain" }, reason: "structural" };
  }
  // Normalized like the page's own license, so a stray version on a license that isn't
  // issued in versions (e.g. Public Domain) can't make the pin unreachable.
  const source = toLicenseChoice(row.sourceLicense);
  if (source.license) return { choice: source, reason: "source" };
  return null;
}

/** True for a license and version the server accepts (see server/api/validators/Restacker.ts). */
function isWritableChoice(choice: LicenseChoice): boolean {
  const entry = licenseVersions.find((l) => l.license === choice.license);
  if (!entry) return false;
  return entry.versions.length === 0 || entry.versions.some((v) => v.key === choice.version);
}

/**
 * The pinned license when the page doesn't have it yet; used by "Fix All Licenses". Null when
 * the source's license can't be written (retired, unknown, or without a valid version).
 */
export function getRequiredLicenseFix(
  row: Pick<OptimizerRow, "url" | "pageLicense" | "sourceLicense">,
) {
  const pinned = getPinnedLicense(row);
  if (!pinned || !isWritableChoice(pinned.choice)) return null;
  return isSameLicenseChoice(pinned.choice, toLicenseChoice(row.pageLicense))
    ? null
    : pinned;
}

/** Page-level rules only (Source and Content), ignoring the book license. */
function satisfiesPageRules(row: OptimizerRow, choice: LicenseChoice): boolean {
  const result = getLicenseCompliance(
    EMPTY_LICENSE,
    toTocLicense(choice),
    row.sourceLicense ?? EMPTY_LICENSE,
    row.contentLicenses ?? [],
  );
  return (
    result.incompatiblePairs.length === 0 &&
    !result.missingVersions.some((m) => m.role === "page")
  );
}

type PreparedRow = {
  row: OptimizerRow;
  current: LicenseChoice;
  /** Candidates that already satisfy the Source and Content rules, current license first. */
  allowed: LicenseChoice[];
  pinnedReason?: Exclude<LicenseChangeReason, "compatible">;
  /** No Source or Content license: nothing requires a change, so its license is kept. */
  noSource: boolean;
};

function prepareRow(row: OptimizerRow): PreparedRow {
  const current = toLicenseChoice(row.pageLicense);
  const pinned = getPinnedLicense(row);
  let domain: LicenseChoice[];
  // A page with no Source or Content license holds only its own material, so nothing
  // requires its license to change: it is kept, and the book has to fit it instead.
  const noSource = !parseLicenseKey(row.sourceLicense) && !row.contentLicenses?.length;
  if (pinned) domain = [pinned.choice];
  // An unlicensed page has nothing to conflict with; inventing a license for it isn't a fix.
  else if (!current.license || noSource) domain = [current];
  else domain = uniqueChoices([current, ...PROPOSABLE_CHOICES]);
  return {
    row,
    current,
    // One license the server rejects would reject the whole plan, so such a page is left for
    // review unless it already has that license.
    allowed: domain.filter(
      (c) =>
        satisfiesPageRules(row, c) && (isSameLicenseChoice(c, current) || isWritableChoice(c)),
    ),
    pinnedReason: pinned?.reason,
    noSource: noSource && !pinned,
  };
}

/** Sums the plan's parts; every objective's cost is a function of these. */
type Tally = {
  unresolved: number;
  changes: number;
  bookChanged: number;
  rank: number;
  version: number;
};

function costOf(objective: LicenseObjective, t: Tally, w: PlanWeights): number[] {
  const changes = t.changes + t.bookChanged;
  switch (objective) {
    case "fewest-changes":
      return [t.unresolved, changes, t.bookChanged, t.rank, -t.version];
    case "most-permissive":
      return [t.unresolved, t.rank, changes, -t.version];
    case "weighted":
      return [
        t.unresolved,
        w.change * t.changes + w.bookChange * t.bookChanged + w.restrict * t.rank,
        changes,
        -t.version,
      ];
  }
}

function isLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

const addTally = (a: Tally, b: Tally): Tally => ({
  unresolved: a.unresolved + b.unresolved,
  changes: a.changes + b.changes,
  bookChanged: a.bookChanged + b.bookChanged,
  rank: a.rank + b.rank,
  version: a.version + b.version,
});

type Solution = {
  book: LicenseChoice;
  /** Per page: the chosen license, or null when nothing fits under this book. */
  picks: (LicenseChoice | null)[];
  tally: Tally;
};

/**
 * Proposes one plan per objective. The cost of each objective is lexicographic: first the
 * number of pages left unresolved, then the objective's own measure, then tie-breakers.
 * Each cost is a sum over pages, so choosing each page's cheapest license (for a fixed
 * book) minimizes the total. Plans that come out identical are merged.
 */
export function proposeLicensePlans(
  rows: OptimizerRow[],
  bookLicense: RestackerTocLicense | undefined,
  options: {
    weights?: PlanWeights;
    /** Keep the current book license and only change pages. */
    fixedBook?: boolean;
    objectives?: LicenseObjective[];
  } = {},
): LicensePlan[] {
  const weights = options.weights ?? DEFAULT_PLAN_WEIGHTS;
  const objectives = options.objectives ?? LICENSE_OBJECTIVES.map((o) => o.id);
  const prepared = rows.map(prepareRow);

  const currentBook = toLicenseChoice(bookLicense);
  // A missing book license, or one missing its version, is itself non-compliant, so it can't
  // be kept.
  const keepsCurrentBook = !!currentBook.license && !isLicenseVersionMissing(bookLicense);
  const bookDomain = options.fixedBook
    ? [currentBook]
    : uniqueChoices([
        ...(keepsCurrentBook ? [currentBook] : []),
        ...PROPOSABLE_CHOICES,
        ...BOOK_ONLY_CHOICES,
      ]);

  // Choices are numbered so compatibility lookups are array reads, not string keys.
  const choices: LicenseChoice[] = [];
  const choiceIndex = new Map<string, number>();
  const indexOf = (choice: LicenseChoice) => {
    const id = choiceId(choice);
    let index = choiceIndex.get(id);
    if (index === undefined) {
      index = choices.length;
      choices.push(choice);
      choiceIndex.set(id, index);
    }
    return index;
  };
  const fitsCache: (boolean | undefined)[][] = [];
  const fitsBook = (book: number, page: number) => {
    const row = (fitsCache[book] ??= []);
    let fits = row[page];
    if (fits === undefined) {
      // Only a definite incompatibility blocks; unknown licenses don't (as in the table).
      fits =
        areLicensesCompatible(toTocLicense(choices[book]), toTocLicense(choices[page])) !==
        false;
      row[page] = fits;
    }
    return fits;
  };

  // The main page's content is the book's own, so the book license must accept it too.
  // That depends on the book alone, never on the page's license.
  const bookContentCache: (boolean | undefined)[][] = [];
  const bookAcceptsContent = (book: number, pageIndex: number) => {
    const row = prepared[pageIndex].row;
    if (!row.isBookMainPage || !row.contentLicenses?.length) return true;
    const cache = (bookContentCache[book] ??= []);
    return (cache[pageIndex] ??= row.contentLicenses.every(
      (content) => areLicensesCompatible(toTocLicense(choices[book]), content) !== false,
    ));
  };

  const pageTally = (p: PreparedRow, pick: LicenseChoice | null): Tally => {
    const result = pick ?? p.current;
    return {
      unresolved: pick ? 0 : 1,
      changes: pick && !isSameLicenseChoice(pick, p.current) ? 1 : 0,
      bookChanged: 0,
      rank: restrictiveness(result),
      version: versionScore(result),
    };
  };

  // A page's cost doesn't depend on the book; only whether a license fits the book does.
  // So each page's allowed licenses are ranked once per objective, and for each book the
  // first one that fits is the page's best pick.
  const pages = prepared.map((p) => ({
    p,
    current: indexOf(p.current),
    allowed: p.allowed.map(indexOf),
    tallies: p.allowed.map((choice) => pageTally(p, choice)),
    unresolvedTally: pageTally(p, null),
    /** Position of the page's current license among its allowed ones, or -1. */
    keep: p.allowed.findIndex((choice) => isSameLicenseChoice(choice, p.current)),
  }));
  const rankFor = (objective: LicenseObjective) =>
    pages.map((page) =>
      // Array.prototype.sort is stable, so ties keep the current license first.
      page.allowed
        .map((_, k) => k)
        .sort((a, b) => {
          const ca = costOf(objective, page.tallies[a], weights);
          const cb = costOf(objective, page.tallies[b], weights);
          return isLess(ca, cb) ? -1 : isLess(cb, ca) ? 1 : 0;
        }),
    );

  const currentBookIndex = indexOf(currentBook);
  /**
   * Null when this book would put a page that is fine under the current book into a
   * conflict no license fixes. The server refuses such a plan, so it isn't offered.
   */
  const solve = (ranked: number[][], book: LicenseChoice): Solution | null => {
    const bookIndex = indexOf(book);
    let tally: Tally = {
      unresolved: 0,
      changes: 0,
      bookChanged: bookIndex === currentBookIndex ? 0 : 1,
      rank: restrictiveness(book),
      version: versionScore(book),
    };
    const picks: (LicenseChoice | null)[] = [];
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      const contentFits = bookAcceptsContent(bookIndex, i);
      if (!contentFits && bookIndex !== currentBookIndex && bookAcceptsContent(currentBookIndex, i)) {
        return null;
      }
      // A page that already complies under this book keeps its license under every objective:
      // the objectives only choose the book and the licenses of pages that have to change.
      const keepsLicense =
        contentFits && page.keep !== -1 && fitsBook(bookIndex, page.allowed[page.keep]);
      const k = keepsLicense
        ? page.keep
        : contentFits
          ? ranked[i].find((candidate) => fitsBook(bookIndex, page.allowed[candidate]))
          : undefined;
      if (k === undefined) {
        if (
          bookIndex !== currentBookIndex &&
          fitsBook(currentBookIndex, page.current) &&
          !fitsBook(bookIndex, page.current)
        ) {
          return null;
        }
        tally = addTally(tally, page.unresolvedTally);
        picks.push(null);
      } else {
        tally = addTally(tally, page.tallies[k]);
        picks.push(page.p.allowed[k]);
      }
    }
    return { book, picks, tally };
  };

  const plans: LicensePlan[] = [];
  const bySignature = new Map<string, LicensePlan>();
  for (const objective of objectives) {
    const ranked = rankFor(objective);
    let best: Solution | null = null;
    for (const book of bookDomain) {
      const candidate = solve(ranked, book);
      if (!candidate) continue;
      if (
        !best ||
        isLess(
          costOf(objective, candidate.tally, weights),
          costOf(objective, best.tally, weights),
        )
      ) {
        best = candidate;
      }
    }
    if (!best) continue;
    const plan = toPlan(objective, best, prepared, bookLicense, currentBook);
    const signature = planSignature(plan);
    const existing = bySignature.get(signature);
    if (existing) {
      existing.objectives.push(objective);
    } else {
      bySignature.set(signature, plan);
      plans.push(plan);
    }
  }
  return plans;
}

function toPlan(
  objective: LicenseObjective,
  solution: Solution,
  prepared: PreparedRow[],
  bookLicense: RestackerTocLicense | undefined,
  currentBook: LicenseChoice,
): LicensePlan {
  const bookTo = toTocLicense(solution.book);
  const changes: LicensePlanPageChange[] = [];
  const unresolvable: LicensePlanUnresolved[] = [];
  prepared.forEach((p, i) => {
    const pick = solution.picks[i];
    if (!pick) {
      unresolvable.push({
        id: p.row.id,
        title: p.row.title,
        depth: p.row.depth,
        reason: p.noSource ? "no-source" : "content",
        missingVersion: isLicenseVersionMissing(p.row.pageLicense),
        conflicts: getLicenseCompliance(
          bookTo,
          p.row.pageLicense ?? EMPTY_LICENSE,
          p.row.sourceLicense ?? EMPTY_LICENSE,
          p.row.contentLicenses ?? [],
          { bookMainPage: p.row.isBookMainPage },
        ).incompatiblePairs,
      });
      return;
    }
    if (isSameLicenseChoice(pick, p.current)) return;
    changes.push({
      id: p.row.id,
      title: p.row.title,
      depth: p.row.depth,
      from: p.row.pageLicense,
      to: pick,
      reason: p.pinnedReason ?? "compatible",
    });
  });
  return {
    objectives: [objective],
    book: {
      from: bookLicense,
      to: solution.book,
      changed: !isSameLicenseChoice(solution.book, currentBook),
    },
    changes,
    unresolvable,
  };
}

function planSignature(plan: LicensePlan): string {
  return [
    choiceId(plan.book.to),
    ...plan.changes.map((c) => `${c.id}=${choiceId(c.to)}`),
  ].join(";");
}

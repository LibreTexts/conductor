import type { RestackerTocLicense } from "../../../types/Book";
import { getLicenseVersionOptions } from "../../util/LicenseOptions";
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
      "Resolves conflicts and makes the book as open as possible (Public Domain, then CC BY, …), even if more pages change.",
  },
  {
    id: "weighted",
    label: "Balanced",
    description:
      "Weighs each change against how restrictive the result is, so a page is changed only when that makes the book meaningfully more open.",
  },
];

/** Licenses the planner may propose. Others (GNU, CK-12, …) are only ever kept, never introduced. */
export const PROPOSABLE_LICENSE_KEYS = [
  "publicdomain",
  "ccby",
  "ccbysa",
  "ccbync",
  "ccbyncsa",
  "ccbynd",
  "ccbyncnd",
] as const;

/** Lower is more permissive. Anything unlisted (ARR, GNU, CK-12, none) ranks as most restrictive. */
export const LICENSE_RESTRICTIVENESS: Record<string, number> = {
  publicdomain: 0,
  ccby: 1,
  ccbysa: 2,
  ccbync: 3,
  ccbyncsa: 4,
  ccbynd: 5,
  ccbyncnd: 6,
};
const UNRANKED_RESTRICTIVENESS = 9;

/** Weights for the "weighted" objective (cost = change·changes + bookChange·book + restrict·Σrank). */
export const DEFAULT_PLAN_WEIGHTS = { change: 3, bookChange: 5, restrict: 1 };
export type PlanWeights = typeof DEFAULT_PLAN_WEIGHTS;

export type LicenseChangeReason = "structural" | "source" | "compatible";

export type LicensePlanPageChange = {
  id: string;
  title: string;
  from?: RestackerTocLicense;
  to: LicenseChoice;
  reason: LicenseChangeReason;
};

export type LicensePlanUnresolved = {
  id: string;
  title: string;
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
  const sourceKey = parseLicenseKey(row.sourceLicense);
  if (sourceKey) {
    return {
      choice: { license: sourceKey, version: versionDigits(row.sourceLicense) },
      reason: "source",
    };
  }
  return null;
}

/** The pinned license when the page doesn't have it yet; used by "Fix All Licenses". */
export function getRequiredLicenseFix(
  row: Pick<OptimizerRow, "url" | "pageLicense" | "sourceLicense">,
) {
  const pinned = getPinnedLicense(row);
  if (!pinned) return null;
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
};

function prepareRow(row: OptimizerRow): PreparedRow {
  const current = toLicenseChoice(row.pageLicense);
  const pinned = getPinnedLicense(row);
  let domain: LicenseChoice[];
  if (pinned) domain = [pinned.choice];
  // An unlicensed page has nothing to conflict with; inventing a license for it isn't a fix.
  else if (!current.license) domain = [current];
  else domain = uniqueChoices([current, ...PROPOSABLE_CHOICES]);
  return {
    row,
    current,
    allowed: domain.filter((c) => satisfiesPageRules(row, c)),
    pinnedReason: pinned?.reason,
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
  // A book license missing its version is itself non-compliant, so it can't be kept.
  const bookDomain = options.fixedBook
    ? [currentBook]
    : uniqueChoices([
        ...(isLicenseVersionMissing(bookLicense) ? [] : [currentBook]),
        ...PROPOSABLE_CHOICES,
      ]);

  const compatCache = new Map<string, boolean>();
  const fitsBook = (book: LicenseChoice, page: LicenseChoice) => {
    const id = `${choiceId(book)}|${choiceId(page)}`;
    let fits = compatCache.get(id);
    if (fits === undefined) {
      // Only a definite incompatibility blocks; unknown licenses don't (as in the table).
      fits = areLicensesCompatible(toTocLicense(book), toTocLicense(page)) !== false;
      compatCache.set(id, fits);
    }
    return fits;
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

  const keepsBook = isSameLicenseChoice;
  /**
   * Null when this book would put a page that is fine under the current book into a
   * conflict no license fixes. The server refuses such a plan, so it isn't offered.
   */
  const solve = (objective: LicenseObjective, book: LicenseChoice): Solution | null => {
    let tally: Tally = {
      unresolved: 0,
      changes: 0,
      bookChanged: isSameLicenseChoice(book, currentBook) ? 0 : 1,
      rank: restrictiveness(book),
      version: versionScore(book),
    };
    const picks: (LicenseChoice | null)[] = [];
    for (const p of prepared) {
      let best: LicenseChoice | null = null;
      let bestCost: number[] | null = null;
      for (const choice of p.allowed) {
        if (!fitsBook(book, choice)) continue;
        const cost = costOf(objective, pageTally(p, choice), weights);
        if (!bestCost || isLess(cost, bestCost)) {
          best = choice;
          bestCost = cost;
        }
      }
      if (
        !best &&
        !keepsBook(book, currentBook) &&
        fitsBook(currentBook, p.current) &&
        !fitsBook(book, p.current)
      ) {
        return null;
      }
      tally = addTally(tally, pageTally(p, best));
      picks.push(best);
    }
    return { book, picks, tally };
  };

  const plans: LicensePlan[] = [];
  const bySignature = new Map<string, LicensePlan>();
  for (const objective of objectives) {
    let best: Solution | null = null;
    for (const book of bookDomain) {
      const candidate = solve(objective, book);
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
        conflicts: getLicenseCompliance(
          bookTo,
          p.row.pageLicense ?? EMPTY_LICENSE,
          p.row.sourceLicense ?? EMPTY_LICENSE,
          p.row.contentLicenses ?? [],
        ).incompatiblePairs,
      });
      return;
    }
    if (isSameLicenseChoice(pick, p.current)) return;
    changes.push({
      id: p.row.id,
      title: p.row.title,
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

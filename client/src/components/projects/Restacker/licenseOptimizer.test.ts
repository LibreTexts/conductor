import { describe, expect, it } from "vitest";
import {
  getRequiredLicenseFix,
  proposeLicensePlans,
  toTocLicense,
  type LicensePlan,
  type OptimizerRow,
} from "./licenseOptimizer";
import { areLicensesCompatible, getLicenseCompliance } from "./util";

const lic = (label: string, version?: string) => ({
  label,
  raw: version ? `licenseversion:${version}` : "",
  version: version ? `licenseversion:${version}` : undefined,
});

const page = (id: string, overrides: Partial<OptimizerRow> = {}): OptimizerRow => ({
  id,
  title: `Page ${id}`,
  url: `https://example.libretexts.org/Bookshelves/Book/${id}`,
  ...overrides,
});

const planFor = (plans: LicensePlan[], objective: LicensePlan["objectives"][number]) =>
  plans.find((p) => p.objectives.includes(objective))!;

/** Applies a plan and checks every resolved page with the table's own compliance rules. */
function expectPlanCompliant(rows: OptimizerRow[], plan: LicensePlan) {
  const book = toTocLicense(plan.book.to);
  const unresolved = new Set(plan.unresolvable.map((u) => u.id));
  for (const row of rows) {
    if (unresolved.has(row.id)) continue;
    const change = plan.changes.find((c) => c.id === row.id);
    const pageLicense = change ? toTocLicense(change.to) : row.pageLicense;
    const result = getLicenseCompliance(
      book,
      pageLicense ?? { label: "", raw: "" },
      row.sourceLicense ?? { label: "", raw: "" },
      row.contentLicenses ?? [],
      { bookMainPage: row.isBookMainPage },
    );
    expect(result.incompatiblePairs, `page ${row.id}`).toEqual([]);
  }
}

describe("getRequiredLicenseFix", () => {
  it("pins core pages to Public Domain", () => {
    const row = page("info", {
      url: "https://x.libretexts.org/Book/00%3A_Front_Matter/02%3A_InfoPage",
      pageLicense: lic("ccby", "40"),
    });
    expect(getRequiredLicenseFix(row)?.choice).toEqual({ license: "publicdomain" });
  });

  it("pins a page with a source to that exact source license", () => {
    const row = page("1", {
      pageLicense: lic("ccby", "40"),
      sourceLicense: lic("ccbysa", "30"),
    });
    expect(getRequiredLicenseFix(row)?.choice).toEqual({ license: "ccbysa", version: "30" });
  });

  it("ignores a stray version on a source license that has no versions", () => {
    const row = page("1", {
      pageLicense: lic("publicdomain"),
      sourceLicense: lic("publicdomain", "40"),
    });
    expect(getRequiredLicenseFix(row)).toBeNull();
    expect(
      getLicenseCompliance(
        { label: "", raw: "" },
        row.pageLicense!,
        row.sourceLicense!,
        [],
      ).incompatiblePairs,
    ).toEqual([]);
    for (const plan of proposeLicensePlans([row], lic("publicdomain"))) {
      expect(plan.changes).toEqual([]);
      expect(plan.unresolvable).toEqual([]);
    }
  });

  it("returns nothing when the page already has its pinned license", () => {
    const row = page("1", {
      pageLicense: lic("ccbysa", "30"),
      sourceLicense: lic("ccbysa", "30"),
    });
    expect(getRequiredLicenseFix(row)).toBeNull();
  });
});

describe("a source license that can't be written", () => {
  it.each([
    ["retired", lic("gnudsl", "10")],
    ["unknown", lic("fairuse")],
    ["with a version it isn't issued in", lic("gnufdl", "40")],
    ["missing its version", lic("ccby")],
  ])("leaves the page for review and still fixes the others: %s", (_, sourceLicense) => {
    const odd = page("odd", { pageLicense: lic("ccbysa", "40"), sourceLicense });
    const core = page("core", {
      url: "https://x.libretexts.org/Book/00%3A_Front_Matter/02%3A_InfoPage",
      pageLicense: lic("ccby", "40"),
    });
    expect(getRequiredLicenseFix(odd)).toBeNull();
    for (const plan of proposeLicensePlans([odd, core], lic("ccbysa", "40"))) {
      expect(plan.changes.map((c) => c.id)).toEqual(["core"]);
      expect(plan.unresolvable.map((u) => u.id)).toEqual(["odd"]);
    }
  });

  it("keeps a page that already has it", () => {
    const row = page("1", { pageLicense: lic("fairuse"), sourceLicense: lic("fairuse") });
    for (const plan of proposeLicensePlans([row], lic("ccby", "40"))) {
      expect(plan.changes).toEqual([]);
      expect(plan.unresolvable).toEqual([]);
    }
  });
});

describe("proposeLicensePlans", () => {
  it("proposes no changes for a compliant book", () => {
    const rows = [page("1", { pageLicense: lic("ccby", "40") })];
    const plan = planFor(proposeLicensePlans(rows, lic("ccby", "40")), "fewest-changes");
    expect(plan.book.changed).toBe(false);
    expect(plan.changes).toEqual([]);
    expect(plan.unresolvable).toEqual([]);
  });

  it("changes the book license when that beats changing every page", () => {
    const rows = [1, 2, 3, 4, 5].map((n) =>
      page(String(n), { pageLicense: lic("ccbyncsa", "40") }),
    );
    const plans = proposeLicensePlans(rows, lic("ccby", "40"));
    const fewest = planFor(plans, "fewest-changes");
    expect(fewest.book.to).toEqual({ license: "ccbyncsa", version: "40" });
    expect(fewest.book.changed).toBe(true);
    expect(fewest.changes).toEqual([]);
    for (const plan of plans) expectPlanCompliant(rows, plan);
  });

  it("keeps the book license and fixes pages when it is fixed", () => {
    const rows = [
      page("1", { pageLicense: lic("ccbyncsa", "40"), contentLicenses: [lic("ccby", "40")] }),
    ];
    const [plan] = proposeLicensePlans(rows, lic("ccby", "40"), {
      fixedBook: true,
      objectives: ["fewest-changes"],
    });
    expect(plan.book.changed).toBe(false);
    expect(plan.changes).toHaveLength(1);
    expectPlanCompliant(rows, plan);
  });

  it("never changes a page that already complies, under any objective", () => {
    const rows = [
      page("1", { pageLicense: lic("ccbyncsa", "40") }),
      page("2", { pageLicense: lic("ccbyncsa", "40"), contentLicenses: [lic("ccbyncsa", "40")] }),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccbyncsa", "40"))) {
      expect(plan.book.changed).toBe(false);
      expect(plan.changes).toEqual([]);
    }
  });

  it("keeps a page that the new book license accepts", () => {
    // Another page's BY-NC-SA content forces the book from BY-ND to BY-NC-SA (or Mixed).
    // "main" already fits that book, so no objective moves it to a more open license.
    const rows = [
      page("main", { pageLicense: lic("ccbyncsa", "40") }),
      page("2", { pageLicense: lic("ccbyncsa", "40"), contentLicenses: [lic("ccbyncsa", "40")] }),
    ];
    const plans = proposeLicensePlans(rows, lic("ccbynd", "40"));
    for (const plan of plans) {
      expect(plan.book.changed).toBe(true);
      expect(plan.changes).toEqual([]);
      expectPlanCompliant(rows, plan);
    }
  });

  it("uses the most preferred license for a page that has to change", () => {
    const rows = [
      page("1", { pageLicense: lic("ccbysa", "40"), contentLicenses: [lic("publicdomain")] }),
    ];
    const plan = planFor(
      proposeLicensePlans(rows, lic("ccby", "40"), { fixedBook: true }),
      "most-permissive",
    );
    // Public Domain would also fit, but CC BY is preferred over it.
    expect(plan.changes.map((c) => c.to.license)).toEqual(["ccby"]);
    expectPlanCompliant(rows, plan);
  });

  it("never changes a page with no Source or Content license", () => {
    const rows = [page("1", { pageLicense: lic("ccbyncsa", "40") })];
    const [plan] = proposeLicensePlans(rows, lic("ccby", "40"), { fixedBook: true });
    expect(plan.changes).toEqual([]);
    expect(plan.unresolvable).toMatchObject([{ id: "1", reason: "no-source" }]);
  });

  it("changes the book, not a page with no Source or Content license, to fit it", () => {
    const rows = [
      page("1", { pageLicense: lic("ccbyncsa", "40") }),
      page("2", { pageLicense: lic("ccby", "40"), contentLicenses: [lic("ccby", "40")] }),
    ];
    const plans = proposeLicensePlans(rows, lic("ccby", "40"));
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect(plan.changes.map((c) => c.id)).not.toContain("1");
      expect(plan.unresolvable).toEqual([]);
      expect(plan.book.changed).toBe(true);
      expect(
        areLicensesCompatible(toTocLicense(plan.book.to), lic("ccbyncsa", "40")),
      ).toBe(true);
      expectPlanCompliant(rows, plan);
    }
  });

  it("always proposes a book license when the book has none", () => {
    const rows = [
      page("main", { isBookMainPage: true, pageLicense: lic("ccby", "40") }),
      page("1", { pageLicense: lic("ccbync", "40") }),
    ];
    const plans = proposeLicensePlans(rows, undefined);
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect(plan.book.changed).toBe(true);
      expect(plan.book.to.license).not.toBe("");
      expect(plan.changes).toEqual([]);
      expectPlanCompliant(rows, plan);
    }
  });

  it("flags a page with no Source or Content license that is missing its version", () => {
    const rows = [page("1", { pageLicense: lic("ccby") })];
    for (const plan of proposeLicensePlans(rows, lic("ccby", "40"))) {
      expect(plan.changes).toEqual([]);
      expect(plan.unresolvable).toMatchObject([
        { id: "1", reason: "no-source", missingVersion: true, conflicts: [] },
      ]);
    }
    const [versioned] = proposeLicensePlans(
      [page("1", { pageLicense: lic("ccbyncsa", "40") })],
      lic("ccby", "40"),
      { fixedBook: true },
    );
    expect(versioned.unresolvable[0].missingVersion).toBe(false);
  });

  it("prefers a CC book license over Mixed and Public Domain", () => {
    const rows = [
      page("1", { pageLicense: lic("ccbyncsa", "40"), contentLicenses: [lic("ccbyncsa", "40")] }),
    ];
    const plan = planFor(proposeLicensePlans(rows, lic("ccby", "40")), "most-permissive");
    expect(plan.book.to).toEqual({ license: "ccbyncsa", version: "40" });
    expect(plan.changes).toEqual([]);
  });

  it("never proposes All Rights Reserved", () => {
    const rows = [
      page("1", { pageLicense: lic("ccby", "40"), contentLicenses: [lic("ccbyncnd", "40")] }),
      page("2", { pageLicense: lic("ccbysa", "40"), contentLicenses: [lic("ccby", "40")] }),
    ];
    for (const plan of proposeLicensePlans(rows, lic("arr"))) {
      expect(plan.book.to.license === "arr" && plan.book.changed).toBe(false);
      expect(plan.changes.some((c) => c.to.license === "arr")).toBe(false);
    }
  });

  it("never moves a page with NC content to a non-NC license", () => {
    const rows = [
      page("1", { pageLicense: lic("ccbync", "40"), contentLicenses: [lic("ccbync", "40")] }),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccbync", "40"))) {
      // BY-NC is the most open license that can include BY-NC content.
      expect(plan.changes.find((c) => c.id === "1")).toBeUndefined();
      expectPlanCompliant(rows, plan);
    }
  });

  it("keeps source-pinned pages on their source and core pages on Public Domain", () => {
    const rows = [
      page("src", { pageLicense: lic("ccby", "40"), sourceLicense: lic("ccbysa", "40") }),
      page("info", {
        url: "https://x.libretexts.org/Book/00%3A_Front_Matter/02%3A_InfoPage",
        pageLicense: lic("ccby", "40"),
      }),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccbysa", "40"))) {
      expect(plan.changes.find((c) => c.id === "src")).toMatchObject({
        to: { license: "ccbysa", version: "40" },
        reason: "source",
      });
      expect(plan.changes.find((c) => c.id === "info")).toMatchObject({
        to: { license: "publicdomain" },
        reason: "structural",
      });
      expectPlanCompliant(rows, plan);
    }
  });

  it("reports a page no license can fix instead of failing the whole plan", () => {
    const rows = [
      // Pinned to BY-NC by its source, but it embeds BY-ND content, which nothing can adapt.
      page("stuck", {
        pageLicense: lic("ccbync", "40"),
        sourceLicense: lic("ccbync", "40"),
        contentLicenses: [lic("ccbynd", "40")],
      }),
      page("ok", { pageLicense: lic("ccby", "40") }),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccby", "40"))) {
      expect(plan.unresolvable.map((u) => u.id)).toEqual(["stuck"]);
      expect(plan.unresolvable[0].conflicts.length).toBeGreaterThan(0);
      expectPlanCompliant(rows, plan);
    }
  });

  it("never proposes a book license that breaks a page no license can fix", () => {
    const rows = [
      // Compliant with today's BY-SA book, but unfixable (BY-ND content) under any other.
      page("stuck", {
        pageLicense: lic("ccbysa", "40"),
        sourceLicense: lic("ccbysa", "40"),
        contentLicenses: [lic("ccbynd", "40")],
      }),
      ...[1, 2, 3, 4, 5].map((n) => page(String(n), { pageLicense: lic("ccbyncsa", "40") })),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccbysa", "40"))) {
      // Switching the book to BY-NC-SA would be one change instead of five, but it would
      // put "stuck" in conflict with the book, which the server refuses.
      expect(
        areLicensesCompatible(toTocLicense(plan.book.to), lic("ccbysa", "40")),
      ).not.toBe(false);
      // A Mixed book accepts every page as it is; any other book needs the five changes.
      expect(plan.changes.map((c) => c.id).sort()).toEqual(
        plan.book.to.license === "mixed" ? [] : ["1", "2", "3", "4", "5"],
      );
      expect(plan.unresolvable.map((u) => u.id)).toEqual(["stuck"]);
    }
  });

  it("proposes a Mixed book when pages hold Mixed or ARR material", () => {
    const rows = [
      page("1", { pageLicense: lic("mixed") }),
      page("2", { pageLicense: lic("arr") }),
      page("3", { pageLicense: lic("ccby", "40") }),
    ];
    const plans = proposeLicensePlans(rows, lic("ccby", "40"));
    const fewest = planFor(plans, "fewest-changes");
    expect(fewest.book).toMatchObject({ to: { license: "mixed" }, changed: true });
    expect(fewest.changes).toEqual([]);
    expect(fewest.unresolvable).toEqual([]);
    for (const plan of plans) expectPlanCompliant(rows, plan);
  });

  it("never proposes Mixed for a page", () => {
    const rows = [
      page("1", { pageLicense: lic("ccby", "40"), contentLicenses: [lic("mixed")] }),
      page("2", { pageLicense: lic("ccbync", "40") }),
    ];
    for (const fixedBook of [false, true]) {
      for (const plan of proposeLicensePlans(rows, lic("ccby", "40"), { fixedBook })) {
        expect(plan.changes.every((c) => c.to.license !== "mixed")).toBe(true);
      }
    }
  });

  it("sends a page with ARR content under a CC book to manual review", () => {
    const rows = [
      page("1", { pageLicense: lic("ccby", "40"), contentLicenses: [lic("arr")] }),
    ];
    const [plan] = proposeLicensePlans(rows, lic("ccby", "40"), { fixedBook: true });
    expect(plan.unresolvable.map((u) => u.id)).toEqual(["1"]);
    expect(plan.changes).toEqual([]);
  });

  it("makes the book license accept the main page's content", () => {
    const rows = [
      page("main", {
        isBookMainPage: true,
        pageLicense: lic("ccbync", "40"),
        contentLicenses: [lic("ccbync", "40")],
      }),
      page("1", { pageLicense: lic("ccby", "40") }),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccby", "40"))) {
      expect(plan.unresolvable).toEqual([]);
      expect(
        areLicensesCompatible(toTocLicense(plan.book.to), lic("ccbync", "40")),
      ).not.toBe(false);
    }
  });

  it("sends the main page to manual review when the book can't change", () => {
    const rows = [
      page("main", {
        isBookMainPage: true,
        pageLicense: lic("ccbync", "40"),
        contentLicenses: [lic("ccbync", "40")],
      }),
    ];
    const [plan] = proposeLicensePlans(rows, lic("ccby", "40"), { fixedBook: true });
    expect(plan.unresolvable.map((u) => u.id)).toEqual(["main"]);
    expect(
      plan.unresolvable[0].conflicts.map((c) => `${c.licenseAdption.role}>${c.licenseOrigin.role}`),
    ).toContain("book>content:0");
  });

  it("never proposes a book license that rejects the main page's content", () => {
    const rows = [
      page("main", {
        isBookMainPage: true,
        pageLicense: lic("ccbync", "40"),
        contentLicenses: [lic("ccbync", "40")],
      }),
      // Five pages a CC BY book would accept without changes.
      ...[1, 2, 3, 4, 5].map((n) => page(String(n), { pageLicense: lic("ccby", "40") })),
    ];
    for (const plan of proposeLicensePlans(rows, lic("ccbync", "40"))) {
      expect(
        areLicensesCompatible(toTocLicense(plan.book.to), lic("ccbync", "40")),
      ).not.toBe(false);
    }
  });

  it("keeps each page's table-of-contents depth for indenting", () => {
    const rows = [
      page("1", { depth: 0, pageLicense: lic("ccby", "40"), sourceLicense: lic("ccbysa", "40") }),
      page("1.1", { depth: 1, pageLicense: lic("ccby", "40"), sourceLicense: lic("ccbysa", "40") }),
    ];
    const [plan] = proposeLicensePlans(rows, lic("ccbysa", "40"), { fixedBook: true });
    expect(plan.changes.map((c) => [c.id, c.depth])).toEqual([["1", 0], ["1.1", 1]]);
  });

  it("leaves unlicensed pages alone", () => {
    const rows = [page("1"), page("2", { pageLicense: lic("ccbync", "40") })];
    for (const plan of proposeLicensePlans(rows, lic("ccby", "40"))) {
      expect(plan.changes.find((c) => c.id === "1")).toBeUndefined();
    }
  });

  it("gives different plans for different objectives and merges identical ones", () => {
    const rows = [
      ...[1, 2, 3, 4, 5].map((n) =>
        page(String(n), { pageLicense: lic("ccbyncsa", "40"), contentLicenses: [lic("ccby", "40")] }),
      ),
      page("6", { pageLicense: lic("ccbync", "40"), contentLicenses: [lic("ccbync", "40")] }),
    ];
    const plans = proposeLicensePlans(rows, lic("ccby", "40"));
    expect(plans.length).toBeGreaterThan(1);
    expect(plans.flatMap((p) => p.objectives).sort()).toEqual(
      ["fewest-changes", "most-permissive", "weighted"].sort(),
    );
    const signatures = plans.map((p) =>
      JSON.stringify([p.book.to, p.changes.map((c) => [c.id, c.to])]),
    );
    expect(new Set(signatures).size).toBe(plans.length);
    for (const plan of plans) expectPlanCompliant(rows, plan);
  });

  it("stays fast on a large book", () => {
    const rows = Array.from({ length: 1000 }, (_, i) =>
      page(String(i), {
        pageLicense: lic(i % 2 ? "ccbyncsa" : "ccby", "40"),
        contentLicenses: i % 7 === 0 ? [lic("ccbysa", "30")] : [],
      }),
    );
    const start = performance.now();
    proposeLicensePlans(rows, lic("ccby", "40"));
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

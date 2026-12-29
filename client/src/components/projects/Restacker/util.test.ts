import { describe, expect, it } from "vitest";
import {
  areLicensesCompatible,
  expandWithDescendants,
  getBulkLicenseSkip,
  getLicenseCompliance,
  getProposedLicenseCompliance,
  isLicenseNonCompliant,
} from "./util";

const lic = (label: string, version?: string) => ({
  label,
  raw: version ? `licenseversion:${version}` : "",
  version: version ? `licenseversion:${version}` : undefined,
});

describe("expandWithDescendants", () => {
  const rows = [
    { id: "1", depth: 0 },
    { id: "1.1", depth: 1 },
    { id: "1.1.1", depth: 2 },
    { id: "1.2", depth: 1 },
    { id: "2", depth: 0 },
    { id: "2.1", depth: 1 },
  ];

  it("includes every level below a selected page", () => {
    expect([...expandWithDescendants(rows, new Set(["1"]))]).toEqual([
      "1",
      "1.1",
      "1.1.1",
      "1.2",
    ]);
  });

  it("stops at the next sibling and handles nested selections", () => {
    expect([...expandWithDescendants(rows, new Set(["1.1", "2"]))]).toEqual([
      "1.1",
      "1.1.1",
      "2",
      "2.1",
    ]);
  });
});

describe("getBulkLicenseSkip", () => {
  it("skips pages whose source license differs", () => {
    const skip = getBulkLicenseSkip(
      { pageLicense: lic("ccby", "40"), sourceLicense: lic("ccbysa", "40") },
      "ccby",
      "30",
    );
    expect(skip?.reason).toBe("conflict");
  });

  it("allows a change that matches the source license", () => {
    expect(
      getBulkLicenseSkip(
        { pageLicense: lic("ccby", "30"), sourceLicense: lic("ccbysa", "40") },
        "ccbysa",
        "40",
      ),
    ).toBeNull();
  });

  it("skips pages whose content licenses are incompatible", () => {
    const skip = getBulkLicenseSkip(
      { pageLicense: lic("ccbysa", "40"), contentLicenses: [lic("ccbysa", "40")] },
      "ccby",
      "40",
    );
    expect(skip?.reason).toBe("conflict");
  });

  it("skips Core pages unless the license is public domain", () => {
    const url = "https://x/00%3A_Front_Matter/03%3A_Table_of_Contents";
    expect(getBulkLicenseSkip({ url }, "ccby", "40")?.reason).toBe("structural");
    expect(getBulkLicenseSkip({ url }, "publicdomain")).toBeNull();
  });

  it("treats the InfoPage and licensing pages as structural", () => {
    for (const path of [
      "00%3A_Front_Matter/02%3A_InfoPage",
      "00%3A_Front_Matter/04%3A_Licensing",
      "zz%3A_Back_Matter/30%3A_Detailed_Licensing",
    ]) {
      expect(getBulkLicenseSkip({ url: `https://x/${path}` }, "ccby", "40")?.reason).toBe(
        "structural",
      );
    }
  });

  it("skips pages that already have the license", () => {
    expect(
      getBulkLicenseSkip({ pageLicense: lic("ccby", "40") }, "ccby", "40")?.reason,
    ).toBe("unchanged");
  });
});

describe("CK-12 license", () => {
  it("is incompatible with every other license but Mixed", () => {
    for (const other of ["ccby", "ccbync", "ccbysa", "publicdomain", "gnu"]) {
      expect(isLicenseNonCompliant(lic("ck12"), lic(other, "40"))).toBe(true);
      expect(isLicenseNonCompliant(lic(other, "40"), lic("ck12"))).toBe(true);
    }
  });

  it("is compatible with itself", () => {
    expect(isLicenseNonCompliant(lic("ck12"), lic("ck12"))).toBe(false);
  });
});

describe("missing license versions", () => {
  it("flags a versioned license without a version", () => {
    const result = getLicenseCompliance(
      lic("ccby", "40"),
      lic("ccby"),
      { label: "", raw: "" },
      [lic("ccbysa")],
    );
    expect(result.missingVersions.map((m) => m.role)).toEqual([
      "page",
      "content:0",
    ]);
    expect(result.compliant).toBe(false);
  });

  it("does not flag licenses that have no versions", () => {
    expect(
      isLicenseNonCompliant(lic("publicdomain"), lic("publicdomain")),
    ).toBe(false);
  });
});

describe("CC compatibility matrix", () => {
  it("never lets ND content be adapted", () => {
    for (const adapting of ["ccby", "ccbysa", "ccbync", "ccbynd", "ccbyncsa", "ccbyncnd"]) {
      expect(areLicensesCompatible(lic(adapting, "40"), lic("ccbynd", "40"))).toBe(false);
      expect(areLicensesCompatible(lic(adapting, "40"), lic("ccbyncnd", "40"))).toBe(false);
    }
  });

  it("only lets NC content into NC works", () => {
    for (const adapting of ["publicdomain", "ccby", "ccbysa", "ccbynd"]) {
      expect(areLicensesCompatible(lic(adapting, "40"), lic("ccbync", "40"))).toBe(false);
    }
    for (const adapting of ["ccbync", "ccbyncsa", "ccbyncnd"]) {
      expect(areLicensesCompatible(lic(adapting, "40"), lic("ccbync", "40"))).toBe(true);
    }
  });

  it("doesn't let BY material be released as Public Domain", () => {
    expect(areLicensesCompatible(lic("publicdomain"), lic("ccby", "40"))).toBe(false);
  });

  it("lets SA content into an SA work and Public Domain into anything", () => {
    expect(areLicensesCompatible(lic("ccbysa", "40"), lic("ccbysa", "40"))).toBe(true);
    for (const adapting of ["ccby", "ccbysa", "ccbync", "ccbyncsa"]) {
      expect(areLicensesCompatible(lic(adapting, "40"), lic("publicdomain"))).toBe(true);
    }
  });
});

describe("licensing team's compatibility sheet", () => {
  // Rows = adapting license, values = the original licenses it accepts.
  // Copied from Restacker-License-Compatibility.xlsx; everything else is Incompatible.
  const ACCEPTS: Record<string, string[]> = {
    publicdomain: ["publicdomain"],
    ccby: ["publicdomain", "ccby"],
    ccbysa: ["publicdomain", "ccby", "ccbysa"],
    ccbync: ["publicdomain", "ccby", "ccbync"],
    ccbynd: ["publicdomain", "ccby"],
    ccbyncsa: ["publicdomain", "ccby", "ccbync", "ccbyncsa"],
    ccbyncnd: ["publicdomain", "ccby", "ccbync"],
    arr: ["arr"],
    gnufdl: [],
    gnugpl: ["ccbysa"],
    ck12: ["ck12"],
    mixed: [
      "publicdomain", "ccby", "ccbysa", "ccbync", "ccbynd", "ccbyncsa", "ccbyncnd",
      "arr", "gnufdl", "gnugpl", "ck12", "mixed",
    ],
  };
  const KEYS = Object.keys(ACCEPTS);
  // A version each license is issued in, so the GPL/BY-SA cell sees its one valid pair.
  const VERSION: Record<string, string | undefined> = {
    ccby: "40", ccbysa: "40", ccbync: "40", ccbynd: "40", ccbyncsa: "40", ccbyncnd: "40",
    gnufdl: "13", gnugpl: "30",
  };

  it.each(KEYS.flatMap((a) => KEYS.map((o) => [a, o] as const)))(
    "%s adapting %s",
    (adapting, original) => {
      expect(
        areLicensesCompatible(
          lic(adapting, VERSION[adapting]),
          lic(original, VERSION[original]),
        ),
      ).toBe(ACCEPTS[adapting].includes(original));
    },
  );

  it("lets GPL include CC BY-SA only as GPL 3.0 with BY-SA 4.0", () => {
    expect(areLicensesCompatible(lic("gnugpl", "30"), lic("ccbysa", "40"))).toBe(true);
    expect(areLicensesCompatible(lic("gnugpl", "30"), lic("ccbysa", "30"))).toBe(false);
    expect(areLicensesCompatible(lic("gnugpl", "20"), lic("ccbysa", "40"))).toBe(false);
    expect(areLicensesCompatible(lic("ccbysa", "40"), lic("gnugpl", "30"))).toBe(false);
  });

  it("keeps the newer-version rule within compatible licenses", () => {
    expect(areLicensesCompatible(lic("ccby", "30"), lic("ccby", "40"))).toBe(false);
    expect(areLicensesCompatible(lic("ccbysa", "40"), lic("ccby", "30"))).toBe(true);
  });

  it("reads the retired generic GNU license as GNU GPL", () => {
    expect(areLicensesCompatible(lic("gnu", "30"), lic("ccbysa", "40"))).toBe(true);
    expect(areLicensesCompatible(lic("ccby", "40"), lic("gnu", "30"))).toBe(false);
  });

  it("treats retired or unlisted licenses as unknown", () => {
    for (const unknown of ["gnudsl", "notalicense"]) {
      expect(areLicensesCompatible(lic("ccby", "40"), lic(unknown))).toBeNull();
      expect(areLicensesCompatible(lic(unknown), lic("mixed"))).toBeNull();
      expect(areLicensesCompatible(lic("ck12"), lic(unknown))).toBe(false);
    }
  });
});

describe("a missing book license", () => {
  it("is a compliance issue on the book's main page", () => {
    const result = getLicenseCompliance(lic(""), lic("ccby", "40"), lic(""), [], {
      bookMainPage: true,
    });
    expect(result.missingBookLicense).toBe(true);
    expect(result.compliant).toBe(false);
    expect(isLicenseNonCompliant(undefined, lic("ccby", "40"), undefined, [], { bookMainPage: true })).toBe(true);
  });

  it("isn't reported on every other page", () => {
    const result = getLicenseCompliance(lic(""), lic("ccby", "40"), lic(""), []);
    expect(result.missingBookLicense).toBe(false);
    expect(result.compliant).toBe(true);
  });

  it("is reported when clearing the book license", () => {
    const result = getProposedLicenseCompliance("book", {}, lic("ccby", "40"), "", undefined, [
      { title: "Main", pageLicense: lic("ccby", "40"), isBookMainPage: true },
    ]);
    expect(result.missingBookLicense).toBe(true);
    expect(result.compliant).toBe(false);
  });
});

describe("the book's main page content", () => {
  const book = lic("ccby", "40");
  const page = lic("ccbync", "40");
  const content = [lic("ccbync", "40")];

  it("must be compatible with the book license", () => {
    const result = getLicenseCompliance(book, page, lic(""), content, { bookMainPage: true });
    expect(
      result.incompatiblePairs.map((p) => `${p.licenseAdption.role}>${p.licenseOrigin.role}`),
    ).toEqual(["book>page", "book>content:0"]);
  });

  it("is only checked against the book on the main page", () => {
    const result = getLicenseCompliance(book, page, lic(""), content);
    expect(result.pairs.some((p) => p.licenseAdption.role === "book" && p.licenseOrigin.role !== "page")).toBe(false);
  });

  it("is checked when the book license changes", () => {
    const rows = [
      { title: "Main", pageLicense: lic("ccby", "40"), contentLicenses: content, isBookMainPage: true },
      { title: "Chapter", pageLicense: lic("ccby", "40"), contentLicenses: content },
    ];
    const result = getProposedLicenseCompliance("book", rows[0], book, "ccby", "40", rows);
    expect(
      result.incompatiblePairs.map((p) => `${p.licenseOrigin.pageTitle}:${p.licenseOrigin.role}`),
    ).toEqual(["Main:content:0"]);
  });
});

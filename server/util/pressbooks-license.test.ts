// Run with: npx tsx --test util/pressbooks-license.test.ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  describeLicenseProblem,
  parsePressbooksLicense,
  resolveLicense,
  toLicenseTags,
  toPageLicenseTags,
  toProjectLicense,
  type LicenseTerms,
  type PressbooksLicense,
} from "./pressbooks-license.js";

const BOOK = "https://example.pressbooks.pub/book";
const CC = "https://creativecommons.org";

const check = (
  license: PressbooksLicense,
  name: string | undefined,
  version: string | undefined,
  tags: string[],
) => {
  const parsed = parsePressbooksLicense(license);
  assert.deepEqual([parsed.name, parsed.version], [name, version], JSON.stringify(license));
  assert.deepEqual(toLicenseTags(license), tags, JSON.stringify(license));
};

describe("Pressbooks licenses", () => {
  it("maps a live /metadata payload onto the project fields", () => {
    const url = `${CC}/licenses/by-nc-sa/4.0/`;
    const license = {
      url,
      name: "CC BY-NC-SA (Attribution NonCommercial ShareAlike)",
      code: "CC BY-NC-SA",
    };
    assert.deepEqual(toProjectLicense(license, BOOK), {
      name: "CC BY-NC-SA",
      version: "4.0",
      url,
      sourceURL: BOOK,
    });
    assert.deepEqual(toLicenseTags(license), ["license:ccbyncsa", "licenseversion:40"]);
    assert.equal(describeLicenseProblem(license), undefined);
  });

  for (const type of ["by", "by-sa", "by-nc", "by-nc-sa", "by-nd", "by-nc-nd"]) {
    const name = `CC ${type.toUpperCase()}`;
    const tag = `license:cc${type.replace(/-/g, "")}`;

    it(`reads ${name} from a URL alone, in every URL form`, () => {
      for (const tail of ["", "/", "/us/", "/deed.en", "/legalcode", "/?ref=x", "#top"]) {
        check({ url: `http://creativecommons.org/licenses/${type}/3.0${tail}` }, name, "3.0", [
          tag,
          "licenseversion:30",
        ]);
      }
    });

    it(`treats a bare ${name} code, slug or name as 4.0`, () => {
      for (const l of [{ code: `cc-${type}` }, { code: name }, { name: `${name} (Whatever)` }]) {
        check(l, name, "4.0", [tag, "licenseversion:40"]);
      }
    });
  }

  it("prefers a stated version over the 4.0 default", () => {
    const tags = ["license:ccby", "licenseversion:30"];
    check({ code: "cc-by", url: `${CC}/licenses/by/3.0/` }, "CC BY", "3.0", tags);
    check({ name: "CC BY 3.0" }, "CC BY", "3.0", tags);
    check({ code: "cc-by-3-0" }, "CC BY", "3.0", tags);
    check({ name: "Attribution 3.0 International (CC BY 3.0)" }, "CC BY", "3.0", tags);
  });

  it("does not guess a version for a URL without one, or keep an impossible one", () => {
    const noVersion = { url: `${CC}/licenses/by` };
    check(noVersion, "CC BY", undefined, ["license:ccby"]);
    assert.match(describeLicenseProblem(noVersion)!, /version/);
    check({ url: `${CC}/licenses/by/9.0/` }, "CC BY", undefined, ["license:ccby"]);
  });

  it("handles CC0, public domain, All Rights Reserved and CK-12", () => {
    check({ code: "CC0", url: `${CC}/publicdomain/zero/1.0/` }, "CC0", "1.0", ["license:publicdomain"]);
    check({ url: `${CC}/publicdomain/zero/1.0/` }, "CC0", "1.0", ["license:publicdomain"]);
    check({ code: "cc-zero" }, "CC0", "1.0", ["license:publicdomain"]);
    check({ code: "Public Domain", url: `${CC}/publicdomain/mark/1.0/` }, "Public Domain", undefined, ["license:publicdomain"]);
    check({ url: `${CC}/publicdomain/mark/1.0/` }, "Public Domain", undefined, ["license:publicdomain"]);
    check({ code: "all-rights-reserved" }, "All Rights Reserved", undefined, ["license:arr"]);
    check({ url: "https://choosealicense.com/no-license/" }, "All Rights Reserved", undefined, ["license:arr"]);
    check({ code: "ck12" }, "CK-12 Foundation Curriculum Materials License", undefined, ["license:ck12"]);
  });

  it("handles GNU licenses", () => {
    const gnu = "https://www.gnu.org/licenses";
    check({ url: `${gnu}/gpl-3.0.html` }, "GNU GPL", "3.0", ["license:gnu", "licenseversion:30"]);
    check({ url: `${gnu}/old-licenses/gpl-2.0.html` }, "GNU GPL", "2.0", ["license:gnu", "licenseversion:20"]);
    check({ url: `${gnu}/old-licenses/fdl-1.2.html` }, "GNU FDL", "1.2", ["license:gnufdl", "licenseversion:12"]);
    check({ code: "gpl-3.0" }, "GNU GPL", "3.0", ["license:gnu", "licenseversion:30"]);
    check({ code: "gnu-fdl" }, "GNU FDL", "1.3", ["license:gnufdl", "licenseversion:13"]);
  });

  it("keeps a custom license's name instead of calling it All Rights Reserved", () => {
    const license = {
      code: "house-license",
      name: "House License",
      url: "https://choosealicense.com/no-license/#house-license",
    };
    check(license, undefined, undefined, []);
    assert.deepEqual(toProjectLicense(license, BOOK), {
      url: license.url,
      sourceURL: BOOK,
      additionalTerms: "House License",
    });
    assert.match(describeLicenseProblem(license)!, /Unrecognized/);
  });

  it("reads spelled-out names", () => {
    check({ name: "Creative Commons Attribution 4.0 International License" }, "CC BY", "4.0", ["license:ccby", "licenseversion:40"]);
    check({ name: "Creative Commons Attribution-NonCommercial-ShareAlike 3.0 Unported" }, "CC BY-NC-SA", "3.0", ["license:ccbyncsa", "licenseversion:30"]);
    check({ name: "CC0 1.0 Universal" }, "CC0", "1.0", ["license:publicdomain"]);
    check({ code: "cc0-1.0" }, "CC0", "1.0", ["license:publicdomain"]);
    check({ name: "CC PDM" }, "Public Domain", undefined, ["license:publicdomain"]);
    check({ name: "GPLv2" }, "GNU GPL", "2.0", ["license:gnu", "licenseversion:20"]);
    check({ name: "GNU General Public License v3.0 or later" }, "GNU GPL", "3.0", ["license:gnu", "licenseversion:30"]);
    check({ name: "GNU Lesser General Public License v3.0" }, undefined, undefined, []);
  });

  it("reports a disagreement and publishes neither license", () => {
    for (const license of [
      { code: "CC BY", url: `${CC}/licenses/by-sa/3.0/` },
      { code: "cc-by", name: "CC BY-SA 3.0" },
      { code: "cc-by", name: "All Rights Reserved" },
    ]) {
      check(license, "CC BY", undefined, []);
      assert.deepEqual(toPageLicenseTags(license, ["license:ccby", "licenseversion:40"]), []);
      const project = toProjectLicense(license, BOOK);
      assert.equal(project?.sourceURL, BOOK);
      assert.equal(project?.name, undefined);
      assert.equal(project?.version, undefined);
      assert.match(describeLicenseProblem(license)!, /Conflicting/);
    }
    assert.deepEqual(toProjectLicense({ code: "cc0", name: "CC BY" }, BOOK), { sourceURL: BOOK });
    assert.equal(
      describeLicenseProblem({ code: "Public Domain", url: `${CC}/publicdomain/zero/1.0/` }),
      undefined,
    );
  });

  it("only trusts links on a license's own site", () => {
    for (const url of [
      "https://example.edu/feedback12",
      "https://example.edu/stack-12/license",
      "https://evil.test/?x=creativecommons.org/licenses/by/4.0/",
      "https://creativecommons.org@evil.test/licenses/by/4.0/",
      "https://creativecommons.org.evil.test/licenses/by/4.0/",
      "https://www.gnu.org/licenses/lgpl-3.0.html",
      "https://www.gnu.org/licenses/gpl-faq.html",
    ]) {
      check({ url }, undefined, undefined, []);
    }
    check({ url: "https://www.ck12.org/terms" }, "CK-12 Foundation Curriculum Materials License", undefined, ["license:ck12"]);
  });

  it("completes links written without https:", () => {
    for (const url of ["//creativecommons.org/licenses/by/4.0/", "creativecommons.org/licenses/by/4.0/"]) {
      assert.equal(toProjectLicense({ url }, BOOK)?.url, `${CC}/licenses/by/4.0/`);
    }
  });

  it("stays fast on very long text", () => {
    const start = Date.now();
    for (const c of ["(", " ", "-", "a "]) describeLicenseProblem({ name: `x${c.repeat(100_000)}y` });
    assert.ok(Date.now() - start < 500);
  });

  it("ignores missing and unsafe values", () => {
    for (const empty of [undefined, null, {}, { code: "", name: " ", url: "" }]) {
      assert.equal(toProjectLicense(empty, BOOK), undefined);
      assert.deepEqual(toLicenseTags(empty), []);
      assert.equal(describeLicenseProblem(empty), undefined);
    }
    assert.equal(toProjectLicense({ code: "cc-by", url: "javascript:alert(1)" }, BOOK)?.url, undefined);
  });
});

describe("resolveLicense", () => {
  const by = { code: "cc-by", name: "CC BY (Attribution)" };
  const house = { code: "house", name: "House License" };
  const terms: LicenseTerms = {
    byId: new Map([[1, by], [2, house]]),
    bySlug: new Map([["cc-by", by], ["house", house]]),
  };

  it("resolves IDs, slugs, URLs and objects", () => {
    assert.equal(resolveLicense(1, terms), by);
    assert.equal(resolveLicense(" CC-BY ", terms), by);
    assert.deepEqual(resolveLicense(`${CC}/licenses/by/4.0/`, terms), { url: `${CC}/licenses/by/4.0/` });
    assert.deepEqual(resolveLicense("other", terms), { code: "other" });
    assert.deepEqual(resolveLicense({ code: "cc-by", name: "" }, terms), { ...by, url: undefined });
  });

  it("prefers a recognized entry in a list", () => {
    assert.equal(resolveLicense(["other", 2, 1], terms), by);
    assert.equal(resolveLicense([2], terms), house);
  });

  it("tells no license apart from an unknown one", () => {
    for (const none of [undefined, null, [], "", 0]) assert.equal(resolveLicense(none, terms), undefined);
    assert.ok(describeLicenseProblem(resolveLicense([99], terms)));
  });
});

describe("toPageLicenseTags", () => {
  const book = ["license:ccby", "licenseversion:40"];

  it("inherits the book's license only when the page has none", () => {
    for (const none of [undefined, null, {}, { code: "", name: "" }]) {
      assert.deepEqual(toPageLicenseTags(none, book), book);
    }
    assert.deepEqual(toPageLicenseTags({ code: "cc-by-nc" }, book), ["license:ccbync", "licenseversion:40"]);
  });

  it("leaves a page with an unrecognized license untagged", () => {
    assert.deepEqual(toPageLicenseTags({ name: "House License" }, book), []);
    assert.deepEqual(toPageLicenseTags(resolveLicense([99], { byId: new Map(), bySlug: new Map() }), book), []);
  });
});

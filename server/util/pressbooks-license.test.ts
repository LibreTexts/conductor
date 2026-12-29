// Run with: npx tsx --test util/pressbooks-license.test.ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  describeLicenseProblem,
  licenseFromString,
  parsePressbooksLicense,
  toLicenseTags,
  toProjectLicense,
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

  it("reads a license given as a plain string", () => {
    const tags = ["license:ccby", "licenseversion:40"];
    check(licenseFromString(` ${CC}/licenses/by/4.0/ `)!, "CC BY", "4.0", tags);
    check(licenseFromString("cc-by")!, "CC BY", "4.0", tags);
    assert.equal(licenseFromString(" "), undefined);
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

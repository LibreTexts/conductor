import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { planLicenseUpdates, runLicenseUpdates } from "./restacker-licenses.js";

const lic = (key: string, version?: string) => ({
  label: `license:${key}`,
  raw: version ? `licenseversion:${version}` : "",
  version: version ? `licenseversion:${version}` : undefined,
});

const plan = (
  pages: Record<string, object>,
  rest: Pick<Parameters<typeof planLicenseUpdates>[0], "assignments" | "book">,
) =>
  planLicenseUpdates({
    ...rest,
    bookCoverId: "cover",
    pagesById: new Map(Object.entries(pages).map(([id, p]) => [id, { title: id, ...p }])),
    bookPageIDs: new Set(Object.keys(pages).filter((id) => id !== "gone")),
  });

const cover = { license: lic("ccby", "40"), bookLicense: lic("ccbync", "40") };

describe("planLicenseUpdates", () => {
  it("writes the pages, then the book license as book tags on the main page", () => {
    const result = plan(
      { cover, a: { license: lic("ccbync", "40") } },
      {
        assignments: [{ pageID: "a", license: "ccby", version: "40" }],
        book: { license: "ccbysa", version: "40" },
      },
    );
    assert.deepEqual(result.bookConflicts, []);
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.updates.map((u) => [u.pageID, u.licenseTags]), [
      ["a", ["license:ccby", "licenseversion:40"]],
    ]);
    assert.deepEqual(result.finalUpdates.map((u) => [u.pageID, u.target, u.licenseTags]), [
      ["cover", "book", ["booklicense:ccbysa", "booklicenseversion:40"]],
    ]);
  });

  it("refuses a book license that breaks a page or main page content compliant today", () => {
    const result = plan(
      {
        cover: { ...cover, contentLicense: [lic("ccbync", "40")] },
        a: { license: lic("ccbync", "40") },
      },
      { assignments: [], book: { license: "ccby", version: "40" } },
    );
    assert.deepEqual(result.bookConflicts.map((c) => [c.role, c.pageTitle]), [
      ["page", "a"],
      ["content", "cover"],
    ]);
  });

  it("doesn't refuse over a page that already conflicts", () => {
    const result = plan(
      { cover, a: { license: lic("arr") } },
      { assignments: [], book: { license: "ccby", version: "40" } },
    );
    assert.deepEqual(result.bookConflicts, []);
    assert.equal(result.finalUpdates.length, 1);
  });

  it("skips assignments that conflict, change nothing, or can't be written", () => {
    const result = plan(
      {
        cover,
        source: { license: lic("ccby", "40"), sourceLicense: lic("ccby", "30") },
        same: { license: lic("ccby", "40") },
        core: { url: "https://x/00%3A_Front_Matter/02%3A_InfoPage" },
        gone: {},
      },
      {
        assignments: ["source", "same", "core", "gone", "missing"].map((pageID) => ({
          pageID,
          license: "ccby",
          version: pageID === "source" ? "20" : "40",
        })),
      },
    );
    assert.deepEqual(result.updates, []);
    assert.deepEqual(result.skipped.map((s) => [s.pageID, s.reason]), [
      ["source", "conflict"],
      ["same", "unchanged"],
      ["core", "structural"],
      ["gone", "no-access"],
      ["missing", "not-found"],
    ]);
  });
});

describe("runLicenseUpdates", () => {
  const run = async (failing: string[]) => {
    const written: string[] = [];
    const counts = await runLicenseUpdates(["a", "b", "c"], ["book"], 2, async (id) => {
      written.push(id);
      return !failing.includes(id);
    });
    return { written, counts };
  };

  it("writes the book license after every page", async () => {
    const { written, counts } = await run([]);
    assert.equal(written.at(-1), "book");
    assert.deepEqual(counts, { updated: 4, failed: 0 });
  });

  it("leaves the book license alone when a page fails", async () => {
    const { written, counts } = await run(["b"]);
    assert.deepEqual(written.sort(), ["a", "b", "c"]);
    assert.deepEqual(counts, { updated: 2, failed: 1 });
  });
});

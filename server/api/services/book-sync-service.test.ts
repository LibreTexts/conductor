import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";
// Imported after env is set: the logger reads it at load time.
const { toBookRecord } = await import("./book-sync-service.js");

const licenseOf = (tags: string[]) =>
  toBookRecord("chem", { id: "1", title: "Book", url: "", path: "", tags } as any).license;

describe("toBookRecord license", () => {
  it("prefers the book license over the main page's own, in any tag order", () => {
    assert.equal(licenseOf(["booklicense:ccbync", "license:ccby"]), "ccbync");
    assert.equal(licenseOf(["license:ccby", "booklicense:ccbync"]), "ccbync");
  });

  it("uses the main page's license when the book has none", () => {
    assert.equal(licenseOf(["license:ccby", "licenseversion:40"]), "ccby");
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { matchLibreOneOrg } from "./libreOneOrgMatch.js";

const asccc = { name: "Academic Senate for California Community Colleges", abbreviation: "ASCCC" };

describe("matchLibreOneOrg", () => {
  it("matches an exact name, ignoring case and whitespace", () => {
    const hit = matchLibreOneOrg(asccc, [
      { id: 1, name: "Academic Senate for California Community Colleges Foundation" },
      { id: 2, name: "  academic senate for california community colleges " },
    ]);
    assert.equal(hit?.id, 2);
  });

  it("matches a LibreOne alias against a Conductor abbreviation", () => {
    const hit = matchLibreOneOrg(asccc, [{ id: 7, name: "Something Else", aliases: [{ alias: "asccc" }] }]);
    assert.equal(hit?.id, 7);
  });

  it("returns null when several LibreOne orgs match", () => {
    const hit = matchLibreOneOrg(asccc, [
      { id: 1, name: "ASCCC" },
      { id: 2, name: "Academic Senate for California Community Colleges" },
    ]);
    assert.equal(hit, null);
  });

  it("returns null for substring-only matches", () => {
    const hit = matchLibreOneOrg({ name: "Clark College" }, [
      { id: 3, name: "Clark College District" },
      { id: 4, name: "Lake Clark College" },
    ]);
    assert.equal(hit, null);
  });
});

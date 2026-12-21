import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { verifyOIDCState } from "./oidcState.js";

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64");
const issued = { state: "a1b2c3", orgID: "libretexts", redirectURI: "/home" };

describe("verifyOIDCState", () => {
  it("returns the cookie's state when the random value matches", () => {
    assert.deepEqual(verifyOIDCState(JSON.stringify(issued), b64(issued)), issued);
  });

  it("trusts the cookie, not the query, for orgID and redirectURI", () => {
    const tampered = { ...issued, orgID: "other", redirectURI: "https://evil.example" };
    assert.deepEqual(verifyOIDCState(JSON.stringify(tampered), b64(issued)), issued);
  });

  it("rejects a mismatched, missing, or empty state value", () => {
    assert.equal(verifyOIDCState(JSON.stringify({ state: "zzz" }), b64(issued)), null);
    // Both lacking `state` used to pass because undefined === undefined.
    assert.equal(verifyOIDCState(JSON.stringify({ orgID: "x" }), b64({ orgID: "x" })), null);
    assert.equal(verifyOIDCState(JSON.stringify({ state: "" }), b64({ state: "" })), null);
  });

  it("rejects absent or malformed inputs", () => {
    assert.equal(verifyOIDCState(undefined, b64(issued)), null);
    assert.equal(verifyOIDCState(JSON.stringify(issued), undefined), null);
    assert.equal(verifyOIDCState("not json", b64(issued)), null);
    assert.equal(verifyOIDCState(JSON.stringify(issued), "%%%"), null);
  });
});

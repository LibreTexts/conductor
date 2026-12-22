import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { signOIDCState, verifyOIDCState } from "./oidcState.js";

const secret = new TextEncoder().encode("test-secret");
const issued = { state: "a1b2c3", orgID: "libretexts", redirectURI: "/home" };
const query = JSON.stringify({ state: issued.state, redirectURI: issued.redirectURI });

describe("verifyOIDCState", () => {
  it("returns the signed cookie's state when the random value matches", async () => {
    const cookie = await signOIDCState(issued, secret);
    assert.deepEqual(await verifyOIDCState(query, cookie, secret), issued);
  });

  it("trusts the cookie, not the query, for orgID and redirectURI", async () => {
    const cookie = await signOIDCState(issued, secret);
    const tampered = JSON.stringify({ ...issued, orgID: "other", redirectURI: "https://evil.example" });
    assert.deepEqual(await verifyOIDCState(tampered, cookie, secret), issued);
  });

  it("rejects a forged or unsigned cookie", async () => {
    const forged = await signOIDCState({ ...issued, orgID: "other" }, new TextEncoder().encode("wrong"));
    assert.equal(await verifyOIDCState(query, forged, secret), null);
    const legacy = Buffer.from(JSON.stringify(issued)).toString("base64");
    assert.equal(await verifyOIDCState(query, legacy, secret), null);
  });

  it("rejects a token signed for another audience", async () => {
    const session = await new SignJWT({ ...issued })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("commons.libretexts.org")
      .sign(secret);
    assert.equal(await verifyOIDCState(query, session, secret), null);
  });

  it("rejects a mismatched, missing, or empty state value", async () => {
    const cookie = await signOIDCState(issued, secret);
    assert.equal(await verifyOIDCState(JSON.stringify({ state: "zzz" }), cookie, secret), null);
    const empty = await signOIDCState({ state: "" }, secret);
    assert.equal(await verifyOIDCState(JSON.stringify({ state: "" }), empty, secret), null);
  });

  it("rejects non-string orgID or redirectURI", async () => {
    for (const bad of [{ ...issued, orgID: {} }, { ...issued, redirectURI: {} }]) {
      const cookie = await signOIDCState(bad as never, secret);
      assert.equal(await verifyOIDCState(query, cookie, secret), null);
    }
  });

  it("rejects absent or malformed inputs", async () => {
    const cookie = await signOIDCState(issued, secret);
    assert.equal(await verifyOIDCState(undefined, cookie, secret), null);
    assert.equal(await verifyOIDCState(query, undefined, secret), null);
    assert.equal(await verifyOIDCState("not json", cookie, secret), null);
    assert.equal(await verifyOIDCState(query, "%%%", secret), null);
  });
});

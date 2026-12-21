import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.ORG_ID = "campus";
const { default: authAPI } = await import("./auth.js");
const { checkHasRole, checkHasRoleMiddleware } = authAPI;

const campusAdmin = { roles: [{ org: "campus", role: "campusadmin" }] };
const superAdmin = { roles: [{ org: "libretexts", role: "superadmin" }] };

describe("checkHasRole", () => {
  it("does not let a campus admin satisfy LibreTexts staff roles", () => {
    assert.equal(checkHasRole(campusAdmin, "libretexts", "superadmin", true), false);
    assert.equal(checkHasRole(campusAdmin, "libretexts", ["superadmin", "support"], true), false);
  });

  it("allows a campus admin in their own org", () => {
    assert.equal(checkHasRole(campusAdmin, "campus", "campusadmin", true), true);
  });

  it("denies a campus admin in another org", () => {
    assert.equal(checkHasRole(campusAdmin, "otherorg", "campusadmin", true), false);
  });

  it("keeps the superadmin override unless explicit", () => {
    assert.equal(checkHasRole(superAdmin, "campus", "campusadmin", true), true);
    assert.equal(checkHasRole(superAdmin, "libretexts", "developer", true, true), false);
  });
});

describe("checkHasRoleMiddleware", () => {
  const run = (user: object) => {
    let nextCalled = false;
    let status: number | undefined;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      send() {
        return this;
      },
    };
    checkHasRoleMiddleware("libretexts", "superadmin")(
      { user } as any,
      res as any,
      () => {
        nextCalled = true;
      }
    );
    return { nextCalled, status };
  };

  it("calls next for a superadmin", () => {
    assert.deepEqual(run(superAdmin), { nextCalled: true, status: undefined });
  });

  it("returns 401 for a campus admin", () => {
    assert.deepEqual(run(campusAdmin), { nextCalled: false, status: 401 });
  });
});

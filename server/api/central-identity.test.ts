import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, it, type TestContext } from "node:test";
import express from "express";
import conductorErrors from "../conductor-errors.js";

// The API router initializes these clients on import. No live services are used.
process.env.ORG_ID = "campus";
process.env.LOG_LEVEL = "silent";
process.env.OPENAI_API_KEY = "test";
process.env.STRIPE_SECRET_KEY = "test";
process.env.CENTRAL_IDENTITY_URL = "https://identity.invalid";
process.env.CENTRAL_IDENTITY_USER = "test";
process.env.CENTRAL_IDENTITY_KEY = "test";

const { default: router } = await import("../api.js");
const { default: User } = await import("../models/user.js");
const { default: CentralIdentityService } = await import("./services/central-identity-service.js");
const { checkUserApplicationAccessInternalBulk } = await import("./central-identity.js");
const app = express().use(router);

const caller = "11111111-1111-4111-8111-111111111111";
const target = { uuid: "22222222-2222-4222-8222-222222222222", centralID: "central-target" };
const member = { org: "libretexts", role: "member" };
const superadmin = { org: "libretexts", role: "superadmin" };
const nonSuperadmins = [member, { org: "campus", role: "campusadmin" }];
const denied = { status: 401, body: { err: true, errMsg: conductorErrors.err8 } };
const single = `/${target.uuid}/applications/1`;
const bulk = "/applications/1";

// Dispatch through the real router with a preloaded session and no listening socket.
async function request(role: typeof member | null, path: string, ids?: string[]) {
  const req = Object.assign(new IncomingMessage(new Socket()), {
    method: ids ? "POST" : "GET",
    url: `/central-identity/users${path}`,
    cookies: {},
    user: role && { decoded: { uuid: caller }, roles: [role] },
    body: ids && { ids },
  });
  try {
    return await new Promise<{ status: number; body: unknown }>((resolve) => {
      const res = Object.assign(new ServerResponse(req), {
        send(body: unknown) {
          resolve({ status: res.statusCode, body });
        },
      });
      app(req, res);
    });
  } finally {
    req.socket.destroy();
  }
}

function mockLookups(t: TestContext) {
  const findOne = t.mock.method(User, "findOne", async () => target);
  const find = t.mock.method(User, "find", async () => [target, { uuid: caller }]);
  const applications = t.mock.method(CentralIdentityService.prototype, "getUserApplications",
    async () => ({ data: { data: { applications: [{ id: 1 }] } } }));
  return () => {
    assert.equal(findOne.mock.callCount(), 0);
    assert.equal(find.mock.callCount(), 0);
    assert.equal(applications.mock.callCount(), 0);
  };
}

describe("Central Identity application access", () => {
  it("requires authentication for both checks", async (t) => {
    const assertNoLookups = mockLookups(t);
    assert.equal((await request(null, single)).status, 401);
    assert.equal((await request(null, bulk, [target.uuid])).status, 401);
    assertNoLookups();
  });

  it("denies single-user checks even for the caller's own account", async (t) => {
    const assertNoLookups = mockLookups(t);
    for (const role of nonSuperadmins) {
      assert.deepEqual(await request(role, single), denied);
      assert.deepEqual(await request(role, `/${caller}/applications/1`), denied);
      assert.deepEqual(await request(role, "/invalid/applications/1"), denied);
    }
    assertNoLookups();
  });

  it("denies bulk checks including mixed IDs before validation or target lookups", async (t) => {
    const assertNoLookups = mockLookups(t);
    for (const role of nonSuperadmins) {
      assert.deepEqual(await request(role, bulk, [target.uuid]), denied);
      assert.deepEqual(await request(role, bulk, [caller, target.uuid]), denied);
      assert.deepEqual(await request(role, bulk, ["invalid"]), denied);
    }
    assertNoLookups();
  });

  it("keeps member denials consistent across application lists, licenses and notes", async (t) => {
    const assertNoLookups = mockLookups(t);
    t.mock.method(CentralIdentityService.prototype, "getUserAppLicenses", async () => null);
    t.mock.method(CentralIdentityService.prototype, "getUserNotes", async () => null);
    for (const resource of ["applications", "app-licenses", "notes"]) {
      assert.deepEqual(await request(member, `/${target.uuid}/${resource}`), denied);
    }
    assertNoLookups();
  });

  it("still validates superadmin requests before looking up targets", async (t) => {
    const assertNoLookups = mockLookups(t);
    assert.equal((await request(superadmin, "/invalid/applications/1")).status, 400);
    assert.equal((await request(superadmin, bulk, ["invalid"])).status, 400);
    assertNoLookups();
  });

  it("returns only the requested access results to a LibreTexts superadmin", async (t) => {
    mockLookups(t);
    assert.deepEqual(await request(superadmin, single), {
      status: 200,
      body: { err: false, hasAccess: true },
    });
    assert.deepEqual(await request(superadmin, bulk, [target.uuid, caller]), {
      status: 200,
      body: {
        err: false,
        accessResults: [{ id: target.uuid, hasAccess: true }, { id: caller, hasAccess: false }],
      },
    });
  });

  it("preserves central IDs for internal library checks", async (t) => {
    mockLookups(t);
    assert.deepEqual(await checkUserApplicationAccessInternalBulk([target], 1), [
      { id: target.uuid, centralID: target.centralID, hasAccess: true },
    ]);
  });
});

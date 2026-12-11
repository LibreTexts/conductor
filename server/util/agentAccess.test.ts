import { afterEach, beforeEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import User from "../models/user.js";
import Usage from "../models/agentusageevent.js";
import auth from "../api/auth.js";
import { requireBennyAccess, updateBennyAccess, accessInput } from "../api/agent-access.js";

const userId = "1bb3d4dc-f993-4ddf-b46a-77aa178ee020";
const req = () => ({ user: { decoded: { uuid: userId } } }) as any;
function response() {
  return { statusCode: 200, body: null as any, status(code: number) { this.statusCode = code; return this; }, send(body: any) { this.body = body; return this; } };
}
beforeEach(() => { mock.method(Usage, "aggregate", async () => []); });
afterEach(() => mock.restoreAll());

it("blocks an existing signed-in user's next request immediately and allows restoration", async () => {
  let suspended = true, calls = 0;
  mock.method(User, "findOne", () => ({ lean: async () => ({ bennyAccess: { suspended } }) }) as any);
  const res = response();
  await requireBennyAccess(req(), res as any, () => { calls++; });
  assert.equal(res.statusCode, 403); assert.equal(res.body.code, "BENNY_ACCESS_SUSPENDED"); assert.equal(calls, 0);
  suspended = false;
  await requireBennyAccess(req(), response() as any, () => { calls++; });
  assert.equal(calls, 1);
});

it("fails closed for missing identity, missing account, and database failure", async () => {
  let calls = 0;
  const lookup = mock.method(User, "findOne", () => ({ lean: async () => null }) as any);
  const anonymous = response();
  await requireBennyAccess({} as any, anonymous as any, () => { calls++; });
  assert.equal(anonymous.statusCode, 401); assert.equal(lookup.mock.callCount(), 0);
  const missing = response();
  await requireBennyAccess(req(), missing as any, () => { calls++; });
  assert.equal(missing.statusCode, 403);
  lookup.mock.mockImplementation(() => { throw new Error("offline"); });
  const offline = response();
  await requireBennyAccess(req(), offline as any, () => { calls++; });
  assert.equal(offline.statusCode, 503); assert.equal(calls, 0);
});

it("records who changed access, when, and why without modifying Conductor roles", async () => {
  let mutation: any;
  mock.method(User, "findOneAndUpdate", (_filter: any, update: any) => {
    mutation = update; return { lean: async () => ({ uuid: userId, bennyAccess: update.$set.bennyAccess }) } as any;
  });
  const input = accessInput.parse({ params: { userId }, body: { suspended: true, reason: "  Excessive requests  " } });
  const res = response();
  await updateBennyAccess({ ...req(), ...input }, res as any);
  assert.deepEqual(Object.keys(mutation.$set), ["bennyAccess"]);
  assert.equal(res.body.access.updatedBy, userId);
  assert.equal(res.body.access.reason, "Excessive requests");
  assert.ok(res.body.access.updatedAt instanceof Date);
  assert.equal(accessInput.safeParse({ params: { userId }, body: { suspended: "false" } }).success, false);
});

it("explicit superadmin authorization rejects instructors and campus admins", () => {
  const guard = auth.checkHasRoleMiddleware("libretexts", "superadmin", true);
  for (const role of ["instructor", "campusadmin", "superadmin"]) {
    let allowed = false;
    guard({ user: { roles: [{ org: "libretexts", role }] } } as any, response() as any, () => { allowed = true; });
    assert.equal(allowed, role === "superadmin");
  }
});

it("all paid Benny routes guard access before their handler or upload", () => {
  const source = readFileSync(new URL("../api.js", import.meta.url), "utf8");
  for (const path of ["create-session", "query-langgraph", "transcribe", "speak", "approval/:approvalId", "capabilities", "attachments/:actionId"]) {
    const route = source.slice(source.indexOf(`"/agent/${path}"`)).split(");")[0];
    assert.match(route, /requireBennyAccess,/);
    if (path === "attachments/:actionId") assert.ok(route.indexOf("requireBennyAccess") < route.indexOf("resolveAttachmentTransport"));
    if (path === "transcribe") assert.ok(route.indexOf("requireBennyAccess") < route.indexOf("agentAudioUploadHandler"));
  }
  const accessRoute = source.slice(source.indexOf('"/agent/users/:userId/access"')).split(");")[0];
  assert.match(accessRoute, /checkHasRoleMiddleware\("libretexts", "superadmin", true\)/);
});

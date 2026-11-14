import { it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { body, param, validationResult } from "express-validator";
import { captureLegacyValidatorSource } from "../mcp/endpoint-metadata.js";
import { publicEndpoint, registerApiRouter } from "../mcp/endpoint-inventory.js";
import { validateGeneratedInput, type GeneratedInput } from "../mcp/generated-contract.js";
import { materializeTool, validateDraft } from "../mcp/registry-definition.js";
import { parseHttpToolInput } from "../mcp/http-input.js";

const schema = { type: "object", additionalProperties: false, required: ["threadID", "message"], properties: {
  threadID: { type: "string", minLength: 14, maxLength: 14 }, message: { type: "string", minLength: 1, maxLength: 2000 },
  notify: { type: "string" }, limit: { type: "integer", minimum: 1 },
} };
const contract: GeneratedInput = { schemaJson: JSON.stringify(schema), bindings: [
  { name: "threadID", in: "params" }, { name: "message", in: "body" }, { name: "notify", in: "body" }, { name: "limit", in: "query" },
], limitations: ["The custom notify rule is enforced by the backend."] };
function legacyApi() {
  return { validate(_selection: string) { return [param("threadID").isLength({ min: 14, max: 14 }), body("message").isString(), body("notify").optional().custom(value => value === "none")]; } };
}
function setup(route = "/thread/:threadID/messages") {
  const api = legacyApi(); captureLegacyValidatorSource(api);
  const router = express.Router();
  router.post(route, api.validate("createMessage"), function createMessage(_req: any, _res: any) { throw new Error("Must not execute during discovery"); });
  return registerApiRouter(router)[0];
}
const draftFor = (id: string) => ({ endpointId: id, name: "projects_create_message", serverName: "Projects MCP", serverDescription: "Manage project discussions.", description: "Create a message in a project discussion. Notification rules are validated by the backend.", generatedInput: contract });

it("captures legacy source without replacing its validators, and exposes evidence only on inspection", () => {
  const api = legacyApi(); const before = api.validate("createMessage");
  captureLegacyValidatorSource(api); captureLegacyValidatorSource(api);
  const after = api.validate("createMessage");
  assert.equal(after.length, before.length);
  const entry = setup();
  assert.equal(entry.schemaFallbackEligible, true);
  assert.match(entry.validatorEvidence![0].source, /notify/);
  assert.deepEqual(entry.validatorEvidence![0].selection, ["createMessage"]);
  assert.equal("validatorEvidence" in publicEndpoint(entry), false);
  assert.ok(publicEndpoint(entry, true).validatorEvidence?.length);
});

it("materializes an approved generated contract and maps exact inputs into URL, query and body", async () => {
  const entry = setup();
  assert.throws(() => validateDraft({ ...draftFor(entry.id), generatedInput: undefined }), /Draft a generatedInput/);
  const tool = materializeTool(draftFor(entry.id));
  assert.deepEqual(tool.input_schema, schema);
  const request = await parseHttpToolInput(tool, { threadID: "abcdefghijklmn", message: "Hello", notify: "none", limit: 3 });
  assert.deepEqual(request, { params: { threadID: "abcdefghijklmn" }, query: { limit: 3 }, body: { message: "Hello", notify: "none" } });
  for (const input of [{ message: "Missing target" }, { threadID: "abcdefghijklmn", message: 9 }, { threadID: "abcdefghijklmn", message: "Hello", admin: true }]) {
    await assert.rejects(parseHttpToolInput(tool, input), /Invalid tool inputs/);
  }
  // A structural schema cannot replace custom rules. The unchanged middleware
  // must still reject data which passes that schema.
  const invalid = await parseHttpToolInput(tool, { threadID: "abcdefghijklmn", message: "Hello", notify: "invalid" });
  const req = { ...invalid, headers: {}, cookies: {} };
  await Promise.all(legacyApi().validate("createMessage").map(chain => chain.run(req)));
  assert.equal(validationResult(req).isEmpty(), false);
});

it("rejects incomplete mappings, missing path fields, remote references and unsafe schemas", () => {
  const route = "/thread/:threadID/messages";
  assert.throws(() => validateGeneratedInput({ ...contract, bindings: contract.bindings.slice(1) }, route), /binding/);
  assert.throws(() => validateGeneratedInput({ ...contract, bindings: contract.bindings.map(b => ({ ...b, in: "body" })) }, route), /URL parameter/);
  for (const addition of [{ $ref: "https://example.com/schema" }, { additionalProperties: true }, { pattern: "(a+)+$" }]) {
    assert.throws(() => validateGeneratedInput({ ...contract, schemaJson: JSON.stringify({ ...schema, ...addition }) }, route));
  }
  assert.throws(() => validateGeneratedInput({ ...contract, schemaJson: '{"type":"object","properties":{"__proto__":{"type":"string"}},"required":[],"additionalProperties":false}' }));
});

it("does not allow generated schemas to bypass blocked routes or special transports", () => {
  for (const route of ["/agent/admin/chat", "/auth/login"]) {
    const entry = setup(route);
    assert.equal(entry.schemaFallbackEligible, false);
    assert.throws(() => validateDraft(draftFor(entry.id)), /cannot be exposed/);
  }
  const api = legacyApi(); captureLegacyValidatorSource(api);
  const router = express.Router();
  router.post("/files", api.validate("upload"), function uploadFile() {});
  const entry = registerApiRouter(router)[0];
  assert.equal(entry.schemaFallbackEligible, false);
  assert.throws(() => validateDraft(draftFor(entry.id)), /special transport/);
});

it("invalidates approvals when the legacy validator source changes", () => {
  const first = setup();
  const api = { validate(_selection: string) { return [body("message").isLength({ min: 20 })]; } };
  captureLegacyValidatorSource(api);
  const router = express.Router();
  router.post(first.route, api.validate("createMessage"), function createMessage(_req: any, _res: any) { throw new Error("Must not execute during discovery"); });
  const second = registerApiRouter(router)[0];
  assert.equal(first.id, second.id);
  assert.notEqual(first.fingerprint, second.fingerprint);
});

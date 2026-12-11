import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { z } from "zod";
import { withEndpointValidator } from "../mcp/endpoint-metadata.js";
import { endpointId, findEndpoint, registerApiRouter } from "../mcp/endpoint-inventory.js";
import { materializeTool, validateDraft } from "../mcp/registry-definition.js";
import { parseHttpToolInput } from "../mcp/http-input.js";
import { createBookSchema } from "../api/validators/book.js";

function middleware(schema: z.ZodTypeAny) { return withEndpointValidator((_req: any, _res: any, next: any) => next(), { zodSchema: schema }); }
function createBook(_req: any, _res: any) { throw new Error("Discovery must not execute handlers"); }
const draft = (id: string) => ({ endpointId: id, name: "books_create_book", serverName: "Books MCP", serverDescription: "Manage LibreTexts books.", description: "Create a new book and associate it with the specified project." });

describe("runtime endpoint discovery and registration contracts", () => {
  it("discovers a non-MCP route and reuses its actual Zod validator", async () => {
    const router = express.Router();
    router.route("/commons/book").post(middleware(createBookSchema), createBook);
    registerApiRouter(router);
    const entry = findEndpoint(endpointId("POST", "/commons/book"))!;
    assert.equal(entry.status, "supported");
    assert.equal(entry.zodSchema, createBookSchema);
    assert.deepEqual(Object.keys(entry.input_schema!.properties).sort(), ["library", "projectID", "title"]);
    const tool = materializeTool(draft(entry.id));
    assert.equal(tool.route, "/commons/book");
    assert.deepEqual(await parseHttpToolInput(tool, { library: "chem", projectID: "abcdefghij", title: "Biology" }), {
      params: {}, query: {}, body: { library: "chem", projectID: "abcdefghij", title: "Biology" },
    });
    await assert.rejects(parseHttpToolInput(tool, { title: "Missing required inputs" }));
  });
  it("rejects invented routes, schemas, arbitrary transports and endpoint IDs in drafts", () => {
    const id = endpointId("POST", "/commons/book");
    assert.throws(() => validateDraft({ ...draft(id), route: "https://attacker.invalid" }));
    assert.throws(() => validateDraft({ ...draft(id), input_schema: {} }));
    assert.throws(() => validateDraft(draft(endpointId("POST", "/does-not-exist"))));
  });
  it("keeps legacy and multipart endpoints searchable but blocks registration", () => {
    const router = express.Router();
    router.post("/legacy", (_req, _res) => {});
    router.post("/upload", middleware(createBookSchema), function uploadBook(_req, _res) {});
    const entries = registerApiRouter(router);
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      assert.equal(entry.status, "unsupported");
      assert.throws(() => validateDraft(draft(entry.id)));
    }
  });
  it("rejects ambiguous flattened locations and unrepresentable schema types", () => {
    const router = express.Router();
    router.post("/ambiguous/:id", middleware(z.object({ params: z.object({ id: z.string() }), body: z.object({ id: z.number() }) })), createBook);
    router.post("/date", middleware(z.object({ body: z.object({ date: z.date() }) })), createBook);
    assert.ok(registerApiRouter(router).every(e => e.status === "unsupported"));
  });
  it("does not expose agent administration routes as instructor tools", () => {
    const router = express.Router();
    router.post("/agent/admin/chat", middleware(createBookSchema), createBook);
    assert.equal(registerApiRouter(router)[0].status, "unsupported");
  });
  it("fingerprints validator and handler changes for approval invalidation", () => {
    const first = express.Router();
    first.post("/book", middleware(createBookSchema), createBook);
    const a = registerApiRouter(first)[0];
    const second = express.Router();
    second.post("/book", middleware(z.object({ body: z.object({ changed: z.string() }) })), createBook);
    const b = registerApiRouter(second)[0];
    assert.equal(a.id, b.id);
    assert.notEqual(a.fingerprint, b.fingerprint);
  });
  it("also discovers existing Express declarative schemas without inventing fields", () => {
    const router = express.Router();
    router.patch("/text", withEndpointValidator((_req: any, _res: any, next: any) => next(), { expressSchema: {
      title: { in: "body", exists: true, isString: true },
    } }), createBook);
    const entry = registerApiRouter(router)[0];
    assert.equal(entry.status, "supported");
    assert.deepEqual(entry.input_schema?.properties, { title: { type: "string" } });
  });
});

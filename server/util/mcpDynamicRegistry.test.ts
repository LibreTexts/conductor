import { afterEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { z } from "zod";
import axios from "axios";
import { registerApiRouter, endpointId, findEndpoint } from "../mcp/endpoint-inventory.js";
import { withEndpointValidator, captureLegacyValidatorSource } from "../mcp/endpoint-metadata.js";
import { createBookSchema } from "../api/validators/book.js";
import { issueExecutionPermit } from "../util/agentReview.js";

process.env.OPENAI_API_KEY ||= "test-only-not-a-real-key";
const { McpNetworkManager } = await import("../mcp/index.js");
const { default: registrations } = await import("../models/mcptoolregistration.js");
const { qdrantService } = await import("../api/services/qdrant.js");
afterEach(() => mock.restoreAll());

for (const mode of ["native", "generated"] as const) it(`persists, reloads, discovers and executes an approved dynamic tool using a ${mode} contract`, async () => {
  const points = new Map<string, any>();
  const records: any[] = [];
  const client = {
    getCollections: async () => ({ collections: [{ name: "mcp_tools" }] }),
    scroll: async () => ({ points: [...points.values()], next_page_offset: null }),
    upsert: async (_collection: string, data: any) => { for (const point of data.points) points.set(point.id, point); },
    retrieve: async (_collection: string, request: any) => request.ids.map((id: string) => points.get(id)).filter(Boolean),
    search: async () => [...points.values()].filter(p => p.payload.name === "books_create_book_test").map(p => ({ ...p, score: 1 })),
    setPayload: async (_collection: string, request: any) => { for (const id of request.points) Object.assign(points.get(id).payload, request.payload); },
  };
  mock.method(registrations, "find", (filter: any) => ({ lean: async () => records.filter(r => r.indexed === filter.indexed) } as any));
  mock.method(registrations, "findOne", (filter: any) => ({ lean: async () => records.find(r => r.approvalId === filter.approvalId) } as any));
  mock.method(registrations, "create", async (record: any) => { const saved = { ...record, indexed: false }; records.push(saved); return saved; });
  mock.method(registrations, "updateOne", async (filter: any, update: any) => { Object.assign(records.find(r => r.approvalId === filter.approvalId), update.$set); return {} as any; });
  mock.method(qdrantService, "generateEmbeddings", async () => [1, ...Array(1535).fill(0)]);
  const router = express.Router();
  const legacy = { validate() { return [(_req: any, _res: any, next: any) => next()]; } };
  captureLegacyValidatorSource(legacy);
  router.post("/commons/book", mode === "native" ? withEndpointValidator((_req: any, _res: any, next: any) => next(), { zodSchema: createBookSchema }) : legacy.validate(), function createBook() {});
  registerApiRouter(router);
  const endpoint = findEndpoint(endpointId("POST", "/commons/book"))!;
  const draft = { endpointId: endpoint.id, name: "books_create_book_test", serverName: "Authoring MCP", serverDescription: "Tools for creating and managing authored content.", description: "Create a new book and link it to the specified project. Writes to a LibreTexts library.",
    ...(mode === "generated" ? { generatedInput: {
      schemaJson: JSON.stringify({ type: "object", additionalProperties: false, required: ["library", "projectID", "title"], properties: { library: { type: "string" }, projectID: { type: "string" }, title: { type: "string" } } }),
      bindings: ["library", "projectID", "title"].map(name => ({ name, in: "body" })), limitations: [],
    } } : {}) };
  const first = new McpNetworkManager(client as any);
  await first.registerApprovedTool(draft, endpoint.fingerprint, "approval", "admin");
  const second = new McpNetworkManager(client as any);
  await second.ensureSynced();
  const network = await second.getNetworkState();
  assert.ok(network.servers.some(s => s.name === "Authoring MCP" && s.tools.some(t => t.name === draft.name)));
  const writePayload = client.setPayload;
  client.setPayload = async () => { throw new Error("Connection storage unavailable"); };
  await assert.rejects(second.setToolEnabled(draft.name, false), /storage unavailable/);
  await assert.rejects(second.setServerEnabled(draft.serverName, false), /storage unavailable/);
  const unchanged = (await second.getNetworkState()).servers.find(s => s.name === draft.serverName)!;
  assert.equal(unchanged.enabled, true);
  assert.equal(unchanged.tools.find(t => t.name === draft.name)!.enabled, true);
  client.setPayload = writePayload;
  const discovered = await second.suggestTools([{ intent: "create a book", tag: "book", server_names: [draft.serverName] }]);
  assert.equal(discovered.tool_recommendations[0].tools[0].tool_name, draft.name);
  const call = { tool_name: draft.name, server_name: draft.serverName, intent: "Create Biology", tool_params: { library: "chem", projectID: "abcdefghij", title: "Biology" } };
  const reviewed = await second.describeActions([call]);
  const request = mock.method(axios, "request", async (config: any) => {
    assert.equal(config.method, "POST"); assert.match(config.url, /\/api\/v1\/commons\/book$/);
    assert.deepEqual(config.data, call.tool_params); assert.equal(config.headers.Cookie, "test-cookie");
    return { data: { err: false } } as any;
  });
  await assert.rejects(second.invokeTools([call], "test-cookie"), /requires review/);
  await second.invokeTools([call], "test-cookie", issueExecutionPermit(reviewed));
  assert.equal(request.mock.callCount(), 1);
  await assert.rejects(second.registerApprovedTool(draft, "stale-fingerprint", "other", "admin"), /changed/);

  // Endpoint drift disables the persisted tool on a new server instance.
  const changed = express.Router();
  changed.post("/commons/book", withEndpointValidator((_req: any, _res: any, next: any) => next(), { zodSchema: z.object({ body: z.object({ newField: z.string() }) }) }), function createBook() {});
  registerApiRouter(changed);
  const third = new McpNetworkManager(client as any);
  await third.ensureSynced();
  await assert.rejects(third.describeActions([call]), /unavailable/);
  await assert.rejects(third.setToolEnabled(draft.name, true), mode === "native" ? /changed since registration/ : /Unknown tool/);
});

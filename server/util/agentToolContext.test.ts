import { it } from "node:test";
import assert from "node:assert/strict";
import { encode } from "gpt-tokenizer";
import { compactToolContent } from "./agentToolContext.js";

it("retains late errors, identity, and permission fields while shortening prose", () => {
  const original = { description: "Unrelated prose ".repeat(7000), projectID: "verified123", title: "a sample text NOW", success: false, error: "Permission denied", access: "private" };
  const result = compactToolContent(JSON.stringify(original));
  const parsed = JSON.parse(result);
  assert.equal(parsed.context_compacted, true);
  for (const key of ["projectID", "title", "success", "error", "access"] as const) assert.equal(parsed.data[key], original[key]);
  assert.ok(encode(result).length <= 1800);
  assert.equal(original.description, "Unrelated prose ".repeat(7000));
});
it("keeps a requested record at the end of a list and declares omissions", () => {
  const records = Array.from({ length: 80 }, (_, i) => ({ projectID: `project-${i}`, title: `Book ${i}`, description: "Detailed text ".repeat(80) }));
  const result = JSON.parse(compactToolContent(JSON.stringify({ records, total: 80 }), 1800, "Use project-79"));
  assert.equal(result.data.records[0].projectID, "project-79");
  assert.equal(result.data.total, 80);
  assert.ok(result.omitted_parts > 0);
  assert.match(result.notice, /unknown, not absent/);
});
it("retains each batch outcome and does not change pending into success", () => {
  const source = { tool_results: [
    { tool_name: "rename", is_error: false, http_status: 200, query_response: JSON.stringify({ id: "abc", title: "New", description: "large ".repeat(5000) }) },
    { tool_name: "post", is_error: true, http_status: 403, query_response: JSON.stringify({ error: "Denied", success: false }) },
    { tool_name: "export", is_error: false, http_status: 202, query_response: "Queued, not complete" },
  ] };
  const result = JSON.parse(compactToolContent(JSON.stringify(source))).data.tool_results;
  assert.equal(result.length, 3);
  assert.equal(result[1].is_error, true);
  assert.equal(JSON.parse(result[1].query_response).success, false);
  assert.equal(result[2].http_status, 202);
  assert.equal(JSON.parse(result[0].query_response).id, "abc");
});
it("never offers an incomplete contract as a valid schema", () => {
  const schema = { type: "object", properties: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`requiredField${i}`, { type: "string" }])), required: ["requiredField499"] };
  const result = JSON.parse(compactToolContent(JSON.stringify({ input_schema: schema }), 320));
  assert.equal(result.result_unavailable, true);
  assert.equal(result.input_schema, undefined);
  assert.match(result.notice, /one tool schema/);
});
it("preserves small results and bounds non-JSON text with explicit omissions", () => {
  assert.equal(compactToolContent('{"success":false}'), '{"success":false}');
  const result = compactToolContent("Long text ".repeat(6000) + "FINAL ERROR: denied", 320);
  assert.ok(encode(result).length <= 320);
  assert.match(result, /FINAL ERROR: denied/);
  assert.match(result, /omitted/);
});

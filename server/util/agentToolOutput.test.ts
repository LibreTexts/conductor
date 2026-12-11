import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatToolOutput, formatToolTracePreview, TOOL_RESULT_MAX_CHARS, TRACE_PREVIEW_MAX_CHARS } from "./agentToolOutput.js";

describe("MCP output formatting and limits", () => {
  it("indents complete nested JSON without changing its values", () => {
    const value = { tools: [{ input_schema: { type: "object", required: [], properties: {} } }] };
    const preview = formatToolTracePreview(JSON.stringify(value));
    assert.deepEqual(JSON.parse(preview), value);
    assert.match(preview, /\n    \{\n      "input_schema"/);
  });
  it("formats before truncation and labels bounded previews", () => {
    const value = { tools: Array.from({ length: 200 }, (_, i) => ({ name: `tool_${i}`, description: "Details".repeat(30) })) };
    const result = formatToolOutput(value);
    const preview = formatToolTracePreview(result);
    assert.equal(result.length, TOOL_RESULT_MAX_CHARS);
    assert.equal(preview.length, TRACE_PREVIEW_MAX_CHARS);
    assert.match(result, /\[truncated:/);
    assert.match(preview, /\[truncated:/);
    assert.match(preview, /\n    \{\n      "name"/);
  });
  it("preserves plain text, escapes, and already-truncated indentation", () => {
    assert.equal(formatToolTracePreview("No matching tools found"), "No matching tools found");
    const partial = '{\n  "nested": {\n    "key": "partial';
    assert.equal(formatToolTracePreview(partial), partial);
    const original = { text: 'comma, "quotes", brackets [{ and newlines\n' };
    assert.deepEqual(JSON.parse(formatToolOutput(original)), original);
  });
  it("does not truncate a response exactly at the cap", () => {
    const value = "x".repeat(TOOL_RESULT_MAX_CHARS);
    assert.equal(formatToolOutput(value), value);
  });
});

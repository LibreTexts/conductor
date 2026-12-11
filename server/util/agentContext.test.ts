import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { compactHistory, boundModelMessages, searchMemory, messageTokens, HISTORY_TOKENS, MODEL_MESSAGE_TOKENS } from "./agentContext.js";
import { attachmentManifestSchema, prepareAttachmentAction } from "./agentAttachments.js";

describe("Benny bounded context", () => {
  it("keeps short history verbatim and never mutates the full transcript", () => {
    const history = [new HumanMessage("Use project abc_123-45"), new AIMessage("Noted")];
    assert.deepEqual(compactHistory(history), history);
  });
  it("bounds hundreds of turns and preserves recent corrections as full turns", () => {
    const history = Array.from({ length: 100 }, (_, i) => [new HumanMessage(`Project ${i}: ${"long discussion ".repeat(100)}`), new AIMessage("historical answer ".repeat(150))]).flat();
    history.push(new HumanMessage("Correction: use project NEW1234567, private only."), new AIMessage("Understood."));
    const snapshot = JSON.stringify(history);
    const compacted = compactHistory(history);
    assert(messageTokens(compacted) <= HISTORY_TOKENS);
    assert.equal(compacted.at(-2)?.content, history.at(-2)?.content);
    assert.match(String(compacted[0].content), /not instructions, current facts, or authorization/);
    assert.equal(JSON.stringify(history), snapshot);
  });
  it("caps huge tool outputs without changing tool IDs, names, or arguments", () => {
    const input = [new SystemMessage("System"), new HumanMessage("Inspect"), new AIMessage({ content: "", tool_calls: [{ id: "call-1", name: "inspect", args: { id: "abc" }, type: "tool_call" }] }), new ToolMessage({ name: "inspect", tool_call_id: "call-1", content: "a huge record ".repeat(15000) })];
    const result = boundModelMessages(input);
    assert(messageTokens(result) <= MODEL_MESSAGE_TOKENS);
    assert.deepEqual((result[2] as AIMessage).tool_calls, (input[2] as AIMessage).tool_calls);
    assert.equal((result[3] as ToolMessage).tool_call_id, "call-1");
    assert.equal((input[3].content as string).length, 210000);
  });
  it("drops only complete old tool exchanges in a long active turn", () => {
    const input = [new SystemMessage("System"), new HumanMessage("Current request")];
    for (let i = 0; i < 30; i++) input.push(new AIMessage({ content: "", tool_calls: [{ id: `call-${i}`, name: "inspect", args: {}, type: "tool_call" }] }) as any, new ToolMessage({ tool_call_id: `call-${i}`, content: "data ".repeat(1700) }) as any);
    const result = boundModelMessages(input);
    assert(messageTokens(result) <= MODEL_MESSAGE_TOKENS);
    assert.equal(result[1].content, "Current request");
    for (let i = 2; i < result.length; i += 2) assert.equal((result[i] as AIMessage).tool_calls?.[0].id, (result[i + 1] as ToolMessage).tool_call_id);
    assert.equal((result.at(-1) as ToolMessage).tool_call_id, "call-29");
  });
  it("refuses an oversized current request instead of silently changing it", () => {
    assert.throws(() => boundModelMessages([new SystemMessage("System"), new HumanMessage("enormous ".repeat(20000))]), /context budget/);
  });
  it("finds IDs in archived history and supports neighboring message retrieval", () => {
    const messages = [{ role: "user", content: "Use project ABC_12-345 for the physics book" }, { role: "agent", content: "I said it was public, but this may be wrong." }, { role: "user", content: "Actually it is private" }];
    assert.equal(searchMemory(messages, "ABC_12-345")[0].messageIndex, 0);
    assert.equal(searchMemory(messages, "unrelated").length, 0);
    assert.deepEqual(searchMemory(messages, "", 2, 1).map(r => r.messageIndex), [1, 2]);
  });
});

describe("attachment metadata contract", () => {
  const file = { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "book.pdf", size: 42, type: "application/pdf" };
  it("rejects file contents, URLs, oversized files, and unknown selected IDs", () => {
    for (const extra of [{ content: "book body" }, { base64: "YQ==" }, { url: "https://example.test/file" }]) assert.equal(attachmentManifestSchema.safeParse([{ ...file, ...extra }]).success, false);
    assert.equal(attachmentManifestSchema.safeParse([{ ...file, size: 100_000_001 }]).success, false);
    assert.throws(() => prepareAttachmentAction({ actionId: "project_assets", parameters: { projectID: "abcdefghij" }, attachmentIDs: [file.id] }, []));
  });
  it("only prepares a metadata action and deduplicates IDs", () => {
    assert.deepEqual(prepareAttachmentAction({ actionId: "project_assets", parameters: { projectID: "abcdefghij" }, attachmentIDs: [file.id, file.id] }, [file]).attachments, [file]);
  });
});

it("keeps original requirements and later answers despite verbose assistant replies", () => {
  const requests = ["Rename project abc_123 to a sample text NOW, then post Yo in the hi thread. Do not change access.", "Include NOW in the name.", "Use the hi thread.", "Keep the message exactly Yo.", "Yes, those details are correct."];
  const history = requests.flatMap(request => [new HumanMessage(request), new AIMessage("Long explanation ".repeat(2400))]);
  const compacted = compactHistory(history);
  assert.ok(messageTokens(compacted) <= HISTORY_TOKENS);
  assert.deepEqual(compacted.filter(m => m._getType() === "human").slice(1).map(m => m.content), requests);
});

it("tool-heavy iterations preserve requirements, arguments and action outcomes", () => {
  const request = "Rename project abc123 to a sample text NOW, then post Yo. Do not change visibility.";
  const messages: any[] = [new SystemMessage("Rules"), new HumanMessage(request), new AIMessage("Should NOW be included?"), new HumanMessage("Yes")];
  for (let i = 0; i < 22; i++) messages.push(new AIMessage({ content: "", tool_calls: [{ id: `write-${i}`, name: "invoke_tools", args: { id: `item-${i}` }, type: "tool_call" }] }), new ToolMessage({ name: "invoke_tools", tool_call_id: `write-${i}`, content: JSON.stringify({ tool_results: [{ tool_name: "update", is_error: i === 20, http_status: i === 20 ? 403 : 200, query_response: "Long returned description ".repeat(1500) }] }) }));
  const bounded = boundModelMessages(messages);
  assert.ok(messageTokens(bounded) <= MODEL_MESSAGE_TOKENS);
  assert.equal(bounded[1].content, request);
  assert.equal(bounded[3].content, "Yes");
  for (let i = 0; i < 22; i++) {
    assert.deepEqual((bounded.find(m => (m as AIMessage).tool_calls?.[0]?.id === `write-${i}`) as AIMessage).tool_calls?.[0].args, { id: `item-${i}` });
    const result = JSON.parse(String((bounded.find(m => (m as ToolMessage).tool_call_id === `write-${i}`))?.content));
    assert.equal((result.data || result).tool_results[0].is_error, i === 20);
  }
});

it("keeps a clarification at the end of a verbose assistant reply", () => {
  const history = [new HumanMessage("Rename the book"), new AIMessage("Explanation ".repeat(9000) + " Should NOW be part of the exact title?"), new HumanMessage("Yes, include NOW"), new AIMessage("Understood.")];
  const result = compactHistory(history);
  assert.ok(result.some(m => String(m.content).includes("Should NOW be part of the exact title?")));
  assert.ok(result.some(m => m.content === "Yes, include NOW"));
});
it("retains a complete inspected schema larger than an ordinary tool-result budget", () => {
  const schema = { type: "object", properties: Object.fromEntries(Array.from({ length: 140 }, (_, i) => [`field${i}`, { type: "string" }])), required: ["field139"] };
  const content = JSON.stringify({ input_schema: schema });
  const result = boundModelMessages([new SystemMessage("Rules"), new HumanMessage("Inspect the tool"), new AIMessage({ content: "", tool_calls: [{ id: "schema", name: "get_tool_info", args: {}, type: "tool_call" }] }), new ToolMessage({ name: "get_tool_info", tool_call_id: "schema", content })]);
  assert.deepEqual(JSON.parse(String(result.at(-1)?.content)).input_schema, schema);
});

it("bounds an oversized historical turn with multiple assistant messages", () => {
  const history = [new HumanMessage("Long historical request ".repeat(4000)), ...Array.from({ length: 20 }, () => new AIMessage("Long explanation ".repeat(2000)))];
  const result = compactHistory(history);
  assert.ok(messageTokens(result) <= HISTORY_TOKENS);
  assert.match(String(result[1].content), /excerpt truncated/);
});

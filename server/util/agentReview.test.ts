import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionRequest, parseDecisionAnswers, evaluateDecisionAnswers, reviewToolActions, issueExecutionPermit, consumeExecutionPermit, actionFingerprint, type ReviewedAction } from "./agentReview.js";
import { expressSchemaToJson, parseExpressToolInput } from "../mcp/express-schema.js";
import { createProjectInput, updateProjectTextInput } from "../api/validators/project-writes.js";
import { defineMcpTool, toolInputSchema, computeContentHash } from "../mcp/types.js";
import { BOOTSTRAP_TOOLS } from "../mcp/bootstrap.js";
const PROJECTS_MCP_TOOLS = BOOTSTRAP_TOOLS.filter(tool => tool.server_name === "Projects MCP");
import { readFileSync } from "node:fs";
const action: ReviewedAction = { call: { tool_name: "example", server_name: "Projects MCP", intent: "Rename", tool_params: { title: "New" } }, definition: { name: "example", description: "Update title", method: "GET", route: "/example", input_schema: {} } };
const answer = (choice = "read_only", name = "action_0", confidence = 0.99) => ({ type: "choice", name, choice, confidence, probabilities: [{ value: choice, probability: 0.99 }] });
describe("Decisions policy and execution permits", () => {
  it("evaluates batches without inferring approval from HTTP verbs", () => {
    const readPost = { ...action, definition: { ...action.definition, method: "POST", description: "Search only; no changes" } };
    const body = buildDecisionRequest([action, readPost], { user_request: "Rename" });
    assert.equal(body.questions.length, 2);
    assert.equal(body.model, "gpt-6-luna");
    assert.match(JSON.stringify(body.input[0]), /A POST can search; a GET can mutate/);
    assert.equal(body.prompt_cache_options.mode, "explicit");
    assert.deepEqual(parseDecisionAnswers({ answers: [answer("requires_approval"), answer("read_only", "action_1")] }, 2), ["requires_approval", "read_only"]);
  });
  it("blocks incomplete, duplicate, malformed or uncertain answers", () => {
    assert.throws(() => parseDecisionAnswers({ answers: [] }, 1));
    assert.throws(() => parseDecisionAnswers({ answers: [answer(), answer()] }, 2));
    assert.throws(() => parseDecisionAnswers({ answers: [answer("yes")] }, 1));
    assert.deepEqual(parseDecisionAnswers({ answers: [answer("read_only", "action_0", 0.5)] }, 1), ["unclear"]);
  });
  it("requires a real single-use permit matching the exact parameters and definitions", () => {
    assert.throws(() => consumeExecutionPermit(undefined, [action]));
    assert.throws(() => consumeExecutionPermit({ approved: true }, [action]));
    const permit = issueExecutionPermit([action]);
    const changed = { ...action, call: { ...action.call, tool_params: { title: "Different" } } };
    assert.throws(() => consumeExecutionPermit(permit, [changed]));
    assert.throws(() => consumeExecutionPermit(permit, [{ ...action, definition: { ...action.definition, route: "/changed" } }]));
    consumeExecutionPermit(permit, [action]);
    assert.throws(() => consumeExecutionPermit(permit, [action]));
  });
  it("checks a whole batch before consuming any permission", () => {
    const permit = issueExecutionPermit([action]);
    assert.throws(() => consumeExecutionPermit(permit, [action, action]));
    consumeExecutionPermit(permit, [action]);
    assert.equal(actionFingerprint([action]), actionFingerprint([JSON.parse(JSON.stringify(action))]));
  });
});
describe("non-Zod API contracts", () => {
  it("shares real endpoint schemas with MCP", () => {
    const create = PROJECTS_MCP_TOOLS.find(t => t.name === "projects_create_project")!;
    const update = PROJECTS_MCP_TOOLS.find(t => t.name === "projects_update_project_text")!;
    assert.equal(create.expressSchema, createProjectInput);
    assert.equal(update.expressSchema, updateProjectTextInput);
    assert.deepEqual(create.input_schema.properties.visibility.enum, ["private", "public"]);
    const routes = readFileSync(new URL("../api.js", import.meta.url), "utf8");
    assert.match(routes, /validateCreateProject\(\)/);
    assert.match(routes, /validateUpdateProjectText\(\)/);
    assert.match(routes, /keepValidatedProjectText,\s*projectsAPI.updateProject/);
  });
  it("validates write bodies without turning them into query parameters", async () => {
    const parsed = await parseExpressToolInput(createProjectInput, { title: "Biology", visibility: "private" });
    assert.deepEqual(parsed, { params: {}, query: {}, body: { title: "Biology", visibility: "private" } });
    await assert.rejects(parseExpressToolInput(createProjectInput, { title: "Biology", visibility: "world" }));
    await assert.rejects(parseExpressToolInput(updateProjectTextInput, { projectID: "abcdefghij", visibility: "public" }));
    assert.deepEqual((await parseExpressToolInput(updateProjectTextInput, { projectID: "abcdefghij", notes: "" })).body, { projectID: "abcdefghij", notes: "" });
    await assert.rejects(parseExpressToolInput(updateProjectTextInput, { projectID: "short", title: "New" }));
  });
  it("fails explicitly on unsupported custom checks or conditional fields", () => {
    assert.throws(() => expressSchemaToJson({ value: { in: "body", custom: { options: () => true } } }));
    assert.throws(() => expressSchemaToJson({ value: { in: "body", optional: { options: { checkFalsy: true } } } }));
  });
  it("refreshes schema fingerprints when the endpoint definition changes", () => {
    const schema = { ...createProjectInput };
    const tool = defineMcpTool({ name: "create", server_name: "Projects MCP", description: "Create", execution_type: "http_api", method: "POST", route: "/project", expressSchema: schema });
    const hash = computeContentHash(tool);
    schema.title = { ...schema.title, isLength: { options: { min: 2 } } };
    assert.notEqual(computeContentHash(tool), hash);
    assert.equal(toolInputSchema(tool).properties.title.minLength, 2);
  });
});

describe("HTTP input locations", () => {
  it("normalizes Zod query defaults and preserves write bodies", async () => {
    const { z } = await import("zod");
    const { parseHttpToolInput } = await import("../mcp/http-input.js");
    const tool = defineMcpTool({ name: "write", server_name: "Projects MCP", description: "Write", execution_type: "http_api", method: "PATCH", route: "/project/:id", zodSchema: z.object({ params: z.object({ id: z.string() }), body: z.object({ title: z.string().min(1) }), query: z.object({ limit: z.number().default(5) }) }) });
    assert.deepEqual(await parseHttpToolInput(tool, { id: "abc", title: "New" }), { params: { id: "abc" }, query: { limit: 5 }, body: { title: "New" } });
    await assert.rejects(parseHttpToolInput(tool, { id: "abc", title: "" }));
  });
});


describe("separate effect classification and write alignment", () => {
  const result = (choice: string, name = "action_0", confidence = 0.99) => ({ answers: [answer(choice, name, confidence)], usage: { input_tokens: 25, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } });
  it("allows a preparatory read without passing dialogue or doing alignment", async () => {
    const requests: any[] = [];
    const read = { ...action, definition: { ...action.definition, description: "Read existing project details" } };
    const reviewed = await reviewToolActions([read], { user_request: "Rename this project", page_context: { pathname: "/projects/abcdefghij" }, conversation: [{ role: "tool", name: "get_tool_info", content: "very large schema" }] }, undefined,
      async body => { requests.push(body); return result("read_only"); });
    assert.deepEqual(reviewed.choices, ["read_only"]);
    assert.equal(requests.length, 1);
    assert.doesNotMatch(JSON.stringify(requests[0]), /Rename this project|very large schema|page_context/);
    assert.match(JSON.stringify(requests[0]), /preliminary lookup/);
  });
  it("sends page context and retrieved data only for write alignment", async () => {
    const requests: any[] = [];
    const reviewed = await reviewToolActions([action], {
      user_request: "Rename this project to New",
      page_context: { pathname: "/projects/abcdefghij", routeParams: { projectID: "abcdefghij" } },
      conversation: [
        { role: "tool", name: "get_tool_info", content: "schema chatter" },
        { role: "tool", name: "invoke_tools", content: "project details evidence" },
      ],
    }, undefined, async body => { requests.push(body); return result(requests.length === 1 ? "requires_approval" : "matches_request"); });
    assert.equal(requests.length, 2);
    assert.deepEqual(reviewed.choices, ["requires_approval"]);
    assert.match(JSON.stringify(requests[1]), /\/projects\/abcdefghij/);
    assert.match(JSON.stringify(requests[1]), /project details evidence/);
    assert.doesNotMatch(JSON.stringify(requests[1]), /schema chatter/);
    assert.equal(reviewed.usage.input_tokens, 50);
  });
  it("does not include read-only calls in the alignment request for a mixed batch", async () => {
    const read = { ...action, call: { ...action.call, tool_name: "read_details" } };
    const write = { ...action, call: { ...action.call, tool_name: "update_details" } };
    let count = 0;
    const reviewed = await reviewToolActions([read, write], { user_request: "Update this project" }, undefined, async body => {
      if (++count === 1) return { answers: [answer("read_only"), answer("requires_approval", "action_1")] };
      assert.equal(body.questions.length, 1);
      assert.doesNotMatch(JSON.stringify(body), /read_details/);
      return result("unrequested_changes");
    });
    assert.deepEqual(reviewed.choices, ["read_only", "unrequested_changes"]);
    assert.equal(reviewed.stage, "alignment");
  });
  it("records raw scores and distinguishes a model choice from a local cutoff", async () => {
    const traces: any[] = [];
    const reviewed = await reviewToolActions([action], { user_request: "Update" }, trace => traces.push(trace), async () => result("read_only", "action_0", 0.8));
    assert.deepEqual(reviewed.choices, ["unclear"]);
    assert.equal(traces[0].answers[0].choice, "read_only");
    assert.equal(traces[0].evaluations[0].reason, "below_confidence_threshold");
    assert.equal(traces[0].evaluations[0].effectiveChoice, "unclear");
    assert.equal(traces[0].request.questions[0].type, "choice");
    assert.equal(evaluateDecisionAnswers(result("unclear"), 1)[0].reason, "model_choice");
  });
  it("marks only the stable prefix for caching and keeps it identical when arguments change", () => {
    const first = buildDecisionRequest([action]);
    const second = buildDecisionRequest([{ ...action, call: { ...action.call, tool_params: { title: "Another title" } } }]);
    assert.deepEqual(first.input[0], second.input[0]);
    assert.deepEqual(first.input[1], second.input[1]);
    assert.notDeepEqual(first.input[2], second.input[2]);
    assert.doesNotMatch(JSON.stringify(first.input[0]), /Tool definitions:|input_schema/);
    assert.deepEqual((first.input[1].content[0] as any).data.tool_definitions["Projects MCP/example"], action.definition);
    assert.equal((first.input[1].content[1] as any).prompt_cache_breakpoint.mode, "explicit");
    assert.doesNotMatch(JSON.stringify(first.input[2]), /prompt_cache_breakpoint/);
    const changedDefinition = buildDecisionRequest([{ ...action, definition: { ...action.definition, description: "Changed behavior" } }]);
    assert.notDeepEqual(first.input[1], changedDefinition.input[1]);
  });
  it("keeps tool results structured without parsing user-authored JSON text", () => {
    const content = JSON.stringify({ tool_results: [{ query_response: JSON.stringify({ project: { title: "Old" } }) }, { query_response: "Truncated {" }] });
    const body = buildDecisionRequest([action], { user_request: "Rename", conversation: [
      { role: "human", content: '{"title":"literal text"}' },
      { role: "tool", name: "invoke_tools", content },
    ] }, "alignment");
    const messages = (body.input[2].content[0] as any).data.evidence.conversation;
    assert.equal(messages[0].content, '{"title":"literal text"}');
    assert.deepEqual(messages[1].content.tool_results[0].query_response, { project: { title: "Old" } });
    assert.equal(messages[1].content.tool_results[1].query_response, "Truncated {");
  });
  it("distinguishes ambiguous alignment from unknown effects and low-confidence mismatch", async () => {
    let count = 0;
    const unclear = await reviewToolActions([action], { user_request: "Update" }, undefined, async () => result(++count === 1 ? "requires_approval" : "unclear"));
    assert.equal(unclear.stage, "alignment");
    assert.deepEqual(unclear.choices, ["unclear"]);
    const effects = await reviewToolActions([action], { user_request: "Update" }, undefined, async () => result("unclear"));
    assert.equal(effects.stage, "effects");
    count = 0;
    const uncertainMismatch = await reviewToolActions([action], { user_request: "Update" }, undefined, async () => ++count === 1 ? result("requires_approval") : result("unrequested_changes", "action_0", 0.5));
    assert.deepEqual(uncertainMismatch.choices, ["unclear"]);
  });
  it("records the failed alignment request and never returns approval on an API error", async () => {
    const traces: any[] = [];
    let count = 0;
    await assert.rejects(reviewToolActions([action], { user_request: "Update" }, trace => traces.push(trace), async () => {
      if (++count === 1) return result("requires_approval");
      throw new Error("Decisions offline");
    }));
    assert.equal(traces.length, 2);
    assert.equal(traces[1].stage, "alignment");
    assert.ok(traces[1].error);
  });
  it("uses a less strict alignment threshold while keeping effects strict", async () => {
    let count = 0;
    const midConfidenceMatch = await reviewToolActions([action], { user_request: "Rename" }, undefined, async () => {
      if (++count === 1) return result("requires_approval");
      return {
        answers: [{ type: "choice", name: "action_0", choice: "matches_request", confidence: 0.67, probabilities: [{ value: "matches_request", probability: 0.78 }] }],
        usage: { input_tokens: 25, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
      };
    });
    assert.deepEqual(midConfidenceMatch.choices, ["requires_approval"]);
    assert.equal(midConfidenceMatch.stage, "alignment");
  });
});

// This reproduces the clarification loop: many lookups previously displaced
// the original multi-step request and the user's exact-name answer.
it("retains clarification dialogue separately from a tool-heavy turn", () => {
  const dialogue = [
    { role: "human", content: "Rename the same project to a sample text NOW, then post Yo in the hi thread." },
    { role: "ai", content: "Should the title include NOW?" },
    { role: "human", content: "a sample text NOW" },
    { role: "ai", content: "Post Yo afterward in hi?" },
    { role: "human", content: "sure pls do it" },
  ];
  const results = Array.from({ length: 20 }, (_, i) => ({ role: "tool", name: "invoke_tools", content: JSON.stringify({ tool_results: [{ query_response: JSON.stringify({ lookup: i, projectID: "verified-project" }) }] }) }));
  const body = buildDecisionRequest([action], { user_request: "sure pls do it", conversation: [...dialogue, ...results] }, "alignment");
  const evidence = (body.input[2].content[0] as any).data.evidence;
  assert.deepEqual(evidence.conversation.filter((m: any) => m.role !== "tool"), dialogue);
  assert.equal(evidence.conversation.filter((m: any) => m.role === "tool").length, 6);
  assert.equal(evidence.conversation.at(-1).content.tool_results[0].query_response.lookup, 19);
});

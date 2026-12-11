import { it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { ATTACHMENT_ACTIONS, listAttachmentActions, prepareAttachmentAction, resolveAttachmentAction } from "./agentAttachments.js";
import { resolveAttachmentTransport } from "../api/agent-attachments.js";
const file = { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "book.pdf", size: 100, type: "application/pdf" };
it("discovers schemas, rejects invented destinations and extra transport instructions", () => {
  assert.equal(listAttachmentActions()[0].parameters.type, "object");
  assert.throws(() => resolveAttachmentAction("https://example.com/upload", {}), /No connected/);
  assert.throws(() => resolveAttachmentAction("project_assets", { projectID: "abcdefghij", url: "https://example.com" }));
  assert.throws(() => prepareAttachmentAction({ actionId: "unknown", parameters: {}, attachmentIDs: [file.id] }, [file]), /No connected/);
});
it("a registered non-project action uses the same file reference and preparation contract", () => {
  // Test adapter only: this proves the shared contract without claiming this
  // destination has a production transport connected.
  ATTACHMENT_ACTIONS.push({ id: "test_submission", label: "Attach to submission", description: "Test adapter",
    parameters: z.object({ submissionID: z.string().regex(/^submission-\d+$/) }).strict(), fileField: "attachments",
    destination: p => ({ label: p.submissionID, href: `/submissions/${p.submissionID}` }) });
  try {
    const result = prepareAttachmentAction({ actionId: "test_submission", parameters: { submissionID: "submission-7" }, attachmentIDs: [file.id] }, [file]);
    assert.equal(result.fileField, "attachments");
    assert.equal(result.destination.href, "/submissions/submission-7");
    assert.deepEqual(result.attachments, [file]);
    assert.equal("projectID" in result.parameters, false);
  } finally { ATTACHMENT_ACTIONS.pop(); }
});
it("resolves validated destination params before receiving file bytes", () => {
  for (const [actionId, parameters, allowed] of [
    ["project_assets", '{"projectID":"abcdefghij"}', true],
    ["unknown", '{}', false],
    ["project_assets", '{"projectID":"abcdefghij","url":"https://example.com"}', false],
    ["project_assets", 'broken', false],
  ] as const) {
    const req: any = { params: { actionId }, query: { parameters } };
    let next = false; let status = 200;
    const res: any = { status(code: number) { status = code; return this; }, send() {} };
    resolveAttachmentTransport(req, res, () => { next = true; });
    assert.equal(next, allowed); assert.equal(status, allowed ? 200 : 400);
    if (allowed) assert.equal(req.params.projectID, "abcdefghij");
  }
});

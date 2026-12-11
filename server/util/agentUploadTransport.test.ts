import { it } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import FormData from "form-data";
import projectFiles from "../api/projectfiles.js";
import { requireAttachmentMultipart, requireAttachmentBeta } from "../api/agent-attachments.js";

async function parseFile(filename: string, contentType: string) {
  const form = new FormData(); form.append("files", Buffer.from("test bytes"), { filename, contentType });
  const req: any = Readable.from([form.getBuffer()]);
  Object.assign(req, { method: "POST", body: {}, headers: { ...form.getHeaders(), "content-length": String(form.getLengthSync()) } });
  return new Promise<{ status: number; body?: any; files?: any[] }>(resolve => {
    let status = 200;
    const res: any = { status(code: number) { status = code; return this; }, send(body: any) { resolve({ status, body }); } };
    projectFiles.fileUploadHandler(req, res, () => resolve({ status, files: req.files }));
  });
}
it("parses actual multipart file bytes without contacting storage", async () => {
  const result = await parseFile("screen.png", "image/png");
  assert.equal(result.status, 200);
  assert.equal(result.files?.[0].buffer.toString(), "test bytes");
});
it("names unsupported Python files and rejects before storage", async () => {
  const result = await parseFile("pipeline.py", "text/x-python");
  assert.equal(result.status, 400);
  assert.match(result.body.errMsg, /pipeline.py/);
  assert.match(result.body.errMsg, /No files in this request were uploaded/);
});
it("rejects JSON as the file transport instead of pretending it contains files", () => {
  let status = 200, called = false;
  requireAttachmentMultipart({ is: () => false } as any, { status(code: number) { status = code; return this; }, send() {} } as any, () => { called = true; });
  assert.equal(status, 415); assert.equal(called, false);
});

it("blocks upload execution by default and requires an explicit beta opt-in", () => {
  const original = process.env.BENNY_ATTACHMENTS_BETA;
  try {
    let status = 200, called = false, body: any;
    const res: any = { status(code: number) { status = code; return this; }, send(value: any) { body = value; } };
    delete process.env.BENNY_ATTACHMENTS_BETA;
    requireAttachmentBeta({} as any, res, () => { called = true; });
    assert.equal(status, 403); assert.equal(called, false); assert.equal(body.code, "BENNY_ATTACHMENTS_DISABLED");
    process.env.BENNY_ATTACHMENTS_BETA = "true";
    requireAttachmentBeta({} as any, res, () => { called = true; });
    assert.equal(called, true);
  } finally { if (original === undefined) delete process.env.BENNY_ATTACHMENTS_BETA; else process.env.BENNY_ATTACHMENTS_BETA = original; }
});

import { expect, it, vi } from "vitest";
import { readAgentStream } from "./agentStream";
function response(chunks: string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) { chunks.forEach(chunk => controller.enqueue(encoder.encode(chunk))); controller.close(); } }));
}
it("delivers live checklist updates across split chunks and returns the final snapshot", async () => {
  const onChecklist = vi.fn();
  const result = await readAgentStream(response(['data: {"type":"check', 'list","checklist":{"id":"p","items":[]}}\n\n', 'data: {"type":"done","err":false,"response":"Finished","checklist":{"id":"p"}}\n\n']), { onChecklist });
  expect(onChecklist).toHaveBeenCalledWith({ id: "p", items: [] });
  expect(result).toMatchObject({ response: "Finished", checklist: { id: "p" } });
});
it("does not silently accept stream errors or retry interrupted approvals", async () => {
  await expect(readAgentStream(response(['data: {"type":"error","errMsg":"Expired","code":"APPROVAL_EXPIRED"}\n\n']))).rejects.toMatchObject({ code: "APPROVAL_EXPIRED" });
  await expect(readAgentStream(response([]))).rejects.toThrow("not retried");
});

it("delivers approval invalidation even when the following stream fails", async () => {
  const onApprovalUpdate = vi.fn();
  await expect(readAgentStream(response([
    'data: {"type":"approval_update","approval":{"id":"old","status":"superseded"}}\n\n',
    'data: {"type":"error","errMsg":"Generation failed"}\n\n',
  ]), { onApprovalUpdate })).rejects.toThrow("Generation failed");
  expect(onApprovalUpdate).toHaveBeenCalledWith({ approval: { id: "old", status: "superseded" }, checklist: undefined });
});

it("streams approval progress while sending only the approval choice to the server", async () => {
  const { default: api } = await import("../api");
  const fetchMock = vi.fn().mockResolvedValue(response(['data: {"type":"checklist","checklist":{"id":"p","items":[]}}\n\n', 'data: {"type":"done","err":false,"response":"Done"}\n\n']));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const onChecklist = vi.fn();
    await api.resolveAgentApproval("approval-1", true, { onChecklist });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toContain("/agent/approval/approval-1?stream=true");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ approved: true });
    expect(onChecklist).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

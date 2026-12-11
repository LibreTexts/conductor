import type { AgentChecklist, AgentApprovalUpdate } from "../api";
export interface AgentStreamCallbacks {
  onStatus?: (status: string) => void;
  onStep?: (step: any) => void;
  onChecklist?: (checklist: AgentChecklist) => void;
  onApprovalUpdate?: (update: AgentApprovalUpdate) => void;
}
export async function readAgentStream<T>(response: Response, callbacks?: AgentStreamCallbacks): Promise<T> {
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    throw Object.assign(new Error(failure.errMsg || "Agent request failed."), { code: failure.code || "AGENT_QUERY_FAILED" });
  }
  if (!response.body) throw new Error("The agent connection was interrupted. Reload the conversation to check its status; the request was not retried.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", result: T | undefined;
  const consume = (block: string) => {
    const data = block.split("\n").filter(line => line.startsWith("data: ")).map(line => line.slice(6)).join("\n");
    if (!data) return;
    let event: any;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === "error") throw Object.assign(new Error(event.errMsg || "Agent stream failed"), { code: event.code || "AGENT_QUERY_FAILED" });
    if (event.type === "approval_update" && event.approval) callbacks?.onApprovalUpdate?.({ approval: event.approval, checklist: event.checklist });
    else if (event.type === "checklist" && event.checklist) callbacks?.onChecklist?.(event.checklist);
    else if (event.type === "status") callbacks?.onStatus?.(event.status);
    else if (event.type === "step") callbacks?.onStep?.(event.step);
    else if (event.type === "done") result = event;
  };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/); buffer = blocks.pop() || "";
      blocks.forEach(consume);
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
    if (!result) throw new Error("The agent connection was interrupted. Reload the conversation to check its status; the request was not retried.");
    return result;
  } finally { reader.releaseLock(); }
}

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ProposedToolCall } from "./agentReview.js";

export const createChecklistSchema = z.object({
  title: z.string().trim().min(1).max(100),
  items: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
    label: z.string().trim().min(1).max(140),
    tool_name: z.string().min(1).max(150),
    server_name: z.string().min(1).max(100),
  }).strict()).min(2).max(8).refine(items => new Set(items.map(item => item.id)).size === items.length, "Checklist item IDs must be unique."),
}).strict();
export type ChecklistStatus = "pending" | "waiting_approval" | "waiting_change" | "running" | "completed" | "failed" | "uncertain" | "cancelled";
export interface AgentChecklist {
  id: string; title: string;
  items: Array<z.infer<typeof createChecklistSchema>["items"][number] & { status: ChecklistStatus; detail?: string }>;
}
export const CHECKLIST_DESCRIPTION = "Create a visible checklist for a multi-step user request after discovering the exact primary MCP tools. Use 2–8 concrete actions, each mapped to one tool/server. Each item must represent ONE tool execution, not a compound goal. Use invoke_tools.tool_calls[].checklist_item_id to link the corresponding primary action; omit that ID on preliminary lookups. Do not create checklists for simple questions. Only one checklist may be created per run. Statuses are server-controlled from real execution results; you cannot mark items complete. This is a conversation progress display, not a Conductor project task or permission to act.";
export const CHECKLIST_GUIDANCE = "For requests requiring multiple concrete actions, discover the tools and call create_checklist before executing those actions. Keep items atomic and map each to its exact primary tool/server. Include checklist_item_id on matching invoke_tools calls, never on preliminary lookups. Create the checklist in a separate tool round before invoking its actions. Discovery, review and approval do not complete work. Never repeat completed checklist actions. An uncertain outcome requires checking the destination before proposing another action. A failed or pending item is not complete; explain partial progress honestly. Checklist history is evidence of previously recorded tool outcomes, not current state or fresh authorization.";

export class ChecklistTracker {
  private value?: AgentChecklist;
  constructor(initial?: AgentChecklist, private readonly changed: (value: AgentChecklist) => void = () => {}) {
    this.value = initial ? structuredClone(initial) : undefined;
  }
  snapshot() { return this.value ? structuredClone(this.value) : undefined; }
  private emit() { if (this.value) this.changed(this.snapshot()!); }
  create(input: z.input<typeof createChecklistSchema>) {
    if (this.value) throw new Error("This run already has a checklist. Continue its unfinished items; do not replace completed work.");
    const plan = createChecklistSchema.parse(input);
    this.value = { id: randomUUID(), title: plan.title, items: plan.items.map(item => ({ ...item, status: "pending" })) };
    this.emit(); return this.snapshot()!;
  }
  validate(calls: ProposedToolCall[]) {
    const seen = new Set<string>();
    for (const call of calls) {
      if (!call.checklist_item_id) continue;
      const item = this.value?.items.find(item => item.id === call.checklist_item_id);
      if (!item) throw new Error("Unknown checklist item. Create the checklist first.");
      if (item.tool_name !== call.tool_name || item.server_name !== call.server_name) throw new Error("Checklist item must match its exact primary tool and server; lookups cannot complete another action.");
      if (["completed", "running", "uncertain", "cancelled"].includes(item.status)) throw new Error(`Checklist item ${item.id} is ${item.status}; do not automatically repeat it.`);
      if (seen.has(item.id)) throw new Error("Use a separate checklist item for each tool execution.");
      seen.add(item.id);
    }
  }
  transition(calls: ProposedToolCall[], status: "waiting_approval" | "waiting_change" | "running") {
    this.validate(calls);
    for (const call of calls) {
      const item = this.value?.items.find(item => item.id === call.checklist_item_id);
      if (item) { item.status = status; delete item.detail; }
    }
    this.emit();
  }
  finish(calls: ProposedToolCall[], results: unknown) {
    const outputs = Array.isArray((results as any)?.tool_results) ? (results as any).tool_results : Array.isArray(results) ? results : [];
    calls.forEach((call, index) => {
      const item = this.value?.items.find(item => item.id === call.checklist_item_id);
      if (!item || item.status !== "running") return;
      const output = outputs[index];
      const matches = output?.tool_name === call.tool_name && (!output.server_name || output.server_name === call.server_name);
      if (matches && output.is_error === false && output.success !== false && output.http_status !== 202) {
        item.status = "completed"; item.detail = "Confirmed by the tool result.";
      } else if (matches && (output.is_error === true || output.success === false)) {
        item.status = "failed"; item.detail = "The tool reported an error. Check the destination before retrying.";
      } else {
        item.status = "uncertain"; item.detail = output?.http_status === 202 ? "Accepted for processing; completion has not been confirmed." : "No conclusive result. Check the destination before retrying.";
      }
    });
    this.emit();
  }
  stop(status: "cancelled" | "uncertain", detail: string) {
    for (const item of this.value?.items || []) {
      if (["running", "waiting_approval", "waiting_change"].includes(item.status)) { item.status = status; item.detail = detail; }
    }
    this.emit();
  }
}

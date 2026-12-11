import { it } from "node:test";
import assert from "node:assert/strict";
import { ChecklistTracker } from "./agentChecklist.js";
const plan = { title: "Set up project", items: [
  { id: "create", label: "Create project", tool_name: "create_project", server_name: "Projects MCP" },
  { id: "invite", label: "Add Jake", tool_name: "invite_member", server_name: "Projects MCP" },
] };
const calls = plan.items.map(item => ({ checklist_item_id: item.id, tool_name: item.tool_name, server_name: item.server_name, intent: item.label, tool_params: {} }));
it("only matching real successful results complete items; approval and lookups do not", () => {
  const tracker = new ChecklistTracker(); tracker.create(plan);
  tracker.transition(calls, "waiting_approval");
  assert.deepEqual(tracker.snapshot()?.items.map(item => item.status), ["waiting_approval", "waiting_approval"]);
  assert.throws(() => tracker.validate([{ ...calls[0], tool_name: "get_project" }]), /exact primary tool/);
  tracker.transition(calls, "running");
  tracker.finish(calls, { tool_results: [{ tool_name: "create_project", is_error: false }, { tool_name: "invite_member", is_error: true }] });
  assert.deepEqual(tracker.snapshot()?.items.map(item => item.status), ["completed", "failed"]);
  assert.throws(() => tracker.validate([calls[0]]), /do not automatically repeat/);
  assert.throws(() => tracker.create(plan), /already has a checklist/);
});
it("unknown, mismatched, or asynchronously accepted outcomes never report completion", () => {
  for (const result of [undefined, { tool_name: "other", is_error: false }, { tool_name: "create_project" }, { tool_name: "create_project", is_error: false, http_status: 202 }]) {
    const tracker = new ChecklistTracker(); tracker.create(plan); tracker.transition([calls[0]], "running");
    tracker.finish([calls[0]], { tool_results: [result] });
    assert.equal(tracker.snapshot()?.items[0].status, "uncertain");
    assert.throws(() => tracker.validate([calls[0]]), /do not automatically repeat/);
  }
});
it("snapshots survive approval continuation, and denial preserves previously completed actions", () => {
  const tracker = new ChecklistTracker(); tracker.create(plan);
  tracker.transition([calls[0]], "running"); tracker.finish([calls[0]], { tool_results: [{ tool_name: "create_project", is_error: false }] });
  tracker.transition([calls[1]], "waiting_approval");
  const resumed = new ChecklistTracker(tracker.snapshot()); resumed.stop("cancelled", "Denied");
  assert.deepEqual(resumed.snapshot()?.items.map(item => item.status), ["completed", "cancelled"]);
  assert.equal(tracker.snapshot()?.items[1].status, "waiting_approval");
});
it("rejects forged statuses, duplicate IDs, and multiple executions for one item", () => {
  assert.throws(() => new ChecklistTracker().create({ ...plan, items: plan.items.map(item => ({ ...item, status: "completed" })) } as any));
  assert.throws(() => new ChecklistTracker().create({ ...plan, items: [plan.items[0], plan.items[0]] }));
  const tracker = new ChecklistTracker(); tracker.create(plan);
  assert.throws(() => tracker.validate([calls[0], calls[0]]), /separate checklist item/);
});

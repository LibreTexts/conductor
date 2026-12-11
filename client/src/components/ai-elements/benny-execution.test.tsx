import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChainOfThought, Confirmation, type ExecutionStep } from "./benny-execution";
import type { AgentApprovalCard } from "../../api";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const step: ExecutionStep = {
  stepNumber: 1, toolType: "invoke_tools", title: "Retrieved project details",
  toolName: "projects_get_project_details", serverName: "Projects MCP", status: "completed",
  input: { projectID: "abcdefghij" }, outputPreview: '{"title":"Biology"}',
};
const approval = (): AgentApprovalCard => ({
  id: "approval-1", status: "pending", expiresAt: new Date(Date.now() + 60_000).toISOString(),
  actions: [{ toolName: "projects_update_project_text", serverName: "Projects MCP",
    intent: "Clear the description", parameters: { projectID: "abcdefghij", description: "" } }],
});

it("groups tool details and preserves their expansion when the group is reopened", () => {
  render(<ChainOfThought steps={[step]} />);
  expect(screen.queryByRole("button", { name: /Tool: Retrieved/ })).not.toBeInTheDocument();
  const group = screen.getByRole("button", { name: "Completed 1 step" });
  fireEvent.click(group);
  fireEvent.click(screen.getByRole("button", { name: /Tool: Retrieved/ }));
  expect(screen.getByText(/"title": "Biology"/)).toBeVisible();
  fireEvent.click(group);
  expect(screen.getByText(/"title": "Biology"/)).not.toBeVisible();
  fireEvent.click(group);
  expect(screen.getByText(/"title": "Biology"/)).toBeVisible();
});

it("shows live progress, then collapses the completed group", () => {
  const { rerender } = render(<ChainOfThought steps={[step]} running status="Checking proposed changes" />);
  expect(screen.getByRole("status")).toHaveTextContent("Checking proposed changes");
  rerender(<ChainOfThought steps={[{ ...step, status: "error" }]} />);
  expect(screen.getByRole("button", { name: "Finished 1 step" })).toHaveAttribute("aria-expanded", "false");
});

it("shows exact changes and sends only the approval ID and explicit decision", () => {
  const onDecision = vi.fn();
  render(<Confirmation approval={approval()} busy={false} processing={false} onDecision={onDecision} />);
  expect(onDecision).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("View details"));
  expect(screen.getByText("(empty — clear this field)")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(onDecision).toHaveBeenLastCalledWith("approval-1", true);
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(onDecision).toHaveBeenLastCalledWith("approval-1", false);
});

it("disables execution when the displayed approval expires", () => {
  vi.useFakeTimers();
  render(<Confirmation approval={approval()} busy={false} processing={false} onDecision={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  act(() => { vi.advanceTimersByTime(60_001); });
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
});

it("prevents duplicate clicks while a decision is being processed", () => {
  const onDecision = vi.fn();
  render(<Confirmation approval={approval()} busy processing error="Request failed" onDecision={onDecision} />);
  fireEvent.click(screen.getByRole("button", { name: "Processing…" }));
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(onDecision).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Request failed");
});


it("supports keyboard expansion and exposes matching disclosure relationships", async () => {
  const user = userEvent.setup();
  render(<ChainOfThought steps={[step]} />);
  const trigger = screen.getByRole("button", { name: "Completed 1 step" });
  const panel = document.getElementById(trigger.getAttribute("aria-controls")!);
  expect(panel).not.toBeVisible();
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(panel).toBeVisible();
  await user.keyboard(" ");
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(panel).not.toBeVisible();
});

import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, it, expect } from "vitest";
import { AgentChecklist } from "./agent-checklist";
import type { AgentChecklist as Checklist } from "../../api";
afterEach(cleanup);
it("changes the chevron direction with the expanded state", () => {
  render(<AgentChecklist checklist={{ id: "p", title: "My checklist", items: [{ id: "one", label: "Rename project", tool_name: "rename", server_name: "Projects MCP", status: "pending" }] }} />);
  const trigger = screen.getByRole("button", { name: /My checklist/ });
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(trigger.querySelector(".tabler-icon-chevron-down")).not.toBeNull();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(trigger.querySelector(".tabler-icon-chevron-right")).not.toBeNull();
  expect(screen.queryByRole("list", { name: "Task checklist" })).not.toBeInTheDocument();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(trigger.querySelector(".tabler-icon-chevron-down")).not.toBeNull();
  expect(screen.getByRole("list", { name: "Task checklist" })).toBeVisible();
});
it("shows partial success without treating approval or uncertain results as complete", () => {
  const states: Checklist["items"][number]["status"][] = ["completed", "waiting_approval", "uncertain", "failed"];
  const checklist: Checklist = { id: "plan", title: "Set up project", items: states.map((status, i) => ({ id: String(i), label: `Action ${i}`, tool_name: "tool", server_name: "Projects MCP", status })) };
  render(<AgentChecklist checklist={checklist} />);
  expect(screen.getByText("1/4 confirmed")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Task checklist" })).toHaveTextContent("Awaiting approval");
  expect(screen.getByText("Check outcome")).toBeInTheDocument();
  expect(screen.getByText("Failed")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("distinguishes queued reads from changes awaiting approval", () => {
  render(<AgentChecklist checklist={{ id: "mixed", title: "Rename and verify", items: [
    { id: "rename", label: "Rename project", tool_name: "rename", server_name: "Projects MCP", status: "waiting_approval" },
    { id: "verify", label: "Verify the new name", tool_name: "read", server_name: "Projects MCP", status: "waiting_change" },
    { id: "members", label: "List members", tool_name: "members", server_name: "Projects MCP", status: "completed" },
  ] }} />);
  expect(screen.getByText("1/3 confirmed")).toBeInTheDocument();
  expect(screen.getAllByText("Awaiting approval")).toHaveLength(1);
  expect(screen.getByText("Read after change")).toBeInTheDocument();
  expect(screen.getByText("Confirmed")).toBeInTheDocument();
});

it("shows timeout icons when approval expires while preserving confirmed results", () => {
  const checklist: Checklist = { id: "mixed", title: "Rename and verify", items: [
    { id: "rename", label: "Rename project", tool_name: "rename", server_name: "Projects MCP", status: "waiting_approval", detail: "Waiting for your approval" },
    { id: "verify", label: "Verify the new name", tool_name: "read", server_name: "Projects MCP", status: "waiting_change" },
    { id: "members", label: "List members", tool_name: "members", server_name: "Projects MCP", status: "completed" },
  ] };
  const { rerender, container } = render(<AgentChecklist checklist={checklist} />);
  expect(screen.getByText("Awaiting approval")).toBeInTheDocument();
  rerender(<AgentChecklist checklist={checklist} approvalExpired />);
  expect(screen.queryByText("Awaiting approval")).not.toBeInTheDocument();
  expect(screen.queryByText("Waiting for your approval")).not.toBeInTheDocument();
  expect(screen.getAllByText("Approval expired")).toHaveLength(2);
  expect(container.querySelectorAll(".tabler-icon-clock-x")).toHaveLength(2);
  expect(screen.getByText("Confirmed")).toBeInTheDocument();
  expect(screen.getByText("1/3 confirmed")).toBeInTheDocument();
  expect(screen.getByText("Ask Benny to refresh this proposal.")).toBeInTheDocument();
});

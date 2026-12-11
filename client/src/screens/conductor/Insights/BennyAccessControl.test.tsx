import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BennyAccessControl, { BennySuspensionBanner } from "./BennyAccessControl";
import BennyBilling from "./BennyBilling";
import api from "../../../api";
vi.mock("../../../api", () => ({ default: { setBennyAccess: vi.fn(), getAgentBilling: vi.fn() } }));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it("requires confirmation and submits the intended account and reason", async () => {
  const changed = vi.fn();
  vi.mocked(api.setBennyAccess).mockResolvedValue({ err: false, access: { suspended: true } });
  render(<BennyAccessControl userId="person" name="Example Author" onChange={changed} />);
  fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
  expect(api.setBennyAccess).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Example Author")).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "Admin reason (required)" }), { target: { value: "Repeated spam" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Suspend access" }));
  await waitFor(() => expect(changed).toHaveBeenCalledWith({ suspended: true }));
  expect(api.setBennyAccess).toHaveBeenCalledWith("person", true, "Repeated spam");
});
it("cancel leaves access unchanged; restoration is a separate confirmed action", async () => {
  vi.mocked(api.setBennyAccess).mockResolvedValue({ err: false, access: { suspended: false } });
  render(<BennyAccessControl userId="person" name="Author" access={{ suspended: true }} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Restore access" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.setBennyAccess).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "Restore access" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Restore access" }));
  await waitFor(() => expect(api.setBennyAccess).toHaveBeenCalledWith("person", false, ""));
});
it("a failed update leaves the original state intact and reports the failure", async () => {
  const changed = vi.fn();
  vi.mocked(api.setBennyAccess).mockRejectedValue(new Error("offline"));
  render(<BennyAccessControl userId="person" name="Author" onChange={changed} />);
  fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Admin reason (required)" }), { target: { value: "Spam" } });
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend access" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not update");
  expect(changed).not.toHaveBeenCalled();
});
it("displays disconnected billing without inventing a dollar value", async () => {
  vi.mocked(api.getAgentBilling).mockResolvedValue({ err: false, billing: { status: "not_configured" } });
  render(<BennyBilling refresh={false} />);
  expect(await screen.findByText("Billing not connected")).toBeVisible();
  expect(screen.queryByText(/\$0/)).not.toBeInTheDocument();
});

it("explains the automatic budget pause and the scope of admin restoration", () => {
  const access = { suspended: true, source: "monthly_budget" as const, reason: "Monthly Benny spending limit of $10 reached." };
  render(<><BennySuspensionBanner access={access} /><BennyAccessControl userId="person" name="Author" access={access} onChange={vi.fn()} /></>);
  expect(screen.getByRole("alert")).toHaveTextContent("Monthly limit reached");
  expect(screen.getByRole("alert")).toHaveTextContent("$10");
  fireEvent.click(screen.getByRole("button", { name: "Restore access" }));
  expect(screen.getByText(/waives the \$10 spending limit for the rest/)).toBeVisible();
});

it("requires a manual suspension reason and displays it in the banner", () => {
  render(<><BennySuspensionBanner access={{ suspended: true, source: "manual", reason: "Repeated spam" }} /><BennyAccessControl userId="person" name="Author" onChange={vi.fn()} /></>);
  expect(screen.getByRole("alert")).toHaveTextContent("Administrator decision");
  expect(screen.getByRole("alert")).toHaveTextContent("Repeated spam");
  fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend access" })).toBeDisabled();
});
it("shows provider dollars with the scope and reporting limitations", async () => {
  vi.mocked(api.getAgentBilling).mockResolvedValue({ err: false, billing: { status: "available", amount: 2.12345, projectId: "proj-benny", start: "2026-12-01T00:00:00Z", end: "2026-12-07T00:00:00Z", fetchedAt: "2026-12-07T00:00:00Z" } });
  render(<BennyBilling refresh={false} />);
  expect(await screen.findByText("$2.12345")).toBeVisible();
  expect(screen.getByText(/not a final invoice or a per-user charge/)).toBeVisible();
});

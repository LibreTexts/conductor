import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import InstructorSearch from "./InstructorSearch";
import api from "../../../api";
vi.mock("../../../api", () => ({ default: { searchInsightsUsers: vi.fn() } }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
it("searches the full directory and opens the matched user and older session", async () => {
  const user = { userId: "user-100", name: "Ada Example", email: "ada@example.test", matchedSessionId: "old-session-1000" };
  vi.mocked(api.searchInsightsUsers).mockResolvedValue({ err: false, users: [user], hasMore: false });
  const onSelect = vi.fn();
  render(<InstructorSearch onSelect={onSelect} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Find instructor" }), { target: { value: "old-session-1000" } });
  await screen.findByRole("button", { name: /Ada Example/ });
  expect(api.searchInsightsUsers).toHaveBeenCalledWith("old-session-1000");
  fireEvent.click(screen.getByRole("button", { name: /Ada Example/ }));
  expect(onSelect).toHaveBeenCalledWith(user);
  expect(screen.getByRole("textbox", { name: "Find instructor" })).toHaveValue("");
});
it("ignores a stale response after the query changes", async () => {
  let finishOld!: (result: any) => void;
  vi.mocked(api.searchInsightsUsers).mockImplementation(query => query === "old" ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve({ err: false, users: [{ userId: "new", name: "New User", email: "new@example.test" }], hasMore: true }));
  render(<InstructorSearch onSelect={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "Find instructor" });
  fireEvent.change(input, { target: { value: "old" } });
  await waitFor(() => expect(api.searchInsightsUsers).toHaveBeenCalledWith("old"));
  fireEvent.change(input, { target: { value: "new" } });
  await screen.findByRole("button", { name: /New User/ });
  finishOld({ err: false, users: [{ userId: "old", name: "Old User", email: "" }], hasMore: false });
  await waitFor(() => expect(screen.queryByRole("button", { name: /Old User/ })).not.toBeInTheDocument());
  expect(screen.getByText(/Refine your search/)).toBeInTheDocument();
});
it("shows failed searches without claiming that no users match", async () => {
  vi.mocked(api.searchInsightsUsers).mockRejectedValue(new Error("offline"));
  render(<InstructorSearch onSelect={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Find instructor" }), { target: { value: "name" } });
  await screen.findByText("Could not search instructors. Please try again.");
  expect(screen.queryByText("No matching instructors found.")).not.toBeInTheDocument();
});

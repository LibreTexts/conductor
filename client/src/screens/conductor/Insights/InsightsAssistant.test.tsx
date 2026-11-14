import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import InsightsAssistant from "./InsightsAssistant";
import api from "../../../api";

vi.mock("../../../api", () => ({ default: {
  getInsightsAgentSession: vi.fn(), getInsightsEndpointStatus: vi.fn(), sendInsightsAgentMessage: vi.fn(),
  decideInsightsTool: vi.fn(), reindexInsightsEndpoints: vi.fn(),
} }));
const proposal = () => ({ id: "proposal", status: "pending", expiresAt: new Date(Date.now() + 60_000).toISOString(),
  draft: { name: "books_create_book", serverName: "Books MCP", description: "Create a book and associate it with the project.", endpointId: "endpoint", serverDescription: "Books" },
  endpoint: { method: "POST", route: "/commons/book", handler: "createBook", input_schema: { type: "object", properties: { title: { type: "string" } } } },
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ messages: [], sessionId: null });
  vi.mocked(api.getInsightsEndpointStatus).mockResolvedValue({ total: 493, supported: 234, collection: "conductor_api_endpoints" });
});
afterEach(cleanup);

it("offers endpoint discovery from an empty admin conversation", async () => {
  render(<InsightsAssistant onRegistered={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByText("Give Benny a new capability.")).toBeVisible();
  expect(screen.getByText("Endpoint inventory")).toBeVisible();
  fireEvent.click(screen.getByText("Endpoint inventory"));
  expect(screen.getByText("Ready for tools")).toBeVisible();
  expect(screen.getByText("234")).toBeVisible();
  expect(api.decideInsightsTool).not.toHaveBeenCalled();
});

it("shows the exact tool proposal and registers only after an explicit approval", async () => {
  const draft = proposal();
  vi.mocked(api.sendInsightsAgentMessage).mockResolvedValue({ sessionId: "session", message: { role: "assistant", content: "Review the proposal.", proposal: draft } });
  vi.mocked(api.decideInsightsTool).mockResolvedValue({ proposal: { ...draft, status: "approved" } });
  const registered = vi.fn();
  const changed = vi.fn();
  render(<InsightsAssistant onRegistered={registered} onNetworkChanged={changed} onClose={vi.fn()} />);
  await screen.findByText("Give Benny a new capability.");
  fireEvent.change(screen.getByRole("textbox", { name: "Message Insights assistant" }), { target: { value: "Create a book tool" } });
  fireEvent.click(screen.getByRole("button", { name: "Send to Insights assistant" }));
  expect(await screen.findByText("/commons/book", { selector: "code" })).toBeVisible();
  expect(screen.getByText("Create a book and associate it with the project.", { selector: "p" })).toBeVisible();
  expect(api.decideInsightsTool).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(api.decideInsightsTool).toHaveBeenCalledWith("proposal", true));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(registered).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show in network" }));
  expect(registered).toHaveBeenCalledWith("Books MCP", "books_create_book");
});

it("stacks tasks and advances after each independent approval or denial", async () => {
  const first = proposal();
  const second = { ...proposal(), id: "second", draft: { ...proposal().draft, name: "books_second_tool" } };
  const connection = { ...proposal(), id: "connection", kind: "set_connection", draft: { targetType: "server", targetName: "Projects MCP", serverName: "Projects MCP", enabled: false }, description: "Disconnect Projects MCP for all Benny users." };
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ sessionId: "session", messages: [{ role: "assistant", content: "Review each task.", proposals: [first, second, connection] }] });
  vi.mocked(api.decideInsightsTool).mockImplementation(async (id, approved) => ({ proposal: { ...[first, second, connection].find(p => p.id === id), status: approved ? "approved" : "rejected" } }));
  const changed = vi.fn(), show = vi.fn();
  render(<InsightsAssistant onRegistered={show} onNetworkChanged={changed} onClose={vi.fn()} />);
  await screen.findByText("Review each task.");
  expect(screen.getAllByRole("region", { name: "Action approval" })).toHaveLength(1);
  expect(screen.getByRole("group", { name: "Task 1 of 3" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Previous task" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("textbox")).toBeDisabled();
  expect(await screen.findByRole("group", { name: "Task 2 of 3" })).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(await screen.findByRole("group", { name: "Task 3 of 3" })).toBeVisible();
  expect(screen.getByRole("textbox")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("textbox")).toBeEnabled();
  expect(api.decideInsightsTool).toHaveBeenNthCalledWith(1, "proposal", true);
  expect(api.decideInsightsTool).toHaveBeenNthCalledWith(2, "second", false);
  expect(api.decideInsightsTool).toHaveBeenNthCalledWith(3, "connection", true);
  expect(show).not.toHaveBeenCalled();
  expect(screen.getByText("All reviewed")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Previous task" }));
  expect(screen.getByText("Action cancelled")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
});

it("restores pending proposals and denial does not report registration", async () => {
  const draft = proposal();
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ sessionId: "session", messages: [{ role: "assistant", content: "Review this tool.", proposal: draft }] });
  vi.mocked(api.decideInsightsTool).mockResolvedValue({ proposal: { ...draft, status: "rejected" } });
  const registered = vi.fn();
  render(<InsightsAssistant onRegistered={registered} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Deny" }));
  await waitFor(() => expect(api.decideInsightsTool).toHaveBeenCalledWith("proposal", false));
  expect(await screen.findByText("Action cancelled")).toBeVisible();
  expect(registered).not.toHaveBeenCalled();
});

it("reports registration failures without a success state", async () => {
  const draft = proposal();
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ sessionId: "session", messages: [{ role: "assistant", content: "Review this tool.", proposal: draft }] });
  vi.mocked(api.decideInsightsTool).mockResolvedValue({ proposal: { ...draft, status: "failed", error: "Endpoint changed; request a new proposal." } });
  const registered = vi.fn();
  render(<InsightsAssistant onRegistered={registered} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Endpoint changed");
  expect(registered).not.toHaveBeenCalled();
});

it("shows an AI-drafted schema, request mapping and limitations before approval", async () => {
  const draft = proposal();
  const generatedSchema = { type: "object", properties: { message: { type: "string" } } };
  const generatedInput = { schemaJson: JSON.stringify(generatedSchema), bindings: [{ name: "message", in: "body" }], limitations: ["Custom notification rules remain backend-validated."] };
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ sessionId: "session", messages: [{ role: "assistant", content: "Review the generated contract.", proposal: {
    ...draft, draft: { ...draft.draft, generatedInput }, generatedSchema,
  } }] });
  render(<InsightsAssistant onRegistered={vi.fn()} onClose={vi.fn()} />);
  const schemaSummary = await screen.findByText("AI-drafted input schema");
  fireEvent.click(schemaSummary);
  expect(schemaSummary.parentElement).toHaveTextContent('"message"');
  const mappingSummary = screen.getByText("Request field mapping");
  fireEvent.click(mappingSummary);
  expect(mappingSummary.parentElement).toHaveTextContent('"body"');
  expect(screen.getByText("Custom notification rules remain backend-validated.")).toBeVisible();
  expect(api.decideInsightsTool).not.toHaveBeenCalled();
});


it("allows navigating before approval, wraps to an earlier pending task, and stays put on failure", async () => {
  const first = proposal();
  const second = { ...proposal(), id: "second", draft: { ...proposal().draft, name: "books_second_tool" } };
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ sessionId: "session", messages: [{ role: "assistant", content: "Two tasks.", proposals: [first, second] }] });
  vi.mocked(api.decideInsightsTool).mockImplementation(async (id, approved) => ({ proposal: { ...(id === "second" ? second : first), status: approved ? "failed" : "rejected", ...(approved ? { error: "Storage unavailable" } : {}) } }));
  render(<InsightsAssistant onRegistered={vi.fn()} onClose={vi.fn()} />);
  await screen.findByText("Two tasks.");
  fireEvent.click(screen.getByRole("button", { name: "Next task" }));
  expect(screen.getByRole("group", { name: "Task 2 of 2" })).toBeVisible();
  expect(api.decideInsightsTool).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(await screen.findByRole("group", { name: "Task 1 of 2" })).toBeVisible();
  expect(api.decideInsightsTool).toHaveBeenLastCalledWith("second", false);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await screen.findByText("Retry registration");
  expect(screen.getByRole("group", { name: "Task 1 of 2" })).toBeVisible();
  expect(screen.getByText("1 need attention")).toBeVisible();
});

it("opens the first pending task when restoring a partly reviewed stack", async () => {
  const first = { ...proposal(), status: "approved" };
  const second = { ...proposal(), id: "second" };
  vi.mocked(api.getInsightsAgentSession).mockResolvedValue({ sessionId: "session", messages: [{ role: "assistant", content: "Continue reviewing.", proposals: [first, second] }] });
  render(<InsightsAssistant onRegistered={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByRole("group", { name: "Task 2 of 2" })).toBeVisible();
  expect(screen.getByText("1 pending")).toBeVisible();
});

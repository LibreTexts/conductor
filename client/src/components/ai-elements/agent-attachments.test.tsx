import { useState } from "react";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentAttachments, SelectedAgentFile } from "./agent-attachments";
import api, { AgentAttachmentAction } from "../../api";
vi.mock("../../api", () => ({ default: { uploadAgentAttachments: vi.fn() } }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const file = new File(["PRIVATE BOOK BODY"], "book.pdf", { type: "application/pdf" });
const metadata = { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: file.name, size: file.size, type: file.type };
function Harness({ disabled = false }: { disabled?: boolean }) {
  const [files, setFiles] = useState<SelectedAgentFile[]>([{ file, metadata }]);
  const [request, setRequest] = useState<AgentAttachmentAction | undefined>({ actionId: "project_assets", parameters: { projectID: "abcdefghij" }, label: "Upload to Assets", destination: { label: "Project Assets", href: "/projects/abcdefghij" }, fileField: "files", attachments: [metadata] });
  return <AgentAttachments files={files} onFilesChange={setFiles} request={request} onRequestChange={setRequest} disabled={disabled} onBusyChange={() => {}} />;
}
describe("Benny file transport", () => {
  it("waits for explicit upload and sends binary FormData only to Assets", async () => {
    vi.mocked(api.uploadAgentAttachments).mockResolvedValue({ data: { err: false } } as any);
    render(<Harness />);
    expect(api.uploadAgentAttachments).not.toHaveBeenCalled();
    expect(screen.queryByText("PRIVATE BOOK BODY")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Upload to Assets" }));
    await screen.findByRole("status");
    const [actionId, parameters, body] = vi.mocked(api.uploadAgentAttachments).mock.calls[0];
    expect(actionId).toBe("project_assets"); expect(parameters).toEqual({ projectID: "abcdefghij" }); expect(body.get("files")).toBe(file);
    expect(screen.queryByRole("button", { name: "Upload to Assets" })).not.toBeInTheDocument();
  });
  it("does not upload while suspended/disabled", () => {
    render(<Harness disabled />);
    expect(screen.getByRole("button", { name: "Upload to Assets" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Upload to Assets" }));
    expect(api.uploadAgentAttachments).not.toHaveBeenCalled();
  });
  it("never automatically retries an uncertain upload", async () => {
    vi.mocked(api.uploadAgentAttachments).mockRejectedValue(new Error("lost response"));
    render(<Harness />); fireEvent.click(screen.getByRole("button", { name: "Upload to Assets" }));
    await screen.findByText(/Upload could not be confirmed/);
    expect(screen.getByRole("button", { name: "Upload to Assets" })).toBeDisabled();
    expect(api.uploadAgentAttachments).toHaveBeenCalledTimes(1);
  });
  it("selects files without reading their content and clears a stale prepared action", async () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Choose attachments"), { target: { files: [new File(["SECRET"], "notes.txt")] } });
    await waitFor(() => expect(screen.getByText(/notes.txt/)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Upload to Assets" })).not.toBeInTheDocument();
    expect(screen.queryByText("SECRET")).not.toBeInTheDocument();
    expect(api.uploadAgentAttachments).not.toHaveBeenCalled();
  });
});

it("renders and sends a non-project action through the same confirmation UI", async () => {
  vi.mocked(api.uploadAgentAttachments).mockResolvedValue({ data: { err: false } } as any);
  render(<AgentAttachments files={[{ file, metadata }]} onFilesChange={() => {}} onRequestChange={() => {}} disabled={false} onBusyChange={() => {}}
    request={{ actionId: "test_submission", parameters: { submissionID: "7" }, label: "Attach to submission", destination: { label: "Submission 7", href: "/submissions/7" }, fileField: "attachments", attachments: [metadata] }} />);
  expect(api.uploadAgentAttachments).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: /Submission 7/ })).toHaveAttribute("href", "/submissions/7");
  fireEvent.click(screen.getByRole("button", { name: "Attach to submission" }));
  await screen.findByRole("status");
  const [action, params, form] = vi.mocked(api.uploadAgentAttachments).mock.calls[0];
  expect(action).toBe("test_submission"); expect(params).toEqual({ submissionID: "7" });
  expect(form.get("attachments")).toBe(file); expect(form.get("files")).toBeNull();
});

it("shows a definite rejection and allows manual retry without reselecting files", async () => {
  vi.mocked(api.uploadAgentAttachments).mockRejectedValueOnce({ response: { status: 400, data: { err: true, errMsg: 'File "pipeline.py" is unsupported.' } } })
    .mockResolvedValueOnce({ data: { err: false } } as any);
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Upload to Assets" }));
  expect(await screen.findByRole("alert")).toHaveTextContent('File "pipeline.py" is unsupported.');
  expect(screen.getByRole("button", { name: "Upload to Assets" })).toBeEnabled();
  expect(api.uploadAgentAttachments).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Upload to Assets" }));
  await screen.findByRole("status");
  const calls = vi.mocked(api.uploadAgentAttachments).mock.calls;
  expect(calls[0][2].get("files")).toBe(calls[1][2].get("files"));
});

it("keeps retained files behind the file-count control and cancel does not upload or remove them", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.uploadAgentAttachments).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("Upload cancelled");
  expect(screen.getByRole("button", { name: "1 file available in this conversation" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", { name: "1 file available in this conversation" }));
  expect(screen.getByRole("list", { name: "Available attachments" })).toHaveTextContent("book.pdf");
});

it("a newly prepared action does not inherit a previous uncertain upload's disabled state", async () => {
  vi.mocked(api.uploadAgentAttachments).mockRejectedValue(new Error("lost response"));
  const request: AgentAttachmentAction = { actionId: "project_assets", parameters: { projectID: "abcdefghij" }, label: "Upload to Assets", destination: { label: "Project Assets", href: "/projects/abcdefghij" }, fileField: "files", attachments: [metadata] };
  const props = { files: [{ file, metadata }], onFilesChange: vi.fn(), onRequestChange: vi.fn(), disabled: false, onBusyChange: vi.fn() };
  const { rerender } = render(<AgentAttachments {...props} request={request} />);
  fireEvent.click(screen.getByRole("button", { name: "Upload to Assets" }));
  await screen.findByText(/Upload could not be confirmed/);
  expect(screen.getByRole("button", { name: "Upload to Assets" })).toBeDisabled();
  rerender(<AgentAttachments {...props} request={{ ...request }} />);
  expect(screen.getByRole("button", { name: "Upload to Assets" })).toBeEnabled();
  expect(api.uploadAgentAttachments).toHaveBeenCalledTimes(1);
});

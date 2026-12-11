import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatBot from "./ChatBot";
import { MemoryRouter } from "react-router-dom";
import api from "../api";
import { extractCurrentScreenContext } from "./screenContextExtractor";

vi.mock("./screenContextExtractor", () => ({ extractCurrentScreenContext: vi.fn() }));

vi.mock("../api", () => ({ default: {
  getAgentSessions: vi.fn(), createAgentSession: vi.fn(),
  getAgentCapabilities: vi.fn(), resolveAgentApproval: vi.fn(),
  transcribeAgentAudio: vi.fn(), streamLangGraphAgent: vi.fn(), speakAgentText: vi.fn(), recordAgentMessageFeedback: vi.fn(),
} }));
vi.mock("../state/hooks", () => ({
  useTypedSelector: (selector: any) => selector({ user: { uuid: "voice-test", verifiedInstructor: true } }),
}));

class MockRecorder {
  static instances: MockRecorder[] = [];
  static isTypeSupported = () => true;
  state = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  onerror?: () => void;
  constructor(..._args: unknown[]) { MockRecorder.instances.push(this); }
  start() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    // Model browser event ordering, including the final chunk on stop.
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["recorded speech"]) });
      this.onstop?.();
    });
  }
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const getUserMedia = vi.fn();
const stopTrack = vi.fn();
const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  MockRecorder.instances = [];
  vi.stubGlobal("MediaRecorder", MockRecorder);
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  Element.prototype.scrollIntoView = vi.fn();
  getUserMedia.mockResolvedValue(stream);
  vi.mocked(api.getAgentSessions).mockResolvedValue({ err: false, sessions: [] } as any);
  vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: true } });
  vi.mocked(api.createAgentSession).mockResolvedValue({ err: false, sessionId: "voice-session" } as any);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function startMinimized() {
  render(<MemoryRouter><ChatBot /></MemoryRouter>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Speak to Benny without opening chat" }));
}
async function startWidget() {
  render(<MemoryRouter><ChatBot /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Voice input" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Voice input" }));
  await screen.findByRole("button", { name: "Done speaking — transcribe" });
}

describe("Benny voice capture", () => {
  it("does not start recording after permission arrives for a canceled capture", async () => {
    const permission = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(permission.promise);
    await startMinimized();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel voice input" }));
    await act(async () => { permission.resolve(stream); });
    expect(MockRecorder.instances).toHaveLength(0);
    expect(stopTrack).toHaveBeenCalled();
    expect(api.transcribeAgentAudio).not.toHaveBeenCalled();
  });

  it("ignores late transcription after the voice bubble closes", async () => {
    const transcription = deferred<any>();
    vi.mocked(api.transcribeAgentAudio).mockReturnValueOnce(transcription.promise);
    await startMinimized();
    fireEvent.click(await screen.findByRole("button", { name: "Done speaking — send" }));
    await waitFor(() => expect(api.transcribeAgentAudio).toHaveBeenCalledOnce());
    const signal = vi.mocked(api.transcribeAgentAudio).mock.calls[0][2];
    fireEvent.click(screen.getByRole("button", { name: "Close voice bubble" }));
    expect(signal?.aborted).toBe(true);
    await act(async () => { transcription.resolve({ err: false, text: "Create a project" }); });
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
    expect(screen.queryByText("Create a project")).not.toBeInTheDocument();
  });

  it("keeps widget transcription visible and appends the transcript to the draft", async () => {
    const transcription = deferred<any>();
    vi.mocked(api.transcribeAgentAudio).mockReturnValueOnce(transcription.promise);
    await startWidget();
    fireEvent.click(screen.getByRole("button", { name: "Done speaking — transcribe" }));
    expect(await screen.findByText("Transcribing...")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voice input" })).not.toBeInTheDocument();
    await act(async () => { transcription.resolve({ err: false, text: "Find my LibreTexts project" }); });
    expect(screen.getByRole("textbox", { name: "Ask Benny" })).toHaveValue("Find my LibreTexts project");
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
  });

  it("shows transcription failures in the full chat", async () => {
    vi.mocked(api.transcribeAgentAudio).mockResolvedValueOnce({ err: true, text: "" } as any);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await startWidget();
    fireEvent.click(screen.getByRole("button", { name: "Done speaking — transcribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not transcribe audio");
    log.mockRestore();
  });

  it("lets the user cancel widget transcription without changing the draft", async () => {
    const transcription = deferred<any>();
    vi.mocked(api.transcribeAgentAudio).mockReturnValueOnce(transcription.promise);
    await startWidget();
    fireEvent.click(screen.getByRole("button", { name: "Done speaking — transcribe" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel transcription" }));
    await act(async () => { transcription.resolve({ err: false, text: "Canceled words" }); });
    expect(screen.getByRole("textbox", { name: "Ask Benny" })).toHaveValue("");
  });

  it("shows empty transcripts as no speech instead of submitting a prompt", async () => {
    vi.mocked(api.transcribeAgentAudio).mockResolvedValueOnce({ err: false, text: "  " } as any);
    await startWidget();
    fireEvent.click(screen.getByRole("button", { name: "Done speaking — transcribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("I didn't catch any speech");
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
  });

  it("submits completed minimized speech exactly once", async () => {
    vi.mocked(api.transcribeAgentAudio).mockResolvedValueOnce({ err: false, text: "Find my project" } as any);
    // Keep the agent response pending; this test exercises recording through submission.
    vi.mocked(api.streamLangGraphAgent).mockReturnValueOnce(new Promise(() => {}));
    await startMinimized();
    fireEvent.click(await screen.findByRole("button", { name: "Done speaking — send" }));
    await waitFor(() => expect(api.streamLangGraphAgent).toHaveBeenCalledExactlyOnceWith("Find my project", "voice-session", expect.any(Object), undefined, []));
  });

  it("plays the returned WAV using Marin and releases playback when stopped", async () => {
    const play = vi.fn().mockResolvedValue(undefined);
    const pause = vi.fn();
    const createObjectURL = vi.fn().mockReturnValue("blob:benny-wav");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("Audio", class { play = play; pause = pause; currentTime = 0; });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    const wav = new Blob(["RIFF"], { type: "audio/wav" });
    vi.mocked(api.transcribeAgentAudio).mockResolvedValueOnce({ err: false, text: "Hello" } as any);
    vi.mocked(api.streamLangGraphAgent).mockResolvedValueOnce({ err: false, response: "Hi there!", sources: [] } as any);
    vi.mocked(api.speakAgentText).mockResolvedValueOnce(wav);
    await startMinimized();
    fireEvent.click(await screen.findByRole("button", { name: "Done speaking — send" }));
    await waitFor(() => expect(play).toHaveBeenCalledOnce());
    expect(api.speakAgentText).toHaveBeenCalledWith("Hi there!", "marin", undefined, expect.any(AbortSignal));
    expect(createObjectURL).toHaveBeenCalledWith(wav);
    fireEvent.click(screen.getByRole("button", { name: "Stop audio" }));
    expect(pause).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:benny-wav");
  });

  it("aborts pending speech generation when stopped", async () => {
    vi.mocked(api.transcribeAgentAudio).mockResolvedValueOnce({ err: false, text: "Hello" } as any);
    vi.mocked(api.streamLangGraphAgent).mockResolvedValueOnce({ err: false, response: "Hi there!", sources: [] } as any);
    vi.mocked(api.speakAgentText).mockReturnValueOnce(new Promise(() => {}));
    await startMinimized();
    fireEvent.click(await screen.findByRole("button", { name: "Done speaking — send" }));
    await waitFor(() => expect(api.speakAgentText).toHaveBeenCalledOnce());
    const signal = vi.mocked(api.speakAgentText).mock.calls[0][3];
    fireEvent.click(screen.getByRole("button", { name: "Stop audio" }));
    expect(signal?.aborted).toBe(true);
  });

  it("does not transcribe partial audio emitted after a recorder error", async () => {
    await startWidget();
    await act(async () => { MockRecorder.instances[0].onerror?.(); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Microphone recording failed");
    expect(api.transcribeAgentAudio).not.toHaveBeenCalled();
  });

  it("discards the final recorder chunk on unmount", async () => {
    await startMinimized();
    await screen.findByRole("button", { name: "Done speaking — send" });
    await act(async () => { cleanup(); });
    expect(stopTrack).toHaveBeenCalled();
    expect(api.transcribeAgentAudio).not.toHaveBeenCalled();
  });
});


describe("Benny screen-sharing availability", () => {
  async function openChat() {
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
  }

  it("hides sharing when the administrator has disconnected access", async () => {
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: false } });
    await openChat();
    await waitFor(() => expect(screen.queryByRole("button", { name: /screen.sharing|share current screen|sharing screen/i })).not.toBeInTheDocument());
    expect(extractCurrentScreenContext).not.toHaveBeenCalled();
  });

  it("turns off active sharing on disconnect and requires opt-in after reconnect", async () => {
    await openChat();
    fireEvent.click(await screen.findByRole("button", { name: "Share current screen: Off" }));
    expect(screen.getByRole("button", { name: /Sharing screen:/ })).toHaveAttribute("aria-pressed", "true");
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: false } });
    act(() => { window.dispatchEvent(new Event("benny-network-changed")); });
    await waitFor(() => expect(screen.queryByRole("button", { name: /screen.sharing|share current screen|sharing screen/i })).not.toBeInTheDocument());
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: true } });
    act(() => { window.dispatchEvent(new Event("benny-network-changed")); });
    expect(await screen.findByRole("button", { name: "Share current screen: Off" })).toHaveAttribute("aria-pressed", "false");
  });

  it("does not extract or send page contents if access is revoked before sending", async () => {
    await openChat();
    fireEvent.click(await screen.findByRole("button", { name: "Share current screen: Off" }));
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: false } });
    vi.mocked(api.streamLangGraphAgent).mockResolvedValue({ err: false, response: "Screen access is disabled.", sources: [] } as any);
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "What is on this page?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(api.streamLangGraphAgent).toHaveBeenCalled());
    expect(vi.mocked(api.streamLangGraphAgent).mock.calls[0][3]).toBeUndefined();
    expect(extractCurrentScreenContext).not.toHaveBeenCalled();
  });

  it("sends the page snapshot when sharing is opted in and access remains enabled", async () => {
    const snapshot = { pathname: "/insights", pageTitle: "Insights", visibleText: "Visible page" };
    vi.mocked(extractCurrentScreenContext).mockReturnValue(snapshot);
    vi.mocked(api.streamLangGraphAgent).mockResolvedValue({ err: false, response: "This is Insights.", sources: [] } as any);
    await openChat();
    fireEvent.click(await screen.findByRole("button", { name: "Share current screen: Off" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "What is on this page?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(api.streamLangGraphAgent).toHaveBeenCalled());
    expect(vi.mocked(api.streamLangGraphAgent).mock.calls[0][3]).toEqual(snapshot);
    expect(extractCurrentScreenContext).toHaveBeenCalledOnce();
  });

  it("keeps sharing unavailable when the access check fails", async () => {
    vi.mocked(api.getAgentCapabilities).mockRejectedValue(new Error("Offline"));
    await openChat();
    expect(await screen.findByRole("button", { name: /could not check access/ })).toBeDisabled();
  });

  it("also hides the minimized voice screen-sharing control", async () => {
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: false } });
    await startMinimized();
    await waitFor(() => expect(screen.queryByRole("button", { name: /screen.sharing|share current screen|sharing screen/i })).not.toBeInTheDocument());
  });
});


describe("Benny action approval card", () => {
  const approval = { id: "approval-1", status: "pending", expiresAt: new Date(Date.now() + 1_800_000).toISOString(), actions: [{ toolName: "projects_create_project", serverName: "Projects MCP", intent: "Create Biology", parameters: { title: "Biology", visibility: "private" } }] };
  async function openPending(card = approval) {
    vi.mocked(api.getAgentSessions).mockResolvedValue({ err: false, sessions: [{ sessionId: "pending-session", title: "Create", updatedAt: new Date().toISOString(), messages: [{ role: "user", content: "Create Biology privately" }, { role: "agent", content: "Review this action.", approval: card }] }] } as any);
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
    await screen.findByRole("region", { name: "Action approval" });
  }
  it("keeps pending cards active while allowing questions", async () => {
    vi.mocked(api.streamLangGraphAgent).mockResolvedValue({ err: false, response: "Only the project title will change.", sources: [], steps: [] } as any);
    await openPending();
    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    expect(screen.getByText("Biology")).toBeVisible();
    expect(screen.getByText("private")).toBeVisible();
    expect(screen.getByText(/Changes awaiting approval. You can ask questions/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "What will this change?" } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Only the project title will change.");
    expect(api.streamLangGraphAgent).toHaveBeenCalledOnce();
    expect(api.resolveAgentApproval).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });
  it("allows sending a new request when a restored pending card has expired", async () => {
    vi.mocked(api.streamLangGraphAgent).mockReturnValueOnce(new Promise(() => {}));
    await openPending({ ...approval, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(screen.getByText("Approval expired. Ask Benny to refresh this proposal.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Try again" } });
    const send = screen.getByRole("button", { name: "Send message" });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(api.streamLangGraphAgent).toHaveBeenCalledExactlyOnceWith("Try again", "pending-session", expect.any(Object), undefined, []));
    expect(api.resolveAgentApproval).not.toHaveBeenCalled();
  });
  it("replaces an old card from a chat revision and keeps only the new approval active", async () => {
    const next = { ...approval, id: "approval-2", actions: [{ ...approval.actions[0], intent: "Create Physics", parameters: { title: "Physics", visibility: "private" } }] };
    vi.mocked(api.streamLangGraphAgent).mockImplementationOnce(async (_query, _session, callbacks) => {
      callbacks?.onApprovalUpdate?.({ approval: { ...approval, status: "superseded" } } as any);
      return { err: false, response: "Review Physics instead.", approval: next, sources: [], steps: [] } as any;
    });
    await openPending();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Use Physics instead" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Review Physics instead.");
    expect(screen.getByText("Replaced by an updated request")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
    expect(api.resolveAgentApproval).not.toHaveBeenCalled();
  });
  it("brings the approval to the latest reply with one active card", async () => {
    const moved = { ...approval, id: "moved-approval" };
    vi.mocked(api.streamLangGraphAgent).mockImplementationOnce(async (_query, _session, callbacks) => {
      callbacks?.onApprovalUpdate?.({ approval: { ...approval, status: "moved" } } as any);
      return { err: false, response: "Here is the approval again.", approval: moved, sources: [], steps: [] } as any;
    });
    await openPending();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Show the approval again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Here is the approval again.");
    expect(screen.getByText("Approval moved to a newer message")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
    vi.mocked(api.resolveAgentApproval).mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.resolveAgentApproval).toHaveBeenCalledWith("moved-approval", true, expect.any(Object)));
  });
  it("does not resurrect a superseded card when generating its replacement fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(api.streamLangGraphAgent).mockImplementationOnce(async (_query, _session, callbacks) => {
      callbacks?.onApprovalUpdate?.({ approval: { ...approval, status: "superseded" } } as any);
      throw new Error("Connection lost after invalidation");
    });
    try {
      await openPending();
      fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Use Physics instead" } });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      await screen.findByText(/I couldn't reach the Benny agent backend/);
      expect(screen.getByText("Replaced by an updated request")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
      expect(screen.queryByText(/Changes awaiting approval. You can ask questions/)).not.toBeInTheDocument();
    } finally { log.mockRestore(); }
  });
  it("keeps chat available and disables the card when approval expires", async () => {
    await openPending({ ...approval, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Next request" } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    vi.useFakeTimers();
    try {
      // Focus refresh installs the deadline timer under the fake clock.
      act(() => window.dispatchEvent(new Event("focus")));
      await act(async () => { await vi.advanceTimersByTimeAsync(60_001); });
      expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /Awaiting approval/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/Changes awaiting approval. You can ask questions/)).not.toBeInTheDocument();
      expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
      expect(api.resolveAgentApproval).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("Yes submits only the approval ID and choice and disables double clicks", async () => {
    const result = deferred<any>();
    vi.mocked(api.resolveAgentApproval).mockReturnValue(result.promise);
    await openPending();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByRole("button", { name: "Processing…" })).toBeDisabled();
    expect(api.resolveAgentApproval).toHaveBeenCalledExactlyOnceWith("approval-1", true, { onChecklist: expect.any(Function), onStatus: expect.any(Function), onStep: expect.any(Function) });
    const callbacks = vi.mocked(api.resolveAgentApproval).mock.calls[0][2]!;
    act(() => {
      callbacks.onStatus?.("Applying approved changes…");
      callbacks.onStep?.({ stepNumber: 99, toolType: "invoke_tools", title: "Executed project update", toolName: "projects_update_project_text", status: "completed" });
    });
    expect(screen.getAllByText("Applying approved changes…").length).toBeGreaterThan(0);
    expect(screen.getByText("Executed project update")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Processing…" })).toBeDisabled();
    await act(async () => result.resolve({ err: false, response: "Created Biology.", sources: [], steps: [] }));
    expect(await screen.findByText("Created Biology.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Action approval" })).not.toBeInTheDocument();
  });
  it("No removes the card without sending another agent prompt", async () => {
    vi.mocked(api.resolveAgentApproval).mockResolvedValue({ err: false, response: "Cancelled.", approval: { ...approval, status: "rejected" }, sources: [], steps: [] });
    await openPending();
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(screen.getByText("Cancelled.")).toBeInTheDocument());
    expect(api.resolveAgentApproval).toHaveBeenCalledWith("approval-1", false, { onChecklist: expect.any(Function), onStatus: expect.any(Function), onStep: expect.any(Function) });
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
  });
});


describe("Benny suspension", () => {
  it("explains suspension, disables sending and voice, and recovers on an access refresh", async () => {
    vi.mocked(api.getAgentCapabilities).mockRejectedValue({ response: { data: { code: "BENNY_ACCESS_SUSPENDED" } } });
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your Benny access has been suspended");
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Hello" } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Voice input" })).toBeDisabled();
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: true } });
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled());
    expect(screen.queryByText(/Your Benny access has been suspended/)).not.toBeInTheDocument();
  });
  it("handles suspension after the widget was already open without calling it a network error", async () => {
    vi.mocked(api.streamLangGraphAgent).mockRejectedValue({ code: "BENNY_ACCESS_SUSPENDED" });
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Voice input" })).toBeEnabled());
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your Benny access has been suspended");
    expect(api.streamLangGraphAgent).toHaveBeenCalledOnce();
    expect(screen.queryByText(/I couldn't reach the Benny agent backend/)).not.toBeInTheDocument();
  });
});


describe("Benny attachments and support", () => {
  it("sends only attachment metadata in the model request", async () => {
    vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: true }, attachments: { enabled: true, beta: true } });
    vi.mocked(api.streamLangGraphAgent).mockResolvedValue({ err: false, response: "Which project?", sources: [] } as any);
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Ask Benny" })).toBeEnabled());
    const file = new File(["NEVER SEND THIS BOOK BODY"], "chemistry.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Choose attachments"), { target: { files: [file] } });
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Attach this to Biology" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Which project?");
    const args = vi.mocked(api.streamLangGraphAgent).mock.calls[0];
    expect(args[4]).toEqual([{ id: expect.any(String), name: "chemistry.pdf", size: file.size, type: "application/pdf" }]);
    expect(JSON.stringify(args)).not.toContain("NEVER SEND THIS BOOK BODY");
    expect(localStorage.getItem("benny_agent_sessions_voice-test")).not.toContain("NEVER SEND THIS BOOK BODY");
    expect(screen.getByRole("list", { name: "Message attachments" })).toHaveTextContent("chemistry.pdf");
    expect(screen.queryByRole("button", { name: "Remove chemistry.pdf" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 file available in this conversation" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "The biology project I own" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(api.streamLangGraphAgent).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.streamLangGraphAgent).mock.calls[1][4]).toEqual(args[4]);
    expect(screen.getAllByRole("list", { name: "Message attachments" })).toHaveLength(1);

  });
  it("shows a dismissible support suggestion after thumbs down without submitting a ticket", async () => {
    vi.mocked(api.getAgentSessions).mockResolvedValue({ err: false, sessions: [{ sessionId: "feedback-session", title: "Help", messages: [{ role: "agent", content: "An answer", timestamp: new Date().toISOString() }] }] } as any);
    vi.mocked(api.recordAgentMessageFeedback).mockResolvedValue({ err: false } as any);
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
    fireEvent.click(await screen.findByRole("button", { name: "Unhelpful response" }));
    expect(await screen.findByText(/Didn't get a useful answer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Contact support" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByText(/Didn't get a useful answer/)).not.toBeInTheDocument();
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
  });
});

it("hides the attachment beta and ignores upload cards while ordinary chat stays available", async () => {
  vi.mocked(api.getAgentCapabilities).mockResolvedValue({ err: false, screenSharing: { enabled: true }, attachments: { enabled: false, beta: true } });
  vi.mocked(api.streamLangGraphAgent).mockResolvedValue({ err: false, response: "Use the regular upload page.", sources: [], attachmentAction: { label: "Upload to Assets", attachments: [] } } as any);
  render(<MemoryRouter><ChatBot /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
  await screen.findByRole("button", { name: "Share current screen: Off" });
  expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Choose attachments")).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Can you upload?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Use the regular upload page.");
  expect(screen.queryByRole("region", { name: "File action approval" })).not.toBeInTheDocument();
  expect(vi.mocked(api.streamLangGraphAgent).mock.calls[0][4]).toEqual([]);
});

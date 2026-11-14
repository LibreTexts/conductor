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
  transcribeAgentAudio: vi.fn(), streamLangGraphAgent: vi.fn(), speakAgentText: vi.fn(),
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
    await waitFor(() => expect(api.streamLangGraphAgent).toHaveBeenCalledExactlyOnceWith("Find my project", "voice-session", expect.any(Object), undefined));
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
  async function openPending() {
    vi.mocked(api.getAgentSessions).mockResolvedValue({ err: false, sessions: [{ sessionId: "pending-session", title: "Create", updatedAt: new Date().toISOString(), messages: [{ role: "user", content: "Create Biology privately" }, { role: "agent", content: "Review this action.", approval }] }] } as any);
    render(<MemoryRouter><ChatBot /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Open Benny AI Agent" }));
    await screen.findByRole("region", { name: "Action approval" });
  }
  it("restores pending cards and blocks new messages until resolved", async () => {
    await openPending();
    expect(screen.getByText("Biology")).toBeInTheDocument();
    expect(screen.getByText("private")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Benny" }), { target: { value: "Another request" } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
  });
  it("Yes submits only the approval ID and choice and disables double clicks", async () => {
    const result = deferred<any>();
    vi.mocked(api.resolveAgentApproval).mockReturnValue(result.promise);
    await openPending();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByRole("button", { name: "Processing…" })).toBeDisabled();
    expect(api.resolveAgentApproval).toHaveBeenCalledExactlyOnceWith("approval-1", true);
    await act(async () => result.resolve({ err: false, response: "Created Biology.", sources: [], steps: [] }));
    expect(await screen.findByText("Created Biology.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Action approval" })).not.toBeInTheDocument();
  });
  it("No removes the card without sending another agent prompt", async () => {
    vi.mocked(api.resolveAgentApproval).mockResolvedValue({ err: false, response: "Cancelled.", approval: { ...approval, status: "rejected" }, sources: [], steps: [] });
    await openPending();
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(await screen.findByText("Cancelled.")).toBeInTheDocument();
    expect(api.resolveAgentApproval).toHaveBeenCalledWith("approval-1", false);
    expect(api.streamLangGraphAgent).not.toHaveBeenCalled();
  });
});

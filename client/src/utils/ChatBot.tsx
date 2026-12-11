import { ChatDraft, useChatDraft } from "../components/ai-elements/chat-draft";
import { AgentChecklist } from "../components/ai-elements/agent-checklist";
import { AgentAttachmentPicker, AgentAttachmentConfirmation, type SelectedAgentFile } from "../components/ai-elements/agent-attachments";
import React, { useState, useEffect, useRef, useCallback } from "react";
import { useLocation } from "react-router-dom";
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  Heading,
  IconButton,
  Input,
  Link,
  Spinner,
  Stack,
  Text,
} from "@libretexts/davis-react";
import {
  IconAdjustmentsHorizontal,
  IconBook,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconDeviceDesktop,
  IconDeviceDesktopOff,
  IconExternalLink,
  IconMaximize,
  IconMenu2,
  IconMessagePlus,
  IconMicrophone,
  IconMicrophoneOff,
  IconPlayerPlayFilled,
  IconPlayerStopFilled,
  IconPlus,
  IconSend,
  IconSparkles,
  IconThumbDown,
  IconThumbDownFilled,
  IconThumbUp,
  IconThumbUpFilled,
  IconTrash,
  IconVolume,
  IconWorld,
  IconX,
} from "@tabler/icons-react";
import { AgentMarkdown } from "../components/ai-elements/agent-markdown";
import api, { type AgentChecklist as Checklist, type AgentApprovalCard, type AgentApprovalUpdate, type AgentAttachmentAction, type AgentAttachment } from "../api";
import { useTypedSelector } from "../state/hooks";
import { extractCurrentScreenContext } from "./screenContextExtractor";
import "./ChatBot.css";
import { ChainOfThought, Confirmation } from "../components/ai-elements/benny-execution";
import { ConversationScroll } from "../components/ai-elements/conversation-scroll";
import { useDraggableLauncher } from "./useDraggableLauncher";
import { isPendingApproval, useApprovalClock } from "./approvalExpiry";

interface AgentSource {
  number: number;
  title: string;
  url: string;
  source: "kb" | "web";
}

interface AgentExecutionStep {
  stepNumber: number;
  toolType: string;
  title: string;
  serverName?: string;
  toolName?: string;
  input?: Record<string, any>;
  outputPreview?: string;
  durationMs?: number;
  status: "completed" | "error";
}

interface AgentTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface Message {
  checklist?: Checklist;
  attachments?: AgentAttachment[];
  approval?: AgentApprovalCard;
  role: "user" | "agent";
  content: string;
  feedback?: "up" | "down" | null;
  durationMs?: number;
  tokenUsage?: AgentTokenUsage;
  steps?: AgentExecutionStep[];
  sources?: AgentSource[];
  timestamp?: string;
}

interface SavedChatSession {
  sessionId: string;
  title: string;
  is_deleted?: boolean;
  updatedAt: string;
  messages: Message[];
}

interface QuickVoiceState {
  status: "connecting" | "listening" | "transcribing" | "processing" | "answered";
  transcript: string;
  answer?: string;
  sources?: AgentSource[];
}

interface OpenAIVoiceOption {
  id: string;
  name: string;
  voice: string;
  desc: string;
  styleInstructions?: string;
}

const OPENAI_VOICES: OpenAIVoiceOption[] = [
  { id: "ash", name: "Ash", voice: "ash", desc: "Warm & conversational" },
  { id: "coral", name: "Coral", voice: "coral", desc: "Bright & friendly" },
  { id: "sage", name: "Sage", voice: "sage", desc: "Calm & academic" },
  { id: "marin", name: "Marin", voice: "marin", desc: "Crisp & expressive" },
  { id: "cedar", name: "Cedar", voice: "cedar", desc: "Grounded & natural" },
  { id: "ballad", name: "Ballad", voice: "ballad", desc: "Expressive & smooth" },
  { id: "verse", name: "Verse", voice: "verse", desc: "Natural & dynamic" },
  { id: "alloy", name: "Alloy", voice: "alloy", desc: "Neutral & balanced" },
  { id: "shimmer", name: "Shimmer", voice: "shimmer", desc: "Gentle & welcoming" },
  { id: "echo", name: "Echo", voice: "echo", desc: "Soft & steady" },
  {
    id: "ash_mentor",
    name: "Benny Mentor",
    voice: "ash",
    desc: "Patient academic guide",
    styleInstructions:
      "Speak like a patient, encouraging university professor explaining concepts clearly and warmly.",
  },
  {
    id: "coral_energetic",
    name: "Coral Energetic",
    voice: "coral",
    desc: "Fast & enthusiastic",
    styleInstructions:
      "Speak with upbeat enthusiasm, brisk pacing, and cheerful energy like a helpful peer tutor.",
  },
  {
    id: "sage_concise",
    name: "Sage Executive",
    voice: "sage",
    desc: "Crisp & direct assistant",
    styleInstructions:
      "Speak in a calm, composed, articulate, and concise manner with zero filler.",
  },
];

const VOICE_SAMPLE_TEXT =
  "Hi! I'm Benny, your AI assistant on LibreTexts Conductor. How can I help you today?";

const BENNY_AVATAR_URL = "/benny-owl.png";
const BENNY_FALLBACK_URL =
  "https://cdn.libretexts.net/Images/benny-conductor-mascot.png";

const SUGGESTED_PROMPTS = [
  "Create a new project and add a file",
  "How do I invite team members to my project?",
  "Make my project files private to the team",
];

const PREFERRED_RECORDER_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
];

function getPreferredRecorderMimeType(): string | undefined {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return undefined;
  }
  return PREFERRED_RECORDER_MIME_TYPES.find((candidate) =>
    MediaRecorder.isTypeSupported(candidate)
  );
}

function getRecordingFilename(mimeType: string): string {
  return mimeType.toLowerCase().includes("mp4")
    ? "recording.mp4"
    : "recording.webm";
}

/**
 * Converts literal Unicode `•` bullets (both line-leading and inline after sentences)
 * into standard CommonMark `- ` list items so `<AgentMarkdown>` renders each bullet on its own line.
 */
function normalizeAgentMarkdown(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/([.!?:)])[ \t]*•[ \t]+/g, "$1\n- ")
    .replace(/(^|\n)[ \t]*•[ \t]+/g, "$1- ");
}

const ChatBot: React.FC = () => {
  const location = useLocation();
  const userUUID = useTypedSelector((state) => state.user?.uuid) || "guest";
  const verifiedInstructor = useTypedSelector(
    (state) => state.user?.verifiedInstructor === true
  );
  const isSuperAdmin = useTypedSelector(
    (state) => state.user?.isSuperAdmin === true
  );
  const storageKey = `benny_agent_sessions_${userUUID}`;
  const activeSessionKey = `benny_agent_active_session_${userUUID}`;

  const [isOpen, setIsOpen] = useState(false);
  const launcher = useDraggableLauncher(!isOpen);
  const [activePanel, setActivePanel] = useState<"chat" | "history" | "voices">(
    "chat"
  );
  const [sessions, setSessions] = useState<SavedChatSession[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const draft = useChatDraft();
  const setInput = draft.set;
  const [selectedFiles, setSelectedFiles] = useState<SelectedAgentFile[]>([]);
  const conversationFiles = useRef(new Map<string, SelectedAgentFile[]>());
  useEffect(() => { conversationFiles.current.clear(); setSelectedFiles([]); }, [userUUID]);
  const [attachmentsEnabled, setAttachmentsEnabled] = useState(false);
  const [attachmentAction, setAttachmentAction] = useState<AgentAttachmentAction>();
  const [uploadBusy, setUploadBusy] = useState(false);
  const [showSupportHelp, setShowSupportHelp] = useState(false);
  const [sessionId, setSessionId] = useState<string>("");
  useEffect(() => { if (sessionId) conversationFiles.current.set(sessionId, selectedFiles); }, [sessionId, selectedFiles]);

  const currentSessionRef = useRef(sessionId);
  currentSessionRef.current = sessionId;
  const [loading, setLoading] = useState(false);
  const [resolvingApproval, setResolvingApproval] = useState<string | null>(null);
  const [approvalProgress, setApprovalProgress] = useState("");
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const approvalNow = useApprovalClock(messages.map(message => message.approval));
  const hasPendingApproval = messages.some(message => isPendingApproval(message.approval, approvalNow));
  const [creatingSession, setCreatingSession] = useState(false);

  // Voice & Quick-Voice (minimized mascot mode) state
  const [isConnectingMic, setIsConnectingMic] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceMode, setVoiceMode] = useState<"widget" | "minimized" | null>(
    null
  );
  const [quickVoice, setQuickVoice] = useState<QuickVoiceState | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingMessageIdx, setSpeakingMessageIdx] = useState<number | null>(
    null
  );
  const [copiedMessageIdx, setCopiedMessageIdx] = useState<number | null>(null);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(
    null
  );
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>(
    () => {
      const saved = localStorage.getItem("benny_voice_id");
      return OPENAI_VOICES.some((option) => option.id === saved) ? saved! : "marin";
    }
  );
  const [liveChecklist, setLiveChecklist] = useState<Checklist>();
  const liveChecklistRef = useRef<Checklist>();
  const [liveSteps, setLiveSteps] = useState<AgentExecutionStep[]>([]);
  const [liveStatus, setLiveStatus] = useState<string>("");
  // Default OFF so zero screen tokens are ever sent unless the instructor opts in
  const [shareScreen, setShareScreen] = useState<boolean>(false);
  const [screenAccess, setScreenAccess] = useState<"checking" | "enabled" | "disabled" | "error">("checking");
  const [bennySuspended, setBennySuspended] = useState(false);
  const [suspensionReason, setSuspensionReason] = useState("Your Benny access has been suspended by a LibreTexts administrator. Contact support for help.");
  const screenAccessRequestRef = useRef(0);
  const refreshScreenAccess = useCallback(async () => {
    const requestId = ++screenAccessRequestRef.current;
    let status: "enabled" | "disabled" | "error" = "error";
    let suspended: boolean | undefined;
    let filesEnabled = false;
    try {
      const result = await api.getAgentCapabilities();
      if (!result.err) { filesEnabled = result.attachments?.enabled === true; status = result.screenSharing.enabled ? "enabled" : "disabled"; suspended = false; }
    } catch (error: any) {
      if (error?.response?.data?.code === "BENNY_ACCESS_SUSPENDED") { suspended = true; if (requestId === screenAccessRequestRef.current) setSuspensionReason(error.response.data.errMsg || "Your Benny access has been suspended. Contact support for help."); }
      // Keep page contents private when availability cannot be verified.
    }
    if (requestId !== screenAccessRequestRef.current) return false;
    if (suspended !== undefined) setBennySuspended(suspended);
    setScreenAccess(status);
    setAttachmentsEnabled(filesEnabled);
    if (!filesEnabled) { setSelectedFiles([]); setAttachmentAction(undefined); conversationFiles.current.clear(); }
    if (status !== "enabled") setShareScreen(false);
    return status === "enabled";
  }, []);
  const screenAccessMessage = screenAccess === "checking"
    ? "Checking screen-sharing availability…"
    : screenAccess === "disabled"
      ? "Screen sharing unavailable — disabled by an administrator"
      : screenAccess === "error"
        ? "Screen sharing unavailable — could not check access"
        : "";

  useEffect(() => {
    if (!verifiedInstructor || (!isOpen && !quickVoice)) return;
    void refreshScreenAccess();
    const refresh = () => { void refreshScreenAccess(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("benny-network-changed", refresh);
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      ++screenAccessRequestRef.current;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("benny-network-changed", refresh);
    };
  }, [verifiedInstructor, isOpen, Boolean(quickVoice), refreshScreenAccess]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const voiceRequestIdRef = useRef(0);
  const voiceBusyRef = useRef(false);
  const transcriptionAbortRef = useRef<AbortController | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const audioCacheRef = useRef<Map<string, Blob>>(new Map());
  const speechRequestIdRef = useRef<number>(0);
  const speechAbortRef = useRef<AbortController | null>(null);

  // Load non-deleted sessions (from MongoDB + localStorage fallback)
  useEffect(() => {
    if (!verifiedInstructor) return;
    let cancelled = false;

    const loadSessions = async () => {
      try {
        const raw = localStorage.getItem(storageKey);
        const localParsed: SavedChatSession[] = raw ? JSON.parse(raw) : [];
        const visibleLocal = localParsed.filter(
          (s) => !s.is_deleted && s.messages && s.messages.length > 0
        );

        // Hydrate from server MongoDB (where is_deleted = false and messages.length > 0) if authenticated
        try {
          const serverRes = await api.getAgentSessions();
          if (!cancelled && !serverRes.err && Array.isArray(serverRes.sessions)) {
            const serverSessions = serverRes.sessions.filter(
              (s) => !s.is_deleted && s.messages && s.messages.length > 0
            );
            // Merge any local-only unsynced sessions that aren't marked deleted
            const serverIds = new Set(serverSessions.map((s) => s.sessionId));
            const merged = [
              ...serverSessions,
              ...visibleLocal.filter((s) => !serverIds.has(s.sessionId)),
            ];
            setSessions(merged);
            localStorage.setItem(storageKey, JSON.stringify(merged));

            const savedActiveId = localStorage.getItem(activeSessionKey);
            const activeMatch = savedActiveId
              ? merged.find((s) => s.sessionId === savedActiveId)
              : merged[0];
            if (activeMatch) {
              setSessionId(activeMatch.sessionId);
              setMessages(activeMatch.messages);
            }
            return;
          }
        } catch {}

        if (cancelled) return;
        setSessions(visibleLocal);

        const savedActiveId = localStorage.getItem(activeSessionKey);
        if (savedActiveId) {
          const found = visibleLocal.find((s) => s.sessionId === savedActiveId);
          if (found) {
            setSessionId(found.sessionId);
            setMessages(found.messages);
            return;
          }
        }
        if (visibleLocal.length > 0) {
          setSessionId(visibleLocal[0].sessionId);
          setMessages(visibleLocal[0].messages);
        } else {
          setSessionId("");
          setMessages([]);
        }
      } catch (err) {
        console.error("Failed to load saved Benny sessions:", err);
      } finally {
        if (!cancelled) setSessionsLoaded(true);
      }
    };

    loadSessions();
    return () => {
      cancelled = true;
    };
  }, [storageKey, activeSessionKey]);

  // Ensure a session exists when widget opens or when quick-voice is triggered
  useEffect(() => {
    if (sessionsLoaded && (isOpen || quickVoice) && !sessionId && !creatingSession) {
      createNewSession(false);
    }
  }, [isOpen, quickVoice, sessionId, sessionsLoaded]);

  // Clean up audio recording & playback on unmount
  useEffect(() => {
    return () => {
      voiceRequestIdRef.current++;
      transcriptionAbortRef.current?.abort();
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      cleanupAudioStream();
      stopSpeaking();
    };
  }, []);

  const cleanupAudioStream = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
  };

  const handleSelectVoice = (option: OpenAIVoiceOption) => {
    setSelectedVoiceId(option.id);
    localStorage.setItem("benny_voice_id", option.id);
  };

  const getActiveVoiceOption = (overrideId?: string): OpenAIVoiceOption => {
    // Non-superadmins always use "marin"
    if (!isSuperAdmin) {
      return (
        OPENAI_VOICES.find((v) => v.id === "marin") || OPENAI_VOICES[0]
      );
    }
    const id = overrideId || selectedVoiceId;
    return (
      OPENAI_VOICES.find((v) => v.id === id) ||
      OPENAI_VOICES.find((v) => v.id === "marin") ||
      OPENAI_VOICES[0]
    );
  };

  /**
   * Natural OpenAI (`gpt-realtime-2.1-mini`) playback with RAM cache and request-ID concurrency guard.
   */
  const speakResponse = async (
    text: string,
    overrideVoiceId?: string,
    messageIdx?: number
  ) => {
    stopSpeaking();
    if (bennySuspended || !text.trim()) return;
    setVoiceError(null);

    const requestId = ++speechRequestIdRef.current;
    const controller = new AbortController();
    speechAbortRef.current = controller;
    const option = getActiveVoiceOption(overrideVoiceId);

    try {
      setIsSpeaking(true);
      if (typeof messageIdx === "number") {
        setSpeakingMessageIdx(messageIdx);
      }
      if (overrideVoiceId) {
        setPreviewingVoiceId(overrideVoiceId);
      }

      const conciseText =
        text.length > 650 ? text.slice(0, 650) + "..." : text;

      const cacheKey = `openai:${option.id}:${conciseText}`;
      let audioBlob = audioCacheRef.current.get(cacheKey);

      if (!audioBlob) {
        audioBlob = await api.speakAgentText(
          conciseText,
          option.voice,
          option.styleInstructions,
          controller.signal
        );
        if (requestId !== speechRequestIdRef.current) return;
        // WAV uses more memory than MP3; keep a small, bounded playback cache.
        if (audioCacheRef.current.size >= 8) {
          const oldest = audioCacheRef.current.keys().next().value;
          if (oldest) audioCacheRef.current.delete(oldest);
        }
        audioCacheRef.current.set(cacheKey, audioBlob);
      }

      if (requestId !== speechRequestIdRef.current) {
        return;
      }

      const url = URL.createObjectURL(audioBlob);
      audioUrlRef.current = url;

      const audio = new Audio(url);
      audioPlayerRef.current = audio;

      audio.onended = () => {
        if (requestId === speechRequestIdRef.current) {
          setIsSpeaking(false);
          setSpeakingMessageIdx(null);
          setPreviewingVoiceId(null);
        }
        if (audioUrlRef.current === url) {
          URL.revokeObjectURL(url);
          audioUrlRef.current = null;
        }
      };
      audio.onerror = () => {
        if (requestId === speechRequestIdRef.current) {
          stopSpeaking();
          setVoiceError("Could not play Benny’s voice right now. Please try again.");
        }
      };

      await audio.play();
    } catch (err) {
      if (requestId !== speechRequestIdRef.current) return;
      console.error("TTS playback failed:", err);
      stopSpeaking();
      setVoiceError("Could not play Benny’s voice right now. Please try again.");
    }
  };

  const stopSpeaking = () => {
    speechRequestIdRef.current++;
    speechAbortRef.current?.abort();
    speechAbortRef.current = null;
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current.currentTime = 0;
      audioPlayerRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setIsSpeaking(false);
    setSpeakingMessageIdx(null);
    setPreviewingVoiceId(null);
  };

  const persistSessionUpdate = (
    targetSessionId: string,
    updatedMessages: Message[]
  ) => {
    setSessions((prev) => {
      const firstUserMsg = updatedMessages.find(
        (m) => m.role === "user"
      )?.content;
      const title = firstUserMsg
        ? firstUserMsg.length > 48
          ? firstUserMsg.slice(0, 48) + "..."
          : firstUserMsg
        : "New conversation";

      const existingIdx = prev.findIndex(
        (s) => s.sessionId === targetSessionId
      );
      const updatedEntry: SavedChatSession = {
        sessionId: targetSessionId,
        title,
        is_deleted: false,
        updatedAt: new Date().toISOString(),
        messages: updatedMessages,
      };

      const next =
        existingIdx >= 0
          ? [updatedEntry, ...prev.filter((_, idx) => idx !== existingIdx)]
          : [updatedEntry, ...prev];

      const visibleOnly = next.filter((s) => !s.is_deleted);

      try {
        localStorage.setItem(storageKey, JSON.stringify(visibleOnly));
        localStorage.setItem(activeSessionKey, targetSessionId);
      } catch (e) {
        console.error("Failed to save session to localStorage:", e);
      }
      return visibleOnly;
    });
  };

  const ensureSessionId = async (): Promise<string> => {
    if (sessionId && !sessionId.startsWith("local_")) return sessionId;
    try {
      const response = await api.createAgentSession();
      if (!response.err && response.sessionId) {
        setSessionId(response.sessionId);
        localStorage.setItem(activeSessionKey, response.sessionId);
        return response.sessionId;
      }
    } catch {}
    const fallbackId = sessionId || `session_${Date.now()}`;
    setSessionId(fallbackId);
    localStorage.setItem(activeSessionKey, fallbackId);
    return fallbackId;
  };

  const createNewSession = async (cancelVoice = true) => {
    if (uploadBusy) return;
    setAttachmentAction(undefined); setShowSupportHelp(false);
    if (cancelVoice) stopVoiceCapture(true);
    setCreatingSession(true);
    try {
      const response = await api.createAgentSession();
      if (!response.err && response.sessionId) {
        setSessionId(response.sessionId);
        setMessages([]); setSelectedFiles([]);
        setActivePanel("chat");
        localStorage.setItem(activeSessionKey, response.sessionId);
      } else {
        const fallbackId = `session_${Date.now()}`;
        setSessionId(fallbackId);
        setMessages([]); setSelectedFiles([]);
        setActivePanel("chat");
        localStorage.setItem(activeSessionKey, fallbackId);
      }
    } catch (error) {
      console.error("❌ Failed to create session:", error);
      const fallbackId = `session_${Date.now()}`;
      setSessionId(fallbackId);
      setMessages([]); setSelectedFiles([]);
      setActivePanel("chat");
      localStorage.setItem(activeSessionKey, fallbackId);
    } finally {
      setCreatingSession(false);
    }
  };

  const toggleChat = () => {
    stopVoiceCapture(true);
    if (!isOpen) {
      setQuickVoice(null);
    } else {
      stopSpeaking();
    }
    setIsOpen((prev) => !prev);
  };

  const handleSelectSession = (session: SavedChatSession) => {
    if (uploadBusy) return;
    setSelectedFiles(conversationFiles.current.get(session.sessionId) || []); setAttachmentAction(undefined); setShowSupportHelp(false);
    stopVoiceCapture(true);
    setSessionId(session.sessionId);
    setMessages(session.messages);
    localStorage.setItem(activeSessionKey, session.sessionId);
    setActivePanel("chat");
  };

  /**
   * Soft-delete session: marks `is_deleted: true` in MongoDB so it remains stored for analytics,
   * while hiding it from the widget's visible sessions list.
   */
  const handleDeleteSession = async (
    e: React.MouseEvent,
    targetId: string
  ) => {
    e.stopPropagation();
    if (uploadBusy) return;
    conversationFiles.current.delete(targetId);
    if (sessionId === targetId) stopVoiceCapture(true);

    // Mark as soft-deleted in MongoDB for analytics
    try {
      await api.deleteAgentSession(targetId);
    } catch (err) {
      console.error("Failed to soft-delete session on server:", err);
    }

    const visibleRemaining = sessions.filter(
      (s) => s.sessionId !== targetId && !s.is_deleted
    );
    setSessions(visibleRemaining);
    localStorage.setItem(storageKey, JSON.stringify(visibleRemaining));

    if (sessionId === targetId) {
      if (visibleRemaining.length > 0) {
        setSelectedFiles(conversationFiles.current.get(visibleRemaining[0].sessionId) || []); setAttachmentAction(undefined);
        setSessionId(visibleRemaining[0].sessionId);
        setMessages(visibleRemaining[0].messages);
        localStorage.setItem(activeSessionKey, visibleRemaining[0].sessionId);
      } else {
        localStorage.removeItem(activeSessionKey);
        createNewSession();
      }
    }
  };

  const handleApproval = async (approvalId: string, approved: boolean) => {
    if (bennySuspended || resolvingApproval) return;
    setResolvingApproval(approvalId);
    setApprovalProgress(approved ? "Checking approved actions…" : "Cancelling actions…");
    setApprovalError(null);
    const targetSession = sessionId;
    try {
      const result = await api.resolveAgentApproval(approvalId, approved, {
        onStatus: status => {
          if (currentSessionRef.current === targetSession) setApprovalProgress(status);
        },
        onStep: step => {
          if (currentSessionRef.current === targetSession) setMessages(previous => previous.map(message => message.approval?.id === approvalId ? {
            ...message, steps: [...(message.steps || []).filter(existing => existing.stepNumber !== step.stepNumber), step],
          } : message));
        },
        onChecklist: checklist => {
          if (currentSessionRef.current === targetSession) setMessages(previous => previous.map(message => message.approval?.id === approvalId ? { ...message, checklist } : message));
        },
      });
      if (result.err) throw new Error(result.errMsg || "Approval failed");
      const updated = messages.map(message => message.approval?.id === approvalId ? {
        ...message, checklist: result.checklist || message.checklist, content: result.response, sources: result.sources, steps: result.steps,
        durationMs: result.durationMs, timestamp: result.timestamp,
        approval: result.approval || { ...message.approval, status: "approved" as const },
      } : message);
      if (currentSessionRef.current === targetSession) setMessages(updated);
      persistSessionUpdate(targetSession, updated);
    } catch (error: any) {
      if (error?.code === "BENNY_ACCESS_SUSPENDED" || error?.response?.data?.code === "BENNY_ACCESS_SUSPENDED") {
        setBennySuspended(true);
        const reason = error?.response?.data?.errMsg || error?.message || "Benny access is suspended.";
        setSuspensionReason(reason);
        setApprovalError(reason);
        return;
      }
      setApprovalError("Could not confirm the outcome. Reload this conversation to check its status before trying again.");
    } finally {
      setResolvingApproval(null);
      setApprovalProgress("");
      void refreshScreenAccess();
    }
  };

  const sendPrompt = async (
    promptText: string,
    options?: { fromMinimizedVoice?: boolean }
  ) => {
    const trimmed = promptText.trim();
    if (!trimmed || uploadBusy || bennySuspended || loading || resolvingApproval) return;

    const activeId = await ensureSessionId();

    const newAttachments = attachmentsEnabled ? selectedFiles.filter(file => !file.sent).map(file => file.metadata) : [];
    const userMessage: Message = {
      role: "user",
      content: trimmed,
      ...(newAttachments.length ? { attachments: newAttachments } : {}),
      timestamp: new Date().toISOString(),
    };
    setSelectedFiles(previous => previous.map(file => ({ ...file, sent: true })));
    const nextMessagesWithUser = [...messages, userMessage];
    const approvalUpdates = new Map<string, AgentApprovalUpdate>();
    const applyApprovalUpdates = (items: Message[]) => items.map(message => {
      const update = message.approval && approvalUpdates.get(message.approval.id);
      return update ? { ...message, approval: update.approval, ...(update.checklist ? { checklist: update.checklist } : {}) } : message;
    });
    setMessages(nextMessagesWithUser);
    persistSessionUpdate(activeId, nextMessagesWithUser);

    if (options?.fromMinimizedVoice) {
      setQuickVoice({
        status: "processing",
        transcript: trimmed,
      });
    } else {
      setInput("");
    }

    setLoading(true);
    setLiveChecklist(undefined); liveChecklistRef.current = undefined;
    setLiveSteps([]);
    setLiveStatus("Planning request with MCP Navigator...");

    // Only extract the visible DOM snapshot when the user explicitly turned Share Screen ON
    const screenSnapshot = shareScreen && await refreshScreenAccess()
      ? extractCurrentScreenContext()
      : undefined;

    try {
      const response = await api.streamLangGraphAgent(
        trimmed,
        activeId,
        {
          onApprovalUpdate: update => {
            approvalUpdates.set(update.approval.id, update);
            setMessages(current => applyApprovalUpdates(current));
            persistSessionUpdate(activeId, applyApprovalUpdates(nextMessagesWithUser));
          },
          onChecklist: checklist => { liveChecklistRef.current = checklist; setLiveChecklist(checklist); },
          onStatus: (statusText) => {
            setLiveStatus(statusText);
          },
          onStep: (incomingStep) => {
            setLiveSteps((prev) => [...prev, incomingStep]);
          },
        },
        screenSnapshot,
        attachmentsEnabled ? selectedFiles.map(f => f.metadata) : []
      );

      if (!response.err) {
        for (const update of response.approvalUpdates || []) approvalUpdates.set(update.approval.id, update);
        setAttachmentAction(attachmentsEnabled ? response.attachmentAction : undefined);
        const botMessage: Message = {
          role: "agent",
          content: response.response,
          approval: response.approval,
          checklist: response.checklist,
          sources: response.sources,
          steps: response.steps || [],
          durationMs: response.durationMs,
          timestamp: response.timestamp || new Date().toISOString(),
        };
        const finalMessages = applyApprovalUpdates([...nextMessagesWithUser, botMessage]);
        setMessages(finalMessages);
        persistSessionUpdate(activeId, finalMessages);

        if (options?.fromMinimizedVoice && response.approval) {
          setQuickVoice(null);
          setIsOpen(true);
          setActivePanel("chat");
        } else if (options?.fromMinimizedVoice) {
          setQuickVoice({
            status: "answered",
            transcript: trimmed,
            answer: response.response,
            sources: response.sources,
          });
          speakResponse(
            response.response,
            undefined,
            finalMessages.length - 1
          );
        }
      } else {
        throw new Error("Error fetching chatbot response");
      }
    } catch (error: any) {
      console.error("❌ Error sending message:", error);
      const suspended = error?.code === "BENNY_ACCESS_SUSPENDED" || error?.response?.data?.code === "BENNY_ACCESS_SUSPENDED";
      const reason = error?.response?.data?.errMsg || (error?.code === "BENNY_ACCESS_SUSPENDED" ? error.message : undefined) || "Your Benny access has been suspended by a LibreTexts administrator. Contact support for help.";
      if (suspended) { setBennySuspended(true); setSuspensionReason(reason); }
      const fallbackReply = error?.code === "BENNY_CONTEXT_LIMIT" ? "This request is too large for Benny’s context budget. Please split it into smaller requests." : suspended ? reason :
        "I couldn't reach the Benny agent backend right now. Reload this conversation to check its status before trying again; I have not automatically retried your request.";
      const interruptedChecklist = liveChecklistRef.current as Checklist | undefined;
      const errorMessage: Message = {
        role: "agent",
        content: fallbackReply,
        checklist: interruptedChecklist ? { ...interruptedChecklist, items: interruptedChecklist.items.map(item => item.status === "running" ? { ...item, status: "uncertain", detail: "Connection lost. Reload to check the outcome before retrying." } : item) } : undefined,
        timestamp: new Date().toISOString(),
      };
      const finalMessages = applyApprovalUpdates([...nextMessagesWithUser, errorMessage]);
      setMessages(finalMessages);
      persistSessionUpdate(activeId, finalMessages);

      if (options?.fromMinimizedVoice) {
        setQuickVoice({
          status: "answered",
          transcript: trimmed,
          answer: fallbackReply,
        });
        speakResponse(fallbackReply, undefined, finalMessages.length - 1);
      }
    } finally {
      setLoading(false);
      setLiveChecklist(undefined);
      setLiveSteps([]);
      setLiveStatus("");
      void refreshScreenAccess();
    }
  };

  /** Cancel pending permission/transcription too, so late results cannot send a prompt. */
  const stopVoiceCapture = (discard = false) => {
    const recorder = mediaRecorderRef.current;
    if (discard || !recorder) {
      voiceRequestIdRef.current++;
      transcriptionAbortRef.current?.abort();
      transcriptionAbortRef.current = null;
      voiceBusyRef.current = false;
      mediaRecorderRef.current = null;
      setIsConnectingMic(false);
      setIsListening(false);
      setIsTranscribing(false);
      setVoiceMode(null);
      setVoiceError(null);
      if (discard) setQuickVoice(null);
    }
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
    if (discard || !recorder) cleanupAudioStream();
  };

  /** Native browser recording, with manual click-to-stop and no resampling. */
  const startVoiceCapture = async (mode: "widget" | "minimized") => {
    if (bennySuspended || uploadBusy || loading || creatingSession) return;
    if (voiceBusyRef.current) {
      if (isListening || isConnectingMic) stopVoiceCapture(false);
      return;
    }

    stopSpeaking();
    cleanupAudioStream();
    const requestId = ++voiceRequestIdRef.current;
    const isCurrent = () => requestId === voiceRequestIdRef.current;
    voiceBusyRef.current = true;
    setVoiceError(null);
    setVoiceMode(mode);
    setIsConnectingMic(true);
    setIsListening(false);

    const reportError = (message: string) => {
      if (!isCurrent()) return;
      setVoiceError(message);
      if (mode === "minimized") {
        setQuickVoice({ status: "answered", transcript: "", answer: message });
      }
    };
    const finishCapture = () => {
      voiceBusyRef.current = false;
      setIsConnectingMic(false);
      setIsListening(false);
      setIsTranscribing(false);
      setVoiceMode(null);
    };

    if (mode === "minimized") {
      setQuickVoice({ status: "connecting", transcript: "" });
    }

    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        reportError("Voice input is unavailable in this browser. Please use a supported browser on HTTPS.");
        finishCapture();
        return;
      }
      // Browser/device defaults determine sample rate and audio processing.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isCurrent()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;

      const mimeType = getPreferredRecorderMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      const chunks: Blob[] = [];
      let recordingFailed = false;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (isCurrent() && event.data.size > 0) chunks.push(event.data);
      };

      recorder.onerror = () => {
        if (!isCurrent()) return;
        recordingFailed = true;
        // An error can be followed by dataavailable/stop with partial audio.
        reportError("Microphone recording failed. Please try speaking again.");
        stopVoiceCapture(false);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        if (!isCurrent()) return;
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        setIsConnectingMic(false);
        setIsListening(false);

        if (recordingFailed) {
          finishCapture();
          return;
        }
        const resolvedMimeType = recorder.mimeType || mimeType || "audio/webm";
        const audioBlob = new Blob(chunks, { type: resolvedMimeType });
        if (audioBlob.size === 0) {
          reportError("No audio was captured. Please try speaking again.");
          finishCapture();
          return;
        }
        if (audioBlob.size > 25 * 1024 * 1024) {
          reportError("This recording is too large. Please try a shorter recording.");
          finishCapture();
          return;
        }

        setIsTranscribing(true);
        if (mode === "minimized") {
          setQuickVoice({ status: "transcribing", transcript: "Transcribing..." });
        }
        const controller = new AbortController();
        transcriptionAbortRef.current = controller;
        try {
          const res = await api.transcribeAgentAudio(
            audioBlob,
            getRecordingFilename(resolvedMimeType),
            controller.signal
          );
          if (!isCurrent()) return;
          if (res.err) throw new Error("Transcription failed");
          const transcribed = res.text?.trim() || "";
          if (!transcribed) {
            reportError("I didn't catch any speech. Please try speaking again.");
            return;
          }

          if (mode === "widget") {
            setInput((prev) => (prev ? `${prev} ${transcribed}` : transcribed));
          } else {
            await sendPrompt(transcribed, { fromMinimizedVoice: true });
          }
        } catch (err) {
          if (!isCurrent()) return;
          console.error("OpenAI transcription failed:", err);
          reportError("Could not transcribe audio right now. Please try speaking again.");
        } finally {
          if (isCurrent()) {
            transcriptionAbortRef.current = null;
            finishCapture();
          }
        }
      };

      recorder.start();
      setIsConnectingMic(false);
      setIsListening(true);
      if (mode === "minimized") {
        setQuickVoice({ status: "listening", transcript: "" });
      }
    } catch (err) {
      if (!isCurrent()) return;
      cleanupAudioStream();
      mediaRecorderRef.current = null;
      console.error("Microphone permission or device error:", err);
      const denied = err instanceof DOMException && err.name === "NotAllowedError";
      reportError(denied
        ? "Please allow microphone permissions in your browser to speak with Benny."
        : "Could not start your microphone. Check that it is connected and available, then try again.");
      finishCapture();
    }
  };

  const handleSendMessage = () => {
    stopVoiceCapture(true);
    sendPrompt(draft.get());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const visibleSessions = sessions.filter(
    (s) => !s.is_deleted && s.messages && s.messages.length > 0
  );
  const currentVoiceName = getActiveVoiceOption().name;

  const handleCopyMessage = async (content: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMessageIdx(idx);
      setTimeout(() => {
        setCopiedMessageIdx((prev) => (prev === idx ? null : prev));
      }, 1800);
    } catch {}
  };

  const handleMessageFeedback = async (
    idx: number,
    clickedFeedback: "up" | "down"
  ) => {
    const currentFeedback = messages[idx]?.feedback ?? null;
    const nextFeedback: "up" | "down" | null =
      currentFeedback === clickedFeedback ? null : clickedFeedback;

    const updatedMessages = messages.map((m, i) =>
      i === idx ? { ...m, feedback: nextFeedback } : m
    );
    setMessages(updatedMessages);
    setShowSupportHelp(nextFeedback === "down");
    if (sessionId) {
      persistSessionUpdate(sessionId, updatedMessages);
      try {
        await api.recordAgentMessageFeedback(sessionId, idx, nextFeedback);
      } catch (err) {
        console.error("Failed to record message feedback:", err);
      }
    }
  };

  // Benny Agent is restricted to Verified Instructors only (verifiedInstructor: true)
  if (!verifiedInstructor) {
    return null;
  }

  return (
    <div className="benny-widget-anchor" ref={launcher.anchorRef} style={launcher.style}>
      {/* Minimized State: Compact Voice Popover + Floating Benny Owl Mascot with Mic Badge */}
      {!isOpen && (
        <div className="flex flex-col items-end">
          {/* Compact Quick-Voice Bubble (asks & answers without expanding full widget) */}
          {quickVoice && (
            <Card
              variant="elevated"
              padding="sm"
              className="benny-quick-voice-card mb-3 w-80 !overflow-visible border border-slate-200 bg-white shadow-xl"
            >
              <Stack direction="vertical" gap="xs">
                <Stack
                  direction="horizontal"
                  align="center"
                  justify="between"
                >
                  <Stack direction="horizontal" align="center" gap="xs">
                    <Avatar
                      src={BENNY_AVATAR_URL}
                      alt="Benny"
                      size="xs"
                      className="border border-slate-200 bg-white"
                      imgProps={{
                        className: "w-full h-full object-contain p-0.5",
                        onError: (e) => {
                          e.currentTarget.src = BENNY_FALLBACK_URL;
                        },
                      }}
                    />
                    <Text size="xs" weight="semibold" className="text-slate-900">
                      Benny
                    </Text>
                    {quickVoice.status === "transcribing" && (
                      <Badge
                        label="Transcribing..."
                        variant="primary"
                        size="sm"
                      />
                    )}
                    {quickVoice.status === "processing" && (
                      <Badge
                        label="Thinking..."
                        variant="primary"
                        size="sm"
                      />
                    )}
                  </Stack>

                  {/* Icon-only Audio Control + Screen Share Toggle */}
                  <Stack direction="horizontal" align="center" gap="xs">
                    {screenAccess !== "disabled" && (
                        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                          type="button"
                          onClick={() => setShareScreen((prev) => !prev)}
                          disabled={screenAccess !== "enabled"}
                          aria-pressed={shareScreen}
                          aria-label={
                            screenAccessMessage || (shareScreen
                              ? "Screen sharing ON — click to turn off"
                              : "Screen sharing OFF — click to share current page")
                          }
                          title={
                            screenAccessMessage || (shareScreen
                              ? "Screen sharing ON (read-only)"
                              : "Share current screen: Off")
                          }
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                            shareScreen
                              ? "!bg-emerald-100 !text-emerald-800 !ring-1 !ring-emerald-300 hover:!bg-emerald-200 hover:!ring-emerald-400"
                              : "bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700"
                          }`} icon={shareScreen ? (
                            <IconDeviceDesktop size={14} />
                          ) : (
                            <IconDeviceDesktopOff size={14} />
                          )} />
                      )}
                      {quickVoice.status === "answered" && (
                        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                          type="button"
                          onClick={() =>
                            isSpeaking
                              ? stopSpeaking()
                              : quickVoice.answer &&
                                speakResponse(
                                  quickVoice.answer,
                                  undefined,
                                  Math.max(0, messages.length - 1)
                                )
                          }
                          aria-label={isSpeaking ? "Stop audio" : "Listen"}
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                            isSpeaking
                              ? "bg-primary text-white shadow-xs hover:bg-primary-600"
                              : "bg-slate-100 text-slate-600 hover:bg-primary-50 hover:text-primary"
                          }`} icon={<IconVolume size={15} />} />
                      )}
                      <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                        variant="ghost"
                        size="sm"
                        aria-label="Expand full chat"
                        icon={<IconMaximize size={15} />}
                        onClick={() => {
                          stopVoiceCapture(true);
                          setQuickVoice(null);
                          setIsOpen(true);
                        }}
                      />
                      <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                        variant="ghost"
                        size="sm"
                        aria-label="Close voice bubble"
                        icon={<IconX size={15} />}
                        onClick={() => {
                          stopVoiceCapture(true);
                          stopSpeaking();
                          setQuickVoice(null);
                        }}
                      />
                    </Stack>
                  </Stack>

                  {/* Spoken Prompt / Live Pill Bar */}
                  {voiceError && <p role="alert" className="text-xs text-red-700">{voiceError}</p>}
                  {quickVoice.status === "connecting" ? (
                    <div className="benny-live-voice-pill">
                      <div className="flex items-center gap-2.5">
                        <Spinner size="sm" />
                        <span className="text-xs font-medium text-slate-600">
                          Connecting mic...
                        </span>
                      </div>
                      <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                        type="button"
                        onClick={() => stopVoiceCapture(true)}
                        className="benny-live-cancel-btn"
                        aria-label="Cancel voice input"
                        title="Cancel" icon={<IconX size={15} />} />
                    </div>
                  ) : quickVoice.status === "listening" ? (
                    <div className="benny-live-voice-pill">
                      <div className="flex items-center gap-2.5">
                        <div
                          className="benny-live-waveform"
                          aria-hidden="true"
                        >
                          <span />
                          <span />
                          <span />
                          <span />
                          <span />
                          <span />
                        </div>
                        <span className="text-xs font-medium text-slate-600">
                          Listening...
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                          type="button"
                          onClick={() => stopVoiceCapture(true)}
                          className="benny-live-cancel-ghost-btn"
                          aria-label="Cancel voice input"
                          title="Cancel" icon={<IconX size={15} />} />
                        <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                          type="button"
                          onClick={() => stopVoiceCapture(false)}
                          className="benny-live-done-btn"
                          aria-label="Done speaking — send"
                          title="Done speaking" icon={<IconCheck size={15} />} />
                      </div>
                    </div>
                  ) : quickVoice.status === "transcribing" ? (
                    <div className="rounded-full border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
                      <span className="flex items-center gap-2">
                        <Spinner size="sm" />
                        Transcribing audio...
                      </span>
                    </div>
                  ) : quickVoice.transcript ? (
                    <div className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs text-slate-700">
                      <span>&ldquo;{quickVoice.transcript}&rdquo;</span>
                    </div>
                  ) : null}

                  {/* Processing Spinner */}
                  {quickVoice.status === "processing" && (
                    <div className="flex items-center gap-2 py-1">
                      <Spinner size="sm" />
                      <Text size="xs" color="muted">
                        Running your request...
                      </Text>
                    </div>
                  )}

                  {/* Compact Answer */}
                  {quickVoice.status === "answered" && quickVoice.answer && (
                    <div className="benny-markdown max-h-40 overflow-y-auto border-t border-slate-100 pt-2 text-xs leading-relaxed text-slate-800">
                      <AgentMarkdown
                        components={{
                          h1: ({ children }) => (
                            <Heading
                              level={6}
                              className="m-0! mb-1! text-xs! font-bold! text-slate-900"
                            >
                              {children}
                            </Heading>
                          ),
                          h2: ({ children }) => (
                            <Heading
                              level={6}
                              className="m-0! mb-1! text-xs! font-bold! text-slate-900"
                            >
                              {children}
                            </Heading>
                          ),
                          h3: ({ children }) => (
                            <Heading
                              level={6}
                              className="m-0! mb-1! text-xs! font-semibold! text-slate-900"
                            >
                              {children}
                            </Heading>
                          ),
                          p: ({ children }) => (
                            <Text
                              as="p"
                              size="xs"
                              className="my-1! text-slate-800"
                            >
                              {children}
                            </Text>
                          ),
                          a: ({ node, href, children, ...props }) =>
                            href ? (
                              <Link
                                href={href}
                                external={href.startsWith("http")}
                                className="text-xs! font-semibold!"
                                {...props}
                              >
                                {children}
                              </Link>
                            ) : (
                              <>{children}</>
                            ),
                        }}
                      >
                        {normalizeAgentMarkdown(quickVoice.answer)}
                      </AgentMarkdown>
                    </div>
                  )}
                </Stack>
              </Card>
            )}

            {/* Floating Mascot Launcher + Attached Mic Sub-Button */}
            <div className="benny-mascot-launcher">
              {!quickVoice && (
                <span className="benny-mascot-pill" aria-hidden="true">
                  <Badge
                    label="Ask Benny"
                    variant="primary"
                    size="sm"
                    className="!bg-primary !text-white !font-semibold !px-2.5 !py-1 shadow-md"
                  />
                </span>
              )}

              <div className="relative flex items-center justify-center">
                <Button variant="ghost" size="sm"
                  type="button"
                  onClick={toggleChat}
                  aria-label="Open Benny AI Agent"
                  className="benny-mascot-fab !p-0 !rounded-full hover:!ring-0 hover:!bg-transparent"
                  title="Click to open Benny; drag to move"
                  {...launcher.dragProps}
                >
                  <div
                    className={`benny-mascot-ring ${
                      isListening && voiceMode === "minimized"
                        ? "benny-mascot-ring-listening"
                        : ""
                    }`}
                  >
                    <img
                      src={BENNY_AVATAR_URL}
                      onError={(e) => {
                        e.currentTarget.src = BENNY_FALLBACK_URL;
                      }}
                      alt="Benny the Owl Mascot"
                      className="benny-mascot-fab-img"
                      draggable={false}
                    />
                  </div>
                </Button>

                {/* Mini Mic Action Button on the Mascot Circle */}
                <IconButton variant="ghost" size="sm"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startVoiceCapture("minimized");
                  }}
                  disabled={bennySuspended || isTranscribing || loading || creatingSession}
                  aria-label={
                    isListening && voiceMode === "minimized"
                      ? "Stop listening"
                      : "Speak to Benny without opening chat"
                  }
                  iconClassName="items-center justify-center"
                  className={`benny-mascot-mic-badge ${
                    isListening && voiceMode === "minimized" ? "listening" : ""
                  }`} icon={isListening && voiceMode === "minimized" ? (
                    <IconPlayerStopFilled size={12} />
                  ) : (
                    <IconMicrophone size={14} />
                  )} />
              </div>
            </div>
          </div>
        )}

        {/* Open State: Davis React Agent Widget */}
        {isOpen && (
          <Card
            variant="elevated"
            padding="none"
            className="benny-agent-card flex flex-col !overflow-visible border border-slate-200 bg-white shadow-2xl"
          >
            {/* Top Navigation / Header Bar */}
            <div className="flex items-center justify-between rounded-t-2xl border-b border-slate-200 bg-white px-4 py-3">
              <Stack direction="horizontal" align="center" gap="sm">
                {activePanel !== "chat" ? (
                  <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                    variant="ghost"
                    size="sm"
                    aria-label="Back to chat"
                    icon={<IconChevronLeft size={18} />}
                    onClick={() => setActivePanel("chat")}
                  />
                ) : (
                  <div className="relative inline-flex h-10 w-10 flex-shrink-0">
                    <Avatar
                      src={BENNY_AVATAR_URL}
                      alt="Benny"
                      size="md"
                      className="border border-slate-200 bg-slate-50"
                      imgProps={{
                        className: "w-full h-full object-contain p-0.5",
                        onError: (e) => {
                          e.currentTarget.src = BENNY_FALLBACK_URL;
                        },
                      }}
                    />
                    <span
                      className="absolute right-0.5 bottom-0.5 block h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white"
                      aria-hidden="true"
                    />
                  </div>
              )}

              <Stack direction="vertical" gap="none">
                <Stack direction="horizontal" align="center" gap="xs">
                  <Heading
                    level={4}
                    className="!m-0 !text-sm !font-semibold text-slate-900"
                  >
                    {activePanel === "history"
                      ? "Chat History"
                      : activePanel === "voices"
                      ? "Voice Lab"
                      : "Benny"}
                  </Heading>
                  {activePanel === "chat" && (
                    <Badge label="AI Agent" variant="primary" size="sm" />
                  )}
                  {activePanel === "voices" && (
                    <Badge
                      label={currentVoiceName}
                      variant="success"
                      size="sm"
                      dot
                    />
                  )}
                </Stack>
                <Text size="xs" color="muted">
                  {activePanel === "history"
                    ? `${visibleSessions.length} saved conversation${
                        visibleSessions.length === 1 ? "" : "s"
                      }`
                    : activePanel === "voices"
                    ? "Select Benny's speaking voice"
                    : "Your AI assistant"}
                </Text>
              </Stack>
            </Stack>

            {/* Right Header Controls: Voice Lab (SuperAdmin only), + (New Chat), ☰ (History), ✕ (Close) */}
            <Stack direction="horizontal" align="center" gap="xs">
              {isSuperAdmin && (
                <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                  variant={activePanel === "voices" ? "secondary" : "ghost"}
                  size="sm"
                  aria-label="Test Voices"
                  tooltip="Voice Lab"
                  tooltipPosition="bottom"
                  icon={<IconAdjustmentsHorizontal size={18} />}
                  onClick={() =>
                    setActivePanel((prev) =>
                      prev === "voices" ? "chat" : "voices"
                    )
                  }
                />
              )}
              <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                variant="ghost"
                size="sm"
                aria-label="New chat"
                tooltip="New chat"
                tooltipPosition="bottom"
                icon={<IconPlus size={18} />}
                onClick={() => createNewSession()}
                disabled={creatingSession}
              />
              <div className="relative">
                <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                  variant={activePanel === "history" ? "secondary" : "ghost"}
                  size="sm"
                  aria-label={
                    activePanel === "history"
                      ? "Hide previous chats"
                      : "Previous chats"
                  }
                  tooltip={
                    activePanel === "history"
                      ? "Back to chat"
                      : "Previous chats"
                  }
                  tooltipPosition="bottom"
                  icon={<IconMenu2 size={18} />}
                  onClick={() =>
                    setActivePanel((prev) =>
                      prev === "history" ? "chat" : "history"
                    )
                  }
                />
                {visibleSessions.length > 0 && activePanel !== "history" && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-white"
                  >
                    {visibleSessions.length}
                  </span>
                )}
              </div>
              <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                variant="ghost"
                size="sm"
                aria-label="Minimize Benny"
                icon={<IconX size={18} />}
                onClick={toggleChat}
              />
            </Stack>
          </div>

          {/* Panel 1: Voice Lab (SuperAdmin Only) */}
          {isSuperAdmin && activePanel === "voices" && (
            <div className="flex flex-1 flex-col overflow-y-auto rounded-b-2xl bg-slate-50/70 p-3">
              <div className="mb-2.5 flex items-center justify-between px-1">
                <Text size="xs" weight="semibold" color="muted">
                  OPENAI VOICES (GPT-REALTIME-2.1-MINI)
                </Text>
                <Badge
                  label={`${OPENAI_VOICES.length} Voices`}
                  variant="primary"
                  size="sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5 pb-2">
                {OPENAI_VOICES.map((v) => {
                  const isSelected = selectedVoiceId === v.id;
                  const isPreviewing =
                    isSpeaking && previewingVoiceId === v.id;

                  return (
                    <div
                      key={v.id}
                      onClick={() => {
                        handleSelectVoice(v);
                        speakResponse(VOICE_SAMPLE_TEXT, v.id);
                      }}
                      className={`flex cursor-pointer items-center justify-between rounded-lg border p-2 transition-colors ${
                        isSelected
                          ? "border-primary bg-primary-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-primary-300"
                      }`}
                    >
                      <div className="min-w-0 flex-1 pr-1">
                        <div className="flex items-center gap-1">
                          <Text
                            size="xs"
                            weight="semibold"
                            truncate
                            className="text-slate-900"
                          >
                            {v.name}
                          </Text>
                          {isSelected && (
                            <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-emerald-500" />
                          )}
                        </div>
                        <Text
                          size="xs"
                          color="muted"
                          truncate
                          className="block !text-[10px]"
                        >
                          {v.desc}
                        </Text>
                      </div>
                      <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectVoice(v);
                          if (isPreviewing) {
                            stopSpeaking();
                          } else {
                            speakResponse(VOICE_SAMPLE_TEXT, v.id);
                          }
                        }}
                        className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border transition-colors ${
                          isPreviewing
                            ? "border-red-200 bg-red-50 text-red-600"
                            : "border-slate-200 bg-slate-50 text-primary hover:bg-primary hover:text-white"
                        }`}
                        aria-label={`Test ${v.name} voice`} icon={isPreviewing ? (
                          <IconPlayerStopFilled size={12} />
                        ) : (
                          <IconPlayerPlayFilled size={12} />
                        )} />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Panel 2: Previous Chats History View (Only is_deleted = false) */}
          {activePanel === "history" && (
            <div className="flex flex-1 flex-col overflow-y-auto rounded-b-2xl bg-slate-50/70 p-3">
              <div className="mb-3 flex items-center justify-between px-1">
                <Text size="xs" weight="semibold" color="muted">
                  RECENT CONVERSATIONS
                </Text>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<IconMessagePlus size={15} />}
                  onClick={() => createNewSession()}
                  disabled={creatingSession}
                >
                  New Chat
                </Button>
              </div>

              {visibleSessions.length === 0 ? (
                <div className="my-auto py-8">
                  <EmptyState
                    icon={<IconSparkles size={28} />}
                    title="No previous chats yet"
                    description="Start a conversation with Benny and your threads will appear here."
                    action={
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<IconPlus size={15} />}
                        onClick={() => setActivePanel("chat")}
                      >
                        Start chatting
                      </Button>
                    }
                  />
                </div>
              ) : (
                <Stack direction="vertical" gap="xs">
                  {visibleSessions.map((s) => {
                    const isCurrent = s.sessionId === sessionId;
                    const formattedDate = new Date(s.updatedAt).toLocaleString(
                      undefined,
                      {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      }
                    );
                    return (
                      <Card
                        key={s.sessionId}
                        variant="outline"
                        padding="sm"
                        onClick={() => handleSelectSession(s)}
                        className={`cursor-pointer !overflow-visible transition-colors hover:!border hover:border-primary-300 hover:bg-primary-50/40 ${
                          isCurrent
                            ? "!border !border-primary !bg-primary-50/60"
                            : "bg-white"
                        }`}
                      >
                        <Stack
                          direction="horizontal"
                          align="center"
                          justify="between"
                          gap="sm"
                        >
                          <div className="min-w-0 flex-1">
                            <Stack
                              direction="horizontal"
                              align="center"
                              gap="xs"
                              className="mb-1"
                            >
                              <Text
                                size="sm"
                                weight="semibold"
                                truncate
                                className="block max-w-[210px] text-slate-900"
                              >
                                {s.title}
                              </Text>
                              {isCurrent && (
                                <Badge
                                  label="Active"
                                  variant="success"
                                  size="sm"
                                  dot
                                />
                              )}
                            </Stack>
                            <Stack
                              direction="horizontal"
                              align="center"
                              gap="xs"
                            >
                              <Text size="xs" color="muted">
                                {s.messages.length}{" "}
                                {s.messages.length === 1
                                  ? "message"
                                  : "messages"}
                              </Text>
                              <Text size="xs" color="muted">
                                •
                              </Text>
                              <Text size="xs" color="muted">
                                {formattedDate}
                              </Text>
                            </Stack>
                          </div>

                          <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                            variant="ghost"
                            size="sm"
                            aria-label="Delete conversation"
                            icon={<IconTrash size={16} />}
                            onClick={(e) =>
                              handleDeleteSession(e, s.sessionId)
                            }
                          />
                        </Stack>
                      </Card>
                    );
                  })}
                </Stack>
              )}
            </div>
          )}

          {/* Panel 3: Active Conversation View */}
          {activePanel === "chat" && (
            <ConversationScroll resetKey={sessionId} followOutput className="bg-slate-50/60 p-4">
              {messages.length === 0 ? (
                <div className="my-auto flex flex-col items-center px-2 py-4 text-center">
                  <Avatar
                    src={BENNY_AVATAR_URL}
                    alt="Benny"
                    size="xl"
                    className="mb-3 border border-slate-200 bg-white shadow-sm"
                    imgProps={{
                      className: "w-full h-full object-contain p-1.5",
                      onError: (e) => {
                        e.currentTarget.src = BENNY_FALLBACK_URL;
                      },
                    }}
                  />
                  <Heading
                    level={4}
                    className="!mb-1 !text-base text-slate-900"
                  >
                    Hi! I&apos;m Benny
                  </Heading>
                  <Text
                    size="sm"
                    color="muted"
                    align="center"
                    className="mb-4 max-w-[290px]"
                  >
                    Ask me how to use Conductor or tell me what action to run on
                    your projects, files, or books.
                  </Text>

                  <Stack direction="vertical" gap="xs" className="w-full">
                    {SUGGESTED_PROMPTS.map((prompt) => (
                      <Button variant="ghost" size="sm"
                        key={prompt}
                        type="button"
                        onClick={() => sendPrompt(prompt)}
                        disabled={uploadBusy || bennySuspended || !sessionId || loading || isTranscribing}
                        className="flex w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:border-primary-300 hover:bg-primary-50/50 hover:text-primary disabled:opacity-50"
                      >
                        <span className="truncate">{prompt}</span>
                        <IconSparkles
                          size={14}
                          className="ml-2 flex-shrink-0 text-primary"
                        />
                      </Button>
                    ))}
                  </Stack>
                </div>
              ) : (
                <Stack direction="vertical" gap="md">
                  {messages.map((msg, index) => {
                    const isUser = msg.role === "user";
                    const isThisMessageSpeaking =
                      !isUser && isSpeaking && speakingMessageIdx === index;
                    const isAnotherMessageSpeaking =
                      !isUser && isSpeaking && speakingMessageIdx !== index;

                    return (
                      <div
                        key={index}
                        className={`flex w-full gap-2.5 ${
                          isUser ? "justify-end" : "justify-start"
                        }`}
                      >
                        {!isUser && (
                          <Avatar
                            src={BENNY_AVATAR_URL}
                            alt="Benny"
                            size="sm"
                            className={`mt-0.5 flex-shrink-0 border bg-white transition-all ${
                              isThisMessageSpeaking
                                ? "border-primary ring-2 ring-primary/25"
                                : "border-slate-200"
                            }`}
                            imgProps={{
                              className: "w-full h-full object-contain p-0.5",
                              onError: (e) => {
                                e.currentTarget.src = BENNY_FALLBACK_URL;
                              },
                            }}
                          />
                        )}

                        <div
                          className={`flex flex-col gap-1.5 ${
                            isUser
                              ? "max-w-[85%] items-end"
                              : "min-w-0 flex-1 max-w-[92%] items-start"
                          }`}
                        >
                          {!isUser && ((msg.steps?.length || 0) > 0 || msg.durationMs !== undefined) && (
                            <ChainOfThought steps={msg.steps || []}
                              durationMs={resolvingApproval === msg.approval?.id ? undefined : msg.durationMs}
                              running={!!msg.approval && resolvingApproval === msg.approval.id}
                              status={approvalProgress} waiting={isPendingApproval(msg.approval, approvalNow)} />
                          )}

                          <div
                            className={`min-w-0 max-w-full rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed transition-all ${
                              isUser
                                ? "rounded-br-sm bg-primary text-white shadow-xs"
                                : isThisMessageSpeaking
                                ? "rounded-bl-sm border border-primary bg-primary-50/25 text-slate-800 shadow-sm ring-2 ring-primary/20"
                                : "rounded-bl-sm border border-slate-200 bg-white text-slate-800 shadow-xs"
                            }`}
                          >
                            {isUser ? (
                              <>
                              <Text
                                size="sm"
                                color="inherit"
                                className="whitespace-pre-wrap break-words"
                              >
                                {msg.content}
                              </Text>
                              {msg.attachments?.length ? <ul aria-label="Message attachments" className="m-0! mt-2! list-none! space-y-1 p-0!">{msg.attachments.map(file => <li key={file.id} className="flex items-center gap-2 rounded-lg border border-white/30 px-2 py-1 text-xs">
                                <span className="min-w-0 flex-1 break-all">{file.name} · {Math.max(1, Math.round(file.size / 1000))} KB</span>
                                {selectedFiles.some(local => local.metadata.id === file.id) && <IconButton size="sm" variant="ghost" className="text-white!" aria-label={`Remove ${file.name} from conversation`} disabled={loading || uploadBusy || hasPendingApproval} icon={<IconX size={14} />} onClick={() => {
                                  setSelectedFiles(previous => previous.filter(local => local.metadata.id !== file.id));
                                  setAttachmentAction(previous => {
                                    if (!previous) return previous;
                                    const remaining = previous.attachments.filter(item => item.id !== file.id);
                                    return remaining.length ? { ...previous, attachments: remaining } : undefined;
                                  });
                                }} />}
                              </li>)}</ul> : null}
                              </>
                            ) : (
                              <div className="benny-markdown max-w-none text-slate-800">
                                <AgentMarkdown
                                  components={{
                                    h1: ({ children }) => (
                                      <Heading
                                        level={5}
                                        className="m-0! mb-1.5! text-sm! font-bold! text-slate-900"
                                      >
                                        {children}
                                      </Heading>
                                    ),
                                    h2: ({ children }) => (
                                      <Heading
                                        level={5}
                                        className="m-0! mb-1.5! text-sm! font-bold! text-slate-900"
                                      >
                                        {children}
                                      </Heading>
                                    ),
                                    h3: ({ children }) => (
                                      <Heading
                                        level={6}
                                        className="m-0! mb-1! text-sm! font-semibold! text-slate-900"
                                      >
                                        {children}
                                      </Heading>
                                    ),
                                    p: ({ children }) => (
                                      <Text
                                        as="p"
                                        size="sm"
                                        className="my-1! text-slate-800"
                                      >
                                        {children}
                                      </Text>
                                    ),
                                    a: ({ node, href, children, ...props }) =>
                                      href ? (
                                        <Link
                                          href={href}
                                          external={href.startsWith("http")}
                                          className="text-sm! font-semibold!"
                                          {...props}
                                        >
                                          {children}
                                        </Link>
                                      ) : (
                                        <>{children}</>
                                      ),
                                  }}
                                >
                                  {normalizeAgentMarkdown(msg.content)}
                                </AgentMarkdown>
                              </div>
                            )}
                          </div>

                          {!isUser && msg.checklist && <AgentChecklist checklist={msg.checklist}
                            approvalExpired={msg.approval?.status === "expired" || (
                              msg.approval?.status === "pending" && resolvingApproval !== msg.approval.id &&
                              Date.parse(msg.approval.expiresAt) <= approvalNow
                            )} />}
                          {!isUser && msg.approval && (
                            <Confirmation approval={msg.approval} now={approvalNow} busy={loading || Boolean(resolvingApproval)}
                              processing={resolvingApproval === msg.approval.id} progress={approvalProgress} error={approvalError} onDecision={handleApproval} />
                          )}

                          {/* Action icons under agent messages: Audio (Blue when speaking) + Copy + Thumbs Up / Down */}
                          {!isUser && (() => {
                            const isCopied = copiedMessageIdx === index;
                            const feedback = msg.feedback ?? null;

                            return (
                              <div className="flex items-center gap-1">
                                <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                                  type="button"
                                  disabled={isAnotherMessageSpeaking}
                                  aria-label={
                                    isThisMessageSpeaking
                                      ? "Stop audio"
                                      : "Listen to response"
                                  }
                                  onClick={() =>
                                    isThisMessageSpeaking
                                      ? stopSpeaking()
                                      : speakResponse(
                                          msg.content,
                                          undefined,
                                          index
                                        )
                                  }
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                                    isThisMessageSpeaking
                                      ? "bg-primary text-white shadow-xs hover:bg-primary-600"
                                      : isAnotherMessageSpeaking
                                      ? "cursor-not-allowed text-slate-300 opacity-50"
                                      : "text-slate-400 hover:bg-slate-200/60 hover:text-primary"
                                  }`} icon={<IconVolume size={14} />} />

                                <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                                  type="button"
                                  aria-label="Copy response"
                                  onClick={() =>
                                    handleCopyMessage(msg.content, index)
                                  }
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                                    isCopied
                                      ? "bg-emerald-50 text-emerald-600"
                                      : "text-slate-400 hover:bg-slate-200/60 hover:text-primary"
                                  }`} icon={isCopied ? (
                                    <IconCheck size={14} />
                                  ) : (
                                    <IconCopy size={14} />
                                  )} />

                                <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                                  type="button"
                                  aria-label="Helpful response"
                                  onClick={() =>
                                    handleMessageFeedback(index, "up")
                                  }
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                                    feedback === "up"
                                      ? "bg-primary-50 text-primary"
                                      : "text-slate-400 hover:bg-slate-200/60 hover:text-primary"
                                  }`} icon={feedback === "up" ? (
                                    <IconThumbUpFilled size={14} />
                                  ) : (
                                    <IconThumbUp size={14} />
                                  )} />

                                <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                                  type="button"
                                  aria-label="Unhelpful response"
                                  onClick={() =>
                                    handleMessageFeedback(index, "down")
                                  }
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                                    feedback === "down"
                                      ? "bg-red-50 text-red-600"
                                      : "text-slate-400 hover:bg-slate-200/60 hover:text-red-500"
                                  }`} icon={feedback === "down" ? (
                                    <IconThumbDownFilled size={14} />
                                  ) : (
                                    <IconThumbDown size={14} />
                                  )} />
                              </div>
                            );
                          })()}

                          {/* Sources */}
                          {msg.sources && msg.sources.length > 0 && (
                            <Card
                              variant="outline"
                              padding="sm"
                              className="w-full bg-white"
                            >
                              <Stack direction="vertical" gap="xs">
                                <Stack
                                  direction="horizontal"
                                  align="center"
                                  gap="xs"
                                >
                                  <IconBook
                                    size={13}
                                    className="text-primary"
                                  />
                                  <Text
                                    size="xs"
                                    weight="semibold"
                                    color="muted"
                                  >
                                    Sources ({msg.sources.length})
                                  </Text>
                                </Stack>
                                <Divider />
                                <Stack direction="vertical" gap="xs">
                                  {msg.sources.map((source) => (
                                    <a
                                      key={source.number}
                                      href={source.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs text-primary transition-colors hover:bg-slate-100"
                                      title={source.title}
                                    >
                                      <span className="flex items-center gap-1.5 truncate">
                                        {source.source === "kb" ? (
                                          <IconCheck
                                            size={13}
                                            className="flex-shrink-0 text-emerald-600"
                                          />
                                        ) : (
                                          <IconWorld
                                            size={13}
                                            className="flex-shrink-0 text-primary"
                                          />
                                        )}
                                        <span className="truncate">
                                          [{source.number}] {source.title}
                                        </span>
                                      </span>
                                      <IconExternalLink
                                        size={12}
                                        className="flex-shrink-0 text-slate-400"
                                      />
                                    </a>
                                  ))}
                                </Stack>
                              </Stack>
                            </Card>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {attachmentsEnabled && <AgentAttachmentConfirmation key={sessionId} files={selectedFiles} onFilesChange={setSelectedFiles} request={attachmentAction} onRequestChange={setAttachmentAction} disabled={bennySuspended || loading || !!resolvingApproval || hasPendingApproval} onBusyChange={setUploadBusy} />}

                  {loading && (
                    <div className="flex w-full items-start gap-2.5">
                      <Avatar
                        src={BENNY_AVATAR_URL}
                        alt="Benny"
                        size="sm"
                        className="mt-0.5 flex-shrink-0 border border-slate-200 bg-white"
                        imgProps={{
                          className: "w-full h-full object-contain p-0.5",
                        }}
                      />
                      <div className="min-w-0 flex-1 max-w-[92%]">
                        {liveChecklist && <AgentChecklist checklist={liveChecklist} />}
                        <ChainOfThought steps={liveSteps} running status={liveStatus} />
                      </div>
                    </div>
                  )}
                </Stack>
              )}
            </ConversationScroll>
          )}

          {/* Footer Input Bar — Switches to Connecting / Live Waveform Pill when Mic is Active */}
          {activePanel === "chat" && (
            <div className="max-h-[70%] shrink-0 overflow-y-auto rounded-b-2xl border-t border-slate-200 bg-white px-3 pt-2 pb-3">
              {showSupportHelp && <Alert variant="info" className="mb-2" message="Didn't get a useful answer? Try rephrasing your question, or contact our support team. Your conversation is not sent automatically." dismissible onDismiss={() => setShowSupportHelp(false)} action={{ label: "Contact support", onClick: () => window.open("/support/contact", "_blank", "noopener,noreferrer") }} />}

              {bennySuspended && <p role="alert" className="mb-2 text-sm text-red-700">{suspensionReason}</p>}
              {hasPendingApproval && <Alert variant="info" className="mb-2" message="Changes awaiting approval. You can ask questions, request changes, or cancel. Use Approve on the card to apply the changes." />}
              <AgentAttachmentPicker enabled={attachmentsEnabled} resetKey={sessionId} files={selectedFiles} onFilesChange={setSelectedFiles} onRequestChange={setAttachmentAction} disabled={bennySuspended || loading || uploadBusy || !!resolvingApproval || hasPendingApproval}>
              {/* Default-OFF Current Screen Sharing Toggle Pill */}
              {screenAccess !== "disabled" && (
              <div className="min-w-0 flex-1">
                <Button variant="ghost" size="sm"
                  type="button"
                  onClick={() => setShareScreen((prev) => !prev)}
                  disabled={screenAccess !== "enabled"}
                  aria-pressed={shareScreen}
                  title={
                    screenAccessMessage || (shareScreen
                      ? "Benny can read the visible text on this Conductor page when needed (read-only). Click to turn off."
                      : "Allow Benny to read the visible text on your current Conductor screen (read-only).")
                  }
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed ${
                    shareScreen
                      ? "!border-emerald-200 !bg-emerald-50 !text-emerald-800 hover:!bg-emerald-100"
                      : "border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-700"
                  }`}
                >
                  {shareScreen ? (
                    <>
                      <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-emerald-500" />
                      <IconDeviceDesktop size={13} className="flex-shrink-0 text-emerald-700" />
                      <span className="truncate">
                        Sharing screen:{" "}
                        <span className="font-semibold">
                          {location.pathname || "/"}
                        </span>{" "}
                        (read-only)
                      </span>
                    </>
                  ) : (
                    <>
                      <IconDeviceDesktopOff size={13} className="flex-shrink-0 text-slate-400" />
                      <span>{screenAccessMessage || "Share current screen: Off"}</span>
                    </>
                  )}
                </Button>
              </div>
              )}

              </AgentAttachmentPicker>
              {voiceError && <p role="alert" className="mb-2 text-sm text-red-700">{voiceError}</p>}
              {isConnectingMic && voiceMode === "widget" ? (
                <div className="benny-live-voice-pill">
                  <div className="flex items-center gap-2.5">
                    <Spinner size="sm" />
                    <span className="text-sm font-medium text-slate-600">
                      Connecting mic...
                    </span>
                  </div>
                  <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                    type="button"
                    onClick={() => stopVoiceCapture(true)}
                    className="benny-live-cancel-btn"
                    aria-label="Cancel voice recording"
                    title="Cancel" icon={<IconX size={16} />} />
                </div>
              ) : isListening && voiceMode === "widget" ? (
                <div className="benny-live-voice-pill">
                  <div className="flex items-center gap-3">
                    <div
                      className="benny-live-waveform"
                      aria-hidden="true"
                    >
                      <span />
                      <span />
                      <span />
                      <span />
                      <span />
                      <span />
                    </div>
                    <span className="text-sm font-medium text-slate-600">
                      Listening...
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                      type="button"
                      onClick={() => stopVoiceCapture(true)}
                      className="benny-live-cancel-ghost-btn"
                      aria-label="Cancel voice recording"
                      title="Cancel" icon={<IconX size={16} />} />
                    <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                      type="button"
                      onClick={() => stopVoiceCapture(false)}
                      className="benny-live-done-btn"
                      aria-label="Done speaking — transcribe"
                      title="Done speaking" icon={<IconCheck size={16} />} />
                  </div>
                </div>
              ) : isTranscribing && voiceMode === "widget" ? (
                <div className="benny-live-voice-pill">
                  <div className="flex items-center gap-2.5">
                    <Spinner size="sm" />
                    <span className="text-sm font-medium text-slate-600">
                      Transcribing...
                    </span>
                  </div>
                  <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" variant="ghost" size="sm"
                    type="button"
                    onClick={() => stopVoiceCapture(true)}
                    className="benny-live-cancel-btn"
                    aria-label="Cancel transcription" icon={<IconX size={16} />} />
                </div>
              ) : (
                <ChatDraft draft={draft}>{({ field, hasText }) => <div className="benny-input-row flex items-center gap-2">
                  <div className="flex-1">
                    <Input
                      name="benny-prompt"
                      label="Ask Benny"
                      labelClassName="sr-only"
                      size="sm"
                      inputClassName="!h-10 !text-sm !pr-10"
                      placeholder={
                        sessionId
                          ? "Ask Benny or request an action..."
                          : "Starting session..."
                      }
                      maxLength={16000}
                      {...field}
                      onKeyDown={handleKeyDown}
                      disabled={uploadBusy || bennySuspended || !sessionId || loading || isTranscribing}
                      rightIcon={
                        <IconButton variant="ghost" size="sm"
                          type="button"
                          onClick={() => startVoiceCapture("widget")}
                          disabled={uploadBusy || bennySuspended || !sessionId || loading || isTranscribing}
                          aria-label="Voice input"
                          iconClassName="items-center justify-center"
                          className="benny-inline-mic-btn" icon={<IconMicrophone size={16} />} />
                      }
                    />
                  </div>
                  <IconButton
                    variant="primary"
                    size="md"
                    aria-label="Send message"
                    iconClassName="items-center justify-center"
                    icon={<IconSend size={18} className="-translate-x-[1px] translate-y-[1px]" />}
                    onClick={handleSendMessage}
                    disabled={uploadBusy || bennySuspended || !sessionId || loading || !hasText || Boolean(resolvingApproval)}
                    loading={loading}
                    className="benny-loading-control"
                  />
                </div>}</ChatDraft>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
};

export default ChatBot;

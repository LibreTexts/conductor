import InstructorSearch from "./InstructorSearch";
import { AgentChecklist } from "../../../components/ai-elements/agent-checklist";
import { ChainOfThought } from "../../../components/ai-elements/benny-execution";
import BennyAccessControl, { BennySuspensionBanner, type BennyAccess } from "./BennyAccessControl";
import BennyBilling from "./BennyBilling";
import InsightsAssistant from "./InsightsAssistant";
import React, { useEffect, useRef, useState } from "react";
import { Redirect } from "react-router-dom";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Collapsible,
  Divider,
  Heading,
  IconButton,
  Input,
  Link,
  Modal,
  Pagination,
  Spinner,
  Stack,
  Text,
} from "@libretexts/davis-react";
import {
  IconBolt,
  IconBook,
  IconChartBar,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconChevronUp,
  IconCoins,
  IconCompass,
  IconCopy,
  IconDatabaseSearch,
  IconDeviceDesktop,
  IconFileCode,
  IconFolder,
  IconLink,
  IconLinkOff,
  IconMaximize,
  IconMessages,
  IconMinus,
  IconPlugConnected,
  IconPlugConnectedX,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconThumbDownFilled,
  IconThumbUpFilled,
  IconTool,
  IconTrash,
  IconUserCheck,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { AgentMarkdown } from "../../../components/ai-elements/agent-markdown";
import api, { type AgentChecklist as Checklist } from "../../../api";
import { useTypedSelector } from "../../../state/hooks";
import { useNotifications } from "../../../context/NotificationContext";
import "../../../utils/ChatBot.css";
import { ConversationScroll } from "../../../components/ai-elements/conversation-scroll";

type McpServerName = string;

interface NetworkTool {
  id: string;
  name: string;
  server_name: string;
  description: string;
  execution_type: string;
  method: string;
  route: string;
  input_schema: Record<string, any>;
  enabled: boolean;
  effectiveEnabled: boolean;
  betaPaused?: boolean;
  unavailableReason?: string;
}

function toolAvailability(tool: NetworkTool) {
  if (tool.betaPaused) return { label: "Beta paused", variant: "warning" as const, border: "border-slate-200", reason: tool.unavailableReason || "This beta feature is temporarily disabled." };
  if (tool.effectiveEnabled) return { label: "Connected", variant: "success" as const, border: "border-slate-200 hover:border-primary/40", reason: "" };
  if (!tool.enabled) return { label: "Disconnected", variant: "danger" as const, border: "border-red-200", reason: tool.unavailableReason || "" };
  return { label: "Unavailable", variant: "warning" as const, border: "border-amber-200", reason: tool.unavailableReason || "This tool is enabled, but its parent connection or feature is unavailable." };
}

interface NetworkServer {
  id: string;
  name: McpServerName;
  description: string;
  icon: "projects" | "books" | "insights" | "local";
  enabled: boolean;
  toolCount: number;
  activeToolCount: number;
  tools: NetworkTool[];
}

interface NetworkState {
  agent: {
    name: string;
    model: string;
    role: string;
  };
  navigator: {
    name: string;
    metaTools: string[];
    localTools: string[];
  };
  localServer?: NetworkServer;
  servers: NetworkServer[];
}

type SelectedNode =
  | { kind: "agent" }
  | { kind: "navigator" }
  | { kind: "local_tools" }
  | { kind: "server"; serverName: McpServerName }
  | { kind: "tools"; serverName: McpServerName }
  | null;

interface SurfaceCostBreakdown {
  chatUsd: number;
  decisionsUsd: number;
  voiceTranscribeUsd: number;
  voiceSpeakUsd: number;
  embeddingUsd: number;
  chatCalls: number;
  decisionsCalls: number;
  voiceTranscribeCalls: number;
  voiceSpeakCalls: number;
  embeddingCalls: number;
  transcriptionSeconds: number;
}

interface AnalyticsSummary {
  hasMoreSessions: boolean;
  totalSessions: number;
  activeSessions: number;
  deletedSessions: number;
  totalQueries: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  uniqueInstructors: number;
  helpfulCount: number;
  unhelpfulCount: number;
  pricingVersion?: string;
  monthStartUtc?: string;
  trackedCostUsd?: number;
  monthTrackedCostUsd?: number;
  monthTokens?: number;
  monthEventCount?: number;
  trackedEventCount?: number;
  unpricedEventCount?: number;
  totalCachedInputTokens?: number;
  totalCacheWriteTokens?: number;
  totalTrackedInputTokens?: number;
  costBreakdown?: SurfaceCostBreakdown;
}

interface AnalyticsInstructor {
  canManageAccess: boolean;
  bennyAccess?: BennyAccess;
  promptsLast24h: number;
  userId: string;
  name: string;
  email: string;
  avatar?: string;
  sessionCount: number;
  activeSessionCount: number;
  deletedSessionCount: number;
  queryCount: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  helpfulCount: number;
  unhelpfulCount: number;
  lastActiveAt: string;
  trackedCostUsd?: number;
  monthTrackedCostUsd?: number;
  monthTokens?: number;
  monthEventCount?: number;
  trackedEventCount?: number;
  unpricedEventCount?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  costBreakdown?: SurfaceCostBreakdown;
}

interface AnalyticsSession {
  sessionId: string;
  userId: string;
  userName: string;
  userEmail: string;
  userAvatar?: string;
  title: string;
  is_deleted: boolean;
  queryCount: number;
  messageCount: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  trackedCostUsd?: number;
  trackedEventCount?: number;
  unpricedEventCount?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  costBreakdown?: SurfaceCostBreakdown;
  helpfulCount: number;
  unhelpfulCount: number;
  createdAt: string;
  updatedAt: string;
  messages: Array<{
    checklist?: Checklist;
    role: "user" | "agent";
    content: string;
    feedback?: "up" | "down" | null;
    durationMs?: number;
    tokenUsage?: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      cachedTokens?: number;
      cacheWriteTokens?: number;
      costUsd?: number;
      model?: string;
    };
    steps?: Array<{
      stepNumber: number;
      toolType: string;
      title: string;
      serverName?: string;
      toolName?: string;
      input?: Record<string, any>;
      outputPreview?: string;
      durationMs?: number;
      status: "completed" | "error";
    }>;
    sources?: Array<{
      title: string;
      slug?: string;
      url: string;
    }>;
    timestamp?: string;
  }>;
}

function formatTrackedUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  const maxDigits = amount < 0.01 ? 6 : amount < 1 ? 4 : 2;
  const minDigits = amount < 0.01 ? 4 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  }).format(amount);
}

const InsightsInformationNetwork: React.FC = () => {
  const isSuperAdmin = useTypedSelector(
    (state) => state.user?.isSuperAdmin === true
  );
  const { addNotification } = useNotifications();

  const [assistantOpen, setAssistantOpen] = useState(false);
  const [network, setNetwork] = useState<NetworkState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const toggleInFlight = useRef(false);
  const [selectedNode, setSelectedNode] = useState<SelectedNode>({
    kind: "server",
    serverName: "Projects MCP",
  });
  const [expandedToolSchema, setExpandedToolSchema] = useState<string | null>(
    null
  );
  const [expandedDescriptions, setExpandedDescriptions] = useState<
    Record<string, boolean>
  >({});
  const [modalTool, setModalTool] = useState<NetworkTool | null>(null);
  const [copiedSchema, setCopiedSchema] = useState<boolean>(false);
  const [zoom, setZoom] = useState<number>(1);

  // Analytics & Session Conversation Explorer state
  const [analyticsLoading, setAnalyticsLoading] = useState<boolean>(true);
  const [analyticsSummary, setAnalyticsSummary] =
    useState<AnalyticsSummary | null>(null);
  const [instructors, setInstructors] = useState<AnalyticsInstructor[]>([]);
  const [sessionViewTruncated, setSessionViewTruncated] = useState(false);
  const [instructorPage, setInstructorPage] = useState(1);
  const [focusedInstructor, setFocusedInstructor] = useState<AnalyticsInstructor | null>(null);
  const analyticsRequest = useRef(0);
  const [allSessions, setAllSessions] = useState<AnalyticsSession[]>([]);
  const [selectedInstructorId, setSelectedInstructorId] = useState<
    string | null
  >(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null
  );
  const [sessionSearch, setSessionSearch] = useState<string>("");
  const [sessionStatusFilter, setSessionStatusFilter] = useState<
    "all" | "active" | "deleted"
  >("all");

  useEffect(() => {
    if (!isSuperAdmin) return;
    document.title = "LibreTexts Conductor | Insights & Information Network";
    fetchNetwork();
    fetchAnalytics();
  }, [isSuperAdmin]);

  if (!isSuperAdmin) {
    return <Redirect to="/home" />;
  }

  const fetchNetwork = async () => {
    setLoading(true);
    try {
      const res = await api.getAgentNetwork();
      if (!res.err && res.network) {
        setNetwork(res.network);
      }
    } catch (err) {
      console.error("Failed to load Information Network:", err);
      addNotification({
        type: "error",
        message: (err as any)?.response?.data?.errMsg || "Failed to load Benny Information Network.",
      });
    } finally {
      setLoading(false);
    }
  };

  const fetchAnalytics = async () => {
    const requestId = ++analyticsRequest.current;
    setAnalyticsLoading(true);
    try {
      const res = await api.getAgentAnalytics();
      if (requestId !== analyticsRequest.current) return;
      if (!res.err) {
        setFocusedInstructor(null);
        setSelectedInstructorId(null);
        setInstructorPage(1);
        setAnalyticsSummary(res.summary);
        setSessionViewTruncated(res.summary.hasMoreSessions);
        setInstructors(res.instructors || []);
        const sess = res.sessions || [];
        setAllSessions(sess);
        if (sess.length > 0 && !selectedSessionId) {
          setSelectedSessionId(sess[0].sessionId);
        }
      }
    } catch (err) {
      console.error("Failed to load Agent Analytics:", err);
    } finally {
      if (requestId === analyticsRequest.current) setAnalyticsLoading(false);
    }
  };

  const openInstructor = async (userId: string, sessionId?: string) => {
    const requestId = ++analyticsRequest.current;
    setAnalyticsLoading(true);
    try {
      const res = await api.getAgentAnalytics(userId, sessionId);
      if (requestId !== analyticsRequest.current) return;
      if (res.err) throw new Error("Could not load this instructor.");
      const instructor = res.instructors.find(item => item.userId === userId);
      if (!instructor) throw new Error("No recorded activity found for this instructor.");
      setFocusedInstructor(instructor);
      setSelectedInstructorId(userId);
      setAllSessions(res.sessions);
      setSessionViewTruncated(res.summary.hasMoreSessions);
      setSelectedSessionId(sessionId || res.sessions[0]?.sessionId || null);
      setSessionSearch("");
      setSessionStatusFilter("all");
    } catch (err) {
      if (requestId === analyticsRequest.current) addNotification({ type: "error", message: err instanceof Error ? err.message : "Could not load this instructor." });
    } finally {
      if (requestId === analyticsRequest.current) setAnalyticsLoading(false);
    }
  };

  const handleToggleServer = async (
    serverName: McpServerName,
    nextEnabled: boolean
  ) => {
    if (toggleInFlight.current) return;
    toggleInFlight.current = true;
    setTogglingKey(`server:${serverName}`);
    try {
      const res = await api.toggleAgentNetworkServer(serverName, nextEnabled);
      if (!res.err && res.network) {
        setNetwork(res.network);
        addNotification({
          type: "success",
          message: `${serverName} ${
            nextEnabled
              ? "connected to Benny."
              : "disconnected. Benny can no longer access its tools."
          }`,
        });
      }
    } catch (err) {
      addNotification({
        type: "error",
        message: (err as any)?.response?.data?.errMsg || `Failed to update ${serverName} connection.`,
      });
    } finally {
      toggleInFlight.current = false;
      setTogglingKey(null);
    }
  };

  const handleToggleTool = async (toolName: string, nextEnabled: boolean) => {
    if (toggleInFlight.current) return;
    toggleInFlight.current = true;
    setTogglingKey(`tool:${toolName}`);
    try {
      const res = await api.toggleAgentNetworkTool(toolName, nextEnabled);
      if (!res.err && res.network) {
        setNetwork(res.network);
        if (modalTool && modalTool.name === toolName) {
          const allToolsList = [
            ...res.network.servers.flatMap((s: NetworkServer) => s.tools),
            ...(res.network.localServer?.tools || []),
          ];
          const updatedTool = allToolsList.find(
            (t: NetworkTool) => t.name === toolName
          );
          if (updatedTool) setModalTool(updatedTool);
        }
        addNotification({
          type: "success",
          message: `Tool '${toolName}' ${
            nextEnabled ? "connected." : "disconnected from Benny."
          }`,
        });
      }
    } catch (err) {
      addNotification({
        type: "error",
        message: (err as any)?.response?.data?.errMsg || `Failed to update tool '${toolName}'.`,
      });
    } finally {
      toggleInFlight.current = false;
      setTogglingKey(null);
    }
  };

  const handleCopySchema = async (schema: Record<string, any>) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(schema, null, 2));
      setCopiedSchema(true);
      setTimeout(() => setCopiedSchema(false), 1800);
    } catch {}
  };

  const getServerIcon = (icon: "projects" | "books" | "insights" | "local") => {
    if (icon === "projects") {
      return <IconFolder size={22} className="text-primary" />;
    }
    if (icon === "books") {
      return <IconBook size={22} className="text-emerald-600" />;
    }
    if (icon === "local") {
      return <IconSparkles size={20} className="text-primary" />;
    }
    return <IconDatabaseSearch size={22} className="text-amber-600" />;
  };

  const selectedServer: NetworkServer | undefined =
    selectedNode?.kind === "local_tools"
      ? network?.localServer
      : selectedNode &&
        (selectedNode.kind === "server" || selectedNode.kind === "tools")
      ? network?.servers.find((s) => s.name === selectedNode.serverName)
      : undefined;

  const totalTools =
    (network?.servers.reduce((acc, s) => acc + s.toolCount, 0) || 0) +
    (network?.localServer?.toolCount || 0);
  const totalActiveTools =
    (network?.servers.reduce((acc, s) => acc + s.activeToolCount, 0) || 0) +
    (network?.localServer?.activeToolCount || 0);
  const totalActiveServers =
    network?.servers.filter((s) => s.enabled).length || 0;

  // SVG layout coordinates (ViewBox 900 x 480 — fits 100% inside canvas without horizontal scroll cutoff)
  const navX = 400;
  const navY = 230;
  const mcpX = 620;
  const toolX = 800;
  const rowYs = (network?.servers || []).map((_, index) => 110 + index * 120);
  const graphHeight = Math.max(480, (rowYs.at(-1) || 350) + 110);

  return (
    <div className="mx-auto w-full max-w-[1480px] px-4 pt-5 pb-10 sm:px-6">
      {assistantOpen && <InsightsAssistant obscured={Boolean(modalTool)} onClose={() => setAssistantOpen(false)} onNetworkChanged={() => {
        void fetchNetwork();
        window.dispatchEvent(new Event("benny-network-changed"));
      }} onRegistered={async (serverName, toolName) => {
        const result = await api.getAgentNetwork();
        if (!result.err) {
          setNetwork(result.network as NetworkState);
          setSelectedNode({ kind: "tools", serverName });
          const tool = result.network.servers.flatMap(server => server.tools).find(tool => tool.name === toolName);
          if (tool) setModalTool(tool as NetworkTool);
          window.dispatchEvent(new Event("benny-network-changed"));
        }
      }} />}
      {/* Top Page Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <Stack direction="horizontal" align="center" gap="sm">
            <Heading level={2} className="!m-0 text-2xl font-bold text-slate-900">
              Insights &amp; Agent Architecture
            </Heading>
            <Badge label="SuperAdmin Only" variant="primary" size="sm" />
          </Stack>
          <Text size="sm" color="muted">
            Manage Benny&apos;s live MCP connections, Qdrant tool vector index,
            and isolated tool permissions in real time.
          </Text>
        </div>

        <Stack direction="horizontal" align="center" gap="sm" className="flex-wrap">
          <Button size="sm" variant="outline" icon={<IconSparkles size={16} />} onClick={() => setAssistantOpen(true)}>Ask Insights</Button>
          <Badge
            label={`${totalActiveServers}/${
              network?.servers.length || 3
            } MCPs Connected`}
            variant={totalActiveServers > 0 ? "success" : "danger"}
            size="md"
            dot
          />
          <Badge
            label={`${totalActiveTools}/${totalTools} Active Tools`}
            variant="primary"
            size="md"
          />
          <Button
            size="sm"
            variant="outline"
            icon={<IconRefresh size={16} />}
            onClick={() => {
              fetchNetwork();
              fetchAnalytics();
            }}
            disabled={loading || analyticsLoading}
          >
            Refresh All
          </Button>
        </Stack>
      </div>

      {/* Responsive Flexbox Workspace: Left Interactive Graph Canvas + Right Inspector Panel */}
      <div className="flex flex-col items-stretch gap-5 xl:flex-row">
        {/* Left Flexible Graph Canvas */}
        <div className="min-w-0 flex-1">
          <div
            className="relative flex min-h-[580px] h-full flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-[#f8fafc] shadow-sm"
            style={{
              backgroundImage:
                "radial-gradient(#cbd5e1 1.25px, transparent 1.25px)",
              backgroundSize: "22px 22px",
            }}
          >
            {/* Top-Left Canvas Overlay Title */}
            <div className="pointer-events-none absolute top-5 left-6 z-10 pr-4">
              <h3 className="m-0 text-xl font-bold tracking-tight text-slate-800">
                Information Network
              </h3>
              <p className="m-0 mt-0.5 text-xs font-medium text-slate-500">
                Select a node or click any link dot on a wire to connect /
                disconnect MCPs &amp; tools
              </p>
            </div>

            {loading && !network ? (
              <div className="m-auto flex flex-col items-center gap-3 py-24">
                <Spinner size="lg" />
                <Text size="sm" color="muted">
                  Syncing MCP tools with Qdrant vector database...
                </Text>
              </div>
            ) : (
              <div className="benny-insights-scroll flex flex-1 items-center justify-center overflow-auto p-4 pt-16">
                <div
                  style={{
                    transform: `scale(${zoom})`,
                    transformOrigin: "center center",
                    transition: "transform 0.18s ease",
                  }}
                  className="w-full"
                >
                  <svg
                    viewBox={`0 0 900 ${graphHeight}`}
                    className="h-auto w-full select-none"
                    role="img"
                    aria-label="Benny Information Network Graph"
                  >
                    <defs>
                      <filter
                        id="node-shadow"
                        x="-20%"
                        y="-20%"
                        width="140%"
                        height="140%"
                      >
                        <feDropShadow
                          dx="0"
                          dy="4"
                          stdDeviation="6"
                          floodColor="#0f172a"
                          floodOpacity="0.08"
                        />
                      </filter>
                    </defs>

                    {/* 1. Dashed Pill Around User + Agent */}
                    <rect
                      x="30"
                      y="178"
                      width="224"
                      height="104"
                      rx="52"
                      fill="rgba(255,255,255,0.45)"
                      stroke="#94a3b8"
                      strokeWidth="1.2"
                      strokeDasharray="4 4"
                    />

                    {/* Line: Verified Instructors -> Benny Agent */}
                    <line
                      x1="110"
                      y1="230"
                      x2="174"
                      y2="230"
                      stroke="#64748b"
                      strokeWidth="1.8"
                    />

                    {/* Line: Benny Agent -> Benny Navigator */}
                    <line
                      x1="228"
                      y1="230"
                      x2="370"
                      y2="230"
                      stroke="#64748b"
                      strokeWidth="1.8"
                    />

                    {/* 2. Dashed Box Around Navigator */}
                    <rect
                      x="333"
                      y="158"
                      width="134"
                      height="144"
                      rx="22"
                      fill="rgba(255,255,255,0.55)"
                      stroke="#94a3b8"
                      strokeWidth="1.2"
                      strokeDasharray="4 4"
                    />
                    <rect
                      x="360"
                      y="147"
                      width="80"
                      height="22"
                      rx="11"
                      fill="#f1f5f9"
                      stroke="#cbd5e1"
                      strokeWidth="1"
                    />
                    <text
                      x="400"
                      y="162"
                      textAnchor="middle"
                      className="fill-slate-500 text-[11px] font-semibold"
                    >
                      Navigator
                    </text>

                    {/* Line: Navigator -> Local Tools (Below Navigator) + Clickable Wire Toggle */}
                    {(() => {
                      const isLocalEnabled =
                        network?.localServer?.enabled !== false;
                      return (
                        <g>
                          <line
                            x1="400"
                            y1="302"
                            x2="400"
                            y2="365"
                            stroke={isLocalEnabled ? "#64748b" : "#ef4444"}
                            strokeWidth="1.6"
                            strokeDasharray={isLocalEnabled ? "none" : "5 5"}
                            opacity={isLocalEnabled ? 0.9 : 0.7}
                          />
                          <g
                            className="cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleServer(
                                "Local Tools",
                                !isLocalEnabled
                              );
                            }}
                          >
                            <title>
                              {isLocalEnabled
                                ? "Click to disconnect all Local Tools"
                                : "Click to reconnect Local Tools"}
                            </title>
                            <circle
                              cx="400"
                              cy="334"
                              r="11"
                              fill={isLocalEnabled ? "#ffffff" : "#fef2f2"}
                              stroke={isLocalEnabled ? "#cbd5e1" : "#f87171"}
                              strokeWidth="1.5"
                            />
                            <text
                              x="400"
                              y="338"
                              textAnchor="middle"
                              className={`text-[9.5px] font-bold ${
                                isLocalEnabled
                                  ? "fill-emerald-600"
                                  : "fill-red-600"
                              }`}
                            >
                              {isLocalEnabled ? "●" : "✕"}
                            </text>
                          </g>
                        </g>
                      );
                    })()}

                    {/* 3. Curved Bezier Wires: Navigator -> Each MCP Server -> Tools */}
                    {network?.servers.map((srv, idx) => {
                      const y = rowYs[idx] ?? 230;
                      const isServerEnabled = srv.enabled;
                      const hasActiveTools =
                        isServerEnabled && srv.activeToolCount > 0;

                      const dCurve = `M ${navX + 30} ${navY} C ${
                        navX + 110
                      } ${navY}, ${mcpX - 110} ${y}, ${mcpX - 30} ${y}`;

                      const midX = Math.round((navX + 30 + (mcpX - 30)) / 2);
                      const midY = Math.round((navY + y) / 2);

                      const isSelectedServer =
                        selectedNode?.kind === "server" &&
                        selectedNode.serverName === srv.name;
                      const isSelectedTools =
                        selectedNode?.kind === "tools" &&
                        selectedNode.serverName === srv.name;

                      return (
                        <g key={srv.id}>
                          {/* Curve: Navigator -> MCP Server */}
                          <path
                            d={dCurve}
                            fill="none"
                            stroke={isServerEnabled ? "#64748b" : "#ef4444"}
                            strokeWidth={isServerEnabled ? "1.8" : "1.6"}
                            strokeDasharray={isServerEnabled ? "none" : "6 5"}
                            opacity={isServerEnabled ? 0.85 : 0.65}
                          />

                          {/* Clickable Link/Unlink Pill on the Wire */}
                          <g
                            className="cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleServer(srv.name, !srv.enabled);
                            }}
                          >
                            <title>
                              {isServerEnabled
                                ? `Click to break connection to ${srv.name}`
                                : `Click to reconnect ${srv.name}`}
                            </title>
                            <circle
                              cx={midX}
                              cy={midY}
                              r="12"
                              fill={isServerEnabled ? "#ffffff" : "#fef2f2"}
                              stroke={isServerEnabled ? "#cbd5e1" : "#f87171"}
                              strokeWidth="1.5"
                            />
                            <text
                              x={midX}
                              y={midY + 4}
                              textAnchor="middle"
                              className={`text-[10px] font-bold ${
                                isServerEnabled
                                  ? "fill-emerald-600"
                                  : "fill-red-600"
                              }`}
                            >
                              {isServerEnabled ? "●" : "✕"}
                            </text>
                          </g>

                          {/* Line: MCP Server -> Tools Node */}
                          <line
                            x1={mcpX + 30}
                            y1={y}
                            x2={toolX - 30}
                            y2={y}
                            stroke={hasActiveTools ? "#64748b" : "#cbd5e1"}
                            strokeWidth="1.8"
                            strokeDasharray={hasActiveTools ? "none" : "5 5"}
                          />

                          {/* MCP Server Node Circle */}
                          <g
                            className="cursor-pointer"
                            onClick={() =>
                              setSelectedNode({
                                kind: "server",
                                serverName: srv.name,
                              })
                            }
                          >
                            <circle
                              cx={mcpX}
                              cy={y}
                              r="29"
                              fill="#ffffff"
                              stroke={
                                !isServerEnabled
                                  ? "#f87171"
                                  : isSelectedServer
                                  ? "#127bc4"
                                  : "#e2e8f0"
                              }
                              strokeWidth={
                                isSelectedServer || !isServerEnabled
                                  ? "2.5"
                                  : "1.5"
                              }
                              filter="url(#node-shadow)"
                            />
                            {/* Status Dot on MCP Node */}
                            <circle
                              cx={mcpX + 20}
                              cy={y - 20}
                              r="5.5"
                              fill={isServerEnabled ? "#10b981" : "#ef4444"}
                              stroke="#ffffff"
                              strokeWidth="2"
                            />
                            <foreignObject
                              x={mcpX - 14}
                              y={y - 14}
                              width="28"
                              height="28"
                            >
                              <div className="flex h-full w-full items-center justify-center">
                                {getServerIcon(srv.icon)}
                              </div>
                            </foreignObject>
                            <text
                              x={mcpX}
                              y={y + 46}
                              textAnchor="middle"
                              className={`text-[12px] font-semibold ${
                                isServerEnabled
                                  ? "fill-slate-800"
                                  : "fill-slate-400 line-through"
                              }`}
                            >
                              {srv.name}
                            </text>
                          </g>

                          {/* Tools Count Node Circle */}
                          <g
                            className="cursor-pointer"
                            onClick={() =>
                              setSelectedNode({
                                kind: "tools",
                                serverName: srv.name,
                              })
                            }
                          >
                            <circle
                              cx={toolX}
                              cy={y}
                              r="27"
                              fill="#ffffff"
                              stroke={
                                isSelectedTools
                                  ? "#127bc4"
                                  : hasActiveTools
                                  ? "#e2e8f0"
                                  : "#cbd5e1"
                              }
                              strokeWidth={isSelectedTools ? "2.5" : "1.5"}
                              filter="url(#node-shadow)"
                            />
                            <foreignObject
                              x={toolX - 12}
                              y={y - 12}
                              width="24"
                              height="24"
                            >
                              <div className="flex h-full w-full items-center justify-center">
                                <IconTool
                                  size={18}
                                  className={
                                    hasActiveTools
                                      ? "text-primary"
                                      : "text-slate-400"
                                  }
                                />
                              </div>
                            </foreignObject>
                            <text
                              x={toolX}
                              y={y + 45}
                              textAnchor="middle"
                              className="fill-slate-700 text-[12px] font-medium"
                            >
                              {isServerEnabled
                                ? `${srv.activeToolCount}/${srv.toolCount} Tools`
                                : `0/${srv.toolCount} Tools`}
                            </text>
                          </g>
                        </g>
                      );
                    })}

                    {/* Node 1: Verified Instructors */}
                    <g
                      className="cursor-pointer"
                      onClick={() => setSelectedNode({ kind: "agent" })}
                    >
                      <circle
                        cx="82"
                        cy="230"
                        r="26"
                        fill="#ffffff"
                        stroke="#e2e8f0"
                        strokeWidth="1.5"
                        filter="url(#node-shadow)"
                      />
                      <foreignObject x="70" y="218" width="24" height="24">
                        <div className="flex h-full w-full items-center justify-center">
                          <IconUserCheck size={18} className="text-primary" />
                        </div>
                      </foreignObject>
                      <text
                        x="82"
                        y="270"
                        textAnchor="middle"
                        className="fill-slate-700 text-[11px] font-medium"
                      >
                        Instructors
                      </text>
                    </g>

                    {/* Node 2: Benny Agent */}
                    <g
                      className="cursor-pointer"
                      onClick={() => setSelectedNode({ kind: "agent" })}
                    >
                      <circle
                        cx="200"
                        cy="230"
                        r="28"
                        fill="#ffffff"
                        stroke={
                          selectedNode?.kind === "agent" ? "#127bc4" : "#e2e8f0"
                        }
                        strokeWidth={
                          selectedNode?.kind === "agent" ? "2.5" : "1.5"
                        }
                        filter="url(#node-shadow)"
                      />
                      <foreignObject x="180" y="210" width="40" height="40">
                        <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full">
                          <img
                            src="/benny-owl.png"
                            alt="Benny"
                            className="h-8 w-8 object-contain"
                          />
                        </div>
                      </foreignObject>
                      <text
                        x="200"
                        y="270"
                        textAnchor="middle"
                        className="fill-slate-800 text-[11px] font-semibold"
                      >
                        Benny Agent
                      </text>
                    </g>

                    {/* Node 3: Benny MCP Navigator */}
                    <g
                      className="cursor-pointer"
                      onClick={() => setSelectedNode({ kind: "navigator" })}
                    >
                      <circle
                        cx={navX}
                        cy={navY}
                        r="29"
                        fill="#ffffff"
                        stroke={
                          selectedNode?.kind === "navigator"
                            ? "#127bc4"
                            : "#e2e8f0"
                        }
                        strokeWidth={
                          selectedNode?.kind === "navigator" ? "2.5" : "1.5"
                        }
                        filter="url(#node-shadow)"
                      />
                      <foreignObject
                        x={navX - 13}
                        y={navY - 13}
                        width="26"
                        height="26"
                      >
                        <div className="flex h-full w-full items-center justify-center">
                          <IconCompass size={22} className="text-primary" />
                        </div>
                      </foreignObject>
                      <text
                        x={navX}
                        y={navY + 46}
                        textAnchor="middle"
                        className="fill-slate-800 text-[12px] font-semibold"
                      >
                        Benny Navigator
                      </text>
                    </g>

                    {/* Node 4: Local Tools (Below Navigator) */}
                    {(() => {
                      const localSrv = network?.localServer;
                      const isLocalEnabled = localSrv?.enabled !== false;
                      const localTotal = localSrv?.toolCount ?? 2;
                      const localActive = isLocalEnabled
                        ? localSrv?.activeToolCount ?? localTotal
                        : 0;

                      return (
                        <g
                          className="cursor-pointer"
                          onClick={() =>
                            setSelectedNode({ kind: "local_tools" })
                          }
                        >
                          <circle
                            cx="400"
                            cy="392"
                            r="25"
                            fill="#ffffff"
                            stroke={
                              !isLocalEnabled
                                ? "#f87171"
                                : selectedNode?.kind === "local_tools"
                                ? "#127bc4"
                                : "#e2e8f0"
                            }
                            strokeWidth={
                              selectedNode?.kind === "local_tools" ||
                              !isLocalEnabled
                                ? "2.5"
                                : "1.5"
                            }
                            filter="url(#node-shadow)"
                          />
                          <circle
                            cx="418"
                            cy="374"
                            r="5"
                            fill={isLocalEnabled ? "#10b981" : "#ef4444"}
                            stroke="#ffffff"
                            strokeWidth="2"
                          />
                          <foreignObject x="388" y="380" width="24" height="24">
                            <div className="flex h-full w-full items-center justify-center">
                              <IconSparkles
                                size={17}
                                className={
                                  isLocalEnabled
                                    ? "text-primary"
                                    : "text-slate-400"
                                }
                              />
                            </div>
                          </foreignObject>
                          <text
                            x="400"
                            y="434"
                            textAnchor="middle"
                            className={`text-[11px] font-semibold ${
                              isLocalEnabled
                                ? "fill-slate-700"
                                : "fill-slate-400 line-through"
                            }`}
                          >
                            {localActive}/{localTotal} Local Tools
                          </text>
                        </g>
                      );
                    })()}
                  </svg>
                </div>
              </div>
            )}

            {/* Bottom-Left Floating Zoom Controls */}
            <div className="absolute bottom-4 left-4 flex flex-col gap-2">
              <Button variant="ghost" size="sm"
                type="button"
                onClick={() =>
                  setZoom((z) => Math.min(1.25, Number((z + 0.1).toFixed(2))))
                }
                aria-label="Zoom in"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-primary/40 bg-white text-primary shadow-sm transition-transform hover:scale-105 hover:border-primary"
              >
                <IconPlus size={17} />
              </Button>
              <Button variant="ghost" size="sm"
                type="button"
                onClick={() =>
                  setZoom((z) => Math.max(0.75, Number((z - 0.1).toFixed(2))))
                }
                aria-label="Zoom out"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-primary/40 bg-white text-primary shadow-sm transition-transform hover:scale-105 hover:border-primary"
              >
                <IconMinus size={17} />
              </Button>
            </div>
          </div>
        </div>

        {/* Right Inspector & Real-Time Connection Control Panel (Responsive width, never clipped) */}
        <div className="w-full min-w-0 xl:w-[460px] xl:flex-shrink-0">
          <Card
            variant="elevated"
            padding="md"
            className="flex h-full max-h-[580px] flex-col overflow-hidden border border-slate-200 bg-white"
          >
            {!selectedNode ? (
              <div className="my-auto py-12 text-center">
                <Text size="sm" color="muted">
                  Select any node on the Information Network to inspect its
                  tools or toggle its connection.
                </Text>
              </div>
            ) : selectedNode.kind === "agent" ? (
              <Stack direction="vertical" gap="md">
                <Stack direction="horizontal" align="center" gap="sm">
                  <img
                    src="/benny-owl.png"
                    alt="Benny"
                    className="h-10 w-10 rounded-full border border-slate-200 p-0.5"
                  />
                  <div>
                    <Heading level={4} className="!m-0 text-base font-bold">
                      {network?.agent.name || "Benny AI Agent"}
                    </Heading>
                    <Text size="xs" color="muted">
                      Access restricted to Verified Instructors
                    </Text>
                  </div>
                </Stack>
                <Divider />
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                  <p className="m-0 font-semibold text-slate-900">
                    Isolation &amp; Security Policy
                  </p>
                  <p className="mt-1 mb-0">
                    • Only verified instructors can see or query Benny.
                  </p>
                  <p className="mt-1 mb-0">
                    • All API executions forward the instructor&apos;s own
                    session cookie in RAM so RBAC permissions are strictly
                    enforced.
                  </p>
                </div>
              </Stack>
            ) : selectedNode.kind === "navigator" ? (
              <Stack direction="vertical" gap="md">
                <Stack direction="horizontal" align="center" gap="sm">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary-50 text-primary">
                    <IconCompass size={22} />
                  </div>
                  <div>
                    <Heading level={4} className="!m-0 text-base font-bold">
                      Benny MCP Navigator
                    </Heading>
                    <Text size="xs" color="muted">
                      3-Step Lazy Schema &amp; Vector Tool Harness
                    </Text>
                  </div>
                </Stack>
                <Divider />
                <Stack direction="vertical" gap="xs">
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <Text size="xs" weight="semibold" className="text-primary">
                      1. suggest_tools (Qdrant &apos;mcp_tools&apos;)
                    </Text>
                    <p className="m-0 mt-1 text-xs text-slate-600">
                      Embeds user intent and performs pre-filtered vector search
                      across connected MCP servers.
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <Text size="xs" weight="semibold" className="text-primary">
                      2. get_tool_info (Schema Lookup)
                    </Text>
                    <p className="m-0 mt-1 text-xs text-slate-600">
                      Retrieves the JSON input_schema for selected tools from
                      Qdrant only when needed.
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <Text size="xs" weight="semibold" className="text-primary">
                      3. invoke_tools (Isolated Execution)
                    </Text>
                    <p className="m-0 mt-1 text-xs text-slate-600">
                      Executes Conductor REST APIs (Projects/Books MCP) or
                      Qdrant KB vector search (Insights MCP). Immediately blocks
                      any disconnected MCP or tool.
                    </p>
                  </div>
                </Stack>
              </Stack>
            ) : selectedServer ? (
              <div className="flex flex-1 flex-col overflow-hidden">
                {/* Selected MCP Server Header & Master Connection Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-50">
                      {getServerIcon(selectedServer.icon)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Heading
                          level={4}
                          className="!m-0 whitespace-nowrap text-base font-bold text-slate-900"
                        >
                          {selectedServer.name}
                        </Heading>
                        <Badge
                          label={
                            selectedServer.enabled
                              ? "Connected"
                              : "Disconnected"
                          }
                          variant={
                            selectedServer.enabled ? "success" : "danger"
                          }
                          size="sm"
                          dot
                        />
                      </div>
                      <Text size="xs" color="muted" className="block mt-0.5">
                        {selectedServer.activeToolCount} of{" "}
                        {selectedServer.toolCount} tools active
                      </Text>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant={selectedServer.enabled ? "destructive" : "primary"}
                    className="shrink-0 whitespace-nowrap !px-4 !py-2"
                    icon={
                      selectedServer.enabled ? (
                        <IconLinkOff size={15} />
                      ) : (
                        <IconLink size={15} />
                      )
                    }
                    loading={togglingKey === `server:${selectedServer.name}`}
                    onClick={() =>
                      handleToggleServer(
                        selectedServer.name,
                        !selectedServer.enabled
                      )
                    }
                  >
                    {selectedServer.enabled
                      ? selectedServer.name === "Local Tools"
                        ? "Disconnect Local"
                        : "Disconnect MCP"
                      : selectedServer.name === "Local Tools"
                      ? "Connect Local"
                      : "Connect MCP"}
                  </Button>
                </div>

                <p className="m-0 mb-3 text-xs leading-relaxed text-slate-600">
                  {selectedServer.description}
                </p>

                <Divider />

                {/* Individual Tools List inside this MCP / Local Group */}
                <div className="mt-3 mb-2 flex items-center justify-between">
                  <Text size="xs" weight="semibold" color="muted">
                    TOOLS IN {selectedServer.name.toUpperCase()} (
                    {selectedServer.toolCount})
                  </Text>
                  {!selectedServer.enabled && (
                    <span className="text-[11px] font-semibold text-red-600">
                      {selectedServer.name === "Local Tools"
                        ? "Local Tools Disconnected"
                        : "Parent MCP Disconnected"}
                    </span>
                  )}
                </div>

                <div className="benny-insights-scroll relative flex-1 space-y-2.5 overflow-y-auto pr-1.5">
                  {selectedServer.tools.map((tool) => {
                    const isSchemaOpen = expandedToolSchema === tool.name;
                    const isDescExpanded = Boolean(
                      expandedDescriptions[tool.name]
                    );
                    const isToolBusy = togglingKey === `tool:${tool.name}`;
                    const availability = toolAvailability(tool);

                    return (
                      <div
                        key={tool.id}
                        className={`rounded-xl border bg-white p-3 transition-colors ${
                          availability.border
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Badge
                            label={tool.method}
                            variant={
                              tool.method === "VECTOR" ? "warning" : "primary"
                            }
                            size="sm"
                          />

                          <Button variant="ghost" size="sm"
                            type="button"
                            disabled={isToolBusy || tool.betaPaused}
                            onClick={() =>
                              handleToggleTool(tool.name, !tool.enabled)
                            }
                            title={
                              tool.betaPaused ? availability.reason : tool.enabled
                                ? "Click to disconnect this tool"
                                : "Click to reconnect this tool"
                            }
                            className="cursor-pointer border-0 bg-transparent p-0 disabled:opacity-50"
                          >
                            <Badge
                              label={availability.label}
                              variant={availability.variant}
                              size="sm"
                              icon={
                                tool.effectiveEnabled ? (
                                  <IconPlugConnected size={13} />
                                ) : (
                                  <IconPlugConnectedX size={13} />
                                )
                              }
                            />
                          </Button>
                        </div>

                        <div className="mt-2">
                          <Text
                            as="div"
                            size="xs"
                            weight="bold"
                            className="font-mono text-slate-900 break-words"
                          >
                            {tool.name}
                          </Text>
                          {availability.reason && <p className="m-0! mt-1! text-xs text-slate-500">{availability.reason}</p>}
                          <Text
                            as="div"
                            size="xs"
                            color="muted"
                            className="mt-0.5 font-mono !text-[11px] break-all"
                          >
                            {tool.route}
                          </Text>
                        </div>

                        <Collapsible open={isDescExpanded} onOpenChange={open => setExpandedDescriptions(previous => ({ ...previous, [tool.name]: open }))} className="mt-2">
                          <Collapsible.Trigger className="text-left text-xs text-slate-600" aria-label={`Tool description: ${tool.name}`}>
                            {isDescExpanded ? "Hide description" : <span className="line-clamp-2 whitespace-pre-line">{tool.description}</span>}
                          </Collapsible.Trigger>
                          <Collapsible.Content><p className="m-0 whitespace-pre-line text-xs leading-relaxed text-slate-600">{tool.description}</p></Collapsible.Content>
                        </Collapsible>

                        <Collapsible open={isSchemaOpen} onOpenChange={open => setExpandedToolSchema(open ? tool.name : null)}>
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pt-1">
                            <Collapsible.Trigger className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                              {isSchemaOpen ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                              {isSchemaOpen ? "Hide inline schema" : "Inspect input_schema"}
                            </Collapsible.Trigger>
                            <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0" size="sm" variant="ghost" aria-label="Expand tool details"
                              icon={<IconMaximize size={15} />} onClick={() => setModalTool(tool)} />
                          </div>
                          <Collapsible.Content>
                            <pre className="benny-insights-scroll benny-schema-pre mt-2 max-h-40 overflow-y-auto rounded-lg bg-slate-900 p-2.5 text-slate-100">{JSON.stringify(tool.input_schema, null, 2)}</pre>
                          </Collapsible.Content>
                        </Collapsible>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </Card>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          SECTION 2: INSTRUCTOR USAGE, TOKEN SPEND & CONVERSATION EXPLORER
         ═══════════════════════════════════════════════════════════════════════════ */}
      {(() => {
        const filteredSessions = allSessions.filter((s) => {
          if (selectedInstructorId && s.userId !== selectedInstructorId) {
            return false;
          }
          if (sessionStatusFilter === "active" && s.is_deleted) {
            return false;
          }
          if (sessionStatusFilter === "deleted" && !s.is_deleted) {
            return false;
          }
          if (sessionSearch.trim()) {
            const q = sessionSearch.toLowerCase();
            const matchTitle = s.title.toLowerCase().includes(q);
            const matchUser =
              s.userName.toLowerCase().includes(q) ||
              s.userEmail.toLowerCase().includes(q);
            const matchId = s.sessionId.toLowerCase().includes(q) || s.userId.toLowerCase().includes(q);
            const matchMsg = s.messages.some((m) =>
              m.content.toLowerCase().includes(q)
            );
            return matchTitle || matchUser || matchId || matchMsg;
          }
          return true;
        });

        const activeSession =
          filteredSessions.find((s) => s.sessionId === selectedSessionId) ||
          filteredSessions[0] ||
          null;

        const maxInstructorTokens = Math.max(
          1,
          ...instructors.map((i) => i.totalTokens)
        );

        return (
          <div className="mt-10 border-t border-slate-200 pt-8">
            {/* Section Header */}
            <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <Stack direction="horizontal" align="center" gap="sm">
                  <Heading
                    level={3}
                    className="!m-0 text-xl font-bold text-slate-900"
                  >
                    Instructor Usage, Token Spend &amp; Session Explorer
                  </Heading>
                  <Badge
                    label="Granular Audit & Telemetry"
                    variant="primary"
                    size="sm"
                  />
                </Stack>
                <Text size="sm" color="muted">
                  Monitor per-instructor token consumption, inspect full session
                  conversations (including soft-deleted threads), and audit
                  every MCP tool invocation.
                </Text>
              </div>

              <Button
                size="sm"
                variant="outline"
                icon={<IconRefresh size={15} />}
                onClick={fetchAnalytics}
                disabled={analyticsLoading}
              >
                Refresh Usage Data
              </Button>
            </div>

            {analyticsSummary?.hasMoreSessions && <p role="status" className="mb-4 text-sm text-amber-800">Overall session totals and recent-prompt counts cover the 200 most recently active sessions. Recorded spending covers the complete usage ledger. Search can find users and session IDs beyond this list.</p>}
            <Collapsible className="mb-4">
              <Collapsible.Trigger className="davis-disclosure-trigger">Provider billing details (optional)</Collapsible.Trigger>
              <Collapsible.Content><BennyBilling refresh={analyticsLoading} /></Collapsible.Content>
            </Collapsible>

            {/* Exact-Rate Per-Request Tracked Spend Summary (All Surfaces) */}
            <Card
              variant="outline"
              padding="md"
              className="mb-6 border-slate-200 bg-white shadow-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <Text weight="semibold">
                    Tracked Benny spend · All users · Month to date (UTC)
                  </Text>
                  {(analyticsSummary?.trackedEventCount || 0) > 0 ? (
                    <>
                      <div className="my-1.5 flex flex-wrap items-baseline gap-3">
                        <span
                          className="text-2xl font-bold text-slate-900"
                          title={`Calculated tracked this month (UTC): $${(analyticsSummary?.monthTrackedCostUsd || 0).toFixed(8)} USD`}
                        >
                          {formatTrackedUsd(
                            analyticsSummary?.monthTrackedCostUsd || 0
                          )}
                        </span>
                        <span className="text-xs font-medium text-slate-500">
                          this month (UTC) · {(analyticsSummary?.monthTokens || 0).toLocaleString()} tokens · {analyticsSummary?.monthEventCount || 0} calls
                        </span>
                        <span className="text-xs text-slate-400">•</span>
                        <span
                          className="text-sm font-semibold text-slate-700"
                          title={`Calculated tracked all-time: $${(analyticsSummary?.trackedCostUsd || 0).toFixed(8)} USD`}
                        >
                          {formatTrackedUsd(
                            analyticsSummary?.trackedCostUsd || 0
                          )}{" "}
                          all tracked time
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <span>All recorded activity:</span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                          Chat (gpt-6.1-sol):{" "}
                          <strong>
                            {formatTrackedUsd(
                              analyticsSummary?.costBreakdown?.chatUsd || 0
                            )}
                          </strong>{" "}
                          ({analyticsSummary?.costBreakdown?.chatCalls || 0})
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                          Decisions (gpt-6-luna):{" "}
                          <strong>
                            {formatTrackedUsd(
                              analyticsSummary?.costBreakdown?.decisionsUsd || 0
                            )}
                          </strong>{" "}
                          ({analyticsSummary?.costBreakdown?.decisionsCalls || 0})
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                          Voice STT (gpt-transcribe):{" "}
                          <strong>
                            {formatTrackedUsd(
                              analyticsSummary?.costBreakdown
                                ?.voiceTranscribeUsd || 0
                            )}
                          </strong>{" "}
                          ({analyticsSummary?.costBreakdown?.voiceTranscribeCalls || 0})
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                          Voice TTS (gpt-realtime-2.1-mini):{" "}
                          <strong>
                            {formatTrackedUsd(
                              analyticsSummary?.costBreakdown?.voiceSpeakUsd || 0
                            )}
                          </strong>{" "}
                          ({analyticsSummary?.costBreakdown?.voiceSpeakCalls || 0})
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                          Embeddings:{" "}
                          <strong>
                            {formatTrackedUsd(
                              analyticsSummary?.costBreakdown?.embeddingUsd || 0
                            )}
                          </strong>{" "}
                          ({analyticsSummary?.costBreakdown?.embeddingCalls || 0})
                        </span>
                        {(analyticsSummary?.totalTrackedInputTokens || 0) > 0 && (
                          <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
                            Prompt cache hit:{" "}
                            <strong>
                              {Math.round(
                                ((analyticsSummary?.totalCachedInputTokens || 0) /
                                  (analyticsSummary?.totalTrackedInputTokens ||
                                    1)) *
                                  100
                              )}
                              %
                            </strong>
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="my-1.5 text-sm text-slate-600">
                      No cost-tracked calls recorded yet. New chat, Decisions
                      review, voice (STT/TTS), and embedding calls will record
                      model &amp; cache-rate costs automatically;
                      pre-tracking legacy sessions remain token-only.
                    </p>
                  )}
                  <Text size="xs" color="muted" className="mt-2 block">
                    Computed per API call from provider-reported input, cached
                    input, cache-write, output, audio token, and duration usage
                    (rate table {analyticsSummary?.pricingVersion || "2026-12-08"}).
                    {" "}Calculated costs, not a final invoice. The monthly window starts on the 1st at 00:00 UTC and ends now. Each user has a $10 monthly limit across all sessions; a request already running may finish.
                    {(analyticsSummary?.unpricedEventCount || 0) > 0
                      ? ` ${analyticsSummary?.unpricedEventCount} call(s) used an unpriced model and were excluded from dollar sums.`
                      : ""}
                  </Text>
                </div>
              </div>
            </Card>

            {/* 4 Summary KPI Stat Cards */}
            <p className="mb-3 text-sm text-slate-500">All users · Recorded session history</p>
            <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Card
                variant="outline"
                padding="md"
                className="border-slate-200 bg-white shadow-xs"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <Text size="xs" weight="semibold" color="muted">
                      TOTAL TOKENS SPENT
                    </Text>
                    <p className="m-0 mt-1 text-2xl font-bold text-slate-900">
                      {(analyticsSummary?.totalTokens || 0).toLocaleString()}
                    </p>
                    <p className="m-0 mt-1 text-xs text-slate-500">
                      Prompt:{" "}
                      <span className="font-semibold text-slate-700">
                        {(analyticsSummary?.promptTokens || 0).toLocaleString()}
                      </span>{" "}
                      • Completion:{" "}
                      <span className="font-semibold text-slate-700">
                        {(
                          analyticsSummary?.completionTokens || 0
                        ).toLocaleString()}
                      </span>
                    </p>
                  </div>
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-50 text-primary">
                    <IconCoins size={22} />
                  </div>
                </div>
              </Card>

              <Card
                variant="outline"
                padding="md"
                className="border-slate-200 bg-white shadow-xs"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <Text size="xs" weight="semibold" color="muted">
                      ACTIVE INSTRUCTORS
                    </Text>
                    <p className="m-0 mt-1 text-2xl font-bold text-slate-900">
                      {analyticsSummary?.uniqueInstructors || 0}
                    </p>
                    <p className="m-0 mt-1 text-xs text-slate-500">
                      {(analyticsSummary?.totalQueries || 0).toLocaleString()}{" "}
                      total prompts sent to Benny
                    </p>
                  </div>
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                    <IconUsers size={22} />
                  </div>
                </div>
              </Card>

              <Card
                variant="outline"
                padding="md"
                className="border-slate-200 bg-white shadow-xs"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <Text size="xs" weight="semibold" color="muted">
                      TOTAL SESSIONS
                    </Text>
                    <p className="m-0 mt-1 text-2xl font-bold text-slate-900">
                      {analyticsSummary?.totalSessions || 0}
                    </p>
                    <p className="m-0 mt-1 text-xs text-slate-500">
                      <span className="font-semibold text-emerald-600">
                        {analyticsSummary?.activeSessions || 0} active
                      </span>{" "}
                      •{" "}
                      <span className="font-semibold text-amber-600">
                        {analyticsSummary?.deletedSessions || 0} deleted by user
                      </span>
                    </p>
                  </div>
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                    <IconMessages size={22} />
                  </div>
                </div>
              </Card>

              <Card
                variant="outline"
                padding="md"
                className="border-slate-200 bg-white shadow-xs"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <Text size="xs" weight="semibold" color="muted">
                      INSTRUCTOR FEEDBACK
                    </Text>
                    <div className="mt-1 flex items-center gap-3">
                      <span className="inline-flex items-center gap-1 text-lg font-bold text-emerald-600">
                        <IconThumbUpFilled size={18} />
                        {analyticsSummary?.helpfulCount || 0}
                      </span>
                      <span className="inline-flex items-center gap-1 text-lg font-bold text-red-500">
                        <IconThumbDownFilled size={18} />
                        {analyticsSummary?.unhelpfulCount || 0}
                      </span>
                    </div>
                    <p className="m-0 mt-1 text-xs text-slate-500">
                      Per-message thumbs-up / thumbs-down ratings
                    </p>
                  </div>
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                    <IconChartBar size={22} />
                  </div>
                </div>
              </Card>
            </div>

            {/* Per-Instructor Usage & Token Breakdown */}
            <Card
              variant="outline"
              padding="md"
              className="mb-6 border-slate-200 bg-white shadow-xs"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Heading
                    level={4}
                    className="!m-0 text-base font-bold text-slate-900"
                  >
                    Per-Instructor Token &amp; Session Breakdown
                  </Heading>
                  <Text size="xs" color="muted">
                    Click an instructor to filter their sessions and inspect
                    their conversations below
                  </Text>
                </div>
                {selectedInstructorId && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void fetchAnalytics()}
                  >
                    Show All Instructors ({instructors.length})
                  </Button>
                )}
              </div>

              <InstructorSearch disabled={analyticsLoading} onSelect={user => void openInstructor(user.userId, user.matchedSessionId)} />
              {analyticsLoading && <Text size="sm" color="muted">Loading usage…</Text>}
              {instructors.length === 0 && !focusedInstructor ? (
                <div className="py-6 text-center text-sm text-slate-500">
                  No instructor agent sessions recorded yet.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {(focusedInstructor ? [focusedInstructor] : instructors.slice((instructorPage - 1) * 9, instructorPage * 9)).map((inst) => {
                    const isSelected = selectedInstructorId === inst.userId;
                    const pct = Math.min(
                      100,
                      Math.max(
                        6,
                        Math.round(
                          (inst.totalTokens / maxInstructorTokens) * 100
                        )
                      )
                    );

                    return (
                      <div
                        key={inst.userId}
                        onClick={() => { if (!analyticsLoading && selectedInstructorId !== inst.userId) void openInstructor(inst.userId); }}
                        className={`cursor-pointer rounded-xl border p-3.5 transition-all ${
                          isSelected
                            ? "border-primary bg-primary-50/40 ring-2 ring-primary/20"
                            : "border-slate-200 bg-slate-50/50 hover:border-primary/50 hover:bg-white"
                        }`}
                      >
                        <BennySuspensionBanner access={inst.bennyAccess} />
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Avatar
                              src={inst.avatar}
                              name={inst.name}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <p className="m-0 truncate text-sm font-bold text-slate-900">
                                {inst.name}
                              </p>
                              <p className="m-0 truncate text-xs text-slate-500">
                                {inst.email || inst.userId}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1">
                            {(inst.trackedEventCount || 0) > 0 ? (
                              <span
                                title={`Calculated tracked all-time: $${(inst.trackedCostUsd || 0).toFixed(8)} USD • This month (UTC): $${(inst.monthTrackedCostUsd || 0).toFixed(8)} USD`}
                              >
                                <Badge
                                  label={formatTrackedUsd(
                                    inst.trackedCostUsd || 0
                                  )}
                                  variant="success"
                                  size="sm"
                                />
                              </span>
                            ) : (
                              <Badge
                                label="No tracked $ yet"
                                variant="default"
                                size="sm"
                              />
                            )}
                            <Badge
                              label={`${inst.totalTokens.toLocaleString()} tokens`}
                              variant="primary"
                              size="sm"
                            />
                          </div>
                        </div>

                        {(inst.canManageAccess || (inst.trackedEventCount || 0) > 0) && (
                          <div className="mt-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-[11px] text-slate-600">
                            <div className="flex flex-wrap items-center justify-between gap-1 font-medium text-slate-700">
                              <span>
                                Month to date (UTC):{" "}
                                <strong>
                                  {formatTrackedUsd(
                                    inst.monthTrackedCostUsd || 0
                                  )}
                                </strong>{" / $10"}
                              </span>
                              <span>
                                {(inst.monthTokens || 0).toLocaleString()} tokens · {inst.monthEventCount || 0} tracked{" "}
                                {inst.monthEventCount === 1
                                  ? "call"
                                  : "calls"}
                              </span>
                            </div>
                            {inst.costBreakdown && (
                              <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500">
                                <span>All recorded activity:</span>
                                {inst.costBreakdown.chatCalls > 0 && (
                                  <span>
                                    Chat:{" "}
                                    {formatTrackedUsd(
                                      inst.costBreakdown.chatUsd
                                    )}
                                  </span>
                                )}
                                {inst.costBreakdown.decisionsCalls > 0 && (
                                  <span>
                                    Decisions:{" "}
                                    {formatTrackedUsd(
                                      inst.costBreakdown.decisionsUsd
                                    )}
                                  </span>
                                )}
                                {(inst.costBreakdown.voiceTranscribeCalls > 0 ||
                                  inst.costBreakdown.voiceSpeakCalls > 0) && (
                                  <span>
                                    Voice:{" "}
                                    {formatTrackedUsd(
                                      inst.costBreakdown.voiceTranscribeUsd +
                                        inst.costBreakdown.voiceSpeakUsd
                                    )}
                                  </span>
                                )}
                                {inst.costBreakdown.embeddingCalls > 0 && (
                                  <span>
                                    Embed:{" "}
                                    {formatTrackedUsd(
                                      inst.costBreakdown.embeddingUsd
                                    )}
                                  </span>
                                )}
                                {(inst.cachedInputTokens || 0) > 0 && (
                                  <span className="text-emerald-700">
                                    Cached:{" "}
                                    {(
                                      inst.cachedInputTokens || 0
                                    ).toLocaleString()}{" "}
                                    tok
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        <p className="mt-5! mb-2! text-sm text-slate-600"><strong>{inst.promptsLast24h ?? 0}</strong> recorded prompts in the last 24 hours</p>
                        {/* Token Usage Share Bar */}
                        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full rounded-full bg-primary transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                          <span>
                            <strong>{inst.sessionCount}</strong>{" "}
                            {inst.sessionCount === 1 ? "session" : "sessions"} (
                            {inst.activeSessionCount} active
                            {inst.deletedSessionCount > 0
                              ? `, ${inst.deletedSessionCount} deleted`
                              : ""}
                            )
                          </span>
                          <span>
                            <strong>{inst.queryCount}</strong>{" "}
                            {inst.queryCount === 1 ? "query" : "queries"}
                          </span>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span>
                            Prompt: {inst.promptTokens.toLocaleString()} • Out:{" "}
                            {inst.completionTokens.toLocaleString()}
                          </span>
                          <span>
                            Last active:{" "}
                            {new Date(inst.lastActiveAt).toLocaleDateString(
                              undefined,
                              {
                                month: "short",
                                day: "numeric",
                                year: "numeric",
                              }
                            )}
                          </span>
                        </div>
                        {inst.canManageAccess ? <BennyAccessControl
                          userId={inst.userId} name={inst.name} access={inst.bennyAccess}
                          onChange={access => { setInstructors(previous => previous.map(item => item.userId === inst.userId ? { ...item, bennyAccess: access } : item)); setFocusedInstructor(previous => previous?.userId === inst.userId ? { ...previous, bennyAccess: access } : previous); }}
                        /> : <p className="mt-3 text-xs text-slate-500">No linked account; access cannot be changed.</p>}
                      </div>
                    );
                  })}
                </div>
              )}
              {!focusedInstructor && instructors.length > 9 && <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <Text size="sm" color="muted">Showing {(instructorPage - 1) * 9 + 1}–{Math.min(instructorPage * 9, instructors.length)} of {instructors.length} instructors</Text>
                <Pagination page={instructorPage} totalPages={Math.ceil(instructors.length / 9)} onChange={setInstructorPage} size="sm" />
              </div>}
            </Card>

            {sessionViewTruncated && <p role="status" className="mb-3 text-sm text-slate-500">This conversation view includes up to 200 sessions. Search by session ID above to open an older session.</p>}
            {/* Split-Pane Session List & Full Conversation Transcript Inspector */}
            <div className="flex flex-col items-stretch gap-5 xl:flex-row">
              {/* Left Pane: Sessions List with Token Badges */}
              <div className="w-full xl:w-[420px] xl:flex-shrink-0">
                <Card
                  variant="elevated"
                  padding="md"
                  className="flex h-[640px] flex-col overflow-hidden border border-slate-200 bg-white"
                >
                  <div className="mb-3 flex items-center justify-between">
                    <Heading
                      level={4}
                      className="!m-0 text-base font-bold text-slate-900"
                    >
                      Sessions ({filteredSessions.length})
                    </Heading>
                    <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
                      {(["all", "active", "deleted"] as const).map((tab) => (
                        <Button variant="ghost" size="sm"
                          key={tab}
                          type="button"
                          onClick={() => setSessionStatusFilter(tab)}
                          className={`rounded-md px-2 py-1 text-xs font-medium capitalize transition-colors ${
                            sessionStatusFilter === tab
                              ? "bg-white text-slate-900 shadow-2xs"
                              : "text-slate-500 hover:text-slate-800"
                          }`}
                        >
                          {tab}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <div className="relative mb-3">
                    <Input
                      name="session-search"
                      label="Search sessions"
                      labelClassName="sr-only"
                      size="sm"
                      placeholder="Search by prompt, instructor, or session ID..."
                      value={sessionSearch}
                      onChange={(e) => setSessionSearch(e.target.value)}
                      leftIcon={<IconSearch size={15} />}
                    />
                  </div>

                  <div className="benny-insights-scroll relative flex-1 space-y-2.5 overflow-y-auto pr-1">
                    {analyticsLoading ? (
                      <div className="my-auto flex flex-col items-center gap-2 py-16">
                        <Spinner size="md" />
                        <Text size="xs" color="muted">
                          Loading sessions &amp; token metrics...
                        </Text>
                      </div>
                    ) : filteredSessions.length === 0 ? (
                      <div className="py-16 text-center text-xs text-slate-500">
                        No matching sessions found.
                      </div>
                    ) : (
                      filteredSessions.map((sess) => {
                        const isSelected =
                          activeSession?.sessionId === sess.sessionId;
                        const formattedDate = new Date(
                          sess.updatedAt
                        ).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        });

                        return (
                          <div
                            key={sess.sessionId}
                            onClick={() => setSelectedSessionId(sess.sessionId)}
                            className={`cursor-pointer rounded-xl border p-3 transition-all ${
                              isSelected
                                ? "border-primary bg-primary-50/50 shadow-xs ring-1 ring-primary/25"
                                : "border-slate-200 bg-white hover:border-primary/40 hover:bg-slate-50/70"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="m-0 line-clamp-1 text-sm font-bold text-slate-900">
                                {sess.title}
                              </p>
                              <div className="flex flex-shrink-0 items-center gap-1">
                                {(sess.trackedEventCount || 0) > 0 && (
                                  <Badge
                                    label={formatTrackedUsd(
                                      sess.trackedCostUsd || 0
                                    )}
                                    variant="success"
                                    size="sm"
                                  />
                                )}
                                {sess.totalTokens > 0 ? (
                                  <Badge
                                    label={`${sess.totalTokens.toLocaleString()} tok`}
                                    variant="primary"
                                    size="sm"
                                  />
                                ) : (
                                  <Badge
                                    label="Legacy (untracked)"
                                    variant="default"
                                    size="sm"
                                  />
                                )}
                              </div>
                            </div>

                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-medium text-slate-700">
                                {sess.userName}
                              </span>
                              {sess.is_deleted ? (
                                <Badge
                                  label="Deleted by user"
                                  variant="warning"
                                  size="sm"
                                />
                              ) : (
                                <Badge
                                  label="Active"
                                  variant="success"
                                  size="sm"
                                  dot
                                />
                              )}
                              {sess.helpfulCount > 0 && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                                  <IconThumbUpFilled size={11} />
                                  {sess.helpfulCount}
                                </span>
                              )}
                              {sess.unhelpfulCount > 0 && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-600">
                                  <IconThumbDownFilled size={11} />
                                  {sess.unhelpfulCount}
                                </span>
                              )}
                            </div>

                            <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                              <span>
                                {sess.messageCount} messages ({sess.queryCount}{" "}
                                {sess.queryCount === 1 ? "turn" : "turns"})
                              </span>
                              <span>{formattedDate}</span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </Card>
              </div>

              {/* Right Pane: Full Session Conversation & Tool Trace Inspector */}
              <div className="min-w-0 flex-1">
                <Card
                  variant="elevated"
                  padding="none"
                  className="flex h-[640px] flex-col overflow-hidden border border-slate-200 bg-white"
                >
                  {!activeSession ? (
                    <div className="m-auto py-16 text-center">
                      <Text size="sm" color="muted">
                        Select a session on the left to inspect its full
                        conversation transcript, tool execution trace, and token
                        breakdown.
                      </Text>
                    </div>
                  ) : (
                    <>
                      {/* Session Inspector Top Header */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-3.5">
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar
                            src={activeSession.userAvatar}
                            name={activeSession.userName}
                            size="md"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <Heading
                                level={4}
                                className="!m-0 truncate text-base font-bold text-slate-900"
                              >
                                {activeSession.userName}
                              </Heading>
                              {activeSession.userEmail && (
                                <span className="text-xs text-slate-500">
                                  ({activeSession.userEmail})
                                </span>
                              )}
                              {activeSession.is_deleted ? (
                                <Badge
                                  label="Soft-Deleted by Instructor"
                                  variant="warning"
                                  size="sm"
                                />
                              ) : (
                                <Badge
                                  label="Active Session"
                                  variant="success"
                                  size="sm"
                                  dot
                                />
                              )}
                            </div>
                            <p className="m-0 mt-0.5 font-mono text-[11px] text-slate-500">
                              Session ID: {activeSession.sessionId}
                            </p>
                          </div>
                        </div>

                        {/* Granular Session Token Pill Box */}
                        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 shadow-2xs">
                          {activeSession.totalTokens > 0 ? (
                            <>
                              <div className="text-right">
                                <span className="block text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                                  Prompt Tokens
                                </span>
                                <span className="font-mono text-xs font-bold text-slate-700">
                                  {activeSession.promptTokens.toLocaleString()}
                                </span>
                              </div>
                              <div className="h-6 w-px bg-slate-200" />
                              <div className="text-right">
                                <span className="block text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                                  Completion
                                </span>
                                <span className="font-mono text-xs font-bold text-slate-700">
                                  {activeSession.completionTokens.toLocaleString()}
                                </span>
                              </div>
                              <div className="h-6 w-px bg-slate-200" />
                              <div className="text-right">
                                <span className="block text-[10px] font-semibold tracking-wider text-primary uppercase">
                                  Session Total
                                </span>
                                <span className="font-mono text-sm font-bold text-primary">
                                  {activeSession.totalTokens.toLocaleString()}{" "}
                                  tokens
                                </span>
                              </div>
                              {(activeSession.trackedEventCount || 0) > 0 && (
                                <>
                                  <div className="h-6 w-px bg-slate-200" />
                                  <div
                                    className="text-right"
                                    title={`Calculated tracked session cost: $${(activeSession.trackedCostUsd || 0).toFixed(8)} USD`}
                                  >
                                    <span className="block text-[10px] font-semibold tracking-wider text-emerald-700 uppercase">
                                      Tracked Cost
                                    </span>
                                    <span className="font-mono text-sm font-bold text-emerald-700">
                                      {formatTrackedUsd(
                                        activeSession.trackedCostUsd || 0
                                      )}
                                    </span>
                                  </div>
                                </>
                              )}
                            </>
                          ) : (
                            <div className="text-right">
                              <span className="block text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                                Token Telemetry
                              </span>
                              <span className="text-xs font-medium text-slate-500">
                                Not tracked (pre-telemetry legacy session)
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Full Conversation Messages & Tool Traces */}
                      <ConversationScroll resetKey={activeSession.sessionId} className="benny-insights-scroll bg-slate-50/40 p-5" contentClassName="gap-4">
                        {activeSession.messages.map((msg, mIdx) => {
                          const isUser = msg.role === "user";
                          const steps = msg.steps || [];
                          const workedSec = msg.durationMs
                            ? Math.max(1, Math.round(msg.durationMs / 1000))
                            : null;

                          return (
                            <div
                              key={mIdx}
                              className={`flex w-full gap-3 ${
                                isUser ? "justify-end" : "justify-start"
                              }`}
                            >
                              {!isUser && (
                                <img
                                  src="/benny-owl.png"
                                  alt="Benny"
                                  className="mt-1 h-8 w-8 flex-shrink-0 rounded-full border border-slate-200 bg-white object-contain p-0.5"
                                />
                              )}

                              <div
                                className={`flex min-w-0 max-w-[82%] flex-col gap-1.5 ${
                                  isUser ? "items-end" : "items-start"
                                }`}
                              >
                                {/* Metadata bar above message */}
                                <div className="flex flex-wrap items-center gap-2 px-1 text-[11px] text-slate-500">
                                  <span className="font-semibold text-slate-700">
                                    {isUser
                                      ? activeSession.userName
                                      : "Benny Agent"}
                                  </span>
                                  {msg.timestamp && (
                                    <time dateTime={msg.timestamp}>
                                      {new Date(
                                        msg.timestamp
                                      ).toLocaleString(undefined, {
                                        month: "short",
                                        day: "numeric",
                                        year: "numeric",
                                        hour: "numeric",
                                        minute: "2-digit",
                                      })}
                                    </time>
                                  )}
                                  {!isUser &&
                                    (msg.tokenUsage &&
                                    msg.tokenUsage.totalTokens > 0 ? (
                                      <span className="rounded bg-primary-50 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-primary">
                                        {msg.tokenUsage.totalTokens.toLocaleString()}{" "}
                                        tokens (
                                        {msg.tokenUsage.promptTokens.toLocaleString()}{" "}
                                        in /{" "}
                                        {msg.tokenUsage.completionTokens.toLocaleString()}{" "}
                                        out
                                        {msg.tokenUsage.cachedTokens
                                          ? ` • ${msg.tokenUsage.cachedTokens.toLocaleString()} cached`
                                          : ""}
                                        )
                                        {typeof msg.tokenUsage.costUsd ===
                                        "number"
                                          ? ` • ${formatTrackedUsd(msg.tokenUsage.costUsd)}`
                                          : ""}
                                      </span>
                                    ) : (
                                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500">
                                        Not tracked (legacy)
                                      </span>
                                    ))}
                                  {!isUser && msg.feedback === "up" && (
                                    <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700">
                                      <IconThumbUpFilled size={11} /> Helpful
                                    </span>
                                  )}
                                  {!isUser && msg.feedback === "down" && (
                                    <span className="inline-flex items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-red-600">
                                      <IconThumbDownFilled size={11} />{" "}
                                      Unhelpful
                                    </span>
                                  )}
                                </div>

                                {!isUser && (steps.length > 0 || workedSec) && (
                                  <ChainOfThought key={`${activeSession.sessionId}_${mIdx}`} steps={steps} durationMs={msg.durationMs} defaultExpanded />
                                )}

                                {!isUser && msg.checklist && <AgentChecklist checklist={msg.checklist} />}
                                {/* Message Bubble */}
                                <div
                                  className={`min-w-0 max-w-full rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                                    isUser
                                      ? "rounded-br-sm bg-primary text-white shadow-xs"
                                      : "rounded-bl-sm border border-slate-200 bg-white text-slate-800 shadow-xs"
                                  }`}
                                >
                                  {isUser ? (
                                    <p className="m-0 whitespace-pre-wrap">
                                      {msg.content}
                                    </p>
                                  ) : (
                                    <div className="benny-markdown max-w-none">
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
                                          a: ({
                                            node,
                                            href,
                                            children,
                                            ...props
                                          }) =>
                                            href ? (
                                              <Link
                                                href={href}
                                                external={href.startsWith(
                                                  "http"
                                                )}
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
                                        {(msg.content || "")
                                          .replace(
                                            /([.!?:)])[ \t]*•[ \t]+/g,
                                            "$1\n- "
                                          )
                                          .replace(
                                            /(^|\n)[ \t]*•[ \t]+/g,
                                            "$1- "
                                          )}
                                      </AgentMarkdown>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </ConversationScroll>
                    </>
                  )}
                </Card>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Popup Modal for Expanded Tool Details & Input Schema */}
      {modalTool && (
        <Modal
          open={Boolean(modalTool)}
          onClose={() => {
            setModalTool(null);
            setCopiedSchema(false);
          }}
          size="lg"
        >
          <Modal.Header>
            <div className="flex w-full items-center justify-between gap-3 pr-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  label={modalTool.method}
                  variant={
                    modalTool.method === "VECTOR" ? "warning" : "primary"
                  }
                  size="sm"
                />
                <Modal.Title className="!m-0 font-mono text-base font-bold">
                  {modalTool.name}
                </Modal.Title>
                <Badge
                  label={toolAvailability(modalTool).label}
                  variant={toolAvailability(modalTool).variant}
                  size="sm"
                  dot
                />
              </div>
              <IconButton iconClassName="items-center justify-center [&>svg]:shrink-0"
                variant="ghost"
                size="sm"
                aria-label="Close modal"
                icon={<IconX size={18} />}
                onClick={() => {
                  setModalTool(null);
                  setCopiedSchema(false);
                }}
              />
            </div>
          </Modal.Header>

          <Modal.Body className="benny-insights-scroll max-h-[72vh] overflow-y-auto">
            <Stack direction="vertical" gap="md">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Text size="xs" weight="semibold" color="muted">
                      MCP SERVER
                    </Text>
                    <p className="m-0 text-sm font-semibold text-slate-900">
                      {modalTool.server_name}
                    </p>
                  </div>
                  <div>
                    <Text size="xs" weight="semibold" color="muted">
                      ENDPOINT / VECTOR ROUTE
                    </Text>
                    <p className="m-0 font-mono text-xs font-semibold text-primary">
                      {modalTool.route}
                    </p>
                  </div>
                </div>
              </div>

              <div>
                <Text
                  size="xs"
                  weight="semibold"
                  color="muted"
                  className="mb-1.5 block"
                >
                  TOOL DESCRIPTION &amp; AGENT GUIDANCE
                </Text>
                <div className="whitespace-pre-line rounded-lg border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-700">
                  {modalTool.description}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <Text size="xs" weight="semibold" color="muted">
                    JSON INPUT_SCHEMA (FROM QDRANT MCP_TOOLS)
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    className="!min-h-7 !px-2.5 !py-1 !text-xs"
                    icon={
                      copiedSchema ? (
                        <IconCheck size={14} className="text-emerald-600" />
                      ) : (
                        <IconCopy size={14} />
                      )
                    }
                    onClick={() => handleCopySchema(modalTool.input_schema)}
                  >
                    {copiedSchema ? "Copied!" : "Copy Schema"}
                  </Button>
                </div>
                <pre className="benny-insights-scroll benny-schema-pre max-h-80 overflow-y-auto rounded-xl bg-slate-900 p-4 text-slate-100">
                  {JSON.stringify(modalTool.input_schema, null, 2)}
                </pre>
              </div>
            </Stack>
          </Modal.Body>

          <Modal.Footer>
            <Button
              size="sm"
              variant={modalTool.enabled ? "destructive" : "primary"}
              icon={
                modalTool.enabled ? (
                  <IconPlugConnectedX size={16} />
                ) : (
                  <IconPlugConnected size={16} />
                )
              }
              disabled={modalTool.betaPaused}
              title={toolAvailability(modalTool).reason || undefined}
              loading={togglingKey === `tool:${modalTool.name}`}
              onClick={() =>
                handleToggleTool(modalTool.name, !modalTool.enabled)
              }
            >
              {modalTool.betaPaused ? "Beta paused" : modalTool.enabled ? "Cut Tool Connection" : "Reconnect Tool"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setModalTool(null);
                setCopiedSchema(false);
              }}
            >
              Close
            </Button>
          </Modal.Footer>
        </Modal>
      )}
    </div>
  );
};

export default InsightsInformationNetwork;

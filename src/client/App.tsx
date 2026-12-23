import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  CalendarDays,
  Folder,
  PanelLeftClose,
  PanelLeftOpen,
  ExternalLink,
  MessageSquare,
  Plus,
  Server,
  Settings2,
  Terminal,
  X,
  Bell,
  Inbox,
  NotebookText,
  Type,
  Smartphone,
  Users,
  Code2,
  ChevronDown,
  ChevronUp,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import { useHarbor, type WorkspaceStartup } from "./useHarbor";
import { BackendStatus } from "./BackendStatus";
import { DownloadTray } from "./DownloadTray";
import { UpdateButton } from "./UpdateButton";
import { version } from "../../package.json";
import { api } from "./api";
import { remoteDesktop } from "./desktop-session";
import { useDesktopWorkspace } from "./desktop-workspace";
import {
  currentWorkspaceName,
  type WorkspacePage,
  type WorkspaceSidebar,
} from "../shared/desktop-workspace";
import type { Team } from "../shared/team";
import type { HostView, TerminalInfo } from "../shared/types";
import TerminalWorkspace, { NewTerminalDialog, type RoomTab } from "./TerminalWorkspace";
import { TerminalControlToolbar } from "./TerminalControlBanner";
import CloseTerminalDialog from "./CloseTerminalDialog";
import DirectoryTree from "./DirectoryTree";
import FilesBrowser from "./FilesBrowser";
import HostManager from "./HostManager";
import WorkspaceInbox, { type InboxTab } from "./WorkspaceInbox";
import { ReportNotificationsSync } from "./ReportNotifications";
import { connectionLabel } from "./ConnectionOverview";
import { AccountUsagePanel } from "./HostInsights";
import CodexHistory from "./CodexHistory";
import ServerTreeHost from "./ServerTreeHost";
import ResizableSidebar from "./ResizableSidebar";
import { ResearchDetails } from "./ResearchLab";
import { RoomBoundary } from "./RoomBoundary";
import { DeleteResearchDialog } from "./ResearchRecords";
import { DebateRoom, createDebate, useDebateSummaries } from "./DebateRoom";
import { TeamPage, type TeamPart } from "./TeamPage";
import { TeamRoom } from "./TeamRoom";
import { TeamSidebar } from "./TeamSidebar";
import { keep } from "./team-data";
import {
  addRoom,
  knownRooms,
  roomKey,
  roomOf,
  saveRooms,
  savedRooms,
} from "./room-tabs";
import { JournalList, JournalPage, useJournal } from "./Journal";
import { journalActions, journalLoad } from "./journal-client";
import { NightSettings, NotesPage, NotesSidebar } from "./Notes";
import { NotesContext } from "./notes-context";
import { useServerOrder } from "./server-order";
import {
  focusTerminalWindow,
  useDetachedTerminals,
  useWorkspaceTabs,
  useTerminalSelection,
} from "./terminalWindows";
import RuntimeUpdateNotice from "./RuntimeUpdateNotice";
import type { DropEdge, DropScope, TerminalPlacement } from "./terminal-tree";
import { PreviewProvider } from "./ResourcePreview";
import { useNotifications } from "./Notifications";
import {
  useTheme,
  terminalColors,
  themeOptions,
  type ThemeName,
} from "./Theme";
import TypographySettingsDialog from "./TypographySettings";
import MobileSettings from "./MobileSettings";
import IdeBoundary from "./ide/IdeBoundary";
import "./harbor.css";
import "./workspace-inbox.css";
import "./workspace-layout.css";
import "./ide/layout.css";

const DesktopIdeView = lazy(() => import("./ide/DesktopIdeView"));
const RemoteConnectButton = lazy(() =>
  import("./RemoteConnectButton").then((module) => ({
    default: module.RemoteConnectButton,
  })),
);

const noSessions: string[] = [];
const popoutId = new URLSearchParams(location.search).get("terminal");
const initialFocusId = new URLSearchParams(location.search).get("focus");
const nativeWindowKey = window.harborDesktop?.workspaceTabs
  ? new URLSearchParams(location.search).get("workspace") || "main"
  : null;
/** Harbor sends its whole state again with every change. What did not change
 * stays the same object, so that only what has news is drawn again. */
function useKept<T>(value: T) {
  const kept = useRef(value);
  kept.current = keep(kept.current, value);
  return kept.current;
}
/** One function for good that does what the newest one would do. */
function useLatest<A extends unknown[], R>(run: (...args: A) => R) {
  const latest = useRef(run);
  latest.current = run;
  return useCallback((...args: A) => latest.current(...args), []);
}
type HistoryDrop = {
  provider?: import("../shared/agent-provider").AgentProvider;
  sshSessionMode?: "direct" | "tmux";
  hostId: string;
  threadId: string;
  targetTerminalId?: string;
  slot?: number;
  edge?: DropEdge;
  scope?: DropScope;
};
export default function App({ startup }: { startup?: WorkspaceStartup } = {}) {
  const [error, setError] = useState("");
  const onError = useCallback((message: string) => setError(message), []);
  const {
    state,
    connected,
    ready,
    workspace,
    credentialStorageAvailable,
    terminalColorsSupported,
    terminalInputOptimized,
    terminalReplayState,
    claudeIntegration,
    antigravityIntegration,
  } = useHarbor(noSessions, onError, startup);
  const { hosts: orderedHosts, moveHost, moveBy } = useServerOrder(state.hosts);
  const { theme, setTheme } = useTheme();
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<"terminal" | "ide">(
    "terminal",
  );
  const [ideLoaded, setIdeLoaded] = useState(false);
  const [ideHeight, setIdeHeight] = useState(72);
  const [ideTerminalOpen, setIdeTerminalOpen] = useState(false);
  const [ideChatOpen, setIdeChatOpen] = useState(true);
  const [ideNewChat, setIdeNewChat] = useState(false);
  const [ideEditorWidth, setIdeEditorWidth] = useState(52);
  const workbenchRef = useRef<HTMLDivElement>(null);
  const [terminalControlTarget, setTerminalControlTarget] =
    useState<HTMLDivElement | null>(null);
  const { notices, push, read, sync } = useNotifications();
  const [page, setPage] = useState<WorkspacePage>("terminals");
  const [activeId, setActiveId] = useState(() => {
    if (popoutId || initialFocusId) return popoutId || initialFocusId || "";
    try {
      return (
        (nativeWindowKey &&
          localStorage.getItem("harbor.windowFocus." + nativeWindowKey)) ||
        sessionStorage.getItem("harbor.activeTerminal") ||
        ""
      );
    } catch {
      return "";
    }
  });
  const startupDone = useRef(false);
  const startupTerminalId = useRef("");
  const latestTerminals = useRef(state.terminals);
  latestTerminals.current = state.terminals;
  const focusRequest = useRef(0);
  const hostTerminals = useRef(new Map<string, string>());
  const pendingSelection = useRef<string | null>(null);
  const [hostId, setHostId] = useState("");
  const [sidebar, setSidebar] = useState<WorkspaceSidebar>("servers");
  const journal = useJournal(
    journalLoad,
    { journal: state.journal?.revision, day: state.day?.revision, live: state.day },
    page === "journal",
  );
  const [nightSettings, setNightSettings] = useState(false);
  const [notesId, setNotesId] = useState(() => {
    try {
      return localStorage.getItem("harbor.notesSelected") || "";
    } catch {
      return "";
    }
  });
  const openNotes = useCallback((id: string) => {
    setNotesId(id);
    try {
      localStorage.setItem("harbor.notesSelected", id);
    } catch {
      /* the first project opens next time */
    }
    setSidebar("notes");
    setSidebarVisible(true);
    setPage("notes");
  }, []);
  const notesContext = useMemo(
    () => ({ state: state.notes, open: popoutId ? undefined : openNotes }),
    [state.notes, openNotes],
  );
  const notesShown =
    state.notes?.notebooks.find((n) => n.id === notesId)?.id ||
    state.notes?.notebooks.find((n) => n.kind === "project")?.id ||
    "";
  const [creatingDebate, setCreatingDebate] = useState(false);
  const teams = useKept(state.teams);
  const [teamPart, setTeamPart] = useState<TeamPart>("teams");
  const [newTeamAt, setNewTeamAt] = useState(0);
  // Teams and debates open as tabs beside the terminals, one list per window.
  const [rooms, setRooms] = useState(() =>
    popoutId ? [] : savedRooms((key) => localStorage.getItem(key), nativeWindowKey),
  );
  /** The room that has the focus instead of a terminal. */
  const [roomFocus, setRoomFocus] = useState("");
  /** The IDE view and a window with one terminal have no tabs: there the page
   * shows this one. */
  const [pageRoom, setPageRoom] = useState("");
  const roomOpenedAt = useRef(new Map<string, number>());
  useEffect(() => {
    if (popoutId) return;
    try {
      saveRooms((key, value) => localStorage.setItem(key, value), nativeWindowKey, rooms);
    } catch {
      /* the tabs are not remembered */
    }
  }, [rooms]);
  const debateList = useKept(
    useDebateSummaries(
      ready &&
        !popoutId &&
        (sidebar === "teams" ||
          page === "teams" ||
          rooms.some((key) => roomOf(key)?.kind === "debate")),
    ),
  );
  useEffect(() => {
    // A tab whose team or debate was deleted elsewhere closes.
    setRooms((previous) =>
      knownRooms(
        previous,
        {
          team: teams?.teams.map((t) => t.id),
          debate: debateList?.map((d) => d.id),
        },
        roomOpenedAt.current,
        Date.now(),
      ),
    );
  }, [teams, debateList]);
  const closeRoom = useCallback((key: string) => {
    setRooms((previous) => previous.filter((room) => room !== key));
    setRoomFocus((previous) => (previous === key ? "" : previous));
    setPageRoom((previous) => (previous === key ? "" : previous));
  }, []);
  function focusRoom(key: string) {
    ++focusRequest.current;
    pendingSelection.current = null;
    readRoom(key);
    setRoomFocus(key);
    setPage("terminals");
  }
  function readRoom(key: string) {
    const { id } = roomOf(key)!;
    if (pending(id)) read(id);
  }
  const [inboxTab, setInboxTab] = useState<InboxTab>("requests");
  const [researchId, setResearchId] = useState(() => {
    try {
      return localStorage.getItem("harbor.researchSelected") || "";
    } catch {
      return "";
    }
  });
  const [researchDetails, setResearchDetails] = useState(false);
  const [removingResearch, setRemovingResearch] = useState<string[]>([]);
  const selectedResearch = state.researchLabs?.find((l) => l.id === researchId);
  function selectResearch(id: string) {
    setResearchId(id);
    try {
      localStorage.setItem("harbor.researchSelected", id);
    } catch {}
  }
  const [sidebarVisible, setSidebarVisible] = useState(!popoutId);
  const [query, setQuery] = useState("");
  const [editorId, setEditorId] = useState<string | null>(null);
  const [newTerminal, setNewTerminal] = useState<{
    hostId?: string;
    cwd?: string;
  } | null>(null);
  const [filePath, setFilePath] = useState("");
  const [messageId, setMessageId] = useState<string | null>(null);
  const [opening, setOpening] = useState("");
  const [endingTerminal, setEndingTerminal] = useState<TerminalInfo | null>(
    null,
  );
  const historyOpening = useRef(new Set<string>());
  const [historyPlacements, setHistoryPlacements] = useState<
    TerminalPlacement[]
  >([]);
  const placement = useWorkspaceTabs();
  const legacyDetached = useDetachedTerminals();
  const localTerminals = useMemo(() => {
    if (!placement) return state.terminals;
    const positions = new Map(placement.own.map((id, i) => [id, i]));
    const other = new Set(placement.other);
    return state.terminals
      .filter((t) =>
        placement.key === placement.home
          ? !other.has(t.id)
          : positions.has(t.id),
      )
      .sort(
        (a, b) =>
          (positions.get(a.id) ?? positions.size) -
          (positions.get(b.id) ?? positions.size),
      );
  }, [state.terminals, placement]);
  const detached = useMemo(
    () =>
      placement
        ? state.terminals
            .filter((t) => !localTerminals.some((s) => s.id === t.id))
            .map((t) => t.id)
        : legacyDetached,
    [placement, state.terminals, localTerminals, legacyDetached],
  );
  const active = localTerminals.find((item) => item.id === activeId);
  useEffect(() => {
    if (
      !ready ||
      !placement ||
      active ||
      (activeId && pendingSelection.current === activeId)
    )
      return;
    const next = localTerminals.find((t) => !t.exited);
    setActiveId(next?.id || "");
    if (next) setHostId(next.hostId);
  }, [ready, placement, activeId, active, localTerminals]);
  useDesktopWorkspace(
    ready,
    { activeId, page, workspaceView, sidebar, sidebarVisible },
    !!popoutId || placement?.key !== placement?.home,
  );
  const workspaceApplied = useRef(false);
  useEffect(() => {
    if (
      !ready ||
      !remoteDesktop ||
      workspaceApplied.current ||
      popoutId ||
      initialFocusId
    )
      return;
    workspaceApplied.current = true;
    if (!workspace) return;
    // A Harbor that has not been restarted since the update has the old names.
    setPage(currentWorkspaceName(workspace.page) as WorkspacePage);
    setSidebar(currentWorkspaceName(workspace.sidebar) as WorkspaceSidebar);
    setSidebarVisible(workspace.sidebarVisible);
    setWorkspaceView(workspace.workspaceView);
    if (workspace.workspaceView === "ide") setIdeLoaded(true);
  }, [ready, workspace]);
  useEffect(() => {
    if (!ready || startupDone.current) return;
    startupDone.current = true;
    if (popoutId) return;
    const available = state.terminals.filter(
      (t) => !t.exited && !detached.includes(t.id),
    );
    const selected =
      available.find(
        (t) =>
          t.id ===
          (remoteDesktop && !initialFocusId
            ? workspace?.activeId || activeId
            : activeId),
      ) || available[0];
    if (selected) {
      void focus(selected.id);
      if (remoteDesktop && workspace && !initialFocusId)
        setPage(currentWorkspaceName(workspace.page) as WorkspacePage);
    } else if (
      !remoteDesktop &&
      placement?.key === placement?.home &&
      !state.terminals.some((t) => !t.exited)
    ) {
      const local = state.hosts.find((h) => h.kind === "local");
      if (local) void connect(local, true);
    }
  }, [ready, state.terminals, state.hosts, detached]);
  useEffect(() => {
    if (active) {
      hostTerminals.current.set(active.hostId, active.id);
      if (!popoutId) {
        try {
          sessionStorage.setItem("harbor.activeTerminal", active.id);
          if (nativeWindowKey)
            localStorage.setItem(
              "harbor.windowFocus." + nativeWindowKey,
              active.id,
            );
        } catch {}
      }
    }
  }, [active?.id, active?.hostId]);
  useTerminalSelection((id) => {
    if (popoutId) {
      if (id === popoutId) activateTerminalInput(id, ++focusRequest.current);
      return;
    }
    if (state.terminals.some((terminal) => terminal.id === id)) void focus(id);
    else {
      ++focusRequest.current;
      pendingSelection.current = id;
    }
  });
  useEffect(() => {
    const id = pendingSelection.current;
    if (id && state.terminals.some((terminal) => terminal.id === id)) {
      pendingSelection.current = null;
      void focus(id);
    }
  }, [state.terminals]);
  const host =
    state.hosts.find((item) => item.id === (hostId || active?.hostId)) ||
    state.hosts[0];
  const messages = state.mailbox || [];
  const seenMessages = useRef(new Set<string>());
  const initializedMessages = useRef(false);
  const seenRequests = useRef(new Set<string>());
  const seenResearch = useRef(new Map<string, string>());
  const researchAttention = (state.researchLabs || []).filter(
    (l) => l.status === "needs-input" || (l.status === "paused" && l.attention),
  ).length;
  const teamQuestions = (teams?.teams || []).reduce((sum, t) => sum + t.asking.length, 0);
  const pendingRequests = (state.requests || []).filter(
    (request) => request.status === "pending",
  ).length;
  const requestCount = pendingRequests + teamQuestions;
  const unreadCount = notices.filter((notice) => !notice.read).length;
  useEffect(() => {
    if (state.notices) sync(state.notices);
  }, [state.notices, sync]);
  useEffect(() => {
    if (!ready) return;
    for (const request of state.requests || []) {
      if (
        !seenRequests.current.has(request.id) &&
        request.status === "pending" &&
        // Its terminal shows the question too, and so does the journal.
        !request.native &&
        page !== "journal" &&
        (!popoutId || request.terminal.terminalId === popoutId)
      ) {
        setSidebar("activity");
        setInboxTab("requests");
        setSidebarVisible(true);
      }
      seenRequests.current.add(request.id);
    }
  }, [ready, state.requests]);
  useEffect(() => {
    if (!ready) return;
    for (const lab of state.researchLabs || []) {
      const before = seenResearch.current.get(lab.id);
      if (
        before &&
        before !== lab.status &&
        ["completed", "needs-input", "paused"].includes(lab.status)
      )
        push({
          id: `research-${lab.id}-${lab.updatedAt}`,
          target: "terminal",
          targetId: lab.participants[0].terminalId,
          title: `${lab.title} · ${lab.status === "completed" ? "검토 완료" : "확인 필요"}`,
          body:
            lab.attention ||
            "최종 결과가 상대 AI의 검토를 통과했습니다. 팀 탭의 지난 공동 작업에서 확인하세요.",
        });
      seenResearch.current.set(lab.id, lab.status);
    }
  }, [ready, state.researchLabs, push]);
  async function showResearchPair(
    lab: import("../shared/research").ResearchLab,
  ) {
    await dismissUnusedStartup(lab.participants[0].terminalId);
    setPage("terminals");
    setHistoryPlacements([
      {
        terminalId: lab.participants[0].terminalId,
        ...(lab.participants.length === 2
          ? { pairTerminalIds: lab.participants.map((p) => p.terminalId) }
          : { layout: 1 as const }),
      },
    ]);
  }
  function openInbox(tab: InboxTab, id?: string) {
    setWorkspaceView("terminal");
    setSidebar("activity");
    setInboxTab(tab);
    if (id) setMessageId(id);
    setSidebarVisible(true);
  }
  useEffect(() => {
    const preventNavigation = (event: DragEvent) => {
      if (
        event.dataTransfer?.types.some(
          (type) =>
            type === "Files" ||
            type === "application/x-harbor-file" ||
            type === "application/x-harbor-history",
        )
      )
        event.preventDefault();
    };
    window.addEventListener("dragover", preventNavigation);
    window.addEventListener("drop", preventNavigation);
    return () => {
      window.removeEventListener("dragover", preventNavigation);
      window.removeEventListener("drop", preventNavigation);
    };
  }, []);
  useEffect(() => {
    const drop = (event: Event) => {
      const detail = (event as CustomEvent<HistoryDrop>).detail;
      if (
        !detail ||
        typeof detail.hostId !== "string" ||
        typeof detail.threadId !== "string" ||
        !detail.threadId ||
        !state.hosts.some((item) => item.id === detail.hostId)
      )
        return;
      const key = `${detail.provider || "codex"}:${detail.hostId}:${detail.threadId}`;
      if (historyOpening.current.has(key)) return;
      ++focusRequest.current;
      historyOpening.current.add(key);
      setError("");
      void (async () => {
        try {
          const terminal = await api<TerminalInfo>(
            `/hosts/${encodeURIComponent(detail.hostId)}/history/${encodeURIComponent(detail.threadId)}/resume`,
            {
              provider: detail.provider || "codex",
              sshSessionMode: detail.sshSessionMode,
              colors: terminalColors(theme),
            },
          );
          if (!popoutId && !belongsToOtherWindow(terminal.id)) {
            await dismissUnusedStartup(terminal.id);
            // Placement owns focus: changing activeId first would replace the
            // currently focused pane before the requested drop target is known.
            setPage("terminals");
            setHistoryPlacements((current) => [
              ...current,
              {
                terminalId: terminal.id,
                targetTerminalId: detail.targetTerminalId,
                slot: detail.slot,
                edge: detail.edge,
                scope: detail.scope,
              },
            ]);
          } else await created(terminal);
        } catch (error) {
          setError((error as Error).message);
        } finally {
          historyOpening.current.delete(key);
        }
      })();
    };
    window.addEventListener("harbor-history-drop", drop);
    return () => window.removeEventListener("harbor-history-drop", drop);
  }, [state.hosts, state.terminals, theme, detached]);
  useEffect(() => {
    if (page !== "terminals" || !historyPlacements.length) return;
    const available = historyPlacements.filter((placement) =>
      state.terminals.some((terminal) => terminal.id === placement.terminalId),
    );
    if (!available.length) return;
    const frame = requestAnimationFrame(() => {
      for (const detail of available)
        window.dispatchEvent(
          new CustomEvent("harbor-terminal-place", { detail }),
        );
      setHistoryPlacements((current) =>
        current.filter((item) => !available.includes(item)),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [page, historyPlacements, state.terminals]);
  useEffect(() => {
    if (!ready) return;
    for (const message of messages) {
      if (
        !seenMessages.current.has(message.id) &&
        initializedMessages.current &&
        !message.research
      ) {
        const targetId =
          message.recipient.terminalId || message.sender.terminalId;
        if (targetId)
          push({
            id: `mail-${message.id}`,
            target: "terminal",
            targetId,
            title: `${message.sender.title} → ${message.recipient.title}`,
            body: message.text.slice(0, 200),
          });
      }
      seenMessages.current.add(message.id);
    }
    initializedMessages.current = true;
  }, [messages, ready, push]);
  async function focus(id: string) {
    pendingSelection.current = null;
    const request = ++focusRequest.current;
    const terminal = state.terminals.find((item) => item.id === id);
    if (terminal) hostTerminals.current.set(terminal.hostId, id);
    if (popoutId && id !== popoutId) {
      const moved = await focusTerminalWindow(id).catch(() => false);
      if (request !== focusRequest.current) return;
      if (!moved)
        setError(
          "이 창은 분리한 세션 전용입니다. Harbor 기본 창에서 해당 세션을 선택하세요. 최신 창 연결 기능은 앱을 완전히 종료한 뒤 다시 열면 적용됩니다.",
        );
      else read(id);
      return;
    }
    if (popoutId) void focusTerminalWindow(id).catch(() => false);
    // Attached panes switch synchronously. An older desktop IPC reply must
    // never replace the user's newer selection.
    if (!popoutId && detached.includes(id)) {
      const moved = await focusTerminalWindow(id).catch(() => false);
      if (request !== focusRequest.current) return;
      if (moved) {
        read(id);
        return;
      }
    }
    setRoomFocus("");
    setActiveId(id);
    setIdeNewChat(false);
    setPage("terminals");
    if (terminal) {
      setHostId(terminal.hostId);
      setFilePath(terminal.cwd);
    }
    read(id);
    activateTerminalInput(id, request);
  }
  function activateTerminalInput(id: string, request: number) {
    requestAnimationFrame(() => {
      if (
        request !== focusRequest.current ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const input = document.querySelector<HTMLTextAreaElement>(
        `[data-terminal-id="${CSS.escape(id)}"] .xterm-helper-textarea`,
      );
      if (input?.getClientRects().length) input.focus({ preventScroll: true });
    });
  }
  async function dismissUnusedStartup(keepId: string) {
    if (popoutId) return;
    const ids = new Set(
      latestTerminals.current
        .filter(
          (t) =>
            t.startupPlaceholder &&
            !t.exited &&
            (!placement || localTerminals.some((local) => local.id === t.id)),
        )
        .map((t) => t.id),
    );
    if (
      startupTerminalId.current &&
      (!placement ||
        localTerminals.some((t) => t.id === startupTerminalId.current))
    )
      ids.add(startupTerminalId.current);
    for (const id of ids) {
      if (id !== keepId)
        await api(
          `/terminals/${encodeURIComponent(id)}/dismiss-startup`,
          {},
        ).catch((e) => onError((e as Error).message));
    }
  }
  function belongsToOtherWindow(id: string) {
    const current = window.harborDesktop?.workspaceTabs?.();
    if (!current) return detached.includes(id);
    return current.key === current.home
      ? current.other.includes(id)
      : !current.own.includes(id);
  }
  async function created(terminal: TerminalInfo) {
    pendingSelection.current = null;
    const request = ++focusRequest.current;
    if (!terminal.startupPlaceholder) {
      await dismissUnusedStartup(terminal.id);
      if (request !== focusRequest.current) return;
    }
    hostTerminals.current.set(terminal.hostId, terminal.id);
    if (popoutId && terminal.id !== popoutId) {
      const moved = await focusTerminalWindow(terminal.id).catch(() => false);
      if (request !== focusRequest.current) return;
      if (!moved)
        setError(
          "새 세션을 만들었습니다. Harbor 기본 창에서 해당 세션을 선택하세요. 이 창은 분리한 세션을 그대로 표시합니다.",
        );
      return;
    }
    if (!popoutId && belongsToOtherWindow(terminal.id)) {
      const moved = await focusTerminalWindow(terminal.id).catch(() => false);
      if (request !== focusRequest.current || moved) return;
    }
    if (!latestTerminals.current.some((t) => t.id === terminal.id))
      pendingSelection.current = terminal.id;
    setRoomFocus("");
    setActiveId(terminal.id);
    setIdeNewChat(false);
    setHostId(terminal.hostId);
    setFilePath(terminal.cwd);
    setPage("terminals");
    setSidebar("servers");
    setEditorId(null);
    if (workspaceView === "ide") setIdeTerminalOpen(true);
    activateTerminalInput(terminal.id, request);
  }
  function selectHost(id: string) {
    pendingSelection.current = null;
    ++focusRequest.current;
    const candidates = state.terminals.filter(
      (terminal) => terminal.hostId === id && !terminal.exited,
    );
    const remembered = candidates.find(
      (terminal) => terminal.id === hostTerminals.current.get(id),
    );
    const selected = remembered || candidates.at(-1);
    if (
      page === "terminals" &&
      popoutId &&
      selected &&
      selected.id !== popoutId
    ) {
      void focus(selected.id);
      return;
    }
    setHostId(id);
    setFilePath("");
    if (page !== "terminals") return;
    if (selected) void focus(selected.id);
  }
  async function connect(target: HostView, startupPlaceholder = false) {
    if (opening) return;
    setOpening(target.id);
    setError("");
    const selectionAtStart = focusRequest.current;
    try {
      const terminal = await api<TerminalInfo>("/terminals", {
        hostId: target.id,
        cwd: target.defaultCwd,
        program: "shell",
        startupPlaceholder,
        sshSessionMode: target.kind === "ssh" ? "tmux" : undefined,
        colors: terminalColors(theme),
      });
      if (startupPlaceholder) {
        startupTerminalId.current = terminal.id;
        if (selectionAtStart !== focusRequest.current) {
          await api(
            `/terminals/${encodeURIComponent(terminal.id)}/dismiss-startup`,
            {},
          );
          return;
        }
      }
      await created(terminal);
    } catch (err) {
      setError((err as Error).message);
      if (target.kind === "ssh") {
        setHostId(target.id);
        setEditorId(target.id);
        setPage("hosts");
      }
    } finally {
      setOpening("");
    }
  }
  function files(id: string, cwd: string, full = false) {
    pendingSelection.current = null;
    ++focusRequest.current;
    setHostId(id);
    setFilePath(cwd);
    setSidebar("files");
    setSidebarVisible(true);
    if (full) setPage("files");
  }
  function navigate(next: "hosts" | "terminals" | "files") {
    pendingSelection.current = null;
    ++focusRequest.current;
    setPage(next);
  }
  function openRoom(key: string) {
    if (popoutId || workspaceView === "ide") {
      readRoom(key);
      setPageRoom(key);
      setSidebar("teams");
      setPage("teams");
      return;
    }
    roomOpenedAt.current.set(key, Date.now());
    setRooms((previous) => addRoom(previous, key));
    focusRoom(key);
  }
  const openTeam = useLatest((id: string) => openRoom(roomKey("team", id)));
  const openNewTeam = useLatest((team: Team) => openRoom(roomKey("team", team.id)));
  const openDebate = useLatest((id: string) => openRoom(roomKey("debate", id)));
  function showTeams() {
    pendingSelection.current = null;
    ++focusRequest.current;
    setSidebar("teams");
    setTeamPart("teams");
    setPageRoom("");
    setPage("teams");
  }
  const newTeam = useLatest(() => {
    showTeams();
    setNewTeamAt(Date.now());
  });
  const showResearch = useLatest((id: string) => {
    selectResearch(id);
    setResearchDetails(true);
  });
  const newDebate = useLatest(async () => {
    const target =
      host || state.hosts.find((h) => h.kind === "local") || state.hosts[0];
    if (!target || creatingDebate) return;
    setCreatingDebate(true);
    try {
      const debate = await createDebate(
        target.id,
        (active?.hostId === target.id ? active?.cwd : "") ||
          target.defaultCwd ||
          "~",
      );
      setSidebar("teams");
      openDebate(debate.id);
    } catch (error) {
      onError((error as Error).message || String(error));
    } finally {
      setCreatingDebate(false);
    }
  });
  const pending = (id: string) =>
    notices.filter((n) => n.targetId === id && !n.read).length;
  const ideMode = page === "terminals" && workspaceView === "ide";
  const roomTab = (key: string): RoomTab => {
    const { kind, id } = roomOf(key)!;
    if (kind === "debate") {
      const debate = debateList?.find((d) => d.id === id);
      return { key, title: debate?.title || "토론", working: debate?.working };
    }
    const team = teams?.teams.find((t) => t.id === id);
    return {
      key,
      title: team?.title || "새 팀",
      working: team?.working,
      waiting: !!team?.asking.length,
    };
  };
  const hostList = useKept(orderedHosts);
  const showRoom = (key: string, visible: boolean) => {
    // Its first question to Harbor needs the token.
    if (!ready) return null;
    const { kind, id } = roomOf(key)!;
    return (
      <RoomBoundary key={key}>
        {kind === "team" ? (
          <TeamRoom
            id={id}
            visible={visible}
            hosts={hostList}
            onError={onError}
            onClosed={() => closeRoom(key)}
          />
        ) : (
          <DebateRoom
            id={id}
            hosts={orderedHosts}
            visible={visible}
            creating={creatingDebate}
            onError={onError}
            onNew={() => void newDebate()}
            onDeleted={() => closeRoom(key)}
          />
        )}
      </RoomBoundary>
    );
  };
  /** The team or debate in front, for the line at the top and the left list. */
  const shownRoom =
    page === "teams"
      ? pageRoom
      : page === "terminals" && !ideMode
        ? roomFocus
        : "";
  const shown = roomOf(shownRoom);
  // Folders a team may work in: where teams were, and where terminals are.
  const teamPlaces = useKept([
    ...(teams?.teams || []).map(({ hostId, cwd }) => ({ hostId, cwd })),
    ...state.terminals
      .filter((t) => !t.exited && t.agentConnected)
      .map(({ hostId, cwd }) => ({ hostId, cwd })),
  ]);
  const workPlace = useKept(active && { hostId: active.hostId, cwd: active.cwd });
  const labs = useKept(state.researchLabs || []);
  const ideTerminal = active?.hostId === host?.id ? active : undefined;
  const ideNativeTerminal = !!ideTerminal && !ideNewChat;
  return (
    <NotesContext.Provider value={notesContext}>
    <PreviewProvider
      hosts={orderedHosts}
      onFolder={(id, cwd) => files(id, cwd, true)}
    >
      <ReportNotificationsSync
        hostId={
          ready
            ? state.hosts.find((item) => item.kind === "local")?.id
            : undefined
        }
      />
      <div
        className={`harbor-app ${popoutId ? "is-popout" : ""} ${page === "terminals" ? "terminal-view" : ""} ${ideMode ? "ide-view" : ""}`}
      >
        {sidebarVisible && !ideMode && (
          <ResizableSidebar
            className={`harbor-sidebar ${sidebar === "activity" ? "with-inbox" : ""}`}
          >
            <div className="harbor-brand-row">
              <button
                className="harbor-brand"
                onClick={() => navigate("terminals")}
              >
                <img src="/harbor.svg" alt="" />
                <b>Harbor</b>
                <span>v{version}</span>
              </button>
              <UpdateButton />
            </div>
            <div className="harbor-side-switch">
              <button
                className={sidebar === "servers" ? "active" : ""}
                onClick={() => {
                  setSidebar("servers");
                  if (["teams", "notes", "journal"].includes(page))
                    setPage("terminals");
                }}
              >
                <Server size={15} />
                서버
              </button>
              <button
                className={sidebar === "files" ? "active" : ""}
                onClick={() => {
                  setSidebar("files");
                  if (["teams", "notes", "journal"].includes(page))
                    setPage("terminals");
                }}
              >
                <Folder size={15} />
                파일
              </button>
              <button
                className={sidebar === "activity" ? "active" : ""}
                onClick={() => openInbox(requestCount ? "requests" : inboxTab)}
                aria-label={`받은함 ${requestCount}개 요청`}
              >
                <Inbox size={15} />
                받은함
                {requestCount > 0 && (
                  <b className="harbor-count">{requestCount}</b>
                )}
              </button>
              <button
                className={`teams-tab ${sidebar === "teams" ? "active" : ""}`}
                title="함께 일하는 AI 팀과 토론방"
                onClick={showTeams}
              >
                <Users size={15} />
                팀
                {teamQuestions + researchAttention > 0 && (
                  <b className="harbor-count">
                    {teamQuestions + researchAttention}
                  </b>
                )}
              </button>
              <button
                className={sidebar === "notes" ? "active" : ""}
                title="AI들이 함께 쓰는 프로젝트 노트"
                onClick={() => openNotes(notesShown)}
              >
                <NotebookText size={15} />
                노트
              </button>
              <button
                className={sidebar === "journal" ? "active" : ""}
                title="오늘 AI들이 한 일과 날마다 쌓이는 일지"
                onClick={() => {
                  journal.go("");
                  setSidebar("journal");
                  setPage("journal");
                }}
              >
                <CalendarDays size={15} />
                일지
                {!!state.day?.questions && (
                  <b className="harbor-count">{state.day.questions}</b>
                )}
              </button>
            </div>
            {sidebar === "servers" && (
              <AccountUsagePanel
                key={active?.hostId || hostId}
                hostId={active?.hostId || hostId}
                hostName={
                  state.hosts.find((h) => h.id === (active?.hostId || hostId))
                    ?.name
                }
              />
            )}
            {sidebar !== "activity" &&
              // The tab of the teams shows their questions itself.
              (sidebar === "teams" ? pendingRequests : requestCount) > 0 && (
              <button
                className="sidebar-pending"
                onClick={() => openInbox("requests")}
              >
                <Inbox size={14} />
                {sidebar === "teams" ? pendingRequests : requestCount}개 요청이
                답변을 기다립니다
                <ArrowLeft size={13} />
              </button>
            )}
            {sidebar === "servers" ? (
              <>
                <div className="harbor-side-label">
                  <span>내 서버</span>
                  <button
                    className="icon-button compact"
                    aria-label="서버 추가"
                    onClick={() => {
                      setEditorId("new");
                      setPage("hosts");
                    }}
                  >
                    <Plus size={15} />
                  </button>
                </div>
                <div className="harbor-host-tree">
                  {orderedHosts.map((item) => (
                    <div key={item.id}>
                      <ServerTreeHost
                        host={item}
                        selected={host?.id === item.id}
                        opening={!!opening}
                        onSelect={() => selectHost(item.id)}
                        onConnect={() => void connect(item)}
                        onMove={moveHost}
                        onMoveBy={moveBy}
                      />
                      {state.terminals
                        .filter((t) => t.hostId === item.id)
                        .map((terminal) => (
                          <div
                            key={terminal.id}
                            className={`harbor-session-item ${activeId === terminal.id && page === "terminals" ? "active" : ""}`}
                          >
                            <button
                              className="harbor-session-row"
                              onClick={() => focus(terminal.id)}
                            >
                              <Terminal size={13} />
                              <span>{terminal.title}</span>
                              {pending(terminal.id) > 0 ? (
                                <b className="harbor-count">
                                  {pending(terminal.id)}
                                </b>
                              ) : detached.includes(terminal.id) ? (
                                <ExternalLink
                                  size={12}
                                  aria-label="별도 창에서 열림"
                                />
                              ) : (
                                <small>{connectionLabel(terminal)}</small>
                              )}
                            </button>
                            <button
                              className="icon-button compact harbor-session-close"
                              aria-label={`서버 목록에서 터미널 종료: ${terminal.title}`}
                              title="터미널 종료"
                              disabled={!ready}
                              onClick={() => setEndingTerminal(terminal)}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ))}
                    </div>
                  ))}
                </div>
                <CodexHistory
                  hosts={orderedHosts}
                  initialHostId={host?.id}
                  onResume={created}
                  onConnect={(h) => {
                    setHostId(h.id);
                    setEditorId(h.id);
                    setPage("hosts");
                  }}
                />
                {claudeIntegration ? (
                  <CodexHistory
                    provider="claude"
                    hosts={orderedHosts}
                    initialHostId={host?.id}
                    onResume={created}
                    onConnect={(h) => {
                      setHostId(h.id);
                      setEditorId(h.id);
                      setPage("hosts");
                    }}
                  />
                ) : (
                  <p className="history-error">
                    Claude 연동은 작업을 마친 뒤 Harbor를 완전히 재실행하면
                    사용할 수 있습니다.
                  </p>
                )}
                {antigravityIntegration && (
                  <CodexHistory
                    provider="antigravity"
                    hosts={orderedHosts.filter((h) => h.kind === "local")}
                    initialHostId="local"
                    onResume={created}
                    onConnect={() => {}}
                  />
                )}
                <div className="harbor-side-bottom">
                  <button
                    onClick={() => {
                      setEditorId(host?.id || null);
                      setPage("hosts");
                    }}
                  >
                    <Settings2 size={15} />
                    서버 관리
                  </button>
                </div>
              </>
            ) : sidebar === "files" ? (
              <>
                <div className="harbor-explorer-host">
                  <select
                    aria-label="탐색할 서버"
                    value={host?.id || ""}
                    onChange={(e) => {
                      setHostId(e.target.value);
                      setFilePath("");
                    }}
                  >
                    {orderedHosts.map((h) => (
                      <option value={h.id} key={h.id}>
                        {h.name}
                      </option>
                    ))}
                  </select>
                </div>
                <DirectoryTree
                  key={`${host?.id}-${filePath}`}
                  host={host}
                  initialPath={filePath || host?.defaultCwd}
                  onTerminal={(id, cwd) => setNewTerminal({ hostId: id, cwd })}
                  onBrowse={(id, cwd) => files(id, cwd, true)}
                  onConnect={(h) => {
                    setHostId(h.id);
                    setEditorId(h.id);
                    setPage("hosts");
                  }}
                />
              </>
            ) : sidebar === "teams" ? (
              <TeamSidebar
                teams={teams}
                teamId={shown?.kind === "team" ? shown.id : ""}
                onTeam={openTeam}
                onNewTeam={newTeam}
                debates={{
                  selectedId: shown?.kind === "debate" ? shown.id : "",
                  creating: creatingDebate,
                  onNew: () => void newDebate(),
                  onSelect: openDebate,
                }}
                labs={{
                  state,
                  selectedId: researchId,
                  onSelect: (id) => selectResearch(id === researchId ? "" : id),
                  onOpen: focus,
                  onPair: showResearchPair,
                  onDetails: () => setResearchDetails(true),
                  onError,
                  onCreated: (lab) => {
                    selectResearch(lab.id);
                    showResearchPair(lab);
                    setResearchDetails(false);
                  },
                }}
              />
            ) : sidebar === "notes" ? (
              <NotesSidebar
                state={state.notes}
                selectedId={page === "notes" ? notesShown : ""}
                onSelect={openNotes}
                onError={onError}
              />
            ) : sidebar === "journal" ? (
              <JournalList journal={journal} onPick={() => setPage("journal")} />
            ) : (
              <WorkspaceInbox
                state={state}
                tab={inboxTab}
                onTab={setInboxTab}
                terminalId={messageId || active?.id || "__all__"}
                onOpen={focus}
                onOpenTeam={openTeam}
                onError={onError}
                onClose={() => {
                  setSidebar("servers");
                  if (popoutId) setSidebarVisible(false);
                }}
              />
            )}
            <button
              className="sidebar-collapse"
              onClick={() => setSidebarVisible(false)}
            >
              <PanelLeftClose size={14} /> 왼쪽 패널 접기
            </button>
          </ResizableSidebar>
        )}
        <div className="harbor-main">
          <header className="harbor-topbar">
            {ideMode ? (
              <div className="harbor-ide-context">
                <span className="harbor-ide-brand" title="Harbor IDE">
                  <img src="/harbor.svg" alt="" />
                  <b>Harbor</b>
                </span>
                <label className="harbor-ide-server">
                  <Server size={14} />
                  <select
                    aria-label="IDE 서버"
                    value={host?.id || ""}
                    onChange={(event) => selectHost(event.target.value)}
                  >
                    {orderedHosts.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="harbor-ide-context-separator">/</span>
                <select
                  className="harbor-ide-session"
                  aria-label="IDE 세션"
                  value={ideTerminal?.id || ""}
                  onChange={(event) => void focus(event.target.value)}
                >
                  {!ideTerminal && <option value="">열린 세션 선택</option>}
                  {state.terminals
                    .filter(
                      (item) =>
                        item.hostId === host?.id &&
                        (item.id === popoutId || !detached.includes(item.id)),
                    )
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                        {item.exited ? " · 종료됨" : ""}
                      </option>
                    ))}
                </select>
                {!popoutId && (
                  <button
                    className="icon-button compact"
                    title="서버 관리"
                    aria-label="IDE 서버 관리"
                    onClick={() => {
                      setEditorId(host?.id || null);
                      setPage("hosts");
                    }}
                  >
                    <Settings2 size={15} />
                  </button>
                )}
              </div>
            ) : (
              <>
                <button
                  className="icon-button sidebar-toggle"
                  aria-label={
                    sidebarVisible ? "사이드바 접기" : "사이드바 펼치기"
                  }
                  title={
                    sidebarVisible
                      ? "사이드바 접기 · 터미널 넓게 보기"
                      : "서버 · 파일 · 받은함 열기"
                  }
                  aria-expanded={sidebarVisible}
                  onClick={() => setSidebarVisible((value) => !value)}
                >
                  {sidebarVisible ? (
                    <PanelLeftClose size={17} />
                  ) : (
                    <PanelLeftOpen size={17} />
                  )}
                </button>
                {popoutId ? (
                  <a href="/" target="_blank" className="harbor-back">
                    <ArrowLeft size={16} />
                    Harbor
                  </a>
                ) : (
                  <div className="harbor-breadcrumb">
                    <span>
                      {page === "hosts"
                        ? "내 서버"
                        : page === "notes"
                        ? "프로젝트 노트"
                        : page === "journal"
                        ? "일지"
                        : page === "teams" || shown
                        ? shown?.kind === "debate"
                          ? "토론방"
                          : "팀"
                        : (page === "terminals"
                            ? state.hosts.find((h) => h.id === active?.hostId)
                                ?.name
                            : host?.name) ||
                          host?.name ||
                          "워크스페이스"}
                    </span>
                    {(shown ||
                      !["hosts", "teams", "notes", "journal"].includes(page)) && (
                      <>
                        <span>/</span>
                        <b>
                          {shown
                            ? roomTab(shownRoom).title
                            : page === "files"
                              ? "파일"
                              : active?.title || "터미널"}
                        </b>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
            <div className="harbor-top-actions">
              {page === "terminals" && (
                <div
                  className="harbor-view-switch"
                  role="group"
                  aria-label="작업 보기"
                >
                  <button
                    aria-pressed={workspaceView === "terminal"}
                    onClick={() => setWorkspaceView("terminal")}
                  >
                    <Terminal size={14} />
                    터미널
                  </button>
                  <button
                    aria-pressed={workspaceView === "ide"}
                    onClick={() => {
                      setIdeLoaded(true);
                      setWorkspaceView("ide");
                      setIdeChatOpen(true);
                    }}
                  >
                    <Code2 size={14} />
                    IDE
                  </button>
                </div>
              )}
              {page === "terminals" && (
                <div
                  className="terminal-control-slot"
                  ref={setTerminalControlTarget}
                />
              )}
              {ideMode && (
                <div
                  className="harbor-ide-panel-actions"
                  role="group"
                  aria-label="IDE 패널"
                >
                  <button
                    className="icon-button"
                    aria-label={
                      ideNativeTerminal
                        ? "새 AI 대화 열기"
                        : "현재 터미널로 돌아가기"
                    }
                    title={ideNativeTerminal ? "새 AI 대화" : "현재 터미널"}
                    aria-pressed={ideNativeTerminal}
                    onClick={() => {
                      setIdeNewChat((value) => !value);
                      setIdeChatOpen(true);
                    }}
                  >
                    <Terminal size={16} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={
                      ideChatOpen ? "AI 채팅 패널 접기" : "AI 채팅 패널 열기"
                    }
                    title="AI 채팅 패널"
                    aria-pressed={ideChatOpen}
                    onClick={() => setIdeChatOpen((value) => !value)}
                  >
                    {ideChatOpen ? (
                      <PanelRightClose size={16} />
                    ) : (
                      <PanelRightOpen size={16} />
                    )}
                  </button>
                </div>
              )}
              {!remoteDesktop && (
                <Suspense fallback={null}>
                  <RemoteConnectButton />
                </Suspense>
              )}
              <RuntimeUpdateNotice
                ready={ready}
                optimized={terminalInputOptimized && terminalReplayState}
              />
              <span
                className={`harbor-service ${connected ? "connected" : ""}`}
                title={connected ? "Harbor 연결됨" : "Harbor 다시 연결 중"}
              >
                <i />
              </span>
              <select
                aria-label="테마"
                className="theme-select"
                value={theme}
                onChange={(e) => setTheme(e.target.value as ThemeName)}
              >
                {themeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <button
                className="icon-button"
                aria-label="글꼴·읽기 설정"
                title="글꼴·읽기 설정"
                onClick={() => setTypographyOpen(true)}
              >
                <Type size={17} />
              </button>
              {remoteDesktop ? (
                <span
                  className="desktop-viewer"
                  title="호스트 PC와 같은 터미널·IDE에 연결됨"
                >
                  PC 연결
                </span>
              ) : (
                <button
                  className="icon-button"
                  aria-label="휴대폰 · 다른 PC 연결"
                  title="Tailscale 설치·로그인 · 기기 연결"
                  onClick={() => setMobileOpen(true)}
                >
                  <Smartphone size={17} />
                </button>
              )}
              {!ideMode && (
                <button
                  className="icon-button"
                  aria-label="메시지 기록"
                  title="세션 메시지 기록"
                  onClick={() => openInbox("messages", active?.id || "__all__")}
                >
                  <MessageSquare size={17} />
                </button>
              )}
              <button
                className={`icon-button sidebar-alert-button ${unreadCount || requestCount ? "has-unread" : ""}`}
                aria-label={`알림 ${unreadCount}개`}
                title="왼쪽 받은함 열기"
                onClick={() =>
                  openInbox(requestCount ? "requests" : "notifications")
                }
              >
                <Bell size={17} />
                {unreadCount + requestCount > 0 && (
                  <b>{unreadCount + requestCount}</b>
                )}
              </button>
              {!popoutId && (
                <button
                  className="button primary harbor-new-terminal"
                  aria-label="새 터미널"
                  title="새 터미널"
                  disabled={!ready}
                  onClick={() => setNewTerminal({ hostId: host?.id })}
                >
                  <Plus size={15} />
                  <span>새 터미널</span>
                </button>
              )}
            </div>
          </header>
          <BackendStatus />
          {error && (
            <div className="harbor-error" role="alert">
              <span>{error}</span>
              <button aria-label="오류 닫기" onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          <div className="harbor-content">
            <div className="harbor-page">
              {page === "hosts" && (
                <HostManager
                  hosts={orderedHosts}
                  onMoveHost={moveHost}
                  onMoveHostBy={moveBy}
                  selectedId={host?.id}
                  editorId={editorId}
                  setEditorId={setEditorId}
                  onSelect={setHostId}
                  onConnect={connect}
                  onCreated={created}
                  ready={ready}
                  opening={opening}
                  credentialStorageAvailable={credentialStorageAvailable}
                  query={query}
                  setQuery={setQuery}
                />
              )}
              <div
                className={`harbor-workbench ${ideMode ? "has-ide" : ""} ${ideMode && ideNativeTerminal ? "has-native-ide" : ""}`}
                ref={workbenchRef}
                hidden={page !== "terminals"}
                style={
                  ideMode && ideNativeTerminal && ideChatOpen
                    ? {
                        gridTemplateColumns: `minmax(0, ${ideEditorWidth}fr) 5px minmax(0, ${100 - ideEditorWidth}fr)`,
                      }
                    : undefined
                }
              >
                <div
                  className="harbor-ide-region"
                  hidden={workspaceView !== "ide"}
                  style={
                    ideMode && !ideNativeTerminal && ideTerminalOpen
                      ? { flex: `0 0 ${ideHeight}%` }
                      : undefined
                  }
                >
                  {ideLoaded && (
                    <IdeBoundary>
                      <Suspense
                        fallback={
                          <div className="harbor-ide-loading">
                            편집기를 불러오는 중…
                          </div>
                        }
                      >
                        <DesktopIdeView
                          antigravityIntegration={antigravityIntegration}
                          terminalId={ideTerminal?.id || ""}
                          terminal={ideTerminal}
                          hostId={host?.id || ""}
                          hostLabel={host?.name}
                          workspaceCwd={ideTerminal?.cwd}
                          theme={theme}
                          chatOpen={ideChatOpen}
                          nativeTerminal={ideNativeTerminal}
                          newConversation={ideNewChat}
                          onShowTerminal={() => setIdeTerminalOpen(true)}
                          onShowChat={() => setIdeChatOpen(true)}
                          visible={
                            page === "terminals" && workspaceView === "ide"
                          }
                          onFocusTerminal={(id) => {
                            void focus(id);
                          }}
                        />
                      </Suspense>
                    </IdeBoundary>
                  )}
                </div>
                {ideMode &&
                  ((ideNativeTerminal && ideChatOpen) ||
                    (!ideNativeTerminal && ideTerminalOpen)) && (
                    <div
                      className={`harbor-ide-divider ${ideNativeTerminal ? "is-vertical" : ""}`}
                      role="separator"
                      aria-label="편집기와 터미널 크기 조절"
                      aria-orientation={
                        ideNativeTerminal ? "vertical" : "horizontal"
                      }
                      aria-valuemin={35}
                      aria-valuemax={ideNativeTerminal ? 70 : 85}
                      aria-valuenow={Math.round(
                        ideNativeTerminal ? ideEditorWidth : ideHeight,
                      )}
                      tabIndex={0}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        event.currentTarget.setPointerCapture(event.pointerId);
                      }}
                      onPointerMove={(event) => {
                        if (
                          !event.currentTarget.hasPointerCapture(
                            event.pointerId,
                          )
                        )
                          return;
                        const bounds =
                          workbenchRef.current?.getBoundingClientRect();
                        if (ideNativeTerminal) {
                          if (bounds?.width)
                            setIdeEditorWidth(
                              Math.max(
                                35,
                                Math.min(
                                  70,
                                  ((event.clientX - bounds.left) /
                                    bounds.width) *
                                    100,
                                ),
                              ),
                            );
                          return;
                        }
                        if (bounds?.height)
                          setIdeHeight(
                            Math.max(
                              35,
                              Math.min(
                                85,
                                ((event.clientY - bounds.top) / bounds.height) *
                                  100,
                              ),
                            ),
                          );
                      }}
                      onPointerUp={(event) => {
                        if (
                          event.currentTarget.hasPointerCapture(event.pointerId)
                        )
                          event.currentTarget.releasePointerCapture(
                            event.pointerId,
                          );
                      }}
                      onKeyDown={(event) => {
                        if (ideNativeTerminal) {
                          if (
                            event.key === "ArrowLeft" ||
                            event.key === "ArrowRight"
                          ) {
                            event.preventDefault();
                            setIdeEditorWidth((width) =>
                              Math.max(
                                35,
                                Math.min(
                                  70,
                                  width + (event.key === "ArrowLeft" ? -3 : 3),
                                ),
                              ),
                            );
                          }
                          return;
                        }
                        if (
                          event.key === "ArrowUp" ||
                          event.key === "ArrowDown"
                        ) {
                          event.preventDefault();
                          setIdeHeight((height) =>
                            Math.max(
                              35,
                              Math.min(
                                85,
                                height + (event.key === "ArrowUp" ? -5 : 5),
                              ),
                            ),
                          );
                        }
                      }}
                    />
                  )}
                {ideMode && !ideNativeTerminal && (
                  <div className="harbor-ide-dock-heading">
                    <button
                      aria-expanded={ideTerminalOpen}
                      aria-controls="harbor-terminal-dock"
                      onClick={() => setIdeTerminalOpen((value) => !value)}
                    >
                      <Terminal size={14} />
                      <span>터미널</span>
                      {ideTerminalOpen ? (
                        <ChevronDown size={14} />
                      ) : (
                        <ChevronUp size={14} />
                      )}
                    </button>
                    <span title={active?.cwd}>
                      {active?.title || "열린 터미널 없음"}
                    </span>
                    {!popoutId && (
                      <button
                        className="icon-button compact"
                        aria-label="IDE 새 터미널"
                        title="새 터미널"
                        disabled={!ready}
                        onClick={() => setNewTerminal({ hostId: host?.id })}
                      >
                        <Plus size={14} />
                      </button>
                    )}
                  </div>
                )}
                <div
                  id="harbor-terminal-dock"
                  className="harbor-terminal-dock"
                  hidden={
                    ideMode &&
                    !(ideNativeTerminal ? ideChatOpen : ideTerminalOpen)
                  }
                >
                  <TerminalControlToolbar.Provider
                    value={{
                      target: terminalControlTarget,
                      terminalId: activeId,
                    }}
                  >
                    <TerminalWorkspace
                      key="mounted-terminal-workspace"
                      terminals={localTerminals}
                      hosts={orderedHosts}
                      activeId={activeId}
                      showHarborPanel={!ideMode}
                      singleTerminalId={
                        ideMode && ideNativeTerminal
                          ? ideTerminal?.id
                          : undefined
                      }
                      visible={
                        page === "terminals" &&
                        (!ideMode ||
                          (ideNativeTerminal ? ideChatOpen : ideTerminalOpen))
                      }
                      popoutId={popoutId}
                      ready={ready}
                      onFocus={focus}
                      onCloseTerminal={setEndingTerminal}
                      terminalColorsSupported={terminalColorsSupported}
                      onNew={(id, cwd) => setNewTerminal({ hostId: id, cwd })}
                      onFiles={(id, cwd) => files(id, cwd)}
                      onError={onError}
                      onMessages={(id) => openInbox("messages", id)}
                      rooms={rooms.map(roomTab)}
                      roomFocus={roomFocus}
                      onFocusRoom={focusRoom}
                      onCloseRoom={closeRoom}
                      renderRoom={showRoom}
                    />
                  </TerminalControlToolbar.Provider>
                </div>
              </div>
              {page === "files" && (
                <FilesBrowser
                  key={`${host?.id}-${filePath}`}
                  hosts={orderedHosts}
                  initialHostId={host?.id}
                  initialPath={filePath}
                  onTerminal={(h, cwd) => setNewTerminal({ hostId: h.id, cwd })}
                  onConnect={(h) => {
                    setHostId(h.id);
                    setEditorId(h.id);
                    setPage("hosts");
                  }}
                />
              )}
              {page === "teams" &&
                (shown ? (
                  <div className="teams-alone">
                    <button className="teams-back" onClick={() => setPageRoom("")}>
                      <ArrowLeft size={14} aria-hidden /> 목록으로
                    </button>
                    {showRoom(shownRoom, true)}
                  </div>
                ) : (
                  <RoomBoundary>
                    <TeamPage
                      teams={teams}
                      debates={debateList}
                      labs={labs}
                      labsWaiting={researchAttention}
                      hosts={hostList}
                      known={teamPlaces}
                      here={workPlace}
                      part={teamPart}
                      onStarted={openNewTeam}
                      onPart={setTeamPart}
                      askedAt={newTeamAt}
                      creating={creatingDebate}
                      onTeam={openTeam}
                      onDebate={openDebate}
                      onNewDebate={newDebate}
                      onLab={showResearch}
                      onRemoveLabs={setRemovingResearch}
                    />
                  </RoomBoundary>
                ))}
              {page === "journal" && (
                <div className="journal-scroll">
                  <JournalPage
                    journal={journal}
                    image={journalLoad.image}
                    listed={sidebarVisible && sidebar === "journal"}
                    answer={(question, answer) =>
                      api(`/requests/${question.requestId}/respond`, answer)
                    }
                    open={(id) => {
                      setSidebar("servers");
                      void focus(id);
                    }}
                    actions={{
                      ...journalActions,
                      // The folder is on the PC Harbor runs on.
                      openFolder: remoteDesktop ? undefined : journalActions.openFolder,
                      openBrowser: remoteDesktop ? undefined : journalActions.openBrowser,
                      settings: () => setNightSettings(true),
                    }}
                  />
                </div>
              )}
              {nightSettings && journal.index && (
                <NightSettings
                  value={journal.index.settings}
                  onSaved={journal.again}
                  onClose={() => setNightSettings(false)}
                />
              )}
              {page === "notes" && (
                <NotesPage
                  id={notesShown}
                  state={state.notes}
                  hosts={orderedHosts}
                  onSelect={openNotes}
                  onError={onError}
                />
              )}
            </div>
            {!ideMode && researchDetails && selectedResearch && (
              <ResearchDetails
                key={selectedResearch.id}
                lab={selectedResearch}
                state={state}
                onClose={() => setResearchDetails(false)}
                onOpen={focus}
                onError={onError}
              />
            )}
          </div>
          <footer className="harbor-statusbar">
            <span>
              {state.terminals.filter((t) => !t.exited).length}개 터미널 ·{" "}
              {
                state.terminals.filter((t) => t.agentConnected && !t.exited)
                  .length
              }
              개 AI 연결
            </span>
            <span>
              {ideMode
                ? "IDE · Ctrl+S 저장 · 선택한 코드 인용"
                : "Ctrl+클릭 링크 열기 · 이미지 붙여넣기"}
            </span>
          </footer>
        </div>
        {endingTerminal && (
          <CloseTerminalDialog
            terminal={endingTerminal}
            onClose={() => setEndingTerminal(null)}
            onError={onError}
          />
        )}
        {!!removingResearch.length && (
          <DeleteResearchDialog
            state={state}
            ids={removingResearch}
            onClose={() => setRemovingResearch([])}
            onRemoved={() => {
              if (removingResearch.includes(researchId)) selectResearch("");
              setRemovingResearch([]);
            }}
          />
        )}
        {mobileOpen && <MobileSettings onClose={() => setMobileOpen(false)} />}
        {typographyOpen && (
          <TypographySettingsDialog onClose={() => setTypographyOpen(false)} />
        )}
        {newTerminal && (
          <NewTerminalDialog
            claudeIntegration={claudeIntegration}
            antigravityIntegration={antigravityIntegration}
            hosts={orderedHosts}
            initialHostId={newTerminal.hostId}
            initialCwd={newTerminal.cwd}
            onClose={() => setNewTerminal(null)}
            onCreated={created}
            credentialStorageAvailable={credentialStorageAvailable}
          />
        )}
        <DownloadTray />
      </div>
    </PreviewProvider>
    </NotesContext.Provider>
  );
}

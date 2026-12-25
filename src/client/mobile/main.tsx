import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createRoot } from "react-dom/client";
import { Terminal } from "@xterm/xterm";
import type { MobileState } from "../../shared/mobile";
import { HARBOR_VERSION } from "../../shared/version";
import type { DayQuestion } from "../../shared/day";
import type { HarborAnswer, HarborRequest } from "../../shared/requests";
import { JournalPage, useJournal, type JournalLoad } from "../Journal";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import { restoreTerminalReplay, writeTerminal } from "../terminalReplay";
import { terminalClipboardImages, terminalPathForPaste } from "../terminalClipboard";
import { lighterPicture, readClipboard } from "./clipboard";
import { uploadInChunks } from "../chunked-upload";
import { useMobileHistoryAnswers } from "./useMobileHistoryAnswers";
import { MobileTerminalRich } from "./MobileTerminalRich";
import { MobileChatView } from "./MobileChatView";
import { LiveDrafts } from "../live-drafts";
import { Markdown } from "./MobileMarkdown";
import { newestMessage } from "./MobileConversation";
import type { SentMessage } from "./sent-messages";
import type { TerminalInfo } from "../../shared/types";
import type { OpenQuestion } from "./ai-questions";
import { MobileQuestions } from "./MobileQuestions";
import { MobileScreenCache } from "./screen-cache";
import { activityLabel, agentWaits, agentWorks, mobileActivity } from "./session-activity";
import { codexWorkingFooter } from "../../shared/codex-working-footer";
import { MobileNotifications } from "./MobileNotifications";
import { MobileQuota } from "./MobileQuota";
import { MobileTeam } from "./MobileTeam";
import { TeamHeading, TeamList, teamsFound } from "./MobileTeamList";
import { forgetTeams } from "./team-feed";
import { teamSays } from "../team-list";
import { useSharedInputControl } from "./useSharedInputControl";
import {
  MobileSessionPreloader,
  mobileScreenKey,
  previewIdentity,
  type MobilePreview,
} from "./session-preloader";
import { mobileTerminalViewport } from "./terminal-viewport";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ClipboardPaste,
  Keyboard,
  Paperclip,
  Search,
  Settings,
  Terminal as TerminalIcon,
  CalendarDays,
  Layers,
  X,
} from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import "./mobile.css";

/** On the phone the journal is read, and its questions answered. */
const journalLoad: JournalLoad = {
  index: () => api("/journal"),
  week: (monday) => api(`/journal/weeks/${monday}`),
  place: (name) => api(`/journal/places?name=${encodeURIComponent(name)}`),
  day: (date) => api(`/day${date ? `?date=${date}` : ""}`),
  image: (file) => `/mobile-api/journal/images/${file}`,
};
async function api<T = any>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  const res = await fetch(`/mobile-api${path}`, {
    method,
    credentials: "same-origin",
    headers: { "X-Harbor-Mobile": "1", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json();
  if (!res.ok)
    throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), {
      status: res.status,
    });
  return data;
}
/** Leave cached app code from another release and load the backend's own:
 * fetch the new service worker (it reloads open pages when it takes over),
 * drop older cached app shells, then reload. */
async function reloadIntoVersion(version: string) {
  try {
    const registration =
      await navigator.serviceWorker?.getRegistration("/mobile/");
    await registration?.update();
    if (registration?.installing || registration?.waiting)
      await new Promise<void>((done) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => done(), {
          once: true,
        });
        setTimeout(done, 8000);
      });
    for (const key of await caches.keys())
      if (
        key.startsWith("harbor-mobile-shell-") &&
        key !== `harbor-mobile-shell-${version}`
      )
        await caches.delete(key);
  } catch {}
  location.reload();
}
async function preloadScreen(
  identity: Omit<MobilePreview, "data" | "replay">,
  signal: AbortSignal,
): Promise<MobilePreview> {
  const query = new URLSearchParams({
    runtimeId: identity.runtimeId,
    sessionId: identity.sessionId,
  });
  const response = await fetch(
    `/mobile-api/terminals/${encodeURIComponent(identity.terminalId)}/preview?${query}`,
    {
      credentials: "same-origin",
      headers: { "X-Harbor-Mobile": "1" },
      signal,
    },
  );
  if (!response.ok) throw new Error("화면 준비 실패");
  return response.json();
}
const noQuestions: OpenQuestion[] = [];
const renderText = (text: string) => <Markdown text={text} />;
/** The team of a notice, or the one that was open before a reload. */
const initialTeam = () => new URLSearchParams(location.search).get("team") || "";
function initialTerminal() {
  const query = new URLSearchParams(location.search).get("terminal");
  if (query !== null) return query;
  try {
    return sessionStorage.getItem("harbor.mobile.terminal") || "";
  } catch {
    return "";
  }
}
function RequestCard({
  item,
  done,
  enabled,
  authorize,
}: {
  item: HarborRequest;
  done: () => void;
  enabled: boolean;
  authorize(): Promise<{ clientId?: string; controlToken?: string }>;
}) {
  const [text, setText] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function answer(optionId?: string) {
    if (!enabled) return;
    setBusy(true);
    setError("");
    try {
      const credentials = await authorize();
      await api(`/requests/${item.id}/answer`, {
        text,
        optionId,
        ...credentials,
      });
      done();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="card">
      <small>
        {item.terminal.title} ·{" "}
        {item.kind === "permission" ? "승인 요청" : "질문"}
      </small>
      <h3>{item.title}</h3>
      <p>{item.question}</p>
      {item.permission?.command && <pre>{item.permission.command}</pre>}
      {item.permission?.detail && (
        <details>
          <summary>요청 내용</summary>
          <pre>{item.permission.detail}</pre>
        </details>
      )}
      <textarea
        aria-label="요청에 답변"
        placeholder="답변 또는 의견"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="actions">
        {item.options.map((o) => (
          <button
            key={o.id}
            disabled={busy || !enabled}
            title={o.description}
            // Several may be chosen: they are collected in the text.
            onClick={() =>
              item.multi
                ? setText((said) => (said.trim() ? `${said.trim()}, ${o.label}` : o.label))
                : void answer(o.id)
            }
          >
            {o.label}
          </button>
        ))}
        {item.kind !== "permission" && (
          <button
            disabled={busy || !enabled || !text.trim()}
            onClick={() => void answer()}
          >
            답변 보내기
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
function App() {
  const [state, setState] = useState<MobileState>(),
    [selected, setSelected] = useState(initialTerminal),
    [teamId, setTeamId] = useState(initialTeam),
    // Something typed to the team that is not sent.
    [teamTyped, setTeamTyped] = useState(false);
  const [tab, setTab] = useState<"sessions" | "journal" | "terminal" | "settings" | "team">(
    teamId ? "team" : selected ? "terminal" : "sessions",
  );
  const [status, setStatus] = useState("연결 확인 중"),
    [error, setError] = useState(""),
    // The session whose last message stayed in the CLI's input box.
    [unsent, setUnsent] = useState(""),
    [ready, setReady] = useState(false),
    [sharedControl, setSharedControl] = useState(false),
    [preview, setPreview] = useState(false),
    [paired, setPaired] = useState(false);
  const [pairCode, setPairCode] = useState(() => {
    const code = new URLSearchParams(location.hash.slice(1)).get("pair") || "";
    if (location.hash)
      history.replaceState(null, "", location.pathname + location.search);
    return code;
  });
  const [name, setName] = useState("내 iPhone"),
    [busy, setBusy] = useState(false),
    [uploadPercent, setUploadPercent] = useState<number>(),
    [draft, setDraft] = useState(""),
    [font, setFont] = useState(() => {
      try {
        const saved = Number(localStorage.getItem("harbor.mobile.font"));
        if (saved >= 10 && saved <= 24) return saved;
      } catch {}
      return 14;
    }),
    [answers, setAnswers] = useState<{
      key: string;
      blocks: RichTerminalBlock[];
    }>({ key: "", blocks: [] }),
    [answerError, setAnswerError] = useState(""),
    [nativeTerminal, setNativeTerminal] = useState<Terminal>();
  const [keysOpen, setKeysOpen] = useState(false),
    [viewOptions, setViewOptions] = useState(false),
    [keyboardOpen, setKeyboardOpen] = useState(false),
    [query, setQuery] = useState(""),
    [following, setFollowing] = useState(true),
    [unread, setUnread] = useState(false);
  // AI sessions read as a chat by default; the terminal mirror stays one tap
  // away. "?view=terminal|chat" in the address picks one and is remembered.
  const [view, setView] = useState<"chat" | "terminal">(() => {
    try {
      const asked = new URLSearchParams(location.search).get("view");
      if (asked === "chat" || asked === "terminal") {
        localStorage.setItem("harbor.mobile.view", asked);
        return asked;
      }
      return localStorage.getItem("harbor.mobile.view") === "terminal"
        ? "terminal"
        : "chat";
    } catch {
      return "chat";
    }
  });
  // A chat card's "terminal" button shows that one session's terminal to
  // answer a CLI prompt. It is not a choice of view: other sessions, and this
  // one after a reload, still open in the remembered view.
  const [terminalPeek, setTerminalPeek] = useState<string>();
  // What the AI of the open chat asked, and the session whose list is open.
  const [asked, setAsked] = useState<{ key: string; list: OpenQuestion[] }>();
  const [answering, setAnswering] = useState("");
  const chooseView = (next: "chat" | "terminal") => {
    setView(next);
    setTerminalPeek(undefined);
    try {
      localStorage.setItem("harbor.mobile.view", next);
    } catch {}
  };
  const [chatRevision, setChatRevision] = useState(0);
  const [liveDrafts] = useState(() => new LiveDrafts());
  const [chatLatest, setChatLatest] = useState(0);
  // The CLI saves a message only when it takes it into its work. Until then the
  // chat shows what was sent from here.
  const [sent, setSent] = useState<SentMessage[]>([]);
  // It is in the CLI's input box, and waits for Enter.
  const leftOver = useRef<SentMessage | undefined>(undefined);
  const forgetSent = useCallback(
    (ids: string[]) => setSent((old) => old.filter((message) => !ids.includes(message.id))),
    [],
  );
  const [hideClaudeMods, setHideClaudeMods] = useState(() => {
    try {
      return localStorage.getItem("harbor.mobile.hideClaudeMods") !== "false";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(
        "harbor.mobile.hideClaudeMods",
        String(hideClaudeMods),
      );
    } catch {}
  }, [hideClaudeMods]);
  const hostRef = useRef<HTMLDivElement>(null),
    scrollRef = useRef<HTMLDivElement>(null),
    inputRef = useRef<HTMLTextAreaElement>(null),
    viewportRef = useRef<ReturnType<typeof mobileTerminalViewport> | undefined>(
      undefined,
    ),
    termRef = useRef<Terminal | undefined>(undefined),
    socketRef = useRef<WebSocket | undefined>(undefined),
    reuseSocket = useRef(false),
    canPreload = useRef(false),
    preloader = useRef(new MobileSessionPreloader(preloadScreen)),
    pendingNotification = useRef<string | undefined>(undefined),
    screenCache = useRef(new MobileScreenCache()),
    drafts = useRef(new Map<string, string>()),
    draftSessions = useRef(new Map<string, string | undefined>()),
    selectedRef = useRef(selected),
    inputStateRef = useRef(state),
    readyRef = useRef(false);
  selectedRef.current = selected;
  inputStateRef.current = state;
  const openTerminals = state?.terminals.filter((t) => !t.exited) || [];
  const terminal = openTerminals.find((t) => t.id === selected);
  const chatAvailable =
    !!terminal?.agentKind &&
    !!(terminal.agentSessionId || terminal.resumeThreadId);
  const showChat =
    chatAvailable && view === "chat" && terminalPeek !== selected;
  const chatSession = terminal?.agentSessionId || terminal?.resumeThreadId;
  const chatSent = useMemo(
    () => sent.filter((message) => message.terminalId === selected && message.sessionId === chatSession),
    [sent, selected, chatSession],
  );
  // A finished or waiting turn has a reply to show; read it at once.
  const agentState = terminal?.agentState;
  useEffect(() => {
    if (agentState && agentState !== "working") setChatRevision((value) => value + 1);
  }, [agentState]);
  const control = useSharedInputControl({
    enabled: sharedControl,
    active: paired && tab === "terminal",
    ready,
    state,
    terminal,
    api,
    update: (id, next) =>
      setState((current) => {
        if (!current) return current;
        const controls = { ...current.controls };
        if (next) controls[id] = next;
        else delete controls[id];
        return { ...current, controls };
      }),
  });
  const cacheKey = mobileScreenKey(
    state?.runtimeId,
    selected,
    terminal?.agentSessionId || terminal?.resumeThreadId,
  );
  const [workingScreen, setWorkingScreen] = useState("");
  useEffect(() => {
    setWorkingScreen("");
    if (!nativeTerminal || !ready || terminal?.agentKind !== "codex") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      timer = undefined;
      setWorkingScreen(
        codexWorkingFooter(nativeTerminal.buffer.active, nativeTerminal.rows)
          ? cacheKey
          : "",
      );
    };
    check();
    const listener = nativeTerminal.onWriteParsed(() => {
      if (!timer) timer = setTimeout(check, 100);
    });
    return () => {
      listener.dispose();
      clearTimeout(timer);
    };
  }, [nativeTerminal, ready, terminal?.agentKind, cacheKey]);
  const setTerminalFlow = useCallback(
    (node: HTMLElement | null) => viewportRef.current?.setFlow(node),
    [],
  );
  const answerSession = terminal?.agentSessionId || terminal?.resumeThreadId;
  const currentAnswers = useMemo(
    () =>
      answers.key === cacheKey
        ? answers.blocks.filter(
            (a) => !answerSession || a.sessionId === answerSession,
          )
        : [],
    [answers, cacheKey, answerSession],
  );
  const savedAnswers = useMobileHistoryAnswers(cacheKey, selected, answerSession, tab === "terminal" && ready, terminal?.agentCompletion?.textHash, terminal?.agentState === "idle");
  const renderableAnswers = useMemo(() => {
    const texts = new Set(currentAnswers.map(block => block.text));
    return [...currentAnswers, ...savedAnswers.filter(block => !texts.has(block.text))];
  }, [currentAnswers, savedAnswers]);
  const refreshAnswers = useRef<() => void>(() => {});
  const requestMissingAnswer = useCallback(() => refreshAnswers.current(), []);
  const answerNotifications = useRef(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    const size = () => {
      document.documentElement.style.setProperty(
        "--mobile-height",
        `${viewport?.height || window.innerHeight}px`,
      );
      document.documentElement.style.setProperty(
        "--mobile-top",
        `${viewport?.offsetTop || 0}px`,
      );
      setKeyboardOpen(!!viewport && window.innerHeight - viewport.height > 120);
    };
    size();
    viewport?.addEventListener("resize", size);
    viewport?.addEventListener("scroll", size);
    return () => {
      viewport?.removeEventListener("resize", size);
      viewport?.removeEventListener("scroll", size);
    };
  }, []);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input) {
      input.style.height = "0px";
      input.style.height = `${Math.max(44, Math.min(132, input.scrollHeight))}px`;
    }
  }, [draft, paired]);
  useEffect(() => {
    const url = new URL(location.href);
    if (selected) url.searchParams.set("terminal", selected);
    else url.searchParams.delete("terminal");
    if (tab === "team") url.searchParams.set("team", teamId);
    else url.searchParams.delete("team");
    history.replaceState(null, "", url.pathname + url.search);
    try {
      sessionStorage.setItem("harbor.mobile.terminal", selected);
    } catch {}
  }, [selected, tab, teamId]);
  useEffect(() => {
    if (
      state &&
      selected &&
      !state.terminals.some((t) => t.id === selected && !t.exited)
    ) {
      setSelected("");
      setTab((now) => (now === "terminal" ? "sessions" : now));
    }
  }, [state, selected]);
  useLayoutEffect(() => {
    viewportRef.current?.refresh();
  }, [tab, keyboardOpen, keysOpen]);
  const pending =
    state?.requests.filter(
      (r) =>
        r.status === "pending" &&
        openTerminals.some((t) => t.id === r.terminal.terminalId),
    ) || [];
  useEffect(() => {
    if ("serviceWorker" in navigator)
      void navigator.serviceWorker
        .register("/mobile/sw.js", { scope: "/mobile/" })
        .catch(() => {});
    if (!pairCode) void refresh();
  }, []);
  // The app code is cached on the phone, so after a PC update the phone can
  // keep running the previous release. Reload into the backend's version once
  // nothing typed would be lost; if that did not take, say so.
  const backendVersion = state?.version;
  const [staleApp, setStaleApp] = useState(false);
  useEffect(() => {
    if (!backendVersion || backendVersion === HARBOR_VERSION) return;
    let tried = true;
    try {
      tried = sessionStorage.getItem("harbor.mobile.reloadedFor") === backendVersion;
    } catch {}
    if (tried) {
      setStaleApp(true);
      return;
    }
    if (draft || teamTyped || busy) return;
    try {
      sessionStorage.setItem("harbor.mobile.reloadedFor", backendVersion);
    } catch {}
    void reloadIntoVersion(backendVersion);
  }, [backendVersion, draft, teamTyped, busy]);
  async function refresh() {
    try {
      let next: MobileState;
      if (paired) next = await api("/state");
      else {
        // The authenticated websocket already sends state. Avoid a separate
        // HTTP round trip before opening the same terminal connection.
        const socket = new WebSocket(
          `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/mobile-ws`,
        );
        try {
          next = await new Promise<MobileState>((resolve, reject) => {
            const timer = setTimeout(() => {
              socket.close();
              reject(new Error("연결 확인 시간 초과"));
            }, 10000);
            socket.onmessage = (event) => {
              try {
                const message = JSON.parse(event.data);
                if (message.type !== "state") return;
                clearTimeout(timer);
                reuseSocket.current = message.protocol >= 2;
                canPreload.current = message.protocol >= 3;
                setSharedControl(message.protocol >= 4);
                socketRef.current?.close();
                socketRef.current = socket;
                socket.onmessage = null;
                resolve(message.state);
              } catch {
                clearTimeout(timer);
                socket.close();
                reject(new Error("접속 확인 실패"));
              }
            };
            socket.onclose = () => {
              clearTimeout(timer);
              reject(new Error("기기 연결을 확인하세요."));
            };
            socket.onerror = () => socket.close();
          });
        } catch {
          socket.close();
          next = await api("/state");
        }
      }
      setState(next);
      setPaired(true);
      setError("");
    } catch (e) {
      setError((e as Error).message);
      setStatus("접속 확인 필요");
    }
  }
  async function pair() {
    setBusy(true);
    try {
      await api("/pair", { code: pairCode, name });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    drafts.current.set(selected, draft);
  }, [draft]);
  function choose(id: string) {
    if (id !== selected) {
      readyRef.current = false;
      setReady(false);
      setPreview(false);
    }
    drafts.current.set(selected, draft);
    setDraft(drafts.current.get(id) || "");
    selectedRef.current = id;
    setSelected(id);
    setTab("terminal");
    setViewOptions(false);
    setKeysOpen(false);
    viewportRef.current?.latest();
    setError("");
  }
  const openTeam = useCallback((id: string) => {
    setTeamId(id);
    setTab("team");
  }, []);
  const toSessions = useCallback(() => setTab("sessions"), []);
  const team = state?.teams?.teams.find((one) => one.id === teamId);
  const teams = useMemo(() => teamsFound(state?.teams, query), [state?.teams, query]);
  const journal = useJournal(
    journalLoad,
    { journal: state?.journal?.revision, day: state?.day?.revision, live: state?.day },
    paired && tab === "journal",
  );
  /** Answering needs a terminal's input for a moment, and gives it back. */
  async function answerFromJournal(question: DayQuestion, answer: HarborAnswer) {
    const target = state?.terminals.find((t) => t.id === question.terminalId);
    if (!state || !target) throw new Error("이 대화의 터미널이 닫혔습니다.");
    const clientId = crypto.randomUUID();
    const path = `/terminals/${encodeURIComponent(target.id)}/control`;
    const identity = { runtimeId: state.runtimeId, sessionId: target.agentSessionId, clientId };
    const control = await api(path, {
      ...identity,
      action: "claim",
      fresh: true,
      takeover: true,
    });
    try {
      await api(`/requests/${question.requestId}/answer`, {
        ...answer,
        clientId,
        controlToken: control.token,
      });
    } finally {
      void api(path, { ...identity, action: "release", token: control.token }).catch(() => {});
    }
  }
  function prepare(id: string) {
    if (
      !paired ||
      !canPreload.current ||
      !state ||
      document.visibilityState !== "visible"
    )
      return;
    const identity = previewIdentity(state, id);
    if (identity) void preloader.current.prepare(identity);
  }
  // Prepare one likely destination while the list is visible. Pointer/focus intent
  // can replace it; live subscription and the PC terminal are never switched here.
  const candidate = state?.terminals.find(
    (t) =>
      !t.exited &&
      t.connectionState === "connected" &&
      t.id !== selected &&
      (!query ||
        `${t.title} ${state.hosts.find((h) => h.id === t.hostId)?.name || ""}`
          .toLowerCase()
          .includes(query.toLowerCase())),
  );
  const candidateKey =
    candidate &&
    mobileScreenKey(
      state?.runtimeId,
      candidate.id,
      candidate.agentSessionId || candidate.resumeThreadId,
    );
  useEffect(() => {
    if (!paired || tab !== "sessions" || !candidate) return;
    const timer = setTimeout(() => prepare(candidate.id), 250);
    return () => clearTimeout(timer);
  }, [paired, tab, candidateKey, query]);
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState !== "visible") preloader.current.cancel();
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (
        event.data?.type !== "harbor-open" ||
        typeof event.data.url !== "string"
      )
        return;
      try {
        const url = new URL(event.data.url);
        if (url.origin !== location.origin || url.pathname !== "/mobile/")
          return;
        const asked = url.searchParams.get("team");
        if (asked) return openTeam(asked);
        const id = url.searchParams.get("terminal");
        if (!id) return;
        if (
          paired &&
          !busy &&
          state?.terminals.some((t) => t.id === id && !t.exited)
        )
          choose(id);
        else pendingNotification.current = id;
      } catch {}
    };
    navigator.serviceWorker?.addEventListener("message", receive);
    return () =>
      navigator.serviceWorker?.removeEventListener("message", receive);
  }, [paired, busy, selected, draft, state]);
  useEffect(() => {
    const id = pendingNotification.current;
    if (!id || !paired || busy || !state) return;
    pendingNotification.current = undefined;
    if (state.terminals.some((t) => t.id === id && !t.exited)) choose(id);
    else {
      setTab("sessions");
      setError("알림의 세션이 이미 닫혔습니다.");
    }
  }, [paired, busy, state]);
  useEffect(() => {
    if (!paired || !hostRef.current || !scrollRef.current) return;
    const term = new Terminal({
      disableStdin: true,
      cols: 100,
      rows: 30,
      fontFamily: '"SFMono-Regular", Menlo, Consolas, monospace',
      fontSize: font,
      lineHeight: 1.35,
      scrollback: 10000,
      theme: {
        background: "#ffffff",
        foreground: "#182235",
        selectionBackground: "#a5c5f5",
      },
    });
    term.open(hostRef.current);
    const viewport = mobileTerminalViewport(
      term,
      scrollRef.current,
      hostRef.current,
      (follow, fresh) => {
        setFollowing(follow);
        setUnread(fresh);
      },
    );
    viewportRef.current = viewport;
    termRef.current = term;
    setNativeTerminal(term);
    let disposed = false,
      retry: ReturnType<typeof setTimeout>,
      attempt = 0,
      openedAt = 0,
      lastMessage = 0,
      generation = 0;
    const controller = new AbortController();
    let queue = Promise.resolve(),
      queuedBytes = 0,
      liveReceived = false;
    const markReady = (value: boolean) => {
      readyRef.current = value;
      setReady(value);
      if (value) setPreview(false);
    };
    markReady(false);
    setPreview(false);
    const cached = screenCache.current.get(cacheKey);
    const showPreview = (
      data: string,
      replay: MobilePreview["replay"] | undefined,
    ) => {
      queue = queue
        .then(async () => {
          if (disposed || liveReceived) return;
          viewport.beforeReplay();
          const restored = await restoreTerminalReplay(
            term,
            data,
            replay,
            () => !disposed,
            undefined,
            controller.signal,
          );
          if (restored) {
            viewport.afterReplay();
            setPreview(true);
            setStatus("이전 화면 · 최신 내용 확인 중");
          }
        })
        .catch(() => {});
    };
    if (cached?.data !== undefined) showPreview(cached.data, cached.replay);
    const prepared = preloader.current.take(cacheKey, controller.signal);
    void prepared?.then((value) => {
      if (!value || disposed || liveReceived) return;
      screenCache.current.snapshot(cacheKey, value.data, value.replay);
      showPreview(value.data, value.replay);
    });
    const connect = () => {
      if (disposed) return;
      clearTimeout(retry);
      if (!navigator.onLine) {
        markReady(false);
        setStatus("네트워크 연결 대기 중");
        return;
      }
      const current = ++generation;
      markReady(false);
      setStatus(
        cached?.data !== undefined
          ? "이전 화면 · 최신 내용 확인 중"
          : "다시 연결 중",
      );
      openedAt = lastMessage = Date.now();
      const previous = socketRef.current;
      const socket =
        reuseSocket.current && previous?.readyState === WebSocket.OPEN
          ? previous
          : new WebSocket(
              `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/mobile-ws`,
            );
      if (previous && previous !== socket) previous.close();
      const subscriptionId = reuseSocket.current
        ? crypto.randomUUID()
        : undefined;
      socketRef.current = socket;
      const opened = () => {
        if (disposed || current !== generation) return;
        setStatus(
          cached?.data !== undefined
            ? "이전 화면 · 최신 내용 확인 중"
            : "화면 불러오는 중",
        );
        if (selected)
          socket.send(
            JSON.stringify({ type: "subscribe", id: selected, subscriptionId }),
          );
        else {
          setStatus("연결됨");
          attempt = 0;
        }
      };
      socket.onopen = opened;
      socket.onmessage = (event) => {
        if (disposed || current !== generation) return;
        lastMessage = Date.now();
        let value: any;
        try {
          value = JSON.parse(event.data);
        } catch {
          return;
        }
        if (value.type === "state") {
          reuseSocket.current = value.protocol >= 2;
          canPreload.current = value.protocol >= 3;
          setSharedControl(value.protocol >= 4);
          answerNotifications.current = value.protocol >= 5;
          setState(value.state);
          return;
        }
        if (value.type === "heartbeat") return;
        if (subscriptionId && value.subscriptionId !== subscriptionId) return;
        if (value.type === "error") {
          setError(value.error);
          markReady(false);
          socket.close();
          return;
        }
        if (value.id !== selected) return;
        if (value.type === "answers-changed") {
          refreshAnswers.current();
          return;
        }
        if (value.type === "writing") {
          liveDrafts.apply(value);
          return;
        }
        if (value.type === "snapshot") liveReceived = true;
        queuedBytes += event.data.length;
        if (queuedBytes > 12 * 1024 * 1024) {
          socket.close();
          return;
        }
        queue = queue
          .then(async () => {
            if (disposed || current !== generation) return;
            if (value.type === "snapshot") {
              screenCache.current.snapshot(cacheKey, value.data, value.replay);
              viewport.beforeReplay();
              const restored = await restoreTerminalReplay(
                term,
                value.data,
                value.replay,
                () => !disposed && current === generation,
                undefined,
                controller.signal,
              );
              if (restored) {
                viewport.afterReplay();
                refreshAnswers.current();
                markReady(true);
                setStatus("연결됨");
                attempt = 0;
              }
            } else if (value.type === "data") {
              screenCache.current.append(cacheKey, value.data);
              await writeTerminal(term, value.data, controller.signal);
              viewport.output();
            } else if (value.type === "resize") {
              screenCache.current.resize(cacheKey, value.cols, value.rows);
              term.resize(value.cols, value.rows);
            }
          })
          .catch(() => {
            if (!disposed && current === generation) {
              markReady(false);
              socket.close();
            }
          })
          .finally(() => {
            queuedBytes -= event.data.length;
          });
      };
      socket.onclose = (e) => {
        if (disposed || current !== generation) return;
        markReady(false);
        if (e.code === 4001) {
          setPaired(false);
          setError("기기 연결이 해제됐습니다. PC에서 다시 등록하세요.");
          return;
        }
        setStatus("연결 끊김 · 자동 재연결");
        retry = setTimeout(
          connect,
          Math.min(15000, 800 * 2 ** Math.min(attempt++, 5)),
        );
      };
      socket.onerror = () => socket.close();
      if (socket.readyState === WebSocket.OPEN) opened();
    };
    const wake = () => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        socketRef.current?.close();
        connect();
      }
    };
    const restored = (event: PageTransitionEvent) => {
      // iOS can restore a cached page without a visibilitychange. Obtain a
      // current snapshot before enabling input; never replay a pending send.
      if (event.persisted) wake();
    };
    const offline = () => {
      clearTimeout(retry);
      generation++;
      markReady(false);
      setStatus("네트워크 연결 대기 중");
      socketRef.current?.close();
    };
    const watchdog = setInterval(() => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (
        Date.now() - lastMessage > 45000 ||
        (!readyRef.current && selected && Date.now() - openedAt > 30000)
      ) {
        socketRef.current?.close();
        connect();
      }
    }, 5000);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    window.addEventListener("pageshow", restored);
    connect();
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(watchdog);
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
      window.removeEventListener("pageshow", restored);
      if (!reuseSocket.current) socketRef.current?.close();
      viewport.dispose();
      viewportRef.current = undefined;
      term.dispose();
      termRef.current = undefined;
      setNativeTerminal(undefined);
    };
  }, [paired, selected, cacheKey]);
  const lastCompletion = useRef({
    key: cacheKey,
    hash: terminal?.agentCompletion?.textHash,
    state: terminal?.agentState,
  });
  useEffect(() => {
    const next = {
      key: cacheKey,
      hash: terminal?.agentCompletion?.textHash,
      state: terminal?.agentState,
    };
    const previous = lastCompletion.current;
    lastCompletion.current = next;
    if (
      paired &&
      !answerNotifications.current &&
      previous.key === next.key &&
      ((next.hash && previous.hash !== next.hash) ||
        (previous.state === "working" && next.state === "idle"))
    )
      refreshAnswers.current();
  }, [
    paired,
    cacheKey,
    terminal?.agentCompletion?.textHash,
    terminal?.agentState,
  ]);
  useEffect(() => {
    if (!paired) {
      screenCache.current.clear();
      preloader.current.clear();
      canPreload.current = false;
      setSharedControl(false);
      reuseSocket.current = false;
      return;
    }
    return () => {
      socketRef.current?.close();
      socketRef.current = undefined;
      reuseSocket.current = false;
      preloader.current.clear();
      canPreload.current = false;
    };
  }, [paired]);
  useEffect(() => {
    if (termRef.current) termRef.current.options.fontSize = font;
    try {
      localStorage.setItem("harbor.mobile.font", String(font));
    } catch {}
  }, [font]);
  useEffect(() => {
    setAnswers({
      key: cacheKey,
      blocks: screenCache.current.get(cacheKey)?.blocks || [],
    });
    setAnswerError("");
    viewportRef.current?.latest();
  }, [cacheKey]);
  useEffect(() => {
    if (!paired || !selected) return;
    let cancelled = false,
      inFlight = false,
      queued = false;
    let previous = screenCache.current.get(cacheKey)?.blocks;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const load = async () => {
      clearTimeout(timer);
      if (cancelled) return;
      if (inFlight) {
        queued = true;
        return;
      }
      if (document.visibilityState === "hidden") {
        return;
      }
      inFlight = true;
      let failed = false;
      try {
        const response = await fetch(
          `/mobile-api/terminals/${selected}/answers`,
          {
            credentials: "same-origin",
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(15000),
            ]),
          },
        );
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.error || "답변을 불러오지 못했습니다.");
        if (!cancelled) {
          if (!Array.isArray(data))
            throw new Error("답변 목록을 읽지 못했습니다.");
          const old = previous;
          if (
            !old ||
            old.length !== data.length ||
            old.some(
              (block, i) =>
                Object.keys(block).some(
                  (k) => block[k as keyof RichTerminalBlock] !== data[i]?.[k],
                ) ||
                Object.keys(data[i] || {}).length !== Object.keys(block).length,
            )
          ) {
            screenCache.current.answers(cacheKey, data);
            previous = data;
            setAnswers({ key: cacheKey, blocks: data });
          }
          setAnswerError("");
        }
      } catch (e) {
        failed = true;
        if (!cancelled) setAnswerError((e as Error).message);
      } finally {
        inFlight = false;
        if (!cancelled)
          timer = setTimeout(
            load,
            queued
              ? 0
              : !failed && answerNotifications.current && readyRef.current
                ? 30000
                : 5000,
          );
        queued = false;
      }
    };
    const refresh = () => {
      void load();
    };
    refreshAnswers.current = refresh;
    const wake = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", wake);
    void load();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", wake);
      refreshAnswers.current = () => {};
      controller.abort();
      clearTimeout(timer);
    };
  }, [paired, selected, cacheKey]);
  /** `said`: an answer to a question, sent beside what is being written.
   * Whether it was sent. */
  async function send(key?: string, submit = true, said?: string): Promise<boolean> {
    if (!inputEnabled || !state || !terminal) return false;
    setBusy(true);
    setError("");
    setUnsent("");
    const text = said ?? draft,
      target = selected,
      draftSession = draftSessions.current.get(selected);
    // Noted before sending: the CLI can save it before the answer is here. A
    // command such as /model, or a choice in a dialog, is no message. Only an
    // open chat can tell later whether it was read.
    const session = terminal.agentSessionId || terminal.resumeThreadId;
    const message: SentMessage | undefined =
      !key && submit && showChat && terminal.agentKind && session && !agentWaits(terminal) && /^\s*[^\s/!#]/.test(text)
        ? {
            id: crypto.randomUUID(),
            terminalId: target,
            sessionId: session,
            text: text.trim(),
            during: agentWorks(terminal),
            after: newestMessage(target, session),
          }
        : undefined;
    try {
      const credentials = await control.authorize();
      const result = await api<{ left?: boolean }>("/input", {
        ...credentials,
        requestId: crypto.randomUUID(),
        runtimeId: state.runtimeId,
        terminalId: target,
        sessionId: key || said !== undefined ? terminal.agentSessionId : draftSession,
        bracketed: termRef.current?.modes.bracketedPasteMode || false,
        ...(key ? { key } : { text }),
        submit,
      });
      if (said !== undefined) {
        if (selectedRef.current === target) {
          setChatLatest((value) => value + 1);
          setChatRevision((value) => value + 1);
        }
      } else if (
        !key &&
        drafts.current.get(target) === text &&
        draftSessions.current.get(target) === draftSession
      ) {
        drafts.current.set(target, "");
        draftSessions.current.delete(target);
        // A receipt can arrive after switching sessions. Clear only the sent
        // session's draft, never the new session's composer or scroll position.
        if (selectedRef.current === target) {
          setDraft("");
          viewportRef.current?.latest();
          setChatLatest((value) => value + 1);
          setChatRevision((value) => value + 1);
        }
      }
      const gone =
        key === "Enter" && leftOver.current?.terminalId === target ? leftOver.current : result.left ? undefined : message;
      if (gone) setSent((old) => [...old.slice(-19), gone]);
      leftOver.current = result.left ? message : undefined;
      if (result.left) {
        setUnsent(target);
        setError(
          "글은 입력창에 들어갔지만 아직 전송되지 않았습니다. 다시 쓰지 말고 Enter만 눌러 보내세요.",
        );
      }
      return true;
    } catch (e) {
      setError(
        `${(e as Error).message} · 전송 여부를 터미널에서 확인하세요. 초안은 남겨두며 자동으로 재전송하지 않습니다.`,
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  /** Text goes where the cursor is; a picture is attached. */
  async function pasteClipboard() {
    const target = selected;
    try {
      const { pictures, text } = await readClipboard();
      if (selectedRef.current !== target) return;
      if (pictures.length) return void attachAll(pictures);
      if (!text) throw new Error("클립보드에 사진이나 글이 없습니다.");
      const field = inputRef.current,
        old = drafts.current.get(target) || "",
        from = field?.selectionStart ?? old.length,
        to = field?.selectionEnd ?? from;
      if (!old) draftSessions.current.set(target, terminal?.agentSessionId);
      setDraft(old.slice(0, from) + text + old.slice(to));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function attachAll(files: File[]) {
    if (!inputEnabled)
      return setError("지금은 첨부할 수 없습니다. 연결을 확인한 뒤 다시 붙여넣으세요.");
    const target = selected;
    for (const file of files) {
      setBusy(true);
      const picture = await lighterPicture(file);
      if (selectedRef.current !== target) return setBusy(false);
      if (!(await attach(picture))) return;
    }
  }
  /** Whether it is in the draft now. */
  async function attach(file?: File) {
    if (!file || !terminal || !inputEnabled) return false;
    setBusy(true);
    setUploadPercent(file.size > 4 * 1024 * 1024 ? 0 : undefined);
    const target = selected;
    if (!drafts.current.get(target))
      draftSessions.current.set(target, terminal.agentSessionId);
    try {
      const base = `/mobile-api/terminals/${target}/attachment/uploads`;
      const value = await uploadInChunks(
        file,
        {
          start: base,
          body: { name: file.name.slice(-150), size: file.size },
          upload: (id) => `${base}/${encodeURIComponent(id)}`,
        },
        {
          // Control can be renewed during a long upload.
          headers: async () => {
            const credentials = await control.authorize();
            return {
              "X-Harbor-Mobile": "1",
              ...(credentials.clientId
                ? { "X-Harbor-Client": credentials.clientId }
                : {}),
              ...(credentials.controlToken
                ? { "X-Harbor-Control": credentials.controlToken }
                : {}),
            };
          },
          signal: new AbortController().signal,
          maxChunk: 8 * 1024 * 1024,
          onProgress: ({ percent }) =>
            setUploadPercent((current) =>
              current === undefined ? current : percent,
            ),
        },
      );
      const latestState = inputStateRef.current;
      const destination = latestState?.terminals.find(
        (item) => item.id === target,
      );
      if (
        latestState?.runtimeId !== state?.runtimeId ||
        !destination ||
        destination.exited ||
        destination.hostId !== terminal.hostId ||
        destination.agentSessionId !== terminal.agentSessionId
      )
        throw new Error(
          "첨부 중 대화가 변경되었습니다. 현재 세션에서 다시 첨부하세요.",
        );
      const previous = drafts.current.get(target) || "";
      const next = `${previous}${previous ? "\n" : ""}${terminalPathForPaste(value.path, false)} `;
      drafts.current.set(target, next);
      if (selectedRef.current === target) setDraft(next);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
      setUploadPercent(undefined);
    }
  }
  const inputEnabled =
    ready &&
    !busy &&
    !control.busy &&
    !control.otherOwner &&
    terminal?.connectionState === "connected" &&
    !terminal.exited;
  const selectedHost = state?.hosts.find((h) => h.id === terminal?.hostId);
  const asks = (t: TerminalInfo) =>
    pending.filter((r) => r.terminal.terminalId === t.id).length + (t.questions ?? 0);
  const sessionRequests = pending.filter(
    (r) => r.terminal.terminalId === selected,
  );
  const activity = (t: MobileState["terminals"][number]) =>
    mobileActivity(
      t,
      pending.some((r) => r.terminal.terminalId === t.id),
      ready && t.id === selected && workingScreen === cacheKey,
    );
  const sessionStatus = (t: MobileState["terminals"][number]) =>
    activityLabel[activity(t)];
  const composerState =
    !terminal || !ready || control.otherOwner || !inputEnabled
      ? "unavailable"
      : activity(terminal);
  const matchingTerminals =
    openTerminals.filter((t) =>
      `${t.title} ${state?.hosts.find((h) => h.id === t.hostId)?.name || ""} ${t.agentKind || ""}`
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
    ) || [];
  return (
    <div className={`mobile-app ${keyboardOpen ? "keyboard-open" : ""}`}>
      <header className="app-header">
        {paired && tab === "terminal" ? (
          <>
            <button
              className="icon-button back-sessions"
              aria-label="세션 목록"
              onClick={() => {
                inputRef.current?.blur();
                setTab("sessions");
              }}
            >
              <ChevronLeft size={22} />
            </button>
            <div className="session-picker">
              <strong>
                {terminal?.title || "세션 선택"} <ChevronDown size={14} />
              </strong>
              <small>
                {selectedHost?.name || "내 세션"} ·{" "}
                {terminal ? sessionStatus(terminal) : "열린 세션을 선택하세요"}
              </small>
              <select
                aria-label="세션 전환"
                value={selected}
                disabled={busy}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="" disabled>
                  세션 선택
                </option>
                {state?.hosts.map((host) => (
                  <optgroup key={host.id} label={host.name}>
                    {openTerminals
                      .filter((t) => t.hostId === host.id)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title} · {sessionStatus(t)}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </>
        ) : paired && tab === "team" ? (
          <TeamHeading team={team} onBack={toSessions} />
        ) : (
          <div className="brand">
            <b>Harbor</b>
          </div>
        )}
        <small
          className={`connection-status ${status === "연결됨" ? "online" : ""}`}
          role="status"
        >
          {status}
        </small>
      </header>
      {error && (
        <div role="alert" className="notice">
          <span>{error}</span>
          {unsent && unsent === selected && (
            <button
              className="notice-action"
              disabled={!inputEnabled}
              onClick={() => void send("Enter")}
            >
              Enter 누르기
            </button>
          )}
          <button
            aria-label="안내 닫기"
            onClick={() => {
              setError("");
              setUnsent("");
              leftOver.current = undefined;
            }}
          >
            ×
          </button>
        </div>
      )}
      {staleApp && backendVersion && (
        <div aria-live="polite" className="notice update-notice">
          <span>
            새 버전 {backendVersion}이 있습니다. 앱을 완전히 닫았다가 다시
            열어도 됩니다.
          </span>
          <button onClick={() => void reloadIntoVersion(backendVersion)}>
            새로고침
          </button>
        </div>
      )}
      {!paired ? (
        <main className="page">
          <h1>내 Harbor에 연결</h1>
          <p>PC Harbor의 휴대폰 버튼에서 만든 연결 링크를 이 기기로 여세요.</p>
          <label>
            PC에서 복사한 연결 링크
            <input
              aria-label="기기 연결 링크"
              type="url"
              autoComplete="off"
              placeholder="연결 링크 붙여넣기"
              onChange={(e) => {
                try {
                  const url = new URL(e.target.value);
                  if (url.origin !== location.origin) throw new Error();
                  setPairCode(
                    new URLSearchParams(url.hash.slice(1)).get("pair") || "",
                  );
                  setError("");
                } catch {
                  setError("현재 PC의 Harbor 연결 링크를 붙여넣으세요.");
                }
              }}
            />
          </label>
          {pairCode && (
            <div className="card">
              <label>
                기기 이름
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                />
              </label>
              <button
                className="primary"
                disabled={busy}
                onClick={() => void pair()}
              >
                이 기기 연결
              </button>
            </div>
          )}
          <p>
            Safari 공유 → 홈 화면에 추가하면 앱으로 사용할 수 있습니다. 홈 화면
            앱이 다시 등록을 요청하면 PC에서 새 연결 링크를 만드세요.
          </p>
          <button onClick={() => void refresh()}>연결 다시 확인</button>
        </main>
      ) : (
        <>
          <main className="page" hidden={tab !== "sessions"}>
            <div className="page-heading">
              <div>
                <h1>내 세션</h1>
                <p>진행 중인 작업을 이어가세요.</p>
              </div>
              <span className="count">{openTerminals.length}개</span>
            </div>
            <MobileQuota active={tab === "sessions"} />
            <label className="session-search">
              <Search size={18} />
              <input
                aria-label="세션 검색"
                placeholder="세션 또는 서버 검색"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button aria-label="검색 지우기" onClick={() => setQuery("")}>
                  <X size={16} />
                </button>
              )}
            </label>
            <TeamList teams={teams} onOpen={openTeam} />
            {state?.hosts.map((host) => (
              <section
                className="host-group"
                key={host.id}
                hidden={!matchingTerminals.some((t) => t.hostId === host.id)}
              >
                <h2>
                  {host.name}
                  <span>
                    {
                      matchingTerminals.filter((t) => t.hostId === host.id)
                        .length
                    }
                  </span>
                </h2>
                {matchingTerminals
                  .filter((t) => t.hostId === host.id)
                  .map((t) => {
                    const sessionActivity = activity(t);
                    const toAnswer = asks(t);
                    return (
                      <button
                        className={`session card ${selected === t.id ? "selected" : ""}`}
                        data-activity={sessionActivity}
                        disabled={busy}
                        key={t.id}
                        onClick={() => choose(t.id)}
                        onPointerDown={() => prepare(t.id)}
                        onFocus={() => prepare(t.id)}
                      >
                        <span className="session-icon">
                          <TerminalIcon size={20} />
                        </span>
                        <span className="session-copy">
                          <strong>{t.title}</strong>
                          <small>
                            {t.agentKind === "antigravity"
                              ? "Antigravity"
                              : t.agentKind === "claude"
                                ? "Claude"
                                : t.agentKind === "codex"
                                  ? "Codex"
                                  : t.program==="antigravity-cli" ? "Antigravity CLI" : "셸"}{" "}
                            · {activityLabel[sessionActivity]}
                          </small>
                          <span className="session-cwd">{t.cwd}</span>
                        </span>
                        {toAnswer ? (
                          <span className="session-asks">답할 것 {toAnswer}</span>
                        ) : (
                          <span className="session-chevron">›</span>
                        )}
                      </button>
                    );
                  })}
              </section>
            ))}
            {state && !openTerminals.length && (
              <div className="empty-state">
                <TerminalIcon size={30} />
                <h2>열린 세션이 없습니다</h2>
                <p>PC에서 터미널을 열면 여기에 표시됩니다.</p>
              </div>
            )}
            {query && !!openTerminals.length && !matchingTerminals.length && !teams.length && (
              <div className="empty-state">
                <Search size={28} />
                <p>검색 결과가 없습니다.</p>
              </div>
            )}
          </main>
          <main className="page journal-tab" hidden={tab !== "journal"}>
            <JournalPage
              journal={journal}
              image={journalLoad.image}
              answer={answerFromJournal}
              open={choose}
            />
          </main>
          {tab === "team" && (
            <MobileTeam
              key={teamId}
              id={teamId}
              note={team && teamSays(team)}
              api={api}
              renderText={renderText}
              onTyped={setTeamTyped}
              onBack={toSessions}
            />
          )}
          <div
            className="terminal-page"
            hidden={tab !== "terminal"}
            style={{ "--mobile-font-offset": `${font - 14}px` } as CSSProperties}
          >
            <div className="terminal-toolbar">
              {chatAvailable ? (
                <div className="view-switch" role="group" aria-label="보기 방식">
                  <button
                    aria-pressed={showChat}
                    onClick={() => chooseView("chat")}
                  >
                    대화
                  </button>
                  <button
                    aria-pressed={!showChat}
                    onClick={() => chooseView("terminal")}
                  >
                    터미널
                  </button>
                </div>
              ) : (
                <span className="terminal-reading-hint">
                  위로 올려 이전 내용 보기
                </span>
              )}
              <button
                className="type-button"
                aria-label="글자 크기 설정"
                aria-expanded={viewOptions}
                onClick={() => setViewOptions(!viewOptions)}
              >
                Aa
              </button>
              <button
                className="icon-button"
                aria-label="최신 내용으로 이동"
                onClick={() =>
                  showChat
                    ? setChatLatest((value) => value + 1)
                    : viewportRef.current?.latest()
                }
              >
                <ArrowDown size={18} />
              </button>
            </div>
            {viewOptions && (
              <>
                <div className="type-options">
                  <span>글자 크기</span>
                  <button
                    aria-label="글자 작게"
                    onClick={() => setFont(Math.max(10, font - 1))}
                  >
                    A−
                  </button>
                  <output>{font}</output>
                  <button
                    aria-label="글자 크게"
                    onClick={() => setFont(Math.min(24, font + 1))}
                  >
                    A+
                  </button>
                  <button
                    aria-label="글자 크기 설정 닫기"
                    onClick={() => setViewOptions(false)}
                  >
                    <X size={16} />
                  </button>
                </div>
                {terminal?.agentKind === "claude" && (
                  <label className="mods-view-option">
                    <input
                      type="checkbox"
                      checked={hideClaudeMods}
                      onChange={(event) =>
                        setHideClaudeMods(event.target.checked)
                      }
                    />
                    <span>
                      Mods 패널 숨기기
                      <small>
                        이 휴대폰에서만 적용 · 해제하면 전체 화면 표시
                      </small>
                    </span>
                  </label>
                )}
              </>
            )}
            {/* Typing takes over by itself, so the banner only shows once a
                device actually holds the input. */}
            {sharedControl && terminal && (control.otherOwner || control.owner) && (
              <div className="control-banner" aria-label="세션 입력 제어">
                <span>
                  {control.otherOwner
                    ? `${control.otherOwner.deviceName}에서 입력 중 · 읽기 전용`
                    : "이 기기에서 입력 중"}
                </span>
                {control.otherOwner && (
                  <button
                    disabled={!ready || busy || control.busy}
                    onClick={() => {
                      void control
                        .authorize(true)
                        .catch((e) => setError((e as Error).message));
                    }}
                  >
                    여기서 제어
                  </button>
                )}
              </div>
            )}
            {answerError && (
              <div className="answer-notice" role="status">
                <span>답변 조판을 불러오지 못했습니다.</span>
                <button onClick={() => refreshAnswers.current()}>
                  다시 불러오기
                </button>
              </div>
            )}
            <div className="terminal-stage">
              {showChat && terminal && (
                <MobileChatView
                  key={`${selected}:${terminal.agentSessionId || terminal.resumeThreadId || ""}`}
                  terminal={terminal}
                  term={nativeTerminal}
                  active={tab === "terminal"}
                  blocks={currentAnswers}
                  revision={chatRevision}
                  latest={chatLatest}
                  sent={chatSent}
                  onSaved={forgetSent}
                  drafts={liveDrafts}
                  renderText={(text) => <Markdown text={text} />}
                  onOpenTerminal={() => setTerminalPeek(selected)}
                  onQuestions={(list) => setAsked({ key: cacheKey, list })}
                  onAnswer={sessionRequests.length ? () => setAnswering(selected) : undefined}
                />
              )}
              <div
                className="terminal-scroll"
                ref={scrollRef}
                aria-label="터미널 출력"
                tabIndex={0}
                hidden={showChat}
              >
                <div className="terminal-host" ref={hostRef} />
                <MobileTerminalRich
                  key={`${selected}:${terminal?.agentSessionId || terminal?.resumeThreadId || ""}`}
                  onFlow={setTerminalFlow}
                  onMissingAnswer={requestMissingAnswer}
                  term={nativeTerminal}
                  blocks={renderableAnswers}
                  active={tab === "terminal"}
                  updating={ready || preview}
                  following={following}
                  hideMods={terminal?.agentKind === "claude" && hideClaudeMods}
                  preserveModal={
                    terminal?.agentState === "waiting" ||
                    sessionRequests.length > 0
                  }
                  renderAnswer={(text) => <Markdown text={text} />}
                  onOpenChat={
                    chatAvailable ? () => chooseView("chat") : undefined
                  }
                />
              </div>
              {!following && !showChat && (
                <button
                  className="jump-latest"
                  onClick={() => viewportRef.current?.latest()}
                >
                  <ArrowDown size={16} />
                  {unread ? "새 출력 · 맨 아래로" : "맨 아래로"}
                </button>
              )}
              {!selected && (
                <div className="no-terminal">
                  <TerminalIcon size={28} />
                  <p>이어갈 세션을 선택하세요.</p>
                  <button onClick={() => setTab("sessions")}>세션 목록</button>
                </div>
              )}
            </div>
            <MobileQuestions
              key={cacheKey}
              requests={sessionRequests}
              questions={showChat && asked?.key === cacheKey ? asked.list : noQuestions}
              elsewhere={chatAvailable ? (terminal?.questions ?? 0) : 0}
              open={!!selected && answering === selected}
              setOpen={(open) => setAnswering(open ? selected : "")}
              enabled={!!inputEnabled}
              renderRequest={(r) => (
                <RequestCard
                  key={r.id}
                  item={r}
                  enabled={!!inputEnabled}
                  authorize={() => control.authorize()}
                  done={() => void refresh()}
                />
              )}
              onSend={(text) => send(undefined, true, text)}
              onShowChat={() => chooseView("chat")}
            />
            <div className="composer" data-activity={composerState}>
              <div className="keys" hidden={!keysOpen}>
                {[
                  "Escape",
                  "Tab",
                  "Ctrl+C",
                  "Up",
                  "Down",
                  "Left",
                  "Right",
                  "Enter",
                ].map((k) => (
                  <button
                    disabled={!inputEnabled}
                    key={k}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => void send(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
              {uploadPercent !== undefined && (
                <small className="attach-progress" role="status">
                  첨부 올리는 중 {uploadPercent}%
                </small>
              )}
              <div className="compose-row">
                <label
                  className={`file-button icon-button ${!inputEnabled ? "disabled" : ""}`}
                  title="사진·파일 첨부"
                >
                  <Paperclip size={21} />
                  <span className="sr-only">사진·파일</span>
                  <input
                    type="file"
                    aria-label="사진·파일 첨부"
                    disabled={!inputEnabled}
                    onChange={(e) => {
                      void attach(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
                <button
                  className="file-button icon-button"
                  aria-label="클립보드 붙여넣기"
                  title="복사한 사진·글 붙여넣기"
                  disabled={!inputEnabled}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => void pasteClipboard()}
                >
                  <ClipboardPaste size={20} />
                </button>
                <textarea
                  ref={inputRef}
                  rows={1}
                  aria-label="터미널에 보낼 입력"
                  value={draft}
                  onPaste={(e) => {
                    const pictures = terminalClipboardImages(e.clipboardData);
                    if (!pictures.length) return;
                    e.preventDefault();
                    void attachAll(pictures);
                  }}
                  onChange={(e) => {
                    if (!draft)
                      draftSessions.current.set(
                        selected,
                        terminal?.agentSessionId,
                      );
                    setDraft(e.target.value);
                  }}
                  placeholder={
                    terminal
                      ? "메시지 또는 명령 입력…"
                      : "세션을 먼저 선택하세요"
                  }
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  readOnly={busy}
                  disabled={!terminal}
                />
                <button
                  className="primary send-button"
                  aria-label="보내기 ↵"
                  disabled={!inputEnabled || !draft}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => void send()}
                >
                  <ArrowUp size={22} />
                </button>
              </div>
              <div className="composer-tools">
                <button
                  aria-expanded={keysOpen}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => setKeysOpen(!keysOpen)}
                >
                  <Keyboard size={16} />
                  {keysOpen ? "특수키 접기" : "특수키"}
                </button>
                {draft ? (
                  <button
                    disabled={!inputEnabled}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => void send(undefined, false)}
                  >
                    입력만 붙여넣기
                  </button>
                ) : (
                  <span>
                    {busy
                      ? "처리 중…"
                      : !ready
                        ? "연결 확인 중"
                        : control.otherOwner
                          ? "보기 전용"
                          : terminal
                            ? sessionStatus(terminal)
                            : "세션 선택"}
                  </span>
                )}
                {keyboardOpen && (
                  <button onClick={() => inputRef.current?.blur()}>
                    키보드 닫기
                  </button>
                )}
              </div>
            </div>
          </div>
          <main className="page" hidden={tab !== "settings"}>
            <h1>기기 설정</h1>
            <article className="card">
              <h2>홈 화면에 추가</h2>
              <p>
                Safari 공유 메뉴 → 홈 화면에 추가. 홈 화면 앱에서 다시 연결이
                필요하면 PC에서 링크를 새로 만드세요.
              </p>
            </article>
            <MobileNotifications active={tab === "settings"} api={api} />
            <button
              onClick={() => {
                void api("/logout", {})
                  .then(() => {
                    setPaired(false);
                    setState(undefined);
                    drafts.current.clear();
                    setDraft("");
                    toSessions();
                    forgetTeams();
                  })
                  .catch((e) => setError(e.message));
              }}
            >
              이 기기 연결 해제
            </button>
          </main>
          <nav aria-label="모바일 메뉴">
            {(
              [
                ["sessions", "세션"],
                ["journal", "일지"],
                ["terminal", "터미널"],
                ["settings", "설정"],
              ] as const
            ).map(([id, label]) => {
              const Icon = {
                sessions: Layers,
                journal: CalendarDays,
                terminal: TerminalIcon,
                settings: Settings,
              }[id];
              const waiting =
                id === "journal"
                  ? state?.day?.questions
                  : id === "sessions" &&
                    (state?.teams?.teams ?? []).reduce((sum, one) => sum + one.asking.length, 0) +
                      openTerminals.reduce((sum, one) => sum + asks(one), 0);
              return (
                <button
                  key={id}
                  aria-label={label}
                  aria-current={
                    tab === id || (tab === "team" && id === "sessions") ? "page" : undefined
                  }
                  disabled={busy}
                  onClick={() => {
                    inputRef.current?.blur();
                    setTab(id);
                  }}
                >
                  <Icon size={20} />
                  <span>{label}</span>
                  {!!waiting && (
                    <b className="nav-count" aria-label={`답할 것 ${waiting}개`}>
                      {waiting}
                    </b>
                  )}
                </button>
              );
            })}
          </nav>
        </>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);

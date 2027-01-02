import { providerName as agentLabel, type AgentProvider } from "../shared/agent-provider";
import {
  Fragment,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { Terminal } from "@xterm/xterm";
import { ArrowDown } from "lucide-react";
import type { TerminalInfo } from "../shared/types";
import type { HistoryDetail } from "../shared/history";
import type { RichTerminalBlock } from "../shared/rich-terminal";
import { api } from "./api";
import { TranscriptItems, UnsavedQuestion, type TranscriptItemsProps } from "./TranscriptItems";
import { AnswerTime } from "./AnswerTime";
import { Markdown } from "./RichMarkdown";
import { toolArguments, transcriptEntries, transcriptSections } from "./transcript-steps";
import { typedPrompt } from "./user-origin";
import { LiveSteps } from "./TranscriptWork";
import { drawnCalls, toolWords, type LiveTool } from "./terminal-live-tail";
import type { LiveDrafts } from "./live-drafts";
import { TerminalNativeFlow, type InputKind, type NativeFlowFrame } from "./TerminalNativeFlow";
import {
  liveTranscriptLayout,
  unsavedQuestion,
  type LiveTranscriptLayout,
} from "./terminal-transcript-boundary";
import { agyBusyHint, agyGeneratingRow, agyQueuedStart, agyStatusFooter } from "../shared/agy-status-footer";
import { agyWorkSummary } from "./agy-work-summary";
import { TerminalCompletionCue } from "./terminal-completion-cue";
import { isLegacyClaudeHistoryLimit } from "./history-errors";
import {
  answerEnd,
  askedTurn,
  conversationTurns,
  mergeTimeline,
  expandTimeline,
  answerKey,
  keptTurns,
  runningTurns,
  unsavedAnswers,
  type ConversationTurn,
} from "./conversation-turns";
import { conversationSelection } from "./conversation-selection";
import {
  captureConversationSelection,
  restoreConversationSelection,
  type ConversationSelectionSnapshot,
} from "./conversation-selection-snapshot";
import "./terminal-conversation.css";
import { useClaudeModSurface } from "./useClaudeModSurface";
import { frameWithoutModPanels } from "./terminal-mod-surface";
import { drawHiddenRows } from "./hidden-terminal";
import { keep } from "./team-data";
import {
  agyComposerStart,
  insetChoiceDialog,
  showsWork,
  agyPickerPanel,
  nativeChoiceDialog,
  nativeInteractiveReplacement,
  nativeMenuVisible,
} from "./terminal-native-chrome";

export type ConversationMode = "auto" | "conversation" | "terminal";
const emptyBlocks: RichTerminalBlock[] = [];
/** The visible rows, for checks made while the reader is frozen. */
function viewportLines(term: Terminal) {
  const buffer = term.buffer.active;
  return Array.from(
    { length: term.rows },
    (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "",
  );
}
const emptyTimeline: NonNullable<HistoryDetail["timeline"]> = [];
/** An answer missing from the transcript for longer is not part of it (a
 * helper agent's screen); saving takes a few seconds at most. */
const unsavedAnswerMs = 30_000;
const turnKey = (turn: ReturnType<typeof conversationTurns>[number]) => {
  const last = turn.items.at(-1)!;
  return `${last.kind}:${last.id}`;
};
/** What a work group shows: the newest steps as lines while it runs, every
 * step as a line, or every step with its output. */
type WorkView = "closed" | "newest" | "lines" | "full";
const newestSteps = 3;
const emptyTools: readonly LiveTool[] = [];
/** For the group they join; the time in them is up to the native rows. */
const sameTools = (a = emptyTools, b = emptyTools) =>
  a.length === b.length &&
  a.every(
    (tool, index) =>
      tool.count === b[index].count &&
      tool.joins === b[index].joins &&
      toolWords(tool) === toolWords(b[index]),
  );
/** Claude's saved calls after its newest text that have no result yet. */
function unfinishedCalls(turns: readonly ConversationTurn[], provider: AgentProvider | undefined) {
  const last = turns.at(-1);
  let calls: string[] = [];
  if (provider !== "claude" || !last || last.complete) return calls;
  for (const entry of transcriptEntries(last.items))
    if (entry.kind === "step") {
      if (entry.call && !entry.result) calls.push(entry.call.id);
    } else if (entry.item.kind === "assistant") calls = [];
  return calls;
}
/** A consecutive run of tool records; progress reports remain outside. */
const WorkGroup = memo(function WorkGroup({
  items,
  state,
  busy = false,
  reported = false,
  below = emptyTools,
  view,
  viewKey,
  onView,
  props,
}: {
  items: TranscriptItemsProps["items"];
  state: "live" | "done" | "saved";
  /** The CLI is visibly working on this turn (not merely unverified). */
  busy?: boolean;
  /** The agent reported after this run while its turn goes on: the run is
   * over, and its report reads better with the run folded. */
  reported?: boolean;
  /** Steps of this run that only the CLI's screen has yet, drawn below it. */
  below?: readonly LiveTool[];
  view: WorkView;
  viewKey: string;
  onView(key: string, view: WorkView): void;
  props: Omit<TranscriptItemsProps, "items">;
}) {
  const open = view !== "closed";
  const working = state === "live" && busy && !reported;
  const summary = useRef<HTMLElement>(null);
  const collapse = () => {
    const node = summary.current;
    if (node) {
      const body = node.closest<HTMLElement>(".terminal-conversation-body");
      if (
        body &&
        node.getBoundingClientRect().top < body.getBoundingClientRect().top
      )
        body.scrollTop +=
          node.getBoundingClientRect().top - body.getBoundingClientRect().top;
      node.focus({ preventScroll: true });
    }
    onView(viewKey, "closed");
  };
  return (
    <details
      className={`conversation-work${state === "live" ? " live" : ""}`}
      data-work-state={state}
      open={open}
    >
      <summary
        ref={summary}
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          onView(
            viewKey,
            open ? "closed" : state === "live" && !reported ? "lines" : "full",
          );
        }}
      >
        {working && <span className="conversation-work-spinner" aria-hidden="true" />}
        {working ? "작업 중" : "작업 과정"}
      </summary>
      {open && !!items.length && (
        <TranscriptItems
          items={items}
          {...props}
          stepsOpen={view === "full"}
          newest={
            view === "newest" ? Math.max(1, newestSteps - below.length) : undefined
          }
          onAll={() => onView(viewKey, "lines")}
          // Its output is being read: the next text must not fold it away.
          onOpened={() => onView(viewKey, view)}
        />
      )}
      {open && view !== "newest" && (
        <button
          type="button"
          className="conversation-work-collapse"
          onClick={collapse}
        >
          작업 과정 접기
        </button>
      )}
    </details>
  );
});

/** One turn of the transcript. A conversation has hundreds of them, and only
 * one with news of its own is drawn again. */
const TranscriptTurn = memo(function TranscriptTurn({
  turn,
  last,
  live,
  provider,
  hostId,
  cwd,
  sessionId,
  selected,
  hiddenCalls,
  busy,
  writing,
  below,
  summaries,
  views,
  onView,
}: {
  turn: ConversationTurn;
  /** No other turn follows. */
  last: boolean;
  /** Its CLI still works on it. */
  live: boolean;
  provider: AgentProvider;
  hostId: string;
  cwd: string;
  sessionId?: string;
  selected: boolean;
  /** Calls that the native rows show. */
  hiddenCalls?: readonly string[];
  busy: boolean;
  /** A newer text has begun. */
  writing: boolean;
  /** Steps that only the CLI's screen has yet. */
  below?: readonly LiveTool[];
  summaries: ReadonlyMap<string, string[]>;
  views: Readonly<Record<string, WorkView>>;
  onView(key: string, view: WorkView): void;
}) {
  const props = useMemo(
    () => ({
      provider: agentLabel(provider),
      hostId,
      cwd,
      sessionId,
      historical: true,
      completed: turn.complete,
      selectionActive: selected,
    }),
    [provider, hostId, cwd, sessionId, turn.complete, selected],
  );
  const question = turn.items.find(item => item.kind === "user");
  const nativeRows = question && !turn.items.some(item => item.kind === "tool" || item.kind === "command")
    ? summaries.get(question.id) : undefined;
  const state = turn.complete ? "done" : live ? "live" : "saved";
  const end = live ? undefined : answerEnd(turn, last);
  const sections = useMemo(
    () =>
      transcriptSections(
        hiddenCalls
          ? turn.items.filter((item) => !hiddenCalls.includes(item.id))
          : turn.items,
      ),
    [turn.items, hiddenCalls],
  );
  // A text from the agent after a run of work means that run is
  // over, and so does what the user said while the agent worked.
  // While the turn goes on it folds, so the reports stay in view
  // and only the run still going is open. It folds as soon as the
  // text begins: the page then moves once, not twice. A final
  // answer is saved before its turn is known to have ended.
  const reported: boolean[] = [];
  for (let index = sections.length - 1, later = live && writing; index >= 0; index--) {
    reported[index] = later;
    later ||=
      sections[index].kind === "message" &&
      sections[index].items.some((item) => ["assistant", "talk"].includes(item.kind) || item.midTurn);
  }
  return (
    <section
      className={`conversation-turn${live ? " running" : ""}`}
      data-turn-id={turn.id}
    >
      {sections.map((section, index) => {
        const workKey = `${turn.id}:${state}:${section.key}`;
        const folded = state === "live" && reported[index];
        return section.kind === "work" ? (
          <WorkGroup
            key={section.key}
            items={section.items}
            state={state}
            busy={live && busy}
            reported={folded}
            below={live && index === sections.length - 1 ? below : undefined}
            view={
              views[workKey] ??
              (folded
                ? "closed"
                : live
                  ? provider === "antigravity"
                    ? "lines"
                    : "newest"
                  : provider === "antigravity" && last
                    ? "full"
                    : "closed")
            }
            viewKey={workKey}
            onView={onView}
            props={props}
          />
        ) : (
          <Fragment key={section.key}>
            <TranscriptItems items={section.items} {...props} />
            {end && section.items.includes(end) && <AnswerTime at={end.at!} />}
            {nativeRows && question && section.items.includes(question) &&
              <details open className="conversation-work"><summary>작업 과정</summary>
                {nativeRows.map((row,i)=><div key={i} className="agy-work-summary-row">{row}</div>)}
              </details>}
          </Fragment>
        );
      })}
    </section>
  );
});

/** One terminal document: persisted work and native live output/input share one scroller. */
export function TerminalConversation({
  term,
  info,
  historySessionId,
  nativeWhileWorking = false,
  mirroredCrew,
  mode = "auto",
  blocks = emptyBlocks,
  drafts,
  active = true,
  onLink,
  onNativeMenu,
}: {
  term: Terminal;
  info: TerminalInfo;
  /** A read-only recovery must not be mistaken for the terminal's input binding. */
  historySessionId?: string;
  nativeWhileWorking?: boolean;
  mirroredCrew?: string;
  onClose?(): void;
  mode?: ConversationMode;
  blocks?: RichTerminalBlock[];
  /** Texts the model is writing in this terminal. */
  drafts?: LiveDrafts;
  active?: boolean;
  onLink?(text: string): void;
  /** The reader stepped aside so a native CLI menu uses the real terminal. */
  onNativeMenu?(shown: boolean): void;
}) {
  const sessionId =
    info.agentSessionId || info.resumeThreadId || historySessionId;
  const provider =
    info.agentKind || (info.program?.startsWith("claude") ? "claude" : "codex");
  const modSurface = useClaudeModSurface(
    term,
    provider === "claude" && active && mode !== "terminal",
  );
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [historyPaused, setHistoryPaused] = useState(false),
    [selected, setSelected] = useState(false);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(following);
  const lastScrollTop = useRef(0);
  const scrollIntentUntil = useRef(0);
  const noteScrollIntent = () => { scrollIntentUntil.current = performance.now() + 1200; };
  // The CLI wrote while the reader held the view: the held view is older
  // than the terminal, which the latest button says.
  const [unread, setUnread] = useState(false);
  const unreadRef = useRef(false);
  const noteUnread = () => {
    if (followingRef.current || unreadRef.current) return;
    unreadRef.current = true;
    setUnread(true);
  };
  // While somebody reads further up, the CLI's input stays in sight at the
  // lower edge, and what they type there does not take them away. What the CLI
  // asks is not shown there: it can be longer than the window.
  const writesInPlace = useRef(false);
  // Once it is sent, the newest is of interest. Enter does not always send: it
  // also begins a new line or takes a suggestion. What the CLI does tells.
  const enteredUntil = useRef(0);
  const nothingWritten = useRef(true);
  const [asks, setAsks] = useState(false);
  const noteInput = useCallback((kind?: InputKind) => {
    writesInPlace.current = kind === "text";
    setAsks(kind === "answer");
  }, []);
  /** The reader sees the end of the document. Fractional display scales
   * leave up to about a pixel at the bottom. */
  const atEnd = (node: HTMLElement) =>
    node.scrollHeight - node.clientHeight - node.scrollTop <= 4;
  /** A long text at the input takes less room while somebody reads. What it
   * hides then belongs to the document as well. */
  const cutInput = (node: HTMLElement) => {
    const input = node.querySelector(".terminal-flow-input[data-pinned] > .terminal-flow-composer");
    return input ? input.scrollHeight - input.clientHeight : 0;
  };
  const latestButton = useRef<HTMLButtonElement>(null);
  const inputHeight = useRef(0);
  const noteInputHeight = useCallback((height: number) => {
    inputHeight.current = height;
    if (latestButton.current) latestButton.current.style.bottom = `${12 + height}px`;
    // A page further is what can be seen above it.
    if (body.current) body.current.style.scrollPaddingBottom = height ? `${height}px` : "";
  }, []);
  const [, setBoundaryRevision] = useState(0);
  const [proofRevision, setProofRevision] = useState(0);
  const verifiedHistory = useRef(new Map<string, string>());
  const body = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null),
    busy = useRef(false);
  const retryMore = useRef(false),
    loadedOlder = useRef(false);
  const refreshQueued = useRef(false);
  const olderQueued = useRef(false);
  const olderCursors = useRef(new Set<string>());
  const latest = useRef(detail);
  const pending = useRef<HistoryDetail | null>(null);
  const selectedPrepend = useRef<{
    detail: HistoryDetail;
    selection: ConversationSelectionSnapshot;
  } | null>(null);
  const anchor = useRef<{ height: number; top: number } | "bottom" | null>(
    null,
  );
  const state = useRef({ active, mode, historyPaused, error });
  state.current = { active, mode, historyPaused, error };
  const hasSelection = () => {
    const selection = body.current?.ownerDocument.getSelection();
    return (
      // Its type is known at once; the rest first lays the page out.
      selection?.type === "Range" &&
      !selection.isCollapsed &&
      !!body.current?.contains(selection.anchorNode)
    );
  };
  const firstRead = useRef(true),
    provisional = useRef(false);
  const apply = (result: HistoryDetail, more: boolean, replace = false) => {
    result = { ...result, timeline: expandTimeline(result) };
    const merge = (previous: HistoryDetail | null) =>
      previous
        ? {
            ...result,
            notice: result.notice || previous.notice,
            // An older page does not say what waits.
            waiting: more ? previous.waiting : result.waiting,
            nextCursor:
              more || !loadedOlder.current
                ? result.nextCursor
                : previous.nextCursor,
            items: mergeTimeline(previous.items, result.items, more),
            timeline: mergeTimeline(
              previous.timeline || previous.items,
              result.timeline || result.items,
              more,
            ),
          }
        : result;
    // Prepending old pages must not also expose a queued live edit/completion.
    const next = replace
      ? result
      : merge(more ? latest.current : pending.current || latest.current);
    if (more) loadedOlder.current = true;
    if (more && pending.current) pending.current = merge(pending.current);
    // Polls must never replace selected DOM or collapse a work group during a drag.
    if ((hasSelection() || !followingRef.current) && !more) {
      pending.current = next;
      return;
    }
    const node = body.current;
    if (more && node && hasSelection()) {
      const selection = captureConversationSelection(node);
      if (selection) selectedPrepend.current = { detail: next, selection };
    }
    anchor.current =
      more && node
        ? { height: node.scrollHeight, top: node.scrollTop }
        : !node || node.scrollHeight - node.clientHeight - node.scrollTop < 40
          ? "bottom"
          : null;
    latest.current = next;
    // A busy stream can keep superseding a low-priority render. Publish a
    // newly persisted final reply without waiting for an input/paint event.
    const tail = next.timeline?.at(-1);
    if (tail?.kind === "assistant" && tail.turnStatus === "completed" && tail.phase === "final_answer") {
      setDetail(next);
    } else {
      startTransition(() => setDetail(next));
    }
  };
  const load = useRef<(more?: boolean, automatic?: boolean) => Promise<void>>(
    async () => {},
  );
  load.current = async (more = false, automatic = false) => {
    if (
      automatic &&
      (state.current.historyPaused ||
        !state.current.active ||
        state.current.mode === "terminal")
    )
      return;
    const previous = latest.current;
    if (!sessionId || (more && !previous?.nextCursor)) return;
    if (busy.current) {
      if (more) olderQueued.current = true;
      else refreshQueued.current = true;
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    busy.current = true;
    retryMore.current = more;
    setLoading(true);
    // A read that repeats on its own leaves the notice until it succeeds:
    // taking it away for each attempt would move the page up and down.
    if (!automatic) {
      setError("");
      setHistoryPaused(false);
    }
    let failed = false;
    try {
      if (more && olderCursors.current.has(previous!.nextCursor!))
        throw new Error(
          "이전 대화를 읽지 못했습니다. 기록을 다시 열어 주세요.",
        );
      const params = new URLSearchParams({
        provider,
        includeActivity: "1",
        ...(more && previous?.nextCursor
          ? { cursor: previous.nextCursor }
          : {}),
      });
      const desktopReader = !!window.harborDesktop?.workspaceTabs;
      if (desktopReader && !more) {
        params.set("terminalView", info.id);
        if (firstRead.current) params.set("reopen", "1");
      }
      firstRead.current = false;
      let snapshot = false;
      const result = await api<HistoryDetail>(
        `/hosts/${encodeURIComponent(info.hostId)}/history/${encodeURIComponent(sessionId)}?${params}`,
        undefined,
        "GET",
        AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
        desktopReader
          ? (response) => {
              snapshot =
                response.headers.get("X-Harbor-History-Snapshot") === "1";
            }
          : undefined,
      );
      if (
        controller.signal.aborted ||
        result.thread.id !== sessionId ||
        result.thread.hostId !== info.hostId
      )
        return;
      setError("");
      if (more && result.nextCursor === previous?.nextCursor)
        throw new Error("이전 대화를 읽지 못했습니다. 다시 시도하세요.");
      if (more) olderCursors.current.add(previous!.nextCursor!);
      apply(
        result,
        more,
        !more && !loadedOlder.current && provisional.current && !snapshot,
      );
      if (!more) provisional.current = snapshot;
      if (snapshot) refreshQueued.current = true;
    } catch (cause) {
      failed = true;
      if (!controller.signal.aborted) {
        if (isLegacyClaudeHistoryLimit(cause)) setHistoryPaused(true);
        else setError((cause as Error).message);
      }
    } finally {
      if (request.current === controller) {
        busy.current = false;
        setLoading(false);
        if (
          olderQueued.current &&
          !failed &&
          !controller.signal.aborted &&
          !state.current.error &&
          body.current &&
          body.current.scrollTop < 24
        ) {
          olderQueued.current = false;
          void load.current(true, true);
        } else if (refreshQueued.current) {
          olderQueued.current = false;
          refreshQueued.current = false;
          void load.current(false, true);
        } else olderQueued.current = false;
      }
    }
  };
  useEffect(() => {
    firstRead.current = true;
    provisional.current = false;
    latest.current = null;
    pending.current = null;
    loadedOlder.current = false;
    refreshQueued.current = false;
    olderQueued.current = false;
    olderCursors.current.clear();
    selectedPrepend.current = null;
    setSelected(false);
    followingRef.current = true;
    lastScrollTop.current = 0;
    setFollowing(true);
    unreadRef.current = false;
    setUnread(false);
    verifiedHistory.current.clear();
    setDetail(null);
    setError("");
    setHistoryPaused(false);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await load.current(false, true);
      if (!stopped) timer = setTimeout(poll, 30000);
    };
    void poll();
    const visible = () => {
      if (document.visibilityState === "visible")
        void load.current(false, true);
    };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      request.current?.abort();
      request.current = null;
      busy.current = false;
      refreshQueued.current = false;
      olderQueued.current = false;
      selectedPrepend.current = null;
      if (hasSelection())
        body.current?.ownerDocument.getSelection()?.removeAllRanges();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
    };
  }, [info.id, info.hostId, sessionId, provider]);
  // Completion and native-state notifications refresh without requiring a scroll or mousemove.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (refreshTimer.current !== undefined) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = undefined;
      void load.current(false, true);
    }, 160);
  }, [blocks, info.agentState, info.agentCompletion?.textHash, active, mode]);
  useEffect(() => () => { clearTimeout(refreshTimer.current); refreshTimer.current = undefined; }, []);
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const dispose = conversationSelection(node, () => {
      if (
        !state.current.error &&
        !state.current.historyPaused &&
        latest.current?.nextCursor
      )
        void load.current(true, true);
    });
    let present = hasSelection();
    const changed = (event: Event) => {
      const had = present;
      present = hasSelection();
      setSelected(present);
      if (!present && followingRef.current && pending.current) {
        latest.current = pending.current;
        setDetail(pending.current);
        pending.current = null;
      }
      // A drag-selection that scrolled to the end, then cleared. Typing changes
      // the (empty) selection as well, which is no reason to go anywhere.
      if (!present && (had || event.type !== "selectionchange") && !followingRef.current && body.current && atEnd(body.current) && !cutInput(body.current))
        resumeFollowing();
    };
    node.ownerDocument.addEventListener("selectionchange", changed);
    node.ownerDocument.addEventListener("visibilitychange", changed);
    window.addEventListener("focus", changed);
    return () => {
      dispose();
      node.ownerDocument.removeEventListener("selectionchange", changed);
      node.ownerDocument.removeEventListener("visibilitychange", changed);
      window.removeEventListener("focus", changed);
    };
  }, [term]);
  const resumeFollowing = () => {
    followingRef.current = true;
    scrollIntentUntil.current = 0;
    enteredUntil.current = 0;
    setFollowing(true);
    unreadRef.current = false;
    setUnread(false);
    if (!hasSelection() && pending.current) {
      latest.current = pending.current;
      setDetail(pending.current);
      pending.current = null;
    }
    anchor.current = "bottom";
    if (body.current) {
      body.current.scrollTop = body.current.scrollHeight;
      lastScrollTop.current = body.current.scrollTop;
    }
  };
  useEffect(() => {
    const input = term.onData?.((data) => {
      // onData also carries focus changes, mouse reports and terminal replies.
      // Only these write at the prompt or choose an answer there.
      const writes =
          /^[^\x00-\x1f\x7f-\x9f]/u.test(data) ||
          /^\x1b(?:(?:\[|O)[AB]|(?:\[(?:1;\d)?|O)[CD])$/.test(data) ||
          data === "\b" ||
          data === "\x7f" ||
          data === "\x1b[3~" ||
          (data.startsWith("\x1b[200~") &&
            data.endsWith("\x1b[201~") &&
            data.length > 12),
        enters =
          /^[^\x1b]*\r$/.test(data) ||
          // While Codex works, this has a message wait for it.
          (data === "\t" && provider === "codex" && !followingRef.current && writesInPlace.current && !nothingWritten.current),
        // These can leave the input empty too, though nothing was sent.
        edits = /^(?:[\x01-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]|\x1b(?:\[(?:1;\d)?|O)[A-DFH]|\x1b\[3~)$/.test(data),
        // Ctrl+Up opens a question of Codex.
        opens = /^\x1b\[1;\d[AB]$/.test(data);
      if (edits) enteredUntil.current = 0;
      if (!writes && !enters && !opens) return;
      if (hasSelection()) {
        body.current?.ownerDocument.getSelection()?.removeAllRanges();
        setSelected(false);
      }
      // Already following: nothing to restore. Reading scrollHeight here would
      // force a synchronous layout of the whole transcript on every key.
      if (followingRef.current && !pending.current) return;
      if (!followingRef.current && !opens && writesInPlace.current) {
        if (enters) enteredUntil.current = performance.now() + 2000;
        return;
      }
      if (!hasSelection()) resumeFollowing();
    });
    // A letter that is still being composed has not been sent, but it is
    // written at the prompt like any other.
    const composes = () => {
      if (!followingRef.current && writesInPlace.current) return;
      if (!hasSelection() && (!followingRef.current || pending.current)) resumeFollowing();
    };
    term.textarea?.addEventListener("compositionstart", composes);
    return () => {
      input?.dispose();
      term.textarea?.removeEventListener("compositionstart", composes);
    };
  }, [term, provider]);
  useEffect(() => {
    const node = term.element;
    if (!node || !asks || following) return;
    // It would answer a question that nobody has seen. It only shows it.
    const first = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.keyCode === 229 ||
          ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      // What is selected would hold the rows as they are.
      body.current?.ownerDocument.getSelection()?.removeAllRanges();
      resumeFollowing();
    };
    node.addEventListener("keydown", first, true);
    return () => node.removeEventListener("keydown", first, true);
  }, [term, asks, following]);
  const timeline = detail?.timeline || detail?.items || emptyTimeline;
  const candidate = useMemo(
    () =>
      [...timeline]
        .reverse()
        .find((item) => item.kind === "assistant" || item.kind === "user"),
    [timeline],
  );
  const completion = info.agentCompletion;
  const proof =
    completion && completion.sessionId === sessionId && provider === "claude"
      ? completion.textHash
      : "";
  const proofKey = `${info.hostId}:${sessionId}:${proof}`;
  useEffect(() => {
    let cancelled = false;
    if (
      !proof ||
      candidate?.kind !== "assistant" ||
      info.agentState === "working" ||
      info.agentState === "waiting"
    ) {
      return;
    }
    void crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(candidate.text))
      .then((hash) => {
        const actual = Array.from(new Uint8Array(hash), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        if (!cancelled) {
          if (actual === proof) {
            verifiedHistory.current.set(candidate.id, candidate.text);
            if (verifiedHistory.current.size > 500)
              verifiedHistory.current.delete(
                verifiedHistory.current.keys().next().value!,
              );
          }
          if (actual === proof) setProofRevision((value) => value + 1);
        }
      })
      .catch(() => {
        /* Missing WebCrypto leaves the native output available. */
      });
    return () => {
      cancelled = true;
    };
  }, [
    candidate?.id,
    candidate?.text,
    candidate?.kind,
    proofKey,
    info.agentState,
  ]);
  // A verified earlier Stop stays folded when the next prompt starts. The map
  // belongs only to this native session and also checks unchanged message text.
  const knownTurns = useRef<ConversationTurn[]>([]);
  const computedTurns = useMemo(
    () =>
      (knownTurns.current = keptTurns(
        knownTurns.current,
        conversationTurns(timeline, verifiedHistory.current),
      )),
    [timeline, proofRevision],
  );
  const retainedTurns = useRef<ReturnType<typeof conversationTurns>>([]);
  const frozen = hasSelection() || !following;
  const prepending =
    selectedPrepend.current?.detail === detail ||
    (!!anchor.current && anchor.current !== "bottom");
  if (!frozen || prepending) {
    let nextTurns = computedTurns;
    if (frozen) {
      const existing = new Map(
        retainedTurns.current.map((turn) => [turnKey(turn), turn]),
      );
      nextTurns = nextTurns.map((turn) => {
        const previous = existing.get(turnKey(turn));
        return previous
          ? {
              ...turn,
              complete: previous.complete,
              finalIds: previous.finalIds,
            }
          : turn;
      });
    }
    retainedTurns.current = nextTurns;
  }
  const turns = retainedTurns.current;
  const automaticView = active && mode !== "terminal";
  // Completion is verified from the saved turn, never inferred from an idle
  // composer or an approval dialog waiting for input.
  const waiting = info.agentState === "waiting";
  // Keep one surface for the whole turn. Spinner frames, tool waits and a
  // transient idle event cannot prove that a submitted turn has finished.
  const lastTurn = computedTurns.at(-1);
  const tail = lastTurn?.items.at(-1);
  const ended = lastTurn?.complete || tail?.turnStatus === "failed" || tail?.turnStatus === "interrupted";
  const endKey = ended ? JSON.stringify([lastTurn?.id, tail?.id, tail?.turnStatus]) : undefined;
  const unfinished = !!lastTurn && !ended && (tail?.kind === "user" || tail?.turnStatus === "inProgress" || info.agentState === "working");
  const [nativeTurn, setNativeTurn] = useState(false);
  const baseline = useRef<string | undefined>(undefined);
  const wasWorking = useRef(false);
  const observedTurn = useRef(false);
  useLayoutEffect(() => {
    const working = info.agentState === "working";
    if (!nativeWhileWorking || info.exited) {
      wasWorking.current = false;
      observedTurn.current = false;
      setNativeTurn(false);
      return;
    }
    if (!nativeTurn && !frozen && (unfinished || (working && !wasWorking.current))) {
      baseline.current = endKey;
      observedTurn.current = unfinished;
      setNativeTurn(true);
    } else if (nativeTurn) {
      if (unfinished) observedTurn.current = true;
      if (endKey && (observedTurn.current || endKey !== baseline.current)) {
        // A history read while attaching can still describe the previous reply.
        if (!observedTurn.current && baseline.current === undefined && working) {
          baseline.current = endKey;
        } else {
          const timer = setTimeout(() => setNativeTurn(false), 750);
          wasWorking.current = working;
          return () => clearTimeout(timer);
        }
      }
    }
    if (!frozen || nativeTurn) wasWorking.current = working;
  }, [nativeWhileWorking, nativeTurn, unfinished, endKey, info.agentState, info.exited, frozen]);
  const visible = automaticView;
  useEffect(() => {
    // Sent, and off to another tab before the CLI has answered.
    if (!visible && !followingRef.current && performance.now() < enteredUntil.current) resumeFollowing();
  }, [visible]);
  // One place for every text: what the transcript has is drawn from it, also
  // while the turn runs, and the native rows show only what is newer. A text
  // that moved between the two on each redraw would flicker.
  const receivedAt = useRef(new Map<string, number>());
  const heldBlocks = useRef(blocks);
  if (!frozen) heldBlocks.current = blocks;
  const received = heldBlocks.current;
  // So does the question, from the moment the CLI has taken it. Its record can
  // follow seconds later and then takes its place.
  const [asked, setAsked] = useState<{ after?: string; turn: ConversationTurn }>();
  const question = asked && asked.after === turns.at(-1)?.id ? asked.turn : undefined;
  // Since when the screen shows a message that was sent in the middle of the
  // turn and is not saved yet. What is received after it stands below it, so
  // that stays with the native rows until the record has both.
  const [takenAt, setTakenAt] = useState<number>();
  const displayTurns = useMemo(() => {
    const own = question ? [...turns, question] : turns;
    if (provider !== "claude" || !(nativeTurn || question)) return own;
    const now = Date.now(),
      times = receivedAt.current;
    for (const { requestId } of received)
      if (!times.has(requestId)) times.set(requestId, now);
    while (times.size > 256) times.delete(times.keys().next().value!);
    return runningTurns(
      own,
      unsavedAnswers(own, received, sessionId, times.keys()).filter(
        ({ requestId }) =>
          now - times.get(requestId)! <= unsavedAnswerMs &&
          (takenAt === undefined || times.get(requestId)! < takenAt),
      ),
    );
  }, [turns, question, nativeTurn, provider, received, sessionId, takenAt]);
  /** Tools the transcript knows as started, without a result. One before a
   * text has ended: its result has only not been read yet. */
  const pendingCalls = useMemo(() => unfinishedCalls(displayTurns, provider), [displayTurns, provider]);
  // A running tool is shown once, and where it was first: by its native rows
  // until it ends, or by its saved record once that has been on display.
  const recordedCalls = useRef(new Set<string>());
  const pendingHistory = !detail && !error;
  // Echoed keystrokes belong to the native tail. They must not rerender every
  // saved Markdown/tool block or schedule a second full native capture.
  const navigatingHistory = useRef(false);
  const layoutForFrame = useMemo(() => {
    let cachedFrame: NativeFlowFrame | undefined;
    let cachedLayout: LiveTranscriptLayout & { asked?: typeof asked };
    return (frame: NativeFlowFrame) => {
      if (frame !== cachedFrame) {
        cachedFrame = frame;
        const own = frameWithoutModPanels(term, frame, modSurface?.native),
          known = question?.items[0].text,
          text = detail
            ? unsavedQuestion(turns, own, blocks, { provider, columns: frame.columns, known })
            : undefined,
          next = text && text !== known ? askedTurn(text) : undefined;
        cachedLayout = liveTranscriptLayout(
          next ? [...turns, next] : displayTurns,
          own,
          blocks,
          {
            waiting,
            pendingHistory,
            provider,
            navigatingHistory: navigatingHistory.current,
            toolOnDisplay: pendingCalls.some((id) =>
              recordedCalls.current.has(id),
            ),
          },
        );
        if (next)
          cachedLayout = { ...cachedLayout, asked: { after: turns.at(-1)?.id, turn: next } };
      }
      return cachedLayout;
    };
  }, [turns, question, displayTurns, pendingCalls, blocks, waiting, !detail, pendingHistory, term, modSurface, provider]);
  const publishedLayout = useRef<LiveTranscriptLayout | undefined>(undefined);
  const publishedFrame = useRef<NativeFlowFrame | undefined>(undefined);
  const [nativeBusy, setNativeBusy] = useState(false);
  const [drawn, setWriting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const writing = drawn || drafting;
  useEffect(() => {
    if (!question || nativeBusy || writing) return;
    // Esc right after Enter takes a question back, and nothing records it.
    const timer = setInterval(() => {
      const frame = publishedFrame.current;
      if (
        !frame ||
        !unsavedQuestion(turns, frameWithoutModPanels(term, frame, modSurface?.native), blocks, {
          provider,
          columns: frame.columns,
          known: question.items[0].text,
        })
      )
        setAsked(undefined);
    }, 5000);
    return () => clearInterval(timer);
  }, [question, nativeBusy, writing, turns, blocks, provider, term, modSurface]);
  const publishedBuffer = useRef<NativeFlowFrame["bufferType"] | undefined>(
    undefined,
  );
  const [nativeMenu, setNativeMenu] = useState(false);
  const steppedAside = visible && nativeMenu;
  useEffect(() => {
    onNativeMenu?.(steppedAside);
  }, [steppedAside, onNativeMenu]);
  useEffect(() => () => onNativeMenu?.(false), [onNativeMenu]);
  const menuVisible = useRef(false);
  const [agyGenerating, setAgyGenerating] = useState(false);
  useEffect(() => { setAgyGenerating(false); }, [term,sessionId,provider]);
  useEffect(() => { if (endKey) setAgyGenerating(false); }, [endKey]);
  const requestedMenu = useRef(false);
  useEffect(() => {
    if (!active || mode === "terminal" || info.exited) return;
    const subscription = term.onData((data) => {
      if (data === "/") requestedMenu.current = true;
      if (data === "\x1b" || data === "\r" || data === "\x03") requestedMenu.current = false;
      if (/^\x1b(?:\[|O)[AB]$/.test(data))
        navigatingHistory.current = !menuVisible.current;
      else if (
        data === "\r" ||
        data === "\x1b" ||
        data === "\x03" ||
        data === "/"
      )
        navigatingHistory.current = false;
    });
    return () => subscription.dispose();
  }, [term, active, mode, info.exited]);
  useLayoutEffect(() => {
    publishedLayout.current = undefined;
    publishedBuffer.current = undefined;
    navigatingHistory.current = false;
    menuVisible.current = false;
    setNativeMenu(false);
  }, [term, info.id, info.hostId, sessionId, provider, mode, info.exited]);
  const revealInsetDialog = useCallback(
    (frame?: NativeFlowFrame) => {
      const dialog =
        provider === "codex"
          ? insetChoiceDialog(term.buffer.active, frame?.lines)
          : // AgY replaces its editor with a choice (a command permission,
            // folder trust, ...) and waits for arrows and Enter. Without
            // this the reader kept the previous editor and hid the question.
            // Its own pickers (/model and its effort slider) open below the
            // editor after Enter, when no typed "/" arms menu detection.
            provider === "antigravity" &&
            (frame
              ? nativeChoiceDialog(frame.lines, frame.end, frame.baseY) ||
                agyPickerPanel(frame.lines, frame.end, frame.baseY)
              : nativeChoiceDialog(viewportLines(term)) ||
                agyPickerPanel(viewportLines(term)));
      if (!dialog) return false;
      if (!menuVisible.current) {
        menuVisible.current = true;
        setNativeMenu(true);
      }
      return true;
    },
    [provider, term],
  );
  const frozenFrame = useCallback((frame?: NativeFlowFrame, wrote = true, empty = false) => {
    if (wrote) noteUnread();
    nothingWritten.current = empty;
    if (provider === "codex" || provider === "antigravity") revealInsetDialog(frame);
    if (
      (performance.now() < enteredUntil.current && (empty || !writesInPlace.current)) ||
      // The list of commands is chosen from in the terminal itself.
      (frame && requestedMenu.current && nativeMenuVisible(frame.lines, frame.end, frame, false))
    )
      resumeFollowing();
  }, [provider, revealInsetDialog]);
  const nativeRange = useCallback(
    (frame: NativeFlowFrame) => {
      if (revealInsetDialog(frame))
        return { start: frame.end, defer: "repaint" as const };
      const next = layoutForFrame(frame);
      const menu =
        !next.promptHistory && ((!nativeTurn && provider !== "antigravity") || requestedMenu.current || menuVisible.current) &&
        nativeMenuVisible(frame.lines, frame.end, frame, menuVisible.current);
      if (menu !== menuVisible.current) {
        menuVisible.current = menu;
        setNativeMenu(menu);
      }
      if (menu) return { start: frame.end, defer: "repaint" as const };
      // AgY repeatedly erases and rewrites its entire work area. Keep the
      // saved document as its sole body and project only the editable footer.
      if (nativeWhileWorking && provider === "antigravity" && (turns.length || pendingHistory) && !next.promptHistory) {
        const editor = agyComposerStart(frame.lines, frame.end, frame);
        const generating = agyGeneratingRow(frame.lines, frame.end, frame.baseY);
        // A submitted question followed by the spinner is history, never a draft.
        if (generating >= 0 && (editor === undefined || generating >= editor))
          return {start:frame.end, split:frame.end};
        if (editor !== undefined) {
          const start = agyQueuedStart(frame.lines, editor, frame.baseY);
          // A message that AgY has taken leaves its queue before it is saved.
          // With an empty editor its row stays until the record is read again;
          // one that was taken back to be edited is in the editor.
          const prompt = frame.lines.slice(editor, editor + 2).find((line) => /^\s{0,2}>/.test(line));
          return {start, split: start, streamingOutput: prompt?.trim() === ">"};
        }
        if (!nativeInteractiveReplacement(frame.lines, frame.end, info.agentState === "waiting"))
          return {start: frame.end, defer: "repaint" as const};
      }
      return {
        start: next.nativeStart,
        hidden: next.hidden,
        texts: next.texts,
        tools: next.tools,
        questions: next.questions,
        asked: !!next.asked,
        place: next.place,
        streamingOutput: provider === "antigravity" && next.live &&
          (!!turns.length && !turns.at(-1)?.complete || info.agentState === "working"),
        promptHistory: next.promptHistory,
        split: next.live ? next.chromeStart : next.nativeStart,
        end: modSurface?.native.end,
        panels: modSurface?.native.panels,
        // SSH/PTY chunks need not align with a complete CLI repaint. Losing
        // its footer briefly must not unmount saved work and expose the raw
        // screen on every animation/status refresh. Only a positively recognized
        // dialog, shell/exit or buffer switch can replace the committed reader.
        defer:
          publishedLayout.current?.live && !next.live &&
          !(turns.at(-1)?.complete && next.historyCount === turns.length && next.nativeStart > 0)
            ? !info.exited &&
              publishedBuffer.current === frame.bufferType &&
              !nativeInteractiveReplacement(
                frame.lines,
                frame.end,
                info.agentState === "waiting" ||
                  (info.agentState !== "working" && !nativeBusy),
              )
              ? ("lost" as const)
              : true
            : false,
      };
    },
    [
      layoutForFrame,
      modSurface,
      info.exited,
      info.agentState,
      nativeBusy,
      turns,
      revealInsetDialog,
      nativeTurn,
      nativeWhileWorking,
      pendingHistory,
      provider,
    ],
  );
  // A running CLI shows "esc to interrupt" in its live area even when no
  // native event reported working (poll-only sessions).
  const completionCue = useMemo(
    () => ({
      detector: new TerminalCompletionCue(),
      timers: [] as ReturnType<typeof setTimeout>[],
    }),
    [term, info.id, info.hostId, sessionId, provider],
  );
  useEffect(
    () => () => completionCue.timers.forEach(clearTimeout),
    [completionCue, active, mode],
  );
  // What the screen announces is saved at about the same time. Retry a bounded
  // number of times without requiring more native output.
  const readSoon = useCallback(() => {
    completionCue.timers.forEach(clearTimeout);
    completionCue.timers = [0, 750, 2000, 5000].map((delay) =>
      setTimeout(() => void load.current(false, true), delay),
    );
  }, [completionCue]);
  /** Messages of the user on the screen that wait, with the first row of the
   * newest, and whether it has one the AI was given that is not saved yet. */
  const unsaved = useRef({ waiting: 0, newest: "", taken: false, read: 0 });
  const noteUnsaved = useCallback((waiting: number, taken: boolean, newest = "") => {
    const { read, ...before } = unsaved.current,
      now = Date.now();
    // One that no longer waits is being saved. AgY also erases its rows for a
    // moment at each repaint; that must not ask for a read every time.
    // A new one can push another out of a small window: the record has all.
    const saving =
      (waiting < before.waiting || (!!newest && newest !== before.newest) || (taken && !before.taken)) &&
      now - read > 700;
    unsaved.current = { waiting, newest, taken, read: saving ? now : read };
    if (saving) readSoon();
    setTakenAt((at) => (taken ? (at ?? now) : undefined));
  }, [readSoon]);
  const [nativeWorkSummary, setNativeWorkSummary] = useState<ReadonlyMap<string,string[]>>(() => new Map());
  const currentQuestion = lastTurn?.items.find(item => item.kind === "user");
  const needsNativeSummary = provider === "antigravity" && !lastTurn?.items.some(item => item.kind === "tool" || item.kind === "command");
  const observeNativeCompletion = useCallback(
    (frame: NativeFlowFrame) => {
      if (provider === "antigravity") {
        const footer = agyStatusFooter(frame.lines, frame.end);
        const generating = agyGeneratingRow(frame.lines,frame.end,frame.baseY);
        const editor = agyComposerStart(frame.lines,frame.end,frame);
        if (footer?.hint === "? for shortcuts" && editor !== undefined && generating < editor) {
          if (!nativeWhileWorking || !sessionId) setAgyGenerating(false);
        }
        else if (generating >= 0 || agyBusyHint(footer?.hint))
          setAgyGenerating(true);
        if (editor !== undefined)
          noteUnsaved(
            frame.lines
              .slice(agyQueuedStart(frame.lines, editor, frame.baseY), editor)
              .filter((line) => /^\s*▸\s/u.test(line)).length,
            false,
          );
      }
      if (needsNativeSummary && currentQuestion) {
        const editor = agyComposerStart(frame.lines,frame.end,frame);
        const rows = editor === undefined ? undefined : agyWorkSummary(frame.lines,editor,currentQuestion.text);
        if (rows) setNativeWorkSummary(old => {
          const previous = old.get(currentQuestion.id);
          if (previous && (rows.length < previous.length || rows.length === previous.length && rows.every((row,i) => row === previous[i]))) return old;
          const next = new Map(old).set(currentQuestion.id, rows);
          if (next.size > 32) next.delete(next.keys().next().value!);
          return next;
        });
      }
      // Some existing sessions have no peer event transport. A new native
      // footer merely asks for a read; saved turn status still decides folding.
      if (
        completionCue.detector.observe(
          frameWithoutModPanels(term, frame, modSurface?.native).lines,
          provider,
        )
      )
        readSoon();
    }, [completionCue, readSoon, noteUnsaved, provider, term, modSurface, needsNativeSummary, currentQuestion, nativeWhileWorking, sessionId],
  );
  const updateNativeFrame = useCallback(
    (frame: NativeFlowFrame, held: boolean, text: boolean) => {
      const next = layoutForFrame(frame);
      const current = publishedLayout.current;
      if (next.asked && !held) setAsked(next.asked);
      if (!held && provider !== "antigravity") {
        const waiting = next.questions?.filter((message) => message.waiting) ?? [];
        noteUnsaved(
          waiting.length,
          (next.questions?.length ?? 0) > waiting.length,
          frame.lines[waiting.at(-1)?.start ?? -1]?.trim(),
        );
      }
      publishedFrame.current = frame;
      publishedBuffer.current = frame.bufferType;
      // Rows of an earlier frame are still on display: keep what belongs to
      // them, or the transcript would show the same thing a second time.
      if (
        !current ||
        (!held &&
          (next.historyCount !== current.historyCount ||
            next.promptHistory !== current.promptHistory ||
            next.nativeStart !== current.nativeStart ||
            next.chromeStart !== current.chromeStart ||
            next.running !== current.running ||
            !sameTools(next.tools, current.tools) ||
            next.live !== current.live))
      ) {
        publishedLayout.current = next;
        setBoundaryRevision((value) => value + 1);
      }
      const busy =
        next.live && showsWork(frame.lines.slice(next.chromeStart, frame.end), provider);
      setNativeBusy((value) => (value === busy ? value : busy));
      setWriting(text);
    },
    [layoutForFrame,provider,noteUnsaved],
  );
  // A completed answer the CLI reserved rows for is typeset at once from its
  // received text, and already looks like the report it is saved as.
  // So is a text it is still writing, one Markdown block after the other:
  // only the block being written is read again.
  const renderNativeText = useCallback(
    (blocks: readonly string[]) => (
      <div className="terminal-native-answer-text transcript-commentary">
        <span className="transcript-step-bullet" aria-hidden="true">
          ●
        </span>
        <div className="conversation-message-content">
          {blocks.map((text, index) => (
            <Markdown
              key={index}
              text={text}
              location={{ hostId: info.hostId, cwd: info.cwd }}
            />
          ))}
        </div>
      </div>
    ),
    [info.hostId, info.cwd],
  );
  const renderNativeAnswer = useCallback(
    (text: string) => renderNativeText([text]),
    [renderNativeText],
  );
  const said = turns.at(-1)?.items.at(-1),
    askedPeer = said?.kind === "talk" && said.status === "started";
  const renderNativeTools = useCallback(
    (tools: readonly LiveTool[], reported: boolean) => (
      <LiveSteps tools={tools} reported={reported} asked={askedPeer} />
    ),
    [askedPeer],
  );
  const renderNativeQuestion = useCallback(
    (text: string, waiting: boolean, hint?: string) => (
      <UnsavedQuestion text={text} waiting={waiting} hint={hint} />
    ),
    [],
  );
  const lastLayout = useRef<
    (LiveTranscriptLayout & { turnCount: number }) | undefined
  >(undefined);
  // Only the native reader publishes a new boundary. Recomputing it during a
  // history/status render would pair new history with the previous native view
  // (or bypass a held repaint), visibly alternating two complete documents.
  const nextLayout: LiveTranscriptLayout = publishedLayout.current || {
    historyCount: Math.max(0, turns.length - (turns.at(-1)?.complete ? 0 : 1)),
    nativeStart: 0,
    chromeStart: 0,
    live: false,
  };
  const layout =
    frozen && lastLayout.current
      ? {
          ...lastLayout.current,
          historyCount: lastLayout.current.live
            ? turns.length
            : lastLayout.current.historyCount +
              turns.length -
              lastLayout.current.turnCount,
        }
      : nextLayout;
  lastLayout.current = { ...layout, turnCount: turns.length };
  // History polls continue during recall. Publish them together with the
  // current native activity when the user returns to the ordinary composer.
  const lastBody = useRef<
    | {
        turns: typeof turns;
        count: number;
        live: boolean;
        toolNative?: boolean;
        tools?: readonly LiveTool[];
      }
    | undefined
  >(undefined);
  if (!layout.promptHistory || !lastBody.current)
    lastBody.current = (nativeTurn && (layout.live || !publishedLayout.current || !layout.nativeStart)) || (nativeWhileWorking && provider === "antigravity")
      ? {turns: displayTurns, count: displayTurns.length, live: true, toolNative: layout.running, tools: layout.tools}
      : { turns: displayTurns, count: layout.historyCount, live: layout.live, toolNative: layout.running, tools: layout.tools };
  const shown = lastBody.current;
  const joiningTools = useMemo(
    () => shown.tools?.filter((tool) => tool.joins) ?? emptyTools,
    [shown.tools],
  );
  // Claude names one of several commands it runs at once. The others are only
  // in the record, so they stay on display.
  const shownCalls = useMemo(() => unfinishedCalls(shown.turns, provider), [shown.turns, provider]);
  const callsOnScreen = () => {
    const calls = shownCalls.filter(
      (id) => joiningTools.some((tool) => tool.hint) || !recordedCalls.current.has(id),
    );
    if (!joiningTools.length) return calls;
    const items = shown.turns.at(-1)?.items ?? [];
    return drawnCalls(
      calls.map((id) => {
        const input = toolArguments(items.find((item) => item.id === id)?.detail);
        return {
          id,
          command: input.command ?? input.file_path?.split(/[\\/]/).at(-1) ?? input.description ?? "",
        };
      }),
      joiningTools,
    );
  };
  const hidden = useRef<string[] | undefined>(undefined);
  hidden.current =
    shown.toolNative && shownCalls.length
      ? keep(hidden.current, callsOnScreen())
      : undefined;
  // Compare against what is actually on screen (including a frozen history
  // view), not every message in the most recently fetched page.
  const renderedAnswers = useMemo(() => {
    if (provider !== "claude" || !sessionId) return;
    const messages = new Map<string, string>();
    for (const turn of shown.turns.slice(0, shown.count))
      for (const item of turn.items)
        if (item.kind === "assistant") messages.set(answerKey(item.id), item.text);
    return { sessionId, messages };
  }, [provider, sessionId, shown.turns, shown.count]);
  const shownTexts = useMemo(
    () =>
      shown.turns.at(-1)?.items.flatMap((item) => (item.kind === "assistant" || typedPrompt(item) ? [item.text] : [])),
    [shown.turns],
  );
  const savedTexts = useMemo(
    () =>
      shown.turns
        .slice(0, shown.count)
        .slice(-2)
        .flatMap((turn) => turn.items.flatMap(({ kind, id, text }) => (kind === "assistant" ? [{ id: answerKey(id), text }] : []))),
    [shown.turns, shown.count],
  );
  const running =
    shown.live && shown.turns.length > 0 && !shown.turns.at(-1)!.complete;
  // Saved steps of a running turn stream in while its CLI works.
  const agentBusy = info.agentState === "working" || waiting || nativeBusy;
  // A newly started turn may not exist in history yet. Keep reading even if
  // the last saved turn is complete; otherwise it can wait for the 30s poll.
  const refreshing = automaticView && (nativeTurn || agentBusy || provider === "antigravity");
  useEffect(() => {
    if (!refreshing) return;
    const timer = setInterval(() => void load.current(false, true), provider === "antigravity" ? 2500 : 2000);
    return () => clearInterval(timer);
  }, [refreshing, provider]);
  const [workViews, setWorkViews] = useState<Record<string, WorkView>>({});
  const chooseView = useCallback(
    (key: string, view: WorkView) =>
      setWorkViews((value) => ({ ...value, [key]: view })),
    [],
  );
  // Recorded after the native rows published their part of this frame.
  useLayoutEffect(() => {
    const current = publishedLayout.current;
    if (!current || current.running || current.promptHistory) return;
    for (const id of pendingCalls) recordedCalls.current.add(id);
  });
  const [workTarget, setWorkTarget] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const node = body.current,
      saved = anchor.current;
    if (!node || !visible) return;
    if (selectedPrepend.current?.detail === detail) {
      restoreConversationSelection(node, selectedPrepend.current.selection);
      selectedPrepend.current = null;
    } else if (hasSelection()) return;
    if (saved && (saved !== "bottom" || followingRef.current)) {
      node.scrollTop =
        saved === "bottom"
          ? node.scrollHeight
          : saved.top + node.scrollHeight - saved.height;
      lastScrollTop.current = node.scrollTop;
    }
    anchor.current = null;
  }, [detail, visible]);
  useLayoutEffect(() => {
    const node = body.current;
    // Opening/closing a native panel changes the reader's viewport, even when
    // its document height is unchanged. Keep an existing bottom follow pinned.
    if (node && visible && followingRef.current && !hasSelection()) {
      node.scrollTop = node.scrollHeight;
      lastScrollTop.current = node.scrollTop;
    }
  }, [modSurface, visible]);
  function trackReadingPosition(node: HTMLDivElement) {
    if (!visible || menuVisible.current || !node.clientHeight) return;
    const moved = Math.abs(node.scrollTop - lastScrollTop.current) > 1;
    lastScrollTop.current = node.scrollTop;
    if (moved && (performance.now() < scrollIntentUntil.current || hasSelection()) && followingRef.current && node.scrollHeight - node.clientHeight - node.scrollTop >= 40) {
      followingRef.current = false;
      setFollowing(false);
    }
  }
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      // Images, fonts and math can finish layout later than the history response.
      if (visible && followingRef.current && !hasSelection()) {
        node.scrollTop = node.scrollHeight;
        lastScrollTop.current = node.scrollTop;
      } else if (visible && !followingRef.current && !hasSelection() && node.clientHeight && node.scrollHeight + cutInput(node) <= node.clientHeight)
        // All of it is in sight, as after a long question was answered.
        resumeFollowing();
    });
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [following, visible, term]);
  const mount = term.element?.parentElement;
  const aside = !visible || nativeMenu,
    covers = !aside && !modSurface;
  useLayoutEffect(() => {
    if (!mount || !covers) return;
    mount.dataset.covered = "true";
    return () => {
      delete mount.dataset.covered;
      drawHiddenRows(term);
    };
  }, [mount, covers, term]);
  if (!mount) return null;
  return createPortal(
    <section
      className="terminal-conversation"
      role="region"
      aria-label="터미널 출력"
      data-terminal-rich="true"
      data-native-work={nativeTurn || undefined}
      data-native-start={layout.nativeStart}
      data-native-live={layout.live ? layout.chromeStart : undefined}
      data-following={following}
      data-selected={selected}
      hidden={aside}
      data-native-menu={visible && nativeMenu ? true : undefined}
      data-native-mods={modSurface ? "preserved" : undefined}
      style={
        modSurface
          ? {
              right: "auto",
              bottom: "auto",
              width: modSurface.width,
              height: modSurface.height,
            }
          : undefined
      }
    >
      <div
        className="terminal-conversation-body"
        ref={body}
        onWheelCapture={event => {
          if (event.deltaY < 0) noteScrollIntent();
          // Already at the end, so no scroll event follows.
          if (event.deltaY > 0 && !followingRef.current && !hasSelection() && atEnd(event.currentTarget))
            resumeFollowing();
        }}
        onTouchMoveCapture={noteScrollIntent}
        onPointerDownCapture={event => { if (event.target === event.currentTarget || event.button === 1) noteScrollIntent(); }}
        onPointerMoveCapture={event => { if(event.buttons && (event.target === event.currentTarget || hasSelection())) noteScrollIntent(); }}
        onKeyDownCapture={event => {
          if (["PageUp","Home","ArrowUp"].includes(event.key)) noteScrollIntent();
          else if (["End","PageDown","ArrowDown"].includes(event.key) && !followingRef.current &&
              !hasSelection() && atEnd(event.currentTarget)) resumeFollowing();
        }}
        onScroll={() => {
          if (!visible || menuVisible.current) return;
          const node = body.current;
          if (!node || !node.clientHeight) return;
          const previous = lastScrollTop.current;
          trackReadingPosition(node);
          // Back at the end by any means (wheel, scrollbar, keys, touch):
          // follow the terminal again instead of holding a past view there.
          if (!followingRef.current && node.scrollTop > previous && !hasSelection() && atEnd(node))
            resumeFollowing();
          if (node.scrollTop < 24 && detail?.nextCursor && !error)
            void load.current(true, true);
        }}
      >
        <div className="terminal-conversation-document">
          {pendingHistory && (
            <p className="muted" role="status">
              불러오는 중…
            </p>
          )}
          {detail?.nextCursor && (
            <button
              className="button secondary small"
              disabled={loading}
              onClick={() => void load.current(true)}
            >
              이전 메시지 더 보기
            </button>
          )}
          {error && (
            <div className="inline-error" role="alert">
              {error}
              <button
                disabled={loading}
                onClick={() => void load.current(retryMore.current)}
              >
                다시 읽기
              </button>
            </div>
          )}
          {historyPaused && (
            <button
              disabled={loading}
              onClick={() => void load.current(retryMore.current)}
            >
              기록 다시 불러오기
            </button>
          )}
          {detail?.notice && <p role="status">{detail.notice}</p>}
          {shown.turns.slice(0, shown.count).map((turn, turnIndex) => {
            const last = turnIndex === shown.turns.length - 1,
              live = running && last;
            return (
              <TranscriptTurn
                key={
                  turn.items.some((item) => item.turnId)
                    ? turn.id
                    : turnKey(turn)
                }
                turn={turn}
                last={last}
                live={live}
                provider={provider}
                hostId={info.hostId}
                cwd={detail?.thread.cwd || info.cwd}
                sessionId={sessionId}
                selected={selected}
                hiddenCalls={live ? hidden.current : undefined}
                busy={live && agentBusy}
                writing={live && writing}
                below={live ? joiningTools : undefined}
                summaries={nativeWorkSummary}
                views={workViews}
                onView={chooseView}
              />
            );
          })}
          {/* Unsaved live prose must stay visible when saved tools are folded. */}
          {provider === "antigravity" && agyGenerating && <div role="status" className="agy-work-summary-row">Generating…</div>}
          <div className="conversation-live-work" ref={setWorkTarget} />
          <TerminalNativeFlow
            shownTexts={shownTexts}
            drafts={pendingHistory ? undefined : drafts}
            sessionId={sessionId}
            savedTexts={savedTexts}
            working={agentBusy}
            onDrafting={setDrafting}
            renderedAnswers={renderedAnswers}
            codexComposer={provider === "codex"}
            agyComposer={provider === "antigravity"}
            historyIdentity={displayTurns}
            mirroredCrew={mirroredCrew}
            term={term}
            blocks={blocks}
            active={visible}
            // A selection in its own rows holds it there; one in an earlier
            // saved answer must not stop the live rows below.
            frozen={!nativeMenu && !following}
            // Beside a panel of Claude, and where the reader has stepped aside,
            // the terminal itself shows its input.
            pinsInput={!modSurface && !nativeMenu}
            onInputKind={noteInput}
            onInputHeight={noteInputHeight}
            nativeInteraction={nativeMenu}
            onFrozenFrame={frozenFrame}
            startRow={nativeRange}
            workTarget={running ? workTarget : null}
            observeFrame={observeNativeCompletion}
            onFrame={updateNativeFrame}
            onLink={onLink}
            renderAnswer={renderNativeAnswer}
            renderText={renderNativeText}
            renderTools={renderNativeTools}
            renderQuestion={renderNativeQuestion}
            queued={detail?.waiting}
          />
        </div>
      </div>
      {!following && (
        <button
          ref={latestButton}
          className="conversation-bottom"
          style={{ bottom: 12 + inputHeight.current }}
          // Whoever was writing goes on writing.
          onMouseDown={(event) => event.preventDefault()}
          onClick={resumeFollowing}
        >
          <ArrowDown size={14} /> {asks ? "질문 · 맨 아래로" : unread ? "새 출력 · 맨 아래로" : "맨 아래로"}
        </button>
      )}
    </section>,
    mount,
  );
}

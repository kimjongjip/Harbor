import { providerName as agentLabel } from "../../shared/agent-provider";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { MobileConversationPage } from "../../shared/mobile";
import type { MessageItem } from "../../shared/types";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import { isLegacyClaudeHistoryLimit } from "../history-errors";
import { userMessageView, userOriginLabel } from "../user-origin";
import { TalkText, talkLabel } from "../TalkText";
import { AnswerTime } from "../AnswerTime";
import { answerEnd, conversationTurns } from "../conversation-turns";
import { heldBack, stillWaiting, type SentMessage } from "./sent-messages";
import {
  draftDropped,
  questionShown,
  takenPlaces,
  unsavedWriting,
  type ScreenQuestion,
  type ScreenText,
  type Writing,
} from "./live-writing";
import type { DraftOrigin, LiveDraft, LiveDrafts } from "../live-drafts";

export type Item = MobileConversationPage["items"][number];
/** A page that begins inside a long Claude turn does not name the turn. The ids
 * of Claude's lines are unique without it. */
export const itemKey = (item: Item) =>
  `${item.kind}:${item.turnId?.startsWith("claude-user:") ? "" : item.turnId || ""}:${item.id}`;
const sameItem = (a: Item, b: Item) =>
  a.text === b.text &&
  a.phase === b.phase &&
  a.origin === b.origin &&
  a.at === b.at &&
  a.imageCount === b.imageCount &&
  a.turnStatus === b.turnStatus;
/** An answer saved without a word of its turn is taken as the end of it. */
const isOver = (last?: Item) =>
  !!last &&
  !["unknown", "inProgress"].includes(last.turnStatus ?? (last.kind === "user" ? "unknown" : ""));
/** Merges a page into the shown conversation. Returns `old` itself when the
 * page brings nothing new, so a quiet poll does not re-render the chat. */
export function mergeConversation(
  old: Item[],
  incoming: Item[],
  older: boolean,
) {
  const incomingById = new Map(incoming.map((item) => [itemKey(item), item]));
  // Stopped while Claude took it in, a message is asked again below the stop.
  const moved = (item: Item) => {
    const next = item.midTurn && incomingById.get(itemKey(item));
    return !!next && !next.midTurn;
  };
  if (!older && old.some(moved)) old = old.filter((item) => !moved(item));
  const present = new Set(old.map(itemKey));
  // Native logs can repeat one UUID as an answer grows. An older byte page
  // must never replace the newer complete message already on the phone.
  let changed = false;
  const updated = older
    ? old
    : old.map((item) => {
        const next = incomingById.get(itemKey(item));
        if (!next || sameItem(item, next)) return item;
        changed = true;
        return next;
      });
  const added = incoming.filter((item) => !present.has(itemKey(item)));
  if (!changed && !added.length) return old;
  return older ? [...added, ...updated] : [...updated, ...added];
}

/** The chat's last state per session, in memory only (never stored on the
 * phone), so going back to a session shows it at once instead of reloading. */
type Remembered = {
  items: Item[];
  cursor: string | null;
  provider: string;
  loadedOlder: boolean;
};
const remembered = new Map<string, Remembered>();
/** The newest message the chat holds. */
export function newestMessage(terminalId: string, sessionId: string) {
  const last = remembered.get(`${terminalId}:${sessionId}`)?.items.at(-1);
  return last && itemKey(last);
}
const none: SentMessage[] = [];
const undrafted: readonly LiveDraft[] = [];
const undrawn: readonly ScreenText[] = [];
const nothing: string[] = [];
const unlisted: readonly ScreenQuestion[] = [];
/** So many pages are read at most to join what was said meanwhile. */
const JOIN_PAGES = 3;
/** So many of the newest messages are drawn first, and so many more with each
 * frame. All of them at once hold a slow phone for seconds. */
const drawnAtOnce = 12;
function remember(key: string, value: Remembered) {
  remembered.delete(key);
  remembered.set(key, value);
  while (remembered.size > 6) remembered.delete(remembered.keys().next().value!);
}

export function MobileConversation({
  terminalId,
  sessionId,
  active,
  blocks,
  answerId,
  revision,
  scroller,
  following,
  renderText,
  embeddedBefore,
  pollMs = 10000,
  onRendered,
  sent = none,
  sentFor,
  onSaved,
  drafts,
  drafted = undrafted,
  drawn = undrawn,
  asked,
  listed = unlisted,
  working = false,
}: {
  terminalId: string;
  sessionId?: string;
  active: boolean;
  blocks: RichTerminalBlock[];
  answerId: string;
  revision: number;
  scroller: RefObject<HTMLDivElement | null>;
  following: RefObject<boolean>;
  embeddedBefore?: string[];
  renderText(text: string): ReactNode;
  /** Re-read interval; shorter while the CLI works so a reply shows soon. */
  pollMs?: number;
  /** Called right after the chat's content changed in the DOM, before it is
   * painted, so the parent can keep the reader's place in the same frame.
   * `ended`: a message was read, and with it the turn is over. `unread`: what
   * the chat shows as sent and not read by the AI yet. */
  onRendered?: (chat: { ended: boolean; last?: Item; unread: string[]; items?: Item[] }) => void;
  /** Sent from this phone: shown until the conversation holds them. */
  sent?: SentMessage[];
  /** How long one can be missing. Not given while the AI works. */
  sentFor?: number;
  onSaved?: (ids: string[]) => void;
  /** Where the texts come from that Claude is writing, and those to show. */
  drafts?: LiveDrafts;
  drafted?: readonly LiveDraft[];
  /** Texts that only the CLI's screen has. */
  drawn?: readonly ScreenText[];
  asked?: ScreenQuestion;
  /** Messages that Codex's screen lists as waiting. */
  listed?: readonly ScreenQuestion[];
  working?: boolean;
}) {

  const pollRef = useRef(pollMs);
  pollRef.current = pollMs;
  const embedded = embeddedBefore !== undefined;
  // The standalone chat keeps each session's last state for a quick return.
  const memoryKey = embedded || !sessionId ? "" : `${terminalId}:${sessionId}`;
  const [saved] = useState(() =>
    memoryKey ? remembered.get(memoryKey) : undefined,
  );
  const [items, setItems] = useState<Item[]>(saved?.items || []),
    [cursor, setCursor] = useState<string | null>(saved?.cursor ?? null);
  // Only the first read and older pages show progress; a refresh of the
  // newest messages is silent so the screen does not flicker every poll.
  const [loading, setLoading] = useState<"" | "first" | "older">(""),
    [loaded, setLoaded] = useState(!!saved);
  const [error, setError] = useState(""),
    [legacy, setLegacy] = useState(false),
    [retry, setRetry] = useState(0);
  const [provider, setProvider] = useState(saved?.provider || "AI");
  const [notice, setNotice] = useState("");
  const [historyPaused, setHistoryPaused] = useState(false);
  const paused = useRef(false);
  const request = useRef<(older: boolean) => Promise<void>>(async () => {});
  const cursorRef = useRef<string | null>(saved?.cursor ?? null),
    busy = useRef(false),
    loadedOlder = useRef(!!saved?.loadedOlder),
    shown = useRef(loaded);
  shown.current = loaded;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const root = useRef<HTMLDivElement>(null);
  const previousHeight = useRef(0);
  // The terminal history belongs to the frozen reading frame. A new reply or
  // reconnect must not append below the reader and push their position down.
  const frozenBlocks = useRef<RichTerminalBlock[] | undefined>(undefined);
  if (embedded && blocks.length && !frozenBlocks.current)
    frozenBlocks.current = blocks;
  const historyBlocks = embedded ? frozenBlocks.current || blocks : blocks;
  const refreshRevision = embedded ? 0 : revision;
  const waiting = useMemo(() => stillWaiting(sent, items, itemKey), [sent, items]);
  // What the AI's record names as waiting, sent from here or elsewhere. An AI
  // at rest holds nothing back, so that one was closed before it read it.
  const [queue, setQueue] = useState<string[]>(nothing),
    [rested, setRested] = useState(!!sentFor);
  useEffect(() => {
    if (!sentFor) return setRested(false);
    const timer = setTimeout(() => setRested(true), sentFor);
    return () => clearTimeout(timer);
  }, [sentFor]);
  const queued = rested ? nothing : queue;
  const held = useMemo(() => heldBack(waiting, queued), [waiting, queued]);
  const unread = useMemo(
    () => [
      ...queued.map((text, i) => ({ id: `queued:${i}`, text, during: true })),
      ...listed
        .filter((message) => !questionShown(message, items, itemKey, sent))
        .map(({ text }, i) => ({ id: `listed:${i}`, text, during: true })),
      ...waiting.filter((message) => !held.includes(message)),
    ],
    [queued, waiting, held, listed, items, sent],
  );
  // What the AI is writing stands below what is saved until its record is here.
  // Both change in the same render, so that no text is missing or there twice.
  const origins = useRef(new Map<string, DraftOrigin>());
  const { writing, gone } = useMemo(
    () => unsavedWriting(drafted, origins.current, drawn, items, itemKey, working),
    [drafted, drawn, items, working],
  );
  const written = useRef<{
    items: Item[];
    writing: Writing[];
    places: ReadonlyMap<string, string>;
  }>({
    items,
    writing,
    places: new Map(),
  });
  const places = useMemo(() => {
    const before = written.current;
    if (before.items === items || !before.writing.length) return before.places;
    const known = new Set(before.items.map(itemKey));
    return new Map([
      ...before.places,
      ...takenPlaces(
        before.writing.filter(({ id }) => !writing.some((text) => text.id === id)),
        items.flatMap((item) =>
          item.kind === "assistant" && !known.has(itemKey(item))
            ? [{ key: itemKey(item), text: item.text }]
            : [],
        ),
      ),
    ]);
  }, [items, writing]);
  useLayoutEffect(() => {
    written.current = { items, writing, places };
  });
  useEffect(() => {
    if (!drafts || !drafted.length) return;
    const tidy = () =>
      drafts.retire([
        ...gone,
        ...drafted.flatMap((draft) => (draftDropped(draft, working) ? [draft.id] : [])),
      ]);
    const timer = setInterval(tidy, 1000);
    return () => clearInterval(timer);
  }, [drafts, drafted, gone, working]);
  const firstVisible = embeddedBefore?.length
    ? items.findIndex(
        (item) =>
          item.kind === "assistant" && embeddedBefore.includes(item.text),
      )
    : -1;
  const visibleItems = firstVisible < 0 ? items : items.slice(0, firstVisible);
  // The chat is drawn from its end. What is older grows above the reader, whom
  // it does not move.
  const [oldest, setOldest] = useState("");
  const oldestAt = visibleItems.findIndex((item) => itemKey(item) === oldest);
  const undrawn = embedded
    ? 0
    : oldestAt < 0
      ? Math.max(0, visibleItems.length - drawnAtOnce)
      : oldestAt;
  useEffect(() => {
    // A reader who is further up finds all of it there again.
    if (!active) return following.current ? setOldest("") : undefined;
    if (embedded || !visibleItems.length || !oldestAt) return;
    const next = oldestAt < 0 ? undrawn : Math.max(0, undrawn - drawnAtOnce);
    const frame = requestAnimationFrame(() => setOldest(itemKey(visibleItems[next])));
    return () => cancelAnimationFrame(frame);
  }, [active, embedded, visibleItems, oldestAt, undrawn]);
  const { starts, ends } = useMemo(() => {
    const turns = conversationTurns(items as MessageItem[]);
    return {
      starts: new Set<object>(turns.slice(1).map((turn) => turn.items[0])),
      ends: new Set<object | undefined>(
        turns.map((turn, i) => answerEnd(turn, i === turns.length - 1)),
      ),
    };
  }, [items]);
  const firstBlock = embeddedBefore?.length
    ? historyBlocks.findIndex((block) => embeddedBefore.includes(block.text))
    : -1;
  const visibleBlocks =
    firstBlock < 0 ? historyBlocks : historyBlocks.slice(0, firstBlock);
  useEffect(() => {
    if (!active || !terminalId || !sessionId || paused.current) return;
    let stopped = false,
      silent = false,
      timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    busy.current = false;
    const get = async (at?: string | null) => {
      const query = new URLSearchParams({ sessionId, ...(at ? { cursor: at } : {}) });
      const response = await fetch(
        `/mobile-api/terminals/${terminalId}/conversation?${query}`,
        {
          credentials: "same-origin",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(65000),
          ]),
        },
      );
      if (response.status === 404) return;
      const page: MobileConversationPage & { error?: string } =
        await response.json();
      if (!response.ok)
        throw new Error(page.error || "대화 기록을 불러오지 못했습니다.");
      return page;
    };
    const load = async (older: boolean) => {
      if (
        stopped ||
        paused.current ||
        busy.current ||
        document.visibilityState === "hidden"
      )
        return;
      const next = older ? cursorRef.current : undefined;
      if (older && !next) return;
      busy.current = true;
      setLoading(older ? "older" : shown.current ? "" : "first");
      setError("");
      try {
        const page = await get(next);
        if (!page) {
          if (!stopped) setLegacy(true);
          return;
        }
        if (stopped || page.sessionId !== sessionId) return;
        if (older && page.nextCursor === next)
          throw new Error(
            "이전 대화 페이지를 불러오지 못했습니다. 다시 시도하세요.",
          );
        // The standalone chat's scroller keeps the reader's place itself.
        if (older) loadedOlder.current = true;
        // Nothing of the chat is in the newest page: what lies between is read
        // too, or it would be missing, and later stand in the wrong place. A
        // page of silent work holds no message at all; that is looked into once.
        const known = new Set(itemsRef.current.map(itemKey));
        const joins = (list: Item[]) => list.some((item) => known.has(itemKey(item)));
        let news = page.items,
          start = page.nextCursor;
        if (!older && !embedded && known.size && (news.length || !silent))
          for (let i = 0; i < JOIN_PAGES && start && !joins(news); i++) {
            const before = await get(start);
            if (stopped) return;
            if (!before || before.nextCursor === start) break;
            // What is older than the chat does not belong below it.
            const from = before.items.findIndex((item) => known.has(itemKey(item)));
            news = mergeConversation(news, before.items.slice(Math.max(from, 0)), true);
            start = before.nextCursor;
          }
        if (!older) silent = !page.items.length;
        // Too much was said meanwhile: the chat begins anew.
        const anew =
          !older && !embedded && !!start && known.size > 0 && news.length > 0 && !joins(news);
        if (anew) loadedOlder.current = false;
        setItems((old) => (anew ? news : mergeConversation(old, news, older)));
        if (older || !loadedOlder.current) {
          cursorRef.current = anew ? start : page.nextCursor;
          setCursor(cursorRef.current);
        }
        if (!older)
          setQueue((old) => {
            const next = page.waiting || nothing;
            return old.length === next.length && old.every((text, i) => text === next[i]) ? old : next;
          });
        setProvider(agentLabel(page.provider));
        if (page.notice) setNotice(page.notice);
        setLoaded(true);
        setLegacy(false);
      } catch (e) {
        if (!stopped) {
          if (isLegacyClaudeHistoryLimit(e)) {
            paused.current = true;
            setHistoryPaused(true);
          } else setError((e as Error).message);
        }
      } finally {
        if (!stopped) {
          busy.current = false;
          setLoading("");
        }
      }
    };
    request.current = load;
    // A new revision is a prompt just sent or a turn just finished. The CLI
    // saves that message a moment later, so the first read can miss it.
    let soon = refreshRevision > 0;
    const poll = async () => {
      await load(false);
      if (!stopped && !paused.current && !embedded)
        timer = setTimeout(poll, soon ? 1500 : pollRef.current);
      soon = false;
    };
    void poll();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      request.current = async () => {};
    };
  }, [
    active,
    terminalId,
    sessionId,
    refreshRevision,
    retry,
    scroller,
    embedded,
  ]);

  useEffect(() => {
    if (memoryKey && loaded)
      remember(memoryKey, {
        items,
        cursor,
        provider,
        loadedOlder: loadedOlder.current,
      });
  }, [memoryKey, loaded, items, cursor, provider]);

  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  useEffect(() => {
    // Not before the last of them: of two with the same words, one is still
    // unread as long as the other is known.
    if (sent.length && held.length === waiting.length)
      savedRef.current?.(sent.map((message) => message.id));
    if (!sentFor || !waiting.length) return;
    // A CLI at rest has saved all it took. What is still missing was saved in
    // other words, or was no message.
    const timer = setTimeout(
      () => savedRef.current?.(waiting.map((message) => message.id)),
      sentFor,
    );
    return () => clearTimeout(timer);
  }, [sent, waiting, held, sentFor]);

  // Above the terminal, history grows over the reader: keep their place.
  // (The standalone chat's own scroller keeps its place; it is told here.)
  const renderedRef = useRef(onRendered);
  renderedRef.current = onRendered;
  const told = useRef(items);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !active) return;
    if (!embedded) {
      const last = items.at(-1),
        news = told.current !== items;
      told.current = items;
      renderedRef.current?.({
        ended: news && isOver(last),
        last,
        unread: unread.map((message) => message.text),
        ...(loaded ? { items } : {}),
      });
      return;
    }
    const height = root.current?.getBoundingClientRect().height || 0;
    if (!following.current) node.scrollTop += height - previousHeight.current;
    previousHeight.current = height;
  }, [
    items,
    unread,
    writing,
    loaded,
    blocks,
    active,
    legacy,
    scroller,
    following,
    embedded,
    firstVisible,
    firstBlock,
    loading,
    error,
  ]);

  useEffect(() => {
    const node = scroller.current;
    if (
      !node ||
      !active ||
      !loaded ||
      !cursor ||
      error ||
      loading ||
      undrawn ||
      historyPaused
    )
      return;
    // The chat reads bottom-up (column-reverse, scrollTop ≤ 0); fetch the
    // previous page while the reader is still a screen or so away from it.
    const reversed = getComputedStyle(node).flexDirection === "column-reverse";
    const more = () => {
      const fromTop = reversed
        ? node.scrollHeight - node.clientHeight + node.scrollTop
        : node.scrollTop;
      if (fromTop < (embedded ? 180 : Math.max(180, node.clientHeight * 1.5)))
        void request.current(true);
    };
    node.addEventListener("scroll", more, { passive: true });
    const frame = requestAnimationFrame(more);
    return () => {
      node.removeEventListener("scroll", more);
      cancelAnimationFrame(frame);
    };
  }, [active, cursor, loaded, loading, error, scroller, historyPaused, undrawn]);
  if (!active) return null;
  const question = asked && !questionShown(asked, items, itemKey, unread) ? asked : undefined;
  // The AI is named once in a turn, and again after a message of the user. A
  // part of the chat that is not loaded yet can have named it.
  let named = !!cursor;
  const rows = visibleItems.flatMap((item, i) => {
    const view = item.kind === "user" ? userMessageView(item) : undefined;
    if (starts.has(item)) named = false;
    if (view?.hidden || (item.kind === "talk" && !item.text)) return [];
    const talk = item.kind === "talk";
    const name = view ? userOriginLabel(view) : talk ? talkLabel(item) : named ? "" : provider;
    // After the words of another session the AI is named again.
    named = !talk && (!view || (named && !!view.origin && view.origin !== "channel"));
    return i < undrawn ? [] : [{ item, view, name }];
  });
  // What is being written can come before the message it answers.
  // Codex's record calls a turn interrupted as long as it runs.
  const last = items.at(-1);
  if (question || unread.some((message) => !message.during) || (last?.turnStatus !== "interrupted" && isOver(last)))
    named = false;
  const said = (message: { id: string; text: string; during: boolean }) => (
    <article
      className={`conversation-message message-user${message.during ? " message-waiting" : ""}`}
      key={`sent:${message.id}`}
      data-message-key={`sent:${message.id}`}
    >
      <header>나</header>
      <div className="question-text">{message.text}</div>
      {message.during && <small>아직 읽지 않음</small>}
    </article>
  );
  return (
    <div ref={root} className={embedded ? "terminal-history" : undefined}>
      {legacy && (
        <p className="conversation-notice" role="status">
          질문까지 보려면 PC Harbor를 업데이트하고 다시 실행하세요.
        </p>
      )}
      {!sessionId && <p className="conversation-notice">아직 대화가 없습니다.</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            onClick={() => {
              setRetry((value) => value + 1);
            }}
          >
            다시 불러오기
          </button>
        </p>
      )}
      {notice && (
        <p className="conversation-notice" role="status">
          {notice}
        </p>
      )}
      {historyPaused && (
        <button
          onClick={() => {
            paused.current = false;
            setHistoryPaused(false);
            setRetry((value) => value + 1);
          }}
        >
          기록 다시 불러오기
        </button>
      )}
      {/* Its place is kept while there is more above. */}
      {!legacy && !historyPaused && sessionId && (loading || cursor) && (
        <p
          className="conversation-boundary"
          aria-live="polite"
          data-loading={loading || undefined}
        >
          {loading && "불러오는 중…"}
        </p>
      )}
      {!legacy &&
        rows.map(({ item, view, name }) => (
          <article
            className={`conversation-message message-${item.kind}${view?.origin === "channel" ? " message-talk message-generated" : view?.origin ? " message-generated" : ""}`}
            key={itemKey(item)}
            data-message-key={places.get(itemKey(item)) ?? itemKey(item)}
            data-phase={item.kind === "assistant" ? item.phase : undefined}
          >
            {name && <header>{name}</header>}
            {view?.origin === "channel" || item.kind === "talk" ? (
              <TalkText text={(view ?? item).text}>
                {renderText((view ?? item).text)}
              </TalkText>
            ) : view ? (
              <div className="question-text">{view.text}</div>
            ) : (
              renderText(item.text)
            )}
            {!!item.imageCount && (
              <small>첨부 이미지 {item.imageCount}개</small>
            )}
            {ends.has(item) && <AnswerTime at={item.at!} />}
          </article>
        ))}
      {question && said({ id: "asked", text: question.text, during: false })}
      {unread.filter((message) => !message.during).map(said)}
      {writing.map(({ id, blocks }, n) => (
        <article
          className="conversation-message message-assistant message-writing"
          key={id}
          data-message-key={id}
        >
          {!named && !n && <header>{provider}</header>}
          {blocks.map((block, i) => (
            <Fragment key={i}>{renderText(block)}</Fragment>
          ))}
        </article>
      ))}
      {/* What the user says meanwhile waits below it. */}
      {unread.filter((message) => message.during).map(said)}
      {(legacy || (historyPaused && !visibleItems.length)) &&
        visibleBlocks.map((block) => (
          <article
            className="conversation-message message-assistant"
            key={block.id}
            id={`mobile-answer-${block.id}`}
          >
            {renderText(block.text)}
          </article>
        ))}
      {loaded && !historyPaused && !items.length && !unread.length && !writing.length && !question && (
        <p className="conversation-notice">
          {cursor ? "이 구간에는 대화가 없습니다." : "아직 대화가 없습니다."}
        </p>
      )}
    </div>
  );
}

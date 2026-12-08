import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  MessageCircle,
  Send,
  X,
  CornerDownLeft,
  List,
  Plus,
  Trash2,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { providerName } from "../shared/agent-provider";
import {
  SIDE_QUESTION_LIMIT,
  sideChatTitle,
  sideTranscript,
  type SideBinding,
  type SideChat,
} from "../shared/side-question";
import "./terminal-side-chat.css";

/** The server keeps side chats; the panel only shows and edits them. */
export interface SideChatClient {
  list(signal: AbortSignal): Promise<SideChat[]>;
  send(text: string, chatId?: string): Promise<SideChat>;
  cancel(chatId: string): Promise<SideChat>;
  remove(chatId: string): Promise<void>;
}

// View state that must outlive a remount of the pane (a changed parent
// session, a brief disconnect or a moved terminal), kept per terminal.
type Memory = {
  open: boolean;
  chatId?: string;
  fresh: boolean;
  drafts: Map<string, string>;
  unread: Set<string>;
  dismissed: Map<string, number>;
};
const memories = new Map<string, Memory>();
function memoryFor(scope: string) {
  let memory = memories.get(scope);
  if (!memory) {
    memory = {
      open: false,
      fresh: false,
      drafts: new Map(),
      unread: new Set(),
      dismissed: new Map(),
    };
    memories.set(scope, memory);
  }
  return memory;
}
// The panel's size is one choice for every terminal. It grows up and to the
// left from its corner above the terminal footer.
type PanelSize = { width: number; height: number };
const SIZE_KEY = "harbor.sideChatSize";
const WIDE_KEY = "harbor.sideChatWide";
const SIZE_DEFAULT: PanelSize = { width: 440, height: 540 };
const SIZE_MIN: PanelSize = { width: 300, height: 280 };
function savedSize(): PanelSize {
  try {
    const value = JSON.parse(localStorage.getItem(SIZE_KEY) || "null");
    if (Number.isFinite(value?.width) && Number.isFinite(value?.height))
      return {
        width: Math.max(SIZE_MIN.width, Math.round(value.width)),
        height: Math.max(SIZE_MIN.height, Math.round(value.height)),
      };
  } catch {
    /* an unreadable choice falls back to the default */
  }
  return SIZE_DEFAULT;
}
function store(key: string, value: string | undefined) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* the size still applies until the window closes */
  }
}
const newest = (chats: SideChat[]) =>
  [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
function when(time: number) {
  const date = new Date(time),
    now = new Date();
  const minutes = Math.floor((now.getTime() - time) / 60000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return minutes + "분 전";
  if (date.toDateString() === now.toDateString())
    return date.toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  return date.getMonth() + 1 + "월 " + date.getDate() + "일";
}

export function TerminalSideChat({
  scope,
  binding,
  client,
  insert,
  renderAnswer,
  disabled = false,
  active = true,
}: {
  scope: string;
  binding: SideBinding;
  client: SideChatClient;
  disabled?: boolean;
  active?: boolean;
  insert: (text: string) => void;
  renderAnswer: (text: string) => ReactNode;
}) {
  const memory = useMemo(() => memoryFor(scope), [scope]);
  const clientRef = useRef(client);
  clientRef.current = client;
  const [open, setOpenState] = useState(memory.open);
  const [chats, setChats] = useState<SideChat[]>();
  const [chatId, setChatId] = useState(memory.chatId);
  const [fresh, setFresh] = useState(memory.fresh);
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraftState] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const [, rerender] = useState(0);
  const [size, setSizeState] = useState(savedSize);
  const [wide, setWideState] = useState(() => {
    try {
      return localStorage.getItem(WIDE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const input = useRef<HTMLTextAreaElement>(null),
    log = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLElement>(null),
    launcher = useRef<HTMLButtonElement>(null);
  const chatsRef = useRef<SideChat[] | undefined>(undefined);
  const viewing = useRef<string | undefined>(undefined);
  const sequence = useRef(0);

  const selected = chatId
    ? chats?.find((chat) => chat.id === chatId)
    : fresh
      ? undefined
      : chats?.[0];
  const key = selected?.id || "";
  viewing.current = open && !listOpen ? selected?.id : undefined;

  function setOpen(value: boolean) {
    memory.open = value;
    setOpenState(value);
  }
  function select(id: string | undefined, startNew = false) {
    memory.chatId = id;
    memory.fresh = startNew;
    setChatId(id);
    setFresh(startNew);
  }
  function setDraft(value: string, forKey = key) {
    if (value) memory.drafts.set(forKey, value);
    else memory.drafts.delete(forKey);
    if (forKey === key) setDraftState(value);
  }
  function apply(list: SideChat[]) {
    const previous = chatsRef.current;
    // A reply that finished out of sight is marked until it is read.
    for (const chat of list) {
      const before = previous?.find((item) => item.id === chat.id);
      if (before?.pending && !chat.pending && viewing.current !== chat.id)
        memory.unread.add(chat.id);
    }
    for (const id of memory.unread)
      if (!list.some((chat) => chat.id === id)) memory.unread.delete(id);
    chatsRef.current = newest(list);
    setChats(chatsRef.current);
  }
  function upsert(chat: SideChat) {
    // A list fetched before this change must not undo it.
    sequence.current++;
    apply([
      chat,
      ...(chatsRef.current || []).filter((item) => item.id !== chat.id),
    ]);
  }

  const refresh = useCallback(async () => {
    const turn = ++sequence.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const list = await clientRef.current.list(controller.signal);
      if (turn === sequence.current) apply(list);
    } catch {
      /* the next poll or action shows a lasting failure */
    } finally {
      clearTimeout(timer);
    }
    // apply reads refs only, so the callback stays stable for the poll.
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);
  const anyPending = !!chats?.some((chat) => chat.pending);
  useEffect(() => {
    if (!open && !anyPending) return;
    if (open) void refresh();
    const timer = setInterval(() => void refresh(), anyPending ? 1000 : 5000);
    return () => clearInterval(timer);
  }, [open, anyPending, refresh]);

  // A remembered chat that was deleted elsewhere falls back to the newest one.
  useEffect(() => {
    if (chats && chatId && !chats.some((chat) => chat.id === chatId))
      select(undefined);
  }, [chats, chatId]);
  useEffect(() => {
    setDraftState(memory.drafts.get(key) || "");
  }, [key, memory]);
  useEffect(() => {
    if (open && !listOpen && selected && memory.unread.delete(selected.id))
      rerender((n) => n + 1);
  }, [open, listOpen, selected, memory]);
  useEffect(() => {
    if (open && !listOpen) input.current?.focus();
  }, [open, listOpen, key]);
  // The log follows new content only while the reader is at its bottom.
  // A pending reply is polled every second, and each poll must not pull a
  // reader who scrolled up back down. Opening a chat or sending starts at
  // the bottom again. Whether the reader was at the bottom is measured
  // against the content they last saw, not left to scroll events.
  const toBottom = useRef(true);
  const placed = useRef<string>(undefined);
  const seen = useRef(0);
  useEffect(() => {
    const view = log.current;
    if (!open || !view) {
      placed.current = undefined;
      return;
    }
    if (placed.current !== key) {
      placed.current = key;
      toBottom.current = true;
    }
    if (toBottom.current || view.scrollTop + view.clientHeight >= seen.current - 24)
      view.scrollTop = view.scrollHeight;
    toBottom.current = false;
    seen.current = view.scrollHeight;
  }, [open, listOpen, key, selected, error]);
  /** The log shows its end; a resize keeps it there. */
  const atEnd = () => {
    const view = log.current;
    return !!view && view.scrollHeight - view.scrollTop - view.clientHeight < 24;
  };
  const hold = useRef(false);
  useLayoutEffect(() => {
    const view = log.current;
    if (!view) return;
    if (hold.current) view.scrollTop = view.scrollHeight;
    hold.current = false;
    // A new width rewraps the text; later polls compare with this height.
    seen.current = view.scrollHeight;
  }, [size, wide]);

  function setWide(value: boolean) {
    store(WIDE_KEY, value ? "1" : undefined);
    setWideState(value);
  }
  function setSize(value: PanelSize) {
    store(SIZE_KEY, JSON.stringify(value));
    setSizeState(value);
  }
  /** The largest size that keeps the panel inside its terminal (or window). */
  function limits() {
    const section = panel.current;
    if (!section) return SIZE_DEFAULT;
    const box = section.getBoundingClientRect();
    const parent = section.parentElement;
    const outer =
      parent && parent !== document.body
        ? parent.getBoundingClientRect()
        : { left: 0, top: 0 };
    return {
      width: Math.max(SIZE_MIN.width, Math.floor(box.right - outer.left - 8)),
      height: Math.max(SIZE_MIN.height, Math.floor(box.bottom - outer.top - 8)),
    };
  }
  const fit = (value: PanelSize, limit = limits()): PanelSize => ({
    width: Math.round(
      Math.min(limit.width, Math.max(SIZE_MIN.width, value.width)),
    ),
    height: Math.round(
      Math.min(limit.height, Math.max(SIZE_MIN.height, value.height)),
    ),
  });
  function startResize(
    event: ReactPointerEvent<HTMLElement>,
    edge: "top" | "left" | "corner",
  ) {
    const section = panel.current;
    if (event.button !== 0 || !section) return;
    event.preventDefault();
    const grip = event.currentTarget;
    const box = section.getBoundingClientRect();
    const limit = limits();
    const from = { width: box.width, height: box.height };
    const startX = event.clientX,
      startY = event.clientY;
    const stick = atEnd();
    const next = (e: PointerEvent) =>
      fit(
        {
          width: edge === "top" ? from.width : from.width + startX - e.clientX,
          height: edge === "left" ? from.height : from.height + startY - e.clientY,
        },
        limit,
      );
    grip.setPointerCapture(event.pointerId);
    section.dataset.resizing = "";
    // A press without a drag changes nothing.
    let moved = false;
    // The panel follows the pointer directly; the chat renders once at the end.
    const move = (e: PointerEvent) => {
      if (!moved) {
        if (Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) < 3) return;
        moved = true;
        // Dragging a widened panel starts from the size it shows.
        if (wide) {
          section.classList.remove("is-wide");
          setWide(false);
        }
      }
      const value = next(e);
      section.style.setProperty("--side-chat-width", value.width + "px");
      section.style.setProperty("--side-chat-height", value.height + "px");
      if (stick && log.current) log.current.scrollTop = log.current.scrollHeight;
    };
    const end = (e: PointerEvent) => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      delete section.dataset.resizing;
      if (!moved) return;
      move(e);
      hold.current = stick;
      setSize(next(e));
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  }
  function resetSize() {
    hold.current = atEnd();
    setWide(false);
    setSize(SIZE_DEFAULT);
  }

  const name = providerName(binding.provider);
  function close() {
    // Closing only hides the panel; a pending reply keeps running on the server.
    setError("");
    setConfirm(undefined);
    setListOpen(false);
    setOpen(false);
  }
  function startNew() {
    select(undefined, true);
    setError("");
    setConfirm(undefined);
    setListOpen(false);
  }
  async function send(text: string, retry = false) {
    if (busy || disabled || !text.trim() || selected?.pending) return;
    const from = key;
    setBusy(true);
    setError("");
    toBottom.current = true;
    if (!retry) setDraft("", from);
    try {
      const chat = await clientRef.current.send(text, selected?.id);
      upsert(chat);
      select(chat.id);
    } catch (cause) {
      if (!retry) setDraft(text, from);
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel(id: string) {
    setBusy(true);
    try {
      upsert(await clientRef.current.cancel(id));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await clientRef.current.remove(id);
      memory.drafts.delete(id);
      memory.unread.delete(id);
      sequence.current++;
      apply((chatsRef.current || []).filter((chat) => chat.id !== id));
      if (selected?.id === id) select(undefined);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setConfirm(undefined);
      setBusy(false);
    }
  }

  const count = chats?.length || 0;
  const unread = memory.unread.size > 0;
  const failed =
    selected?.failed &&
    memory.dismissed.get(selected.id) !== selected.failed.at
      ? selected.failed
      : undefined;
  return (
    <>
      <button
        type="button"
        ref={launcher}
        className="terminal-footer-button side-chat-launch"
        aria-expanded={open}
        data-state={anyPending ? "pending" : unread ? "unread" : undefined}
        title={
          anyPending
            ? "옆 대화 답변 중"
            : unread
              ? "옆 대화에 새 답변이 있습니다."
              : count
                ? `옆 대화 ${count}개`
                : undefined
        }
        onClick={() => (open ? close() : setOpen(true))}
      >
        <MessageCircle size={15} />옆 대화
        {count > 0 && (
          <span className="side-chat-launch-count" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
      {active &&
        open &&
        createPortal(
          <section
            role="dialog"
            aria-label="옆 대화"
            ref={panel}
            className={`terminal-side-chat${wide ? " is-wide" : ""}`}
            style={
              {
                "--side-chat-width": size.width + "px",
                "--side-chat-height": size.height + "px",
              } as CSSProperties
            }
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (listOpen) setListOpen(false);
                else close();
              }
            }}
          >
            <div
              className="side-chat-grip"
              data-edge="top"
              aria-hidden="true"
              onPointerDown={(e) => startResize(e, "top")}
              onDoubleClick={resetSize}
            />
            <div
              className="side-chat-grip"
              data-edge="left"
              aria-hidden="true"
              onPointerDown={(e) => startResize(e, "left")}
              onDoubleClick={resetSize}
            />
            <div
              className="side-chat-grip"
              data-edge="corner"
              role="separator"
              aria-label="옆 대화 크기"
              aria-valuetext={`너비 ${size.width}px, 높이 ${size.height}px`}
              tabIndex={0}
              title="끌어서 크기 조절 · 두 번 누르면 기본 크기"
              onPointerDown={(e) => startResize(e, "corner")}
              onDoubleClick={resetSize}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 80 : 20;
                const change: Partial<Record<string, [number, number]>> = {
                  ArrowLeft: [step, 0],
                  ArrowRight: [-step, 0],
                  ArrowUp: [0, step],
                  ArrowDown: [0, -step],
                };
                if (e.key === "Home") {
                  e.preventDefault();
                  resetSize();
                  return;
                }
                const delta = change[e.key];
                const section = panel.current;
                if (!delta || !section) return;
                e.preventDefault();
                const box = section.getBoundingClientRect();
                hold.current = atEnd();
                setWide(false);
                setSize(
                  fit({
                    width: box.width + delta[0],
                    height: box.height + delta[1],
                  }),
                );
              }}
            />
            <header>
              <MessageCircle size={17} />
              <strong>옆 대화</strong>
              <small>
                {name}
                {selected?.model && " · " + selected.model}
              </small>
              <button
                type="button"
                aria-label="옆 대화 목록"
                title="옆 대화 목록"
                aria-pressed={listOpen}
                onClick={() => {
                  setConfirm(undefined);
                  setListOpen((value) => !value);
                }}
              >
                <List size={17} />
                {count > 0 && (
                  <span className="side-chat-count" aria-hidden="true">
                    {count}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label="새 옆 대화"
                title="새 옆 대화"
                onClick={startNew}
              >
                <Plus size={17} />
              </button>
              <button
                type="button"
                aria-label={wide ? "옆 대화 원래 크기로" : "옆 대화 크게 보기"}
                title={wide ? "원래 크기로" : "크게 보기"}
                aria-pressed={wide}
                onClick={() => {
                  hold.current = atEnd();
                  setWide(!wide);
                }}
              >
                {wide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
              <button type="button" aria-label="옆 대화 닫기" onClick={close}>
                <X size={17} />
              </button>
            </header>
            {listOpen ? (
              <div
                className="side-chat-list"
                role="list"
                aria-label="옆 대화 목록"
              >
                <button
                  type="button"
                  className="side-chat-new"
                  onClick={startNew}
                >
                  <Plus size={15} />새 옆 대화
                </button>
                {!count && <p>아직 옆 대화가 없습니다.</p>}
                {chats?.map((chat) => {
                  const title = sideChatTitle(chat);
                  return (
                    <div
                      role="listitem"
                      key={chat.id}
                      className="side-chat-item"
                      data-current={chat.id === selected?.id || undefined}
                      data-unread={memory.unread.has(chat.id) || undefined}
                    >
                      <button
                        type="button"
                        className="side-chat-pick"
                        aria-current={chat.id === selected?.id || undefined}
                        onClick={() => {
                          select(chat.id);
                          setError("");
                          setListOpen(false);
                        }}
                      >
                        <span>{title}</span>
                        <small>
                          {chat.pending
                            ? "답변 중…"
                            : chat.failed
                              ? "보내지 못함"
                              : memory.unread.has(chat.id)
                                ? "새 답변"
                                : `질문 ${chat.messages.filter((m) => m.role === "user").length}개 · ${when(chat.updatedAt)}`}
                        </small>
                      </button>
                      {confirm === chat.id ? (
                        <span className="side-chat-confirm">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void remove(chat.id)}
                          >
                            지우기
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirm(undefined)}
                          >
                            그대로 두기
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          aria-label={`'${title}' 옆 대화 지우기`}
                          title="지우기"
                          onClick={() => setConfirm(chat.id)}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="side-chat-log" role="log" ref={log}>
                  {!selected?.messages.length && !selected?.pending && !failed && (
                    <p>
                      {binding.sessionId
                        ? "본 대화의 최근 기록을 참고합니다."
                        : "최근 터미널 출력에서 문맥을 확인합니다."}
                    </p>
                  )}
                  {selected?.messages.map((m, i) => (
                    <article
                      key={i}
                      data-speaker={m.role}
                      aria-label={m.role === "user" ? "나" : name}
                    >
                      {m.role === "user" ? m.text : renderAnswer(m.text)}
                    </article>
                  ))}
                  {selected?.pending && (
                    <>
                      <article data-speaker="user">{selected.pending.text}</article>
                      <div className="side-chat-pending">
                        <small role="status">{name} 답변 중…</small>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void cancel(selected.id)}
                        >
                          취소
                        </button>
                      </div>
                    </>
                  )}
                  {failed && selected && (
                    <>
                      <article data-speaker="user" data-failed="true">
                        {failed.text}
                      </article>
                      <div className="side-chat-failed">
                        <small>{failed.error}</small>
                        <span>
                          <button
                            type="button"
                            disabled={busy || disabled}
                            onClick={() => void send(failed.text, true)}
                          >
                            다시 보내기
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              memory.dismissed.set(selected.id, failed.at);
                              setDraft(failed.text);
                              input.current?.focus();
                            }}
                          >
                            입력창으로
                          </button>
                        </span>
                      </div>
                    </>
                  )}
                </div>
                {selected?.contextMissing && (
                  <small>본 대화 문맥을 읽을 수 없어 옆 대화만 참고했습니다.</small>
                )}
                {error && <p role="alert">{error}</p>}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send(draft);
                  }}
                >
                  <textarea
                    aria-label="옆 질문"
                    placeholder={selected ? "이어서 묻기…" : "옆 질문…"}
                    ref={input}
                    value={draft}
                    rows={2}
                    maxLength={SIDE_QUESTION_LIMIT}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.nativeEvent.keyCode !== 229
                      ) {
                        e.preventDefault();
                        void send(draft);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    aria-label="옆 질문 보내기"
                    disabled={
                      disabled || busy || !!selected?.pending || !draft.trim()
                    }
                  >
                    <Send size={16} />
                  </button>
                </form>
                <footer>
                  <button
                    type="button"
                    disabled={
                      !selected?.messages.length || !!selected.pending || disabled
                    }
                    onClick={() => {
                      if (!selected) return;
                      try {
                        insert(sideTranscript(selected.messages, selected.provider));
                        close();
                      } catch (cause) {
                        setError((cause as Error).message);
                      }
                    }}
                  >
                    <CornerDownLeft size={15} />본 대화에 넣기
                  </button>
                </footer>
              </>
            )}
          </section>,
          launcher.current?.closest(".terminal-instance") || document.body,
        )}
    </>
  );
}

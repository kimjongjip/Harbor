import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, TerminalSquare } from "lucide-react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../../shared/types";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import { codexQueue } from "../../shared/codex-queue";
import { agyPickerPanel, nativeChoiceDialog } from "../terminal-native-chrome";
import type { LiveDraft, LiveDrafts } from "../live-drafts";
import { MobileConversation, itemKey, type Item } from "./MobileConversation";
import { useChatPlace } from "./chat-place";
import { liveActivityLines } from "./live-activity";
import {
  WritingScreen,
  sameQuestions,
  sameTexts,
  savedChat,
  type ScreenQuestion,
  type ScreenText,
} from "./live-writing";
import { openQuestions, type OpenQuestion } from "./ai-questions";
import type { SentMessage } from "./sent-messages";
import { agentWaits, agentWorks, turnOver } from "./session-activity";

/** Between two looks at the screen: when there is little to see, and while a
 * text grows on it. */
const lookMs = { calm: 250, writing: 120 };
/** A CLI paints a frame in parts. Its end can get lost. */
const paintMs = 500;
/** The record of the last text follows the end of the turn. */
const recordMs = 15_000;

/** The phone's reading view of an AI session: the saved conversation as a
 * chat, then the text the AI is writing, with a small card for live work or a
 * question the CLI is asking. It renders one way only, so the view never flips
 * between a typeset answer and terminal rows. The terminal mirror keeps running
 * for the other view. */
export function MobileChatView({
  terminal,
  term,
  active,
  blocks,
  revision,
  latest,
  sent,
  onSaved,
  drafts,
  renderText,
  onOpenTerminal,
  onQuestions,
  onAnswer,
}: {
  terminal: TerminalInfo;
  term?: Terminal;
  active: boolean;
  blocks: RichTerminalBlock[];
  /** Bumped to re-read history at once (a sent prompt, a finished turn). */
  revision: number;
  /** Bumped to jump to the newest message. */
  latest: number;
  /** Sent from this phone, and perhaps not saved yet. */
  sent: SentMessage[];
  onSaved(ids: string[]): void;
  /** What Claude is writing. Its screen has a text only when all is written. */
  drafts: LiveDrafts;
  renderText(text: string): ReactNode;
  onOpenTerminal(): void;
  /** What the AI asked while it goes on, and nobody has answered. */
  onQuestions(questions: OpenQuestion[]): void;
  /** Given when what the CLI waits for can be answered below the chat. */
  onAnswer?: () => void;
}) {
  const { scroller, content, following, atBottom, keepPlace, moving, toNewest } = useChatPlace();
  const [live, setLive] = useState<string[]>([]);
  const [choice, setChoice] = useState(false);
  // The newest saved message, and what the AI has not read yet.
  const [last, setLast] = useState<{ origin?: string; turnStatus?: string }>();
  const [unread, setUnread] = useState<string[]>([]);
  // Claude's hooks say nothing of Esc, but its record does.
  const stopped = last?.origin === "interrupt" && !terminal.screenWorking;
  const working = agentWorks(terminal) && !stopped;
  const waiting = agentWaits(terminal);
  // The last answer is saved just after the turn ends. The card stays until
  // it is here, so the chat does not drop by a card and jump back up.
  const [before, setBefore] = useState(working);
  const [begun, setBegun] = useState(last);
  const [ending, setEnding] = useState(false);
  if (before !== working) {
    setBefore(working);
    if (working) setBegun(last);
    // The CLI's screen says so after its hook: the answer can be here already.
    setEnding(before && (last === begun || !turnOver(last)));
  }
  useEffect(() => {
    if (!ending) return;
    const timer = setTimeout(() => setEnding(false), 2500);
    return () => clearTimeout(timer);
  }, [ending]);
  const sessionId = terminal.agentSessionId || terminal.resumeThreadId;
  const answers = useMemo(() => new Map(blocks.map((block) => [block.id, block.text])), [blocks]);
  // A text is on display from its first words: as Claude writes it, or as the
  // screen of Codex shows it.
  const [items, setItems] = useState<Item[]>();
  const chat = useMemo(() => items && savedChat(items, itemKey), [items]);
  const questions = useMemo(() => openQuestions(items ?? [], sent), [items, sent]);
  const tellQuestions = useRef(onQuestions);
  tellQuestions.current = onQuestions;
  useEffect(() => tellQuestions.current(questions), [questions]);
  const [recording, setRecording] = useState(working);
  if (working && !recording) setRecording(true);
  useEffect(() => {
    if (working || !recording) return;
    const timer = setTimeout(() => setRecording(false), recordMs);
    return () => clearTimeout(timer);
  }, [working, recording]);
  const [drawn, setDrawn] = useState<readonly ScreenText[]>([]);
  const [asked, setAsked] = useState<ScreenQuestion>();
  const [listed, setListed] = useState<readonly ScreenQuestion[]>([]);
  const [drafted, setDrafted] = useState<readonly LiveDraft[]>([]);
  const latestRead = useRef(() => {});
  const seen = useRef({
    chat,
    recording,
    answers,
    unread,
    blocks,
    sessionId,
    kind: terminal.agentKind,
  });
  seen.current = { chat, recording, answers, unread, blocks, sessionId, kind: terminal.agentKind };
  // Read the mirror for the live card and for a CLI choice dialog.
  useEffect(() => {
    if (!term || !active) return;
    const screen = new WritingScreen(term);
    let timer: ReturnType<typeof setTimeout> | undefined,
      due = Infinity,
      painting: number | undefined,
      wait = lookMs.calm;
    const soon = (ms: number) => {
      const at = performance.now() + ms;
      if (timer && due <= at) return;
      clearTimeout(timer);
      due = at;
      timer = setTimeout(() => read(), ms);
    };
    const read = (painted = false) => {
      clearTimeout(timer);
      timer = undefined;
      const now = performance.now();
      if (!painted && term.modes.synchronizedOutputMode && now - (painting ??= now) < paintMs)
        return soon(40);
      painting = undefined;
      const { chat, recording, answers, unread, blocks, kind } = seen.current,
        { lines, work, texts, question, queued, again } = screen.read(
          recording ? chat : undefined,
          blocks,
          kind,
        );
      // What Codex asks while it goes on is answered below the chat.
      setChoice((nativeChoiceDialog(lines) && !codexQueue(lines).panel) || agyPickerPanel(lines));
      setLive((old) => {
        const next = liveActivityLines(work, undefined, answers, unread);
        return old.length === next.length && old.every((line, i) => line === next[i]) ? old : next;
      });
      wait = texts.length ? lookMs.writing : lookMs.calm;
      // A page in motion is left alone; its reader comes to the text later.
      if (moving()) return soon(200);
      setAsked(question);
      setListed((old) => (sameQuestions(old, queued) ? old : queued));
      setDrawn((old) => (sameTexts(old, texts) ? old : texts));
      if (again) soon(again);
    };
    latestRead.current = () => read();
    read();
    const listener = term.onWriteParsed(() => soon(wait));
    // On a slow phone one frame follows the other. Between two of them the
    // screen is whole.
    const frames = term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (painting !== undefined && params.includes(2026)) read(true);
      return false;
    });
    return () => {
      latestRead.current = () => {};
      listener.dispose();
      frames.dispose();
      clearTimeout(timer);
      screen.dispose();
    };
  }, [term, active, moving]);
  useEffect(
    () => latestRead.current(),
    [chat, recording, answers, unread, blocks, terminal.agentKind],
  );
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined,
      last = -Infinity;
    const take = () => {
      timer = undefined;
      if (moving()) return void (timer = setTimeout(take, 200));
      last = performance.now();
      setDrafted(drafts.list(sessionId));
    };
    take();
    const stop = drafts.subscribe(() => {
      timer ??= setTimeout(take, Math.max(0, last + lookMs.writing - performance.now()));
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [drafts, sessionId, active, moving]);
  useLayoutEffect(() => keepPlace.current(), [live, choice, working, waiting, ending, asked]);
  useLayoutEffect(() => {
    if (latest) toNewest();
  }, [latest]);
  const toTerminal = (
    <button onClick={onOpenTerminal}>
      <TerminalSquare size={16} /> 터미널에서 보기
    </button>
  );
  const card =
    (choice || waiting) && onAnswer ? (
      <div className="chat-live chat-attention" role="status">
        <p>AI가 답을 기다리고 있습니다.</p>
        <button className="primary" onClick={onAnswer}>
          답하기
        </button>
        {toTerminal}
      </div>
    ) : choice ? (
      <div className="chat-live chat-attention" role="status">
        <p>CLI가 선택을 기다리고 있습니다. 터미널 화면에서 고르세요.</p>
        {toTerminal}
      </div>
    ) : working || (ending && !waiting && !stopped) ? (
      <div className="chat-live" role="status" aria-label="작업 중">
        <header>
          <span className="chat-live-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          작업 중
        </header>
        {live.map((line, i) => (
          <div className="chat-live-line" key={i}>
            {line}
          </div>
        ))}
      </div>
    ) : waiting ? (
      <div className="chat-live chat-attention" role="status">
        <p>입력이나 승인을 기다리고 있습니다.</p>
        {toTerminal}
      </div>
    ) : null;
  return (
    <div className="chat-stage">
      <div className="chat-scroll" ref={scroller} aria-label="대화">
        <div className="chat-content" ref={content}>
          <MobileConversation
            terminalId={terminal.id}
            sessionId={sessionId}
            active={active}
            blocks={blocks}
            answerId=""
            revision={revision}
            scroller={scroller}
            following={following}
            renderText={renderText}
            // AgY tells no state: its record does.
            pollMs={
              agentWorks(terminal) || (!terminal.agentState && last?.turnStatus === "inProgress")
                ? 3000
                : 10000
            }
            sent={sent}
            // A record tells of the end late, so a CLI without a state gets longer.
            sentFor={
              working || waiting || (!terminal.agentState && !turnOver(last))
                ? undefined
                : terminal.agentState
                  ? 12_000
                  : 120_000
            }
            onSaved={onSaved}
            drafts={drafts}
            drafted={drafted}
            drawn={drawn}
            asked={asked}
            listed={listed}
            working={working}
            onRendered={(chat) => {
              // Not without need: React would apply it after the card's start.
              if (ending && chat.ended) setEnding(false);
              setLast(chat.last);
              setItems(chat.items);
              setUnread((old) =>
                old.length === chat.unread.length && old.every((text, i) => text === chat.unread[i])
                  ? old
                  : chat.unread,
              );
              keepPlace.current();
            }}
          />
          {card}
        </div>
      </div>
      {!atBottom && (
        <button className="jump-latest chat-jump" aria-label="맨 아래로" onClick={toNewest}>
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
}

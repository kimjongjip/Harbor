import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, TerminalSquare } from "lucide-react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../../shared/types";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import { agyPickerPanel, nativeChoiceDialog } from "../terminal-native-chrome";
import { MobileConversation } from "./MobileConversation";
import { liveActivityLines } from "./live-activity";
import type { SentMessage } from "./sent-messages";
import { agentWaits, agentWorks, turnOver } from "./session-activity";

function screenLines(term: Terminal) {
  const buffer = term.buffer.active;
  return Array.from(
    { length: term.rows },
    (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "",
  );
}

/** The phone's reading view of an AI session: the saved conversation as a
 * chat, with a small card for live work or a question the CLI is asking.
 * It renders one way only, so the view never flips between a typeset answer
 * and terminal rows. The terminal mirror keeps running for the other view. */
export function MobileChatView({
  terminal,
  term,
  active,
  blocks,
  revision,
  latest,
  sent,
  onSaved,
  renderText,
  onOpenTerminal,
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
  renderText(text: string): ReactNode;
  onOpenTerminal(): void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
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
  const answers = useMemo(
    () => new Map(blocks.map((block) => [block.id, block.text])),
    [blocks],
  );
  // Read the mirror for the live card and for a CLI choice dialog.
  useEffect(() => {
    if (!term || !active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      timer = undefined;
      const lines = screenLines(term);
      setChoice(nativeChoiceDialog(lines) || agyPickerPanel(lines));
      setLive((old) => {
        const next = liveActivityLines(lines, undefined, answers, unread);
        return old.length === next.length && old.every((line, i) => line === next[i])
          ? old
          : next;
      });
    };
    read();
    const listener = term.onWriteParsed(() => {
      if (!timer) timer = setTimeout(read, 250);
    });
    return () => {
      listener.dispose();
      clearTimeout(timer);
    };
  }, [term, active, answers, unread]);
  // The scroller is column-reverse: scrollTop 0 is the newest line and older
  // pages grow above without moving anything, so following the bottom and
  // loading history need no script (iOS Safari has no scroll anchoring, and
  // scripted scrolling fights its momentum). Only growth below a reader who
  // scrolled up, such as an answer that is still arriving, is offset here.
  const anchor = useRef<{ key: string; top: number } | undefined>(undefined);
  // Runs in the same step as a DOM change (layout effects below and in the
  // conversation), so no frame is painted with the text shifted; the
  // ResizeObserver covers other size changes such as fonts and images.
  const keepPlace = useRef(() => {});
  useLayoutEffect(() => {
    const node = scroller.current,
      body = content.current;
    if (!node || !body) return;
    const record = () => {
      const box = node.getBoundingClientRect();
      const first = [
        ...node.querySelectorAll<HTMLElement>("[data-message-key]"),
      ].find((el) => el.getBoundingClientRect().bottom > box.top + 1);
      anchor.current = first && {
        key: first.dataset.messageKey!,
        top: first.getBoundingClientRect().top - box.top,
      };
    };
    const scroll = () => {
      const bottom = -node.scrollTop < 32;
      following.current = bottom;
      setAtBottom(bottom);
      record();
    };
    const keep = () => {
      const saved = anchor.current;
      if (!following.current && saved) {
        const box = node.getBoundingClientRect();
        const same = [
          ...node.querySelectorAll<HTMLElement>("[data-message-key]"),
        ].find((el) => el.dataset.messageKey === saved.key);
        const moved = same
          ? same.getBoundingClientRect().top - box.top - saved.top
          : 0;
        if (Math.abs(moved) >= 1) node.scrollTop += moved;
      }
      record();
    };
    keepPlace.current = keep;
    node.addEventListener("scroll", scroll, { passive: true });
    const observer = new ResizeObserver(keep);
    observer.observe(node);
    observer.observe(body);
    return () => {
      keepPlace.current = () => {};
      node.removeEventListener("scroll", scroll);
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => keepPlace.current(), [live, choice, working, waiting, ending]);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !latest) return;
    following.current = true;
    setAtBottom(true);
    node.scrollTop = 0;
  }, [latest]);
  const card = choice ? (
    <div className="chat-live chat-attention" role="status">
      <p>CLI가 선택을 기다리고 있습니다. 터미널 화면에서 고르세요.</p>
      <button onClick={onOpenTerminal}>
        <TerminalSquare size={16} /> 터미널에서 보기
      </button>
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
      <button onClick={onOpenTerminal}>
        <TerminalSquare size={16} /> 터미널에서 보기
      </button>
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
            pollMs={agentWorks(terminal) ? 3000 : 10000}
            sent={sent}
            // A record tells of the end late, so a CLI without a state gets longer.
            sentFor={
              working || waiting || (!terminal.agentState && !turnOver(last))
                ? undefined
                : terminal.agentState ? 12_000 : 120_000
            }
            onSaved={onSaved}
            onRendered={(chat) => {
              // Not without need: React would apply it after the card's start.
              if (ending && chat.ended) setEnding(false);
              setLast(chat.last);
              setUnread((old) =>
                old.length === chat.unread.length && old.every((text, i) => text === chat.unread[i]) ? old : chat.unread,
              );
              keepPlace.current();
            }}
          />
          {card}
        </div>
      </div>
      {!atBottom && (
        <button
          className="jump-latest chat-jump"
          aria-label="맨 아래로"
          onClick={() => {
            const node = scroller.current;
            if (!node) return;
            following.current = true;
            setAtBottom(true);
            node.scrollTop = 0;
          }}
        >
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
}

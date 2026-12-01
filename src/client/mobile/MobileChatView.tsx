import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, TerminalSquare } from "lucide-react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../../shared/types";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import { nativeChoiceDialog } from "../terminal-native-chrome";
import { MobileConversation } from "./MobileConversation";
import { liveActivityLines } from "./live-activity";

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
  renderText(text: string): ReactNode;
  onOpenTerminal(): void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [live, setLive] = useState<string[]>([]);
  const [choice, setChoice] = useState(false);
  const working = terminal.agentState === "working";
  const waiting = terminal.agentState === "waiting";
  const sessionId = terminal.agentSessionId || terminal.resumeThreadId;
  // Read the mirror for the live card and for a CLI choice dialog.
  useEffect(() => {
    if (!term || !active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      timer = undefined;
      const lines = screenLines(term);
      setChoice(nativeChoiceDialog(lines));
      setLive((old) => {
        const next = liveActivityLines(lines);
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
  }, [term, active]);
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const scroll = () => {
      const bottom = node.scrollHeight - node.clientHeight - node.scrollTop < 32;
      following.current = bottom;
      setAtBottom(bottom);
    };
    node.addEventListener("scroll", scroll, { passive: true });
    return () => node.removeEventListener("scroll", scroll);
  }, []);
  // Rotation, the keyboard and new content change the height; stay at the
  // newest line while following, otherwise keep the reader where they were.
  useLayoutEffect(() => {
    const node = scroller.current,
      body = content.current;
    if (!node || !body) return;
    const stick = () => {
      if (following.current) node.scrollTop = node.scrollHeight;
    };
    const observer = new ResizeObserver(stick);
    observer.observe(node);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !latest) return;
    following.current = true;
    setAtBottom(true);
    node.scrollTop = node.scrollHeight;
  }, [latest]);
  const card = choice ? (
    <div className="chat-live chat-attention" role="status">
      <p>CLI가 선택을 기다리고 있습니다. 터미널 화면에서 고르세요.</p>
      <button onClick={onOpenTerminal}>
        <TerminalSquare size={16} /> 터미널에서 보기
      </button>
    </div>
  ) : working ? (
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
            pollMs={working ? 3000 : 10000}
          />
          {card}
        </div>
      </div>
      {!atBottom && (
        <button
          className="jump-latest"
          onClick={() => {
            const node = scroller.current;
            if (!node) return;
            following.current = true;
            setAtBottom(true);
            node.scrollTop = node.scrollHeight;
          }}
        >
          <ArrowDown size={16} />
          맨 아래로
        </button>
      )}
    </div>
  );
}

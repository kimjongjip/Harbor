import {
  memo,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Terminal } from "@xterm/xterm";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import { claudeModPanels, projectNativeRow } from "./claude-mod-panels";
import {
  phoneFlowParts,
  trimNativeRow,
  nativeSeparator,
  clipNativeRuns,
  terminalContentEnd,
  type NativeRun,
  type FlowPart,
} from "./terminal-flow";
import { NativeFlowReader } from "../terminal-native-flow";
import {
  nativeChrome,
  nativeInteractiveReplacement,
} from "../terminal-native-chrome";

const PhoneRow = memo(function PhoneRow({
  row,
  line,
  runs,
  start,
  height,
}: {
  row: number;
  line: string;
  runs: NativeRun[];
  start: number;
  height: number;
}) {
  const separator = nativeSeparator(line);
  return (
    <div
      className={`mobile-native-row${separator ? " mobile-native-separator" : ""}`}
      data-native-row={row}
      style={{ minHeight: height, lineHeight: `${height}px` }}
    >
      {!separator &&
        trimNativeRow(clipNativeRuns(runs, start)).map((run, i) => (
          <span key={i} style={run.style}>
            {run.text}
          </span>
        ))}
    </div>
  );
});

interface ReadingSnapshot {
  lines: string[];
  rows: NativeRun[][];
  modLines: string[];
  modRows: NativeRun[][];
  hidden: boolean[];
}

/** A phone reading projection of the unchanged local terminal buffer. */
export function MobileTerminalRich({
  term,
  blocks,
  active,
  updating,
  following,
  hideMods = false,
  preserveModal = false,
  onFlow,
  renderAnswer,
  onOpenChat,
  onMissingAnswer,
}: {
  term?: Terminal;
  blocks: RichTerminalBlock[];
  active: boolean;
  updating: boolean;
  following: boolean;
  hideMods?: boolean;
  preserveModal?: boolean;
  onFlow(node: HTMLElement | null): void;
  renderAnswer(text: string): ReactNode;
  /** Opens the saved conversation; offered where the terminal's own
   * scrollback begins. The saved turns are not repeated above the terminal:
   * its scrollback already shows them, so they appeared twice. */
  onOpenChat?(): void;
  onMissingAnswer?(): void;
}) {
  const [limit, setLimit] = useState(400);
  const [view, setView] = useState({
    lines: [] as string[],
    rows: [] as NativeRun[][],
    hidden: [] as boolean[],
    start: 0,
    width: 0,
    cellHeight: 0,
    fontSize: 14,
    fontFamily: "monospace",
    parts: [] as FlowPart[],
    sourceBlocks: undefined as RichTerminalBlock[] | undefined,
  });
  const prepend = useRef<{ height: number; top: number } | undefined>(
    undefined,
  );
  const frozen = useRef<ReadingSnapshot | undefined>(undefined);
  const projection = useRef(hideMods && !preserveModal);
  const latestBlocks = useRef(blocks);
  latestBlocks.current = blocks;
  const showingAnswer = useRef(false);
  const restoreScroll = useRef<number | undefined>(undefined);
  // A finger on the scroller; kept across effect runs (new output re-runs them).
  const touching = useRef(false);
  const screen = term?.element?.querySelector<HTMLElement>(".xterm-screen");
  const scroller = screen?.closest<HTMLElement>(".terminal-scroll");
  useLayoutEffect(() => {
    setLimit(400);
    frozen.current = undefined;
  }, [term]);
  useLayoutEffect(() => {
    if (following) setLimit(400);
  }, [following]);
  useLayoutEffect(() => {
    if (!term || !screen || !scroller || !active || !updating) return;
    const reader = new NativeFlowReader(term);
    let missingSince = 0,
      syncSince: number | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const capture = (start: number, end: number): ReadingSnapshot => {
      const buffer = term.buffer.active;
      const current = reader.frame();
      const styled = reader.rows(current, start);
      const panels =
        !following || hideMods
          ? claudeModPanels(buffer, term.cols, term.rows)
          : [];
      const result: ReadingSnapshot = {
        lines: [],
        rows: [],
        modLines: [],
        modRows: [],
        hidden: [],
      };
      for (let row = start; row < end; row++) {
        const line = buffer.getLine(row);
        const text = current.lines[row] || "";
        const runs = styled[row - start];
        const masked = panels.some(
          (panel) => row >= panel.top && row < panel.bottom,
        )
          ? projectNativeRow(
              line,
              term.cols,
              row,
              panels,
              term.options.theme || {},
            )
          : undefined;
        result.lines.push(text);
        result.rows.push(runs);
        result.modLines.push(
          masked
            ? masked.runs
                .map((run) => run.text)
                .join("")
                .trimEnd()
            : text,
        );
        result.modRows.push(masked?.runs ?? runs);
        result.hidden.push(masked?.hidden ?? false);
      }
      return result;
    };
    // Pause and capture in the same commit. A delayed animation frame may run
    // after a CLI redraw, even though the phone already shows the paused state.
    if (following) frozen.current = undefined;
    else if (!frozen.current && !term.modes.synchronizedOutputMode)
      frozen.current = capture(0, terminalContentEnd(term.buffer.active));
    const update = () => {
      scheduled = undefined;
      if (document.visibilityState === "hidden") return;
      if (!screen.clientHeight || !scroller.clientHeight) return;
      if (!term.modes.synchronizedOutputMode) syncSince = undefined;
      else syncSince ??= performance.now();
      // The native canvas is hidden on a phone and its paint watchdog may be
      // paused. Do not wait forever for a lost synchronized-output terminator.
      if (syncSince !== undefined && performance.now() - syncSince < 1000) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          schedule();
        }, 60);
        return;
      }
      const buffer = term.buffer.active;
      if (following) frozen.current = undefined;
      else if (!frozen.current)
        frozen.current = capture(0, terminalContentEnd(buffer));
      const snapshot = frozen.current;
      const end = snapshot?.lines.length ?? terminalContentEnd(buffer);
      const start = Math.max(0, end - limit);
      const source = snapshot ?? capture(start, end);
      const offset = snapshot ? start : 0;
      const filtered = hideMods && !preserveModal;
      if (projection.current !== filtered && !following)
        restoreScroll.current = scroller.scrollTop;
      projection.current = filtered;
      const lines = (filtered ? source.modLines : source.lines).slice(offset);
      const sourceRows = (filtered ? source.modRows : source.rows).slice(
        offset,
      );
      const hidden = filtered ? source.hidden.slice(offset) : [];
      // Every screen uses the phone projection, including tool output and code.
      // xterm remains the unchanged ANSI decoder; no PTY resize/input is sent.
      const sourceBlocks = latestBlocks.current,
        parts = phoneFlowParts(lines, sourceBlocks);
      // A split SSH repaint can clear the old marker before drawing its new
      // rows. Keep the last readable frame through that gap; a real control
      // or a stable replacement must still appear without further output.
      if (
        following &&
        showingAnswer.current &&
        !parts.some((p) => p.kind === "answer") &&
        !nativeChrome(lines) &&
        !nativeInteractiveReplacement(lines)
      ) {
        missingSince ||= performance.now();
        const left = 400 - (performance.now() - missingSince);
        if (left > 0) {
          if (!settleTimer)
            settleTimer = setTimeout(() => {
              settleTimer = undefined;
              schedule();
            }, Math.ceil(left));
          return;
        }
      }
      missingSince = 0;
      clearTimeout(settleTimer);
      settleTimer = undefined;
      setView({
        lines,
        rows: sourceRows,
        parts,
        sourceBlocks,
        hidden,
        start,
        width: screen.clientWidth,
        cellHeight: screen.clientHeight / term.rows,
        fontSize: term.options.fontSize || 14,
        fontFamily: term.options.fontFamily || "monospace",
      });
    };
    const schedule = () => {
      if (scheduled === undefined) scheduled = setTimeout(update, 0);
    };
    const output = () => {
      if (!following && frozen.current) return;
      if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          schedule();
        }, 40);
    };
    const listeners = [term.onWriteParsed(output), term.onResize(schedule)];
    const resize = new ResizeObserver(schedule);
    resize.observe(screen);
    resize.observe(scroller);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      clearTimeout(scheduled);
      document.removeEventListener("visibilitychange", schedule);
      clearTimeout(timer);
      clearTimeout(settleTimer);
      resize.disconnect();
      reader.dispose();
      listeners.forEach((listener) => listener.dispose());
    };
  }, [
    term,
    screen,
    scroller,
    active,
    updating,
    following,
    limit,
    hideMods,
    preserveModal,
  ]);
  useLayoutEffect(() => {
    if (!scroller) return;
    if (prepend.current) {
      scroller.scrollTop =
        prepend.current.top + scroller.scrollHeight - prepend.current.height;
      prepend.current = undefined;
    } else if (restoreScroll.current !== undefined) {
      scroller.scrollTop = restoreScroll.current;
    }
    restoreScroll.current = undefined;
  }, [view, scroller]);
  useLayoutEffect(() => {
    if (!active || !updating || !scroller || !view.start) return;
    // Older rows go in above the reader, and the scroll position is corrected
    // in the same commit. iOS keeps a finger's drag and its momentum going
    // across that correction, so made mid-scroll it is lost: the reader is
    // carried to the new top, which loads again, up to the very first row.
    // Grow only once the scroll has come to rest.
    let idle: ReturnType<typeof setTimeout> | undefined;
    const grow = () => {
      idle = undefined;
      if (touching.current || prepend.current || scroller.scrollTop >= 180)
        return;
      prepend.current = {
        height: scroller.scrollHeight,
        top: scroller.scrollTop,
      };
      setLimit((value) => value + 400);
    };
    const more = () => {
      clearTimeout(idle);
      idle = undefined;
      if (touching.current || prepend.current || scroller.scrollTop >= 180)
        return;
      idle = setTimeout(grow, 160);
    };
    const touchStart = () => {
      touching.current = true;
      clearTimeout(idle);
      idle = undefined;
    };
    const touchEnd = () => {
      touching.current = false;
      more();
    };
    scroller.addEventListener("scroll", more, { passive: true });
    scroller.addEventListener("touchstart", touchStart, { passive: true });
    scroller.addEventListener("touchend", touchEnd, { passive: true });
    scroller.addEventListener("touchcancel", touchEnd, { passive: true });
    const frame = requestAnimationFrame(more);
    return () => {
      clearTimeout(idle);
      scroller.removeEventListener("scroll", more);
      scroller.removeEventListener("touchstart", touchStart);
      scroller.removeEventListener("touchend", touchEnd);
      scroller.removeEventListener("touchcancel", touchEnd);
      cancelAnimationFrame(frame);
    };
  }, [active, updating, scroller, view.start]);
  const parts = useMemo(
    () =>
      view.sourceBlocks === blocks
        ? view.parts
        : phoneFlowParts(view.lines, blocks),
    [view, blocks],
  );
  const missing = parts
    .flatMap((p) => (p.kind === "answer" && !p.block ? [p.id] : []))
    .join(",");
  useLayoutEffect(() => {
    showingAnswer.current = parts.some((p) => p.kind === "answer" && !!p.block);
  }, [parts]);
  useLayoutEffect(() => {
    if (missing && active && updating) onMissingAnswer?.();
  }, [missing, active, updating, onMissingAnswer]);
  if (!term || !scroller || !active || !view.width) return null;
  return createPortal(
    <div
      className="mobile-terminal-flow"
      ref={onFlow}
      style={{
        width: "100%",
        fontSize: view.fontSize,
        fontFamily: view.fontFamily,
      }}
    >
      {view.start > 0 ? (
        <div className="mobile-history-more">
          위로 올리면 이전 출력을 불러옵니다
        </div>
      ) : (
        onOpenChat && (
          <div className="mobile-history-start">
            <span>이전 대화는 대화 보기에서 정리된 모습으로 볼 수 있습니다.</span>
            <button onClick={onOpenChat}>대화 보기</button>
          </div>
        )
      )}
      {parts.map((part) =>
        part.kind === "answer" ? (
          <section
            key={part.id}
            className="mobile-rich-reader"
            data-mobile-rich={part.id}
            aria-label="터미널의 완료 답변"
            style={{
              width: "100%",
              fontSize: Math.max(14, view.fontSize + 1),
            }}
          >
            <div className="mobile-rich-body">
              {part.block ? (
                renderAnswer(part.block.text)
              ) : (
                <p className="muted">답변을 불러오는 중입니다…</p>
              )}
            </div>
          </section>
        ) : view.hidden[part.row] ? null : (
          <PhoneRow
            key={`row:${view.start + part.row}`}
            row={view.start + part.row}
            line={view.lines[part.row]}
            runs={view.rows[part.row]}
            start={part.start}
            height={view.cellHeight}
          />
        ),
      )}
    </div>,
    scroller,
  );
}

import {
  Fragment,
  memo,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Terminal } from "@xterm/xterm";
import type { RichTerminalBlock } from "../shared/rich-terminal";
import {
  mobileFlowParts,
  clipNativeRuns,
  nativeSeparator,
  type FlowPart,
  type NativeRun,
} from "./mobile/terminal-flow";
import {
  NativeFlowReader,
  nativeFlowCursorOffset,
  nativeFlowLinkAt,
  type NativeFlowFrame,
} from "./terminal-native-flow";
import {
  agyComposerStart,
  claudeInputBox,
  codexInputRow,
  suggestionsTop,
  claudeWorkTimer,
  codexComposerTop,
  codexEndsAtInput,
  codexPanelStart,
  codexStatusRows,
  nativeChoiceDialog,
  nativeChrome,
  selectedChoiceRow,
} from "./terminal-native-chrome";
import { agyStatusFooter } from "../shared/agy-status-footer";
import { nativeCrewFooter } from "./native-crew-footer";
import { NativeRow } from "./TerminalNativeRow";
import { useNativeRowSpacing } from "./native-row-spacing";
import { nativeComposerFill } from "./terminal-native-composer";
import { projectNativeComposition } from "./terminal-native-ime";
import { claudeCaret, type Caret } from "./claude-caret";
import { answerKey } from "./conversation-turns";
import { letters, waitingAbove, type LiveQuestion, type LiveTail, type LiveTextRange, type LiveTool } from "./terminal-live-tail";
import { LiveTexts, questionText, type LiveText } from "./terminal-live-text";
import { draftBlocks, draftPlaces, type DraftOrigin, type DraftPlace, type LiveDraft, type LiveDrafts, type SavedText } from "./live-drafts";
import { useTheme } from "./Theme";
import { generatedPrompt } from "../shared/user-message-origin";
import {
  projectNativeRow,
  type NativePanelRectangle,
} from "./mobile/claude-mod-panels";
export type { NativeFlowFrame } from "./terminal-native-flow";

const emptyBlocks: RichTerminalBlock[] = [];
const noDrafts: readonly LiveDraft[] = [];
const noSaved: readonly SavedText[] = [];
/** The CLI draws a finished text at once, unless it has dropped it. One that is
 * not finished and gets no more pieces belongs to a CLI that was closed. */
const undrawnMs = { done: { working: 30_000, idle: 4000 }, open: { working: 90_000, idle: 4000 } };
const dropped = ({ done, at }: LiveDraft, working: boolean) =>
  Date.now() - at > undrawnMs[done ? "done" : "open"][working ? "working" : "idle"];
/** Rows [start, split) are newer than saved history; [split, end) is the CLI's live area. */
export interface NativeFlowRange {
  start: number;
  /** Rows after `start` that the saved history shows as well. */
  hidden?: ReadonlySet<number>;
  /** Rows after `start` that are a text to typeset like a saved one. */
  texts?: readonly LiveTextRange[];
  /** Rows after `start` that are a tool to draw like a saved step. */
  tools?: readonly LiveTool[];
  /** Rows after `start` that are a message of the user to draw like a saved one. */
  questions?: readonly LiveQuestion[];
  /** The CLI has just taken a question. Rows of the turn before it leave. */
  asked?: boolean;
  /** What the newest of them follow. */
  place?: LiveTail["place"];
  promptHistory?: boolean;
  split?: number;
  streamingOutput?: boolean;
  /** Native widgets and their composer remain visible in xterm outside the reader. */
  end?: number;
  panels?: readonly NativePanelRectangle[];
  /** A previously recognized surface disappeared mid-repaint. Keep the last
   * committed frame briefly; a persistent replacement still becomes visible. */
  defer?: boolean | "repaint" | "lost";
}
/** What the CLI takes now: a text at its input, or an answer to what it asks. */
export type InputKind = "text" | "answer";
interface View {
  /** Last ordinary frame; never chain snapshots as the user moves up/down. */
  historyBase?: View;
  outputBase?: View;
  /** Somebody reads further up: the rows are those of `outputBase`, and only
   * the input is of this frame. */
  inputOnly?: boolean;
  /** Undefined: neither was found on the screen. */
  input?: InputKind;
  historyIdentity?: object;
  /** Texts that were on display when these rows were read. */
  shownTexts?: readonly string[];
  outputSize:number;
  promptHistory?: boolean;
  historyHeight?: number;
  frame: NativeFlowFrame;
  rows: NativeRun[][];
  start: number;
  split: number;
  hidden?: ReadonlySet<number>;
  texts?: (LiveText & LiveTextRange)[];
  tools?: readonly LiveTool[];
  questions?: readonly (LiveQuestion & { text: string })[];
  /** A running one the screen lacks for a moment; it stays the last. */
  heldTool?: LiveTool;
  /** Rows to leave empty above the composer. */
  room?: number;
  cursorOffset: number;
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  blocks: RichTerminalBlock[];
  agyPromptRow?: number;
  /** First row of the panel in which Codex takes an answer. */
  panel?: number;
  /** First row of the input, where the CLI draws it unlike any text. */
  editor?: number;
  /** The rules of Claude's input. */
  box?: ReturnType<typeof claudeInputBox>;
  /** Where the CLI's own input has its caret, whatever the cursor of the
   * terminal does. Null: it has one, but not in these rows. */
  caret?: Caret | null;
  composerFill?: ReturnType<typeof nativeComposerFill>;
}
// Echo right after a key must not wait; repaint storms (spinners, streamed
// output) are coalesced so other sessions and typing keep the main thread.
const typingWindowMs = 250;
const outputCoalesceMs = 40;
const incompleteFrameGraceMs = 160;
/** Claude draws a text at once. Its typeset form, which also has the rows that
 * did not fit on the screen, follows within this time or not until later. */
const typesetGraceMs = 150;
/** Claude takes a tool it is about to run off the screen for a moment. */
const missingToolMs = 600;
/** And a message of the user, when it gives it to the AI. */
const missingQuestionMs = 150;
/** Codex takes its status off the screen while it types a text. */
const missingStatusMs = 2000;
const samePlace = (a: LiveTail["place"], b: LiveTail["place"]) =>
  !!b.after && a.calls === b.calls && (a.after.startsWith(b.after) || b.after.startsWith(a.after));
const maxSynchronizedPaintMs = 1000;
/** A CLI whose input is gone for longer shows something the reader does not
 * know. The user may be answering it, so it is better shown raw than not. */
const lostInputMs = 1500;
/** And what is typed then belongs to it. A server can pass a repaint on in
 * pieces that take this long. */
const unknownScreenMs = 500;

/** The view that has the rows above the input. */
const displayed = (view: View) => view.historyBase ?? view.outputBase ?? view;

function composerStart(view: View) {
  const { lines, end, baseY } = view.frame;
  const known = view.panel ?? view.editor;
  if (known !== undefined) return Math.max(view.split, known);
  for (let row = end - 1; row >= Math.max(view.split, baseY); row--) {
    if (!/^\s{0,2}[❯›»>](?:\s|$)/u.test(lines[row])) continue;
    if (row > view.split && nativeSeparator(lines[row - 1])) return row - 1;
    // The selected choice of a dialog: all of it is input, not just what is
    // below the row that the arrows have reached.
    return selectedChoiceRow.test(lines[row]) ? view.split : row;
  }
  return end;
}

/** The first row that belongs to the input: Codex colours some above its prompt. */
function inputTop(view: View, floor = Math.max(view.split, view.frame.baseY, 0)) {
  return view.promptHistory ? view.split : codexComposerTop(view.frame.lines, composerStart(view), floor);
}

function inputKind(view: View, codex: boolean): InputKind | undefined {
  const { frame } = view,
    { lines, end } = frame;
  if (view.panel !== undefined) return "answer";
  if (view.editor !== undefined) return "text";
  if (codex) {
    const top = composerStart({ ...view, split: nativeChrome(lines, end, frame)?.start ?? end }),
      prompt = nativeSeparator(lines[top] || "") ? top + 1 : top;
    // The choices of a picker have numbers.
    if (/^ {0,2}[›»](?: (?!\d+[.)]\s)|$)/.test(lines[prompt] || "")) return "text";
  }
  return nativeChoiceDialog(lines, end, Math.max(0, frame.baseY), frame) ? "answer" : undefined;
}

const caretOf = (view: View) =>
  view.caret === undefined ? { row: view.frame.cursorRow, offset: view.cursorOffset } : view.caret;

/** Nothing is written there: the caret stands right behind the prompt. */
function emptyInput(view: View) {
  const { lines } = view.frame,
    caret = caretOf(view),
    top = composerStart(view),
    row = nativeSeparator(lines[top] || "") ? top + 1 : top,
    prompt = /^ {0,2}[❯›»>!]/u.exec(lines[row] || "");
  return !!prompt && caret?.row === row && caret.offset <= prompt[0].length + 1;
}

/** All that is drawn of an input, wherever on the screen it stands. */
function drawnInput(view: View) {
  const at = (row: number | undefined) => (row === undefined ? null : Math.max(-1, row - view.start)),
    caret = caretOf(view);
  return JSON.stringify([
    view.rows,
    caret && caret.row >= view.start && [at(caret.row), caret.offset],
    at(view.box?.top),
    at(view.box?.bottom),
    at(view.agyPromptRow),
    view.composerFill && [at(view.composerFill.first), at(view.composerFill.last), view.composerFill.color],
    view.fontFamily,
    view.fontSize,
    view.lineHeight,
  ]);
}

/** The CLI has written something since. Only the newest rows above the input
 * are compared: what somebody types is not news, also when it takes more rows. */
function wroteSince(held: View, frame: NativeFlowFrame, top: number) {
  // Claude offers its editor there as soon as the text has a second row.
  const offer = /^\s+ctrl\+g to edit\b/;
  const newest = (lines: string[], end: number) =>
    lines.slice(Math.max(0, end - 40), end).filter((line) => line.trim() && !offer.test(line)).slice(-12).reverse();
  const before = newest(held.frame.lines, inputTop(held)),
    now = newest(frame.lines, top);
  return !before.length !== !now.length || now.some((line, index) => index < before.length && line !== before[index]);
}

/** Claude shows that messages wait, though perhaps none of them: it asks
 * something and reads nothing meanwhile, or its empty input offers to take them
 * back. Its hooks do not tell: a message sent just before the question or the
 * tool of a background agent ends their "waiting", an answer does not. */
function messagesWait(frame: NativeFlowFrame) {
  return (
    nativeChoiceDialog(frame.lines, frame.end, frame.baseY, frame) ||
    frame.lines
      .slice(Math.max(frame.baseY, frame.end - 12), frame.end)
      .some((row) => /^\s{0,2}❯\s+Press up to edit queued messages(?:, Enter to send them now)?\s*$/.test(row))
  );
}

type RowView = ComponentProps<typeof NativeRow>;
// Keep every row in the DOM for continuous selection, but don't ask React to
// reconcile thousands of unchanged row components for a single echoed key.
const NativeRows = memo(
  function NativeRows({ rows, origin=0 }: { rows: RowView[]; origin?: number }) {
    return rows.map((row) => <NativeRow key={row.row-origin} {...row} />);
  },
  (previous, next) =>
    previous.origin === next.origin && previous.rows.length === next.rows.length &&
    previous.rows.every((row, index) => {
      const other = next.rows[index];
      return (
        row.row === other.row &&
        row.runs === other.runs &&
        row.cursorOffset === other.cursorOffset &&
        row.lineHeight === other.lineHeight &&
        row.separator === other.separator &&
        row.backgroundColor === other.backgroundColor
      );
    }),
);

// The native tail also contains completed answers whose row reservations are
// still on screen. Typing changes the cursor, not those Markdown documents.
const NativeAnswer = memo(function NativeAnswer({
  id,
  text,
  renderAnswer,
}: {
  id: string;
  text?: string;
  renderAnswer?: (text: string) => ReactNode;
}) {
  return (
    <section
      data-rich-block={`native-answer:${id}`}
      data-terminal-rich="true"
      className="terminal-native-answer"
    >
      {text !== undefined ? (
        (renderAnswer?.(text) ?? (
          <pre style={{ whiteSpace: "pre-wrap", margin: 0 }}>{text}</pre>
        ))
      ) : (
        <span className="muted">불러오는 중…</span>
      )}
    </section>
  );
});

/** A text the CLI is still writing. */
const NativeText = memo(
  function NativeText({
    id,
    blocks,
    renderText,
  }: {
    id: number | string;
    blocks: readonly string[];
    renderText(blocks: readonly string[]): ReactNode;
  }) {
    return (
      <section
        data-rich-block={`native-text:${id}`}
        data-terminal-rich="true"
        className="terminal-native-answer terminal-native-text"
      >
        {renderText(blocks)}
      </section>
    );
  },
  (previous, next) =>
    previous.id === next.id &&
    previous.renderText === next.renderText &&
    previous.blocks.length === next.blocks.length &&
    previous.blocks.every((block, index) => block === next.blocks[index]),
);

const NativeTools = memo(
  function NativeTools({
    tools,
    reported,
    renderTools,
  }: {
    tools: readonly LiveTool[];
    reported: boolean;
    renderTools(tools: readonly LiveTool[], reported: boolean): ReactNode;
  }) {
    return (
      <section
        data-rich-block={`native-tools:${tools[0].start}`}
        data-terminal-rich="true"
        className={`terminal-native-tools${reported ? " reported" : ""}`}
      >
        {renderTools(tools, reported)}
      </section>
    );
  },
  (previous, next) =>
    previous.renderTools === next.renderTools &&
    previous.reported === next.reported &&
    previous.tools.length === next.tools.length &&
    previous.tools.every((tool, index) => {
      const other = next.tools[index];
      return (
        tool.title === other.title &&
        tool.detail === other.detail &&
        tool.running === other.running &&
        tool.count === other.count &&
        tool.hint === other.hint
      );
    }),
);

const draftTexts = new WeakMap<LiveDraft, readonly string[]>();
function draftText(draft: LiveDraft) {
  let blocks = draftTexts.get(draft);
  if (!blocks) draftTexts.set(draft, (blocks = draftBlocks(draft)));
  return blocks;
}

type ViewPart =
  | FlowPart
  | { kind: "text"; text: LiveText }
  | { kind: "draft"; draft: LiveDraft }
  | { kind: "tool"; tool: LiveTool }
  | { kind: "question"; question: LiveQuestion & { text: string } };

/** A selectable native buffer projection. It never writes, resizes or replays PTY input. */
export function TerminalNativeFlow({
  term,
  shownTexts,
  drafts,
  sessionId,
  savedTexts = noSaved,
  working = false,
  onDrafting,
  renderedAnswers,
  blocks = emptyBlocks,
  active = true,
  frozen = false,
  pinsInput = false,
  nativeInteraction = false,
  onInputKind,
  onInputHeight,
  onFrozenFrame,
  observeFrame,
  codexComposer = false,
  agyComposer = false,
  historyIdentity,
  mirroredCrew,
  startRow = 0,
  workTarget,
  onFrame,
  onInput,
  renderAnswer,
  renderText,
  renderTools,
  renderQuestion,
  queued,
  onLink,
}: {
  term: Terminal;
  /** Texts of the turn on display. Rows of an older frame, which stay while
   * the CLI repaints, can hold one that has been saved since. */
  shownTexts?: readonly string[];
  /** Texts the model is writing, which the CLI may draw only later. */
  drafts?: LiveDrafts;
  sessionId?: string;
  /** Texts of the last turns as the transcript shows them now. */
  savedTexts?: readonly SavedText[];
  /** The CLI has not come to rest. */
  working?: boolean;
  /** One of them is on display. */
  onDrafting?(shown: boolean): void;
  renderedAnswers?: {
    sessionId: string;
    messages: ReadonlyMap<string, string>;
  };
  blocks?: RichTerminalBlock[];
  active?: boolean;
  /** Somebody reads further up: the rows stay as they are. */
  frozen?: boolean;
  /** The input stays in sight then, and goes on. */
  pinsInput?: boolean;
  nativeInteraction?: boolean;
  /** What the CLI takes now. Undefined also when its input is not in sight. */
  onInputKind?(kind: InputKind | undefined): void;
  /** How much of the view it covers. */
  onInputHeight?(height: number): void;
  /** The CLI has drawn while the rows are held. `wrote`: not only the input.
   * `empty`: nothing is written there. */
  onFrozenFrame?(frame?: NativeFlowFrame, wrote?: boolean, empty?: boolean): void;
  observeFrame?(frame: NativeFlowFrame): void;
  codexComposer?: boolean;
  agyComposer?: boolean;
  historyIdentity?: object;
  mirroredCrew?: string;
  startRow?: number | ((frame: NativeFlowFrame) => number | NativeFlowRange);
  /** Optional element (inside a running turn's work group) for rows before split. */
  workTarget?: HTMLElement | null;
  /** `held`: rows of an earlier frame stay on display for now.
   * `writing`: a text the transcript does not have is on display. */
  onFrame?(frame: NativeFlowFrame, held: boolean, writing: boolean): void;
  onInput?(): void;
  renderAnswer?(text: string): ReactNode;
  /** Typesets a text the CLI is still writing, block by block. */
  renderText?(blocks: readonly string[]): ReactNode;
  /** Draws tools the transcript does not show yet the way it will.
   * `reported`: a newer text follows them. */
  renderTools?(tools: readonly LiveTool[], reported: boolean): ReactNode;
  /** Draws a message of the user the transcript does not have yet as it will.
   * `waiting`: the AI has not been given it; `hint`: how to send it at once. */
  renderQuestion?(text: string, waiting: boolean, hint?: string): ReactNode;
  /** All that waits for the AI by the CLI's own record, oldest first. */
  queued?: readonly string[];
  onLink?(text: string): void;
}) {
  const { theme } = useTheme();
  const root = useRef<HTMLDivElement>(null);
  const [rowsNode, setRowsNode] = useState<HTMLDivElement | null>(null);
  const [inputNode, setInputNode] = useState<HTMLDivElement | null>(null);
  const [workNode, setWorkNode] = useState<HTMLDivElement | null>(null);
  const composer = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);
  const [written, setWritten] = useState(noDrafts);
  const origins = useRef(new Map<string, DraftOrigin>());
  const places = useRef<ReadonlyMap<string, DraftPlace>>(new Map());
  const selecting = useRef<() => boolean>(() => false);
  const latest = useRef({
    drafts,
    sessionId,
    working,
    shownTexts,
    historyIdentity,
    agyComposer,
    observeFrame,
    onInputKind,
    onInputHeight,
    onFrozenFrame,
    blocks,
    active,
    frozen,
    pinsInput,
    codexComposer,
    startRow,
    onFrame,
    onInput,
    workTarget,
    typeset: !!renderText,
    typesetTools: !!renderTools,
    typesetQuestions: !!renderQuestion,
  });
  latest.current = {
    drafts,
    sessionId,
    working,
    shownTexts,
    historyIdentity,
    agyComposer,
    observeFrame,
    onInputKind,
    onInputHeight,
    onFrozenFrame,
    blocks,
    active,
    frozen,
    pinsInput,
    codexComposer,
    startRow,
    onFrame,
    onInput,
    workTarget,
    typeset: !!renderText,
    typesetTools: !!renderTools,
    typesetQuestions: !!renderQuestion,
  };
  const previous = useRef<View | null>(null);
  const refresh = useRef(() => {});
  useLayoutEffect(() => {
    // Whoever reads further up keeps the rows they read, also when the view was
    // connected anew.
    if (!latest.current.frozen) previous.current = null;
    const reader = new NativeFlowReader(term);
    const liveTexts = new LiveTexts();
    let scheduled = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      lastInput = 0,
      lastCapture = 0;
    let partialOutputSince: number | undefined;
    let partialEditorSince: number | undefined;
    let syncSince: number | undefined;
    let incompleteSince: number | undefined;
    let lostSince: number | undefined;
    let pasteStarted = -Infinity,
      lastPasteOutput = -Infinity;
    let incompleteScreen: string | undefined;
    let runningTool: { tool: LiveTool; place: LiveTail["place"]; seen: number } | undefined;
    let status: { rows: number; seen: number } | undefined;
    let disposed = false;
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    // Read geometry once, then consume ResizeObserver's already-computed size.
    // Reading clientHeight after every parsed echo flushes pending DOM layout
    // for both xterm and the entire conversation before React can paint it.
    // A resize notification precedes ResizeObserver. Retain a cell's height,
    // not the old screen height divided by the NEW row count for that frame.
    let cellHeight = (screen?.clientHeight || 0) / term.rows;
    const inside = (node: Node | null | undefined) =>
      !!node &&
      (!!root.current?.contains(node) ||
        !!latest.current.workTarget?.contains(node));
    const selected = (within = inside) => {
      const selection = root.current?.ownerDocument.getSelection();
      return (
        // Its type is known at once; the rest first lays the page out.
        selection?.type === "Range" &&
        !selection.isCollapsed &&
        (within(selection.anchorNode) || within(selection.focusNode))
      );
    };
    selecting.current = () => selected();
    let hadSelection = selected();
    /** The input on the screen, and how its rows are drawn. */
    const readInput = (frame: NativeFlowFrame, old: View | null, agyPromptRow: number | undefined) => {
      const { codexComposer, agyComposer } = latest.current,
        { lines, end, cursorRow } = frame,
        floor = Math.max(0, frame.baseY),
        fontSize = term.options.fontSize || 14,
        cursorOffset = nativeFlowCursorOffset(term.buffer.active.getLine(cursorRow), frame.cursorColumn),
        box = codexComposer || agyComposer ? undefined : claudeInputBox(lines, end, floor),
        prompt = codexComposer ? codexInputRow(lines, frame, end - 1) : agyPromptRow;
      let caret: View["caret"];
      if (agyPromptRow !== undefined) {
        let bottom = agyPromptRow + 1;
        while (bottom < end && !nativeSeparator(lines[bottom])) bottom++;
        if (cursorRow >= agyPromptRow && cursorRow < bottom) {
          caret = {row:cursorRow, offset:cursorOffset};
        } else if (old?.caret && old.agyPromptRow !== undefined && old.frame.bufferType === frame.bufferType) {
          const row = agyPromptRow + old.caret.row - old.agyPromptRow;
          if (row >= agyPromptRow && row < bottom && lines[row] === old.frame.lines[old.caret.row])
            caret = {row,offset:old.caret.offset};
        }
      } else if (!codexComposer && !agyComposer)
        caret = claudeCaret(term.buffer.active, frame, box) ?? (box ? null : undefined);
      return {
        agyPromptRow,
        box,
        caret,
        cursorOffset,
        panel: codexComposer ? codexPanelStart(lines, end - 1, floor, frame.marks) : undefined,
        editor: box?.top ?? (prompt && nativeSeparator(lines[prompt - 1] || "") ? prompt - 1 : prompt),
        composerFill: codexComposer ? nativeComposerFill(term, frame) : undefined,
        fontSize,
        fontFamily: term.options.fontFamily || "monospace",
        lineHeight: Math.max(fontSize, cellHeight || fontSize * (term.options.lineHeight || 1.2)),
      };
    };
    /** Somebody reads further up. Those rows stay, and the input below them goes
     * on, so that they can write meanwhile. */
    const captureInput = (frame: NativeFlowFrame, old: View, agyPromptRow: number | undefined, now: number) => {
      // Words of it are selected.
      const still = selected((node) => !!node && !!composer.current?.contains(node));
      const held = displayed(old),
        input = readInput(frame, old, agyPromptRow),
        split = input.panel ?? input.editor ?? nativeChrome(frame.lines, frame.end, frame)?.start ?? frame.end;
      let next: View = {
        ...input,
        inputOnly: true,
        outputBase: held,
        outputSize: 0,
        frame,
        rows: [],
        start: split,
        split,
        blocks: emptyBlocks,
      };
      next.input = inputKind(next, latest.current.codexComposer);
      if (next.input === "text") {
        if (lostSince !== undefined) latest.current.onInputKind?.("text");
        lostSince = undefined;
        const floor = Math.max(0, frame.baseY);
        next.split = inputTop(next, floor);
        next.start = suggestionsTop(frame.lines, next.split, floor, latest.current.codexComposer);
        next.rows = reader.rows(frame, next.start);
      } else {
        // A repaint takes it away for a moment, a question for longer.
        lostSince ??= now;
        const lost = now - lostSince,
          brief = next.input ? incompleteFrameGraceMs : unknownScreenMs,
          left = (lost < brief ? brief : next.input ? 0 : lostInputMs) - lost;
        // What is typed from now on goes to something that is not in sight.
        if (lost >= brief) latest.current.onInputKind?.(next.input);
        if (left > 0) {
          latest.current.onFrozenFrame?.(frame, false);
          timer = setTimeout(capture, left);
          return;
        }
        next = { ...held, inputOnly: true, outputBase: held, input: next.input };
      }
      const text = next.input === "text";
      latest.current.onFrozenFrame?.(frame, !text || wroteSince(held, frame, next.start), text && emptyInput(next));
      if (text && still) return;
      if (old.inputOnly && old.input === next.input && (old.rows === next.rows || (text && drawnInput(old) === drawnInput(next))))
        return;
      previous.current = next;
      setView(next);
    };
    const capture = (atFrameEnd = false) => {
      scheduled = false;
      clearTimeout(timer);
      timer = undefined;
      const hasSelection = selected();
      // A parsed write can observe a selection before selectionchange is
      // delivered. Remember it so clearing that range releases deferred output.
      if (hasSelection) hadSelection = true;
      const reading = latest.current.frozen,
        held = reading && !latest.current.pinsInput;
      if (!latest.current.active || held) lostSince = undefined;
      if (disposed || !latest.current.active) return;
      // Codex can replace the placeholder, paste badge and cursor in separate
      // writes. Commit the settled rows together, even if the last write is quiet.
      const now = performance.now();
      const remaining =
        Math.min(pasteStarted + incompleteFrameGraceMs, lastPasteOutput + outputCoalesceMs) - now;
      if (!atFrameEnd && remaining > 0) {
        timer = setTimeout(capture, remaining);
        return;
      }
      if (atFrameEnd || !term.modes.synchronizedOutputMode) syncSince = undefined;
      else {
        // A dropped end-of-paint marker must not hold the reader indefinitely.
        syncSince ??= now;
        if (now - syncSince < maxSynchronizedPaintMs) {
          timer = setTimeout(capture, 60);
          return;
        }
      }
      lastCapture = performance.now();
      // The rows somebody reads are held anyway, whatever of them is selected.
      if (held || (hasSelection && !reading)) {
        latest.current.onFrozenFrame?.();
        return;
      }
      if (!reading) setWritten(latest.current.drafts?.list(latest.current.sessionId) ?? noDrafts);
      const frame = reader.frame();
      if (!reading) latest.current.observeFrame?.(frame);
      const editor = latest.current.agyComposer ? agyComposerStart(frame.lines,frame.end,frame) : undefined;
      const agyPromptRow = editor === undefined ? undefined : nativeSeparator(frame.lines[editor]) ? editor+1 : editor;
      const old = previous.current;
      if (latest.current.agyComposer && old?.agyPromptRow !== undefined && old.frame.bufferType===frame.bufferType &&
          (agyPromptRow === undefined ||
            (frame.lines[agyPromptRow]?.trim()===">" && old.frame.lines[old.agyPromptRow]?.trim()!==">" && now-lastInput>typingWindowMs))) {
        partialEditorSince ??= now;
        const left = 250 - (now-partialEditorSince);
        if (left>0) {timer=setTimeout(capture,left);return;}
      } else if (latest.current.codexComposer && !atFrameEnd && old?.frame.bufferType === frame.bufferType &&
          codexEndsAtInput(frame) && !codexEndsAtInput(old.frame)) {
        partialEditorSince ??= now;
        const left = 250 - (now - partialEditorSince);
        if (left > 0) {
          // The rest is shown as soon as it comes, not with the next batch.
          lastCapture = 0;
          timer = setTimeout(capture, left);
          return;
        }
      } else partialEditorSince=undefined;
      if (reading) {
        if (old) captureInput(frame, old, agyPromptRow, now);
        return;
      }
      const requested =
        typeof latest.current.startRow === "function"
          ? latest.current.startRow(frame)
          : latest.current.startRow;
      const range =
        typeof requested === "number" ? { start: requested } : requested;
      if (range.defer && previous.current) {
        // A saved command/diff repaint is not an interactive replacement.
        // Wait for its footer instead of alternating views after a deadline.
        // New parsed output/resize still runs capture immediately; no polling
        // loop is needed while a known partial screen remains unchanged.
        if (range.defer === "repaint") {
          incompleteSince = undefined;
          incompleteScreen = undefined;
          return;
        }
        let remaining: number;
        if (range.defer === "lost") {
          // Whatever was about to be shown has gone: it starts anew.
          incompleteSince = undefined;
          incompleteScreen = undefined;
          lostSince ??= now;
          remaining = lostSince + lostInputMs - now;
        } else {
          const candidate = frame.lines
            .slice(Math.max(frame.baseY, frame.end - 60), frame.end)
            .join("\n");
          if (candidate !== incompleteScreen) {
            incompleteScreen = candidate;
            incompleteSince = performance.now();
          }
          incompleteSince ??= performance.now();
          remaining = incompleteFrameGraceMs - (performance.now() - incompleteSince);
        }
        if (remaining > 0) {
          // Do not publish either half: replacing native rows before their
          // history boundary would still flash the raw diff beneath saved work.
          // More chunks may complete the repaint sooner. This timer also admits
          // a real dialog/shell transition with no subsequent output.
          timer = setTimeout(capture, remaining);
          return;
        }
      }
      if (range.defer !== "lost") lostSince = undefined;
      incompleteSince = undefined;
      incompleteScreen = undefined;
      const end = Math.min(
        frame.end,
        Math.max(0, Math.floor(range.end ?? frame.end)),
      );
      let start = Math.min(end, Math.max(0, Math.floor(range.start)));
      let split = Math.min(
        end,
        Math.max(start, Math.floor(range.split ?? start)),
      );
      // An idle Codex composer is shown from its prompt row. Include its top
      // padding row (or rule) and the blank row above it, as in the terminal;
      // otherwise the block sits flush against the answer above it.
      if (latest.current.codexComposer && start === split)
        start = split = codexComposerTop(frame.lines, start, Math.max(0, frame.baseY));
      const displayFrame = end === frame.end ? frame : { ...frame, end };
      const rows = reader.rows(displayFrame, start).map((runs, index) => {
        const row = start + index;
        return range.panels?.some(
          (panel) => row >= panel.top && row < panel.bottom,
        )
          ? projectNativeRow(
              term.buffer.active.getLine(row),
              frame.columns,
              row,
              range.panels,
              term.options.theme || {},
            ).runs
          : runs;
      });
      let hidden = range.hidden,
        texts: View["texts"],
        tools = latest.current.typesetTools ? range.tools : undefined,
        questions: View["questions"] = latest.current.typesetQuestions
          ? range.questions?.flatMap((question) => {
              const text = questionText(frame.lines.slice(question.start, question.body), {
                codex: latest.current.codexComposer,
                columns: frame.columns,
              });
              return text && !generatedPrompt(text) ? [{ ...question, text: question.more ? `${text}\n${question.more}` : text }] : [];
            })
          : undefined,
        heldTool: LiveTool | undefined,
        again = Infinity;
      if (latest.current.typeset && range.texts) {
        const ranges = range.texts;
        texts = liveTexts
          .update(
            ranges.map((text) => ({ rows: rows.slice(text.start - start, text.end - start), whole: text.whole })),
            {
              codex: latest.current.codexComposer,
              columns: frame.columns,
              foreground: term.options.theme?.foreground || "#182235",
            },
            now,
          )
          .map((text, index) => ({ ...text, ...ranges[index] }));
        again = texts.find((text) => text.retry)?.retry ?? again;
        const young = latest.current.codexComposer ? -1 : texts.findIndex(({ since }) => now - since < typesetGraceMs);
        if (young >= 0) {
          // A message of the user below it was on display before the text was.
          const held = new Set(hidden);
          for (let row = texts[young].start; row < split; row++)
            if (!questions?.some((question) => row >= question.start && row < question.end)) held.add(row);
          hidden = held;
          again = Math.min(again, texts[young].since + typesetGraceMs - now);
          tools = tools?.filter((tool) => tool.start < texts![young].start);
          texts = texts.slice(0, young);
        }
      }
      if (latest.current.typesetTools && range.place) {
        const tool = tools?.at(-1);
        if (tool?.running) runningTool = { tool, place: range.place, seen: now };
        else if (runningTool) {
          const left = runningTool.seen + missingToolMs - now;
          if (left > 0 && range.place.tools < runningTool.place.tools && samePlace(runningTool.place, range.place)) {
            heldTool = runningTool.tool;
            again = Math.min(again, left);
          } else runningTool = undefined;
        }
      } else runningTool = undefined;
      // The composer would jump up at the start of every text and down again
      // at its end. It stays where it is while the room of the status does.
      let room: number | undefined;
      if (latest.current.codexComposer && !range.promptHistory) {
        const floor = Math.max(0, frame.baseY),
          top = codexComposerTop(frame.lines, split, floor),
          height = codexStatusRows(frame.lines, split, end, floor),
          text = texts?.at(-1);
        if (height) {
          if (height <= 8) status = { rows: height, seen: now };
        } else if (text && text.end <= top) {
          split = top;
          if (status && now - status.seen < missingStatusMs) {
            room = status.rows;
            status.seen = now;
          }
        }
      }
      if (again < Infinity) timer = setTimeout(capture, Math.max(1, again));
      // Whoever has read further up comes back to the rows they left.
      const ordinary = (old?.inputOnly ? old.outputBase : old) ?? undefined;
      const next: View = {
        ...readInput(displayFrame, old, agyPromptRow),
        outputSize:0,
        historyIdentity:latest.current.historyIdentity,
        shownTexts: latest.current.shownTexts,
        promptHistory: range.promptHistory,
        historyBase: range.promptHistory
          ? ordinary?.promptHistory
            ? ordinary.historyBase
            : ordinary
          : undefined,
        historyHeight: range.promptHistory
          ? ordinary?.promptHistory
            ? ordinary.historyHeight
            : composer.current?.offsetHeight || undefined
          : undefined,
        frame: displayFrame,
        start,
        split,
        hidden,
        texts,
        tools,
        questions,
        heldTool,
        room,
        rows,
        blocks: latest.current.blocks,
      };
      next.input = inputKind(next, latest.current.codexComposer);
      // A renderer may erase activity above an intact, editable prompt and
      // deliver the replacement over subsequent PTY writes. Keep just that
      // activity mounted while the real composer continues to echo input.
      const outputEnd=composerStart(next);
      for(let i=Math.max(start,outputEnd-100);i<outputEnd;i++)
        if(!hidden?.has(i))next.outputSize+=frame.lines[i].trim().length;
      const committed=old?.outputBase ?? old;
      // An active Antigravity turn can leave an empty body for multiple
      // animation ticks. A timeout cannot distinguish this from completion.
      // Keep a single committed body across erasures; release it when history
      // advances, the CLI exits the composer, or replacement text arrives.
      const streamingErase = range.streamingOutput && next.outputSize === 0;
      // Nor is it one when a text begins: its CLI then takes the status away.
      // The same goes for a message of the user, also when the AI is given it.
      const begins = !!range.asked || (texts?.length ?? 0) > (committed?.texts?.length ?? 0) ||
        !!questions?.some(({ text, waiting }) =>
          !committed?.questions?.some((old) => old.text === text && old.waiting === waiting));
      const shrinks = !!committed && committed.outputSize > 0 && next.outputSize < committed.outputSize * 0.7,
        missing = !!committed?.questions?.some((old) => old.waiting && !questions?.some(({ text }) => text === old.text));
      // A dialog takes the place of the activity: nothing of that follows. It
      // is one when its input does not begin with a prompt.
      const input = nativeSeparator(frame.lines[outputEnd] || "") ? outputEnd + 1 : outputEnd;
      const asks = next.panel !== undefined ||
        (!next.box && !/^\s{0,2}[❯›»>](?:\s|$)/u.test(frame.lines[input] || ""));
      if(committed && !begins && !asks && !next.promptHistory && !committed.promptHistory &&
          committed.historyIdentity===next.historyIdentity && committed.frame.bufferType===frame.bufferType &&
          outputEnd<next.frame.end && (shrinks || missing)) {
        if (streamingErase) {
          next.outputBase = committed;
          partialOutputSince = undefined;
        } else {
          partialOutputSince ??= now;
          const remaining = (shrinks ? 350 : missingQuestionMs) - (now - partialOutputSince);
          if (remaining > 0) {
            next.outputBase = committed;
            timer = setTimeout(capture, remaining);
          }
        }
      } else partialOutputSince=undefined;
      previous.current = next;
      setView(next);
      // History can change the range even when no native bytes changed. Commit
      // both halves in the same React batch, including these quiet updates.
      latest.current.onFrame?.(
        frame,
        (!!next.outputBase && !streamingErase) || !!heldTool,
        !!(next.historyBase ?? next.outputBase ?? next).texts?.some((text) => text.blocks.length) ||
          !!(next.historyBase ?? next.outputBase ?? next).questions?.some((question) => !question.waiting),
      );
    };
    function schedule() {
      if (disposed) return;
      const now = performance.now();
      // A small composer/tail is cheap to project, including a spectator's
      // echoes (which never emit onData in this browser). Keep the larger
      // output batch for full-screen command output and long transcripts.
      const coalesceMs =
        previous.current &&
        !previous.current.inputOnly &&
        previous.current.frame.end - previous.current.start <= 8
          ? 16
          : outputCoalesceMs;
      // The parsed buffer is ready independently of painting, and Electron can
      // suspend RAF while occluded, so never wait for a frame here. Typing
      // echoes run at once; other output joins the next short batch.
      const urgent =
        now - lastInput < typingWindowMs || now - lastCapture >= coalesceMs;
      if (scheduled) {
        // A pending batch never gets cancelled; an echo only makes it sooner.
        if (urgent && timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
          queueMicrotask(capture);
        }
        return;
      }
      scheduled = true;
      clearTimeout(timer);
      timer = undefined;
      if (urgent) queueMicrotask(capture);
      else timer = setTimeout(capture, coalesceMs - (now - lastCapture));
    }
    refresh.current = capture;
    const geometry = new ResizeObserver((entries) => {
      const height = (entries[0]?.contentRect.height || 0) / term.rows;
      if (!height || height === cellHeight) return;
      cellHeight = height;
      schedule();
    });
    if (screen) geometry.observe(screen);
    const listeners = [
      term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
        // A single PTY packet can close a completed paint and start the next
        // one. By onWriteParsed the buffer can already contain half the next
        // prompt. Read at DECRST 2026 while the completed rows still exist.
        if (latest.current.active && (latest.current.codexComposer || latest.current.agyComposer) &&
            params.includes(2026) && term.modes.synchronizedOutputMode &&
            performance.now() - lastCapture >= 16) capture(true);
        return false;
      }),
      term.onWriteParsed(() => {
        if (performance.now() - pasteStarted < incompleteFrameGraceMs)
          lastPasteOutput = performance.now();
        schedule();
      }),
      term.onResize(schedule),
      term.onData((data) => {
        lastInput = performance.now();
        if (latest.current.codexComposer && data.startsWith("\x1b[200~") && /[\r\n]/.test(data)) {
          pasteStarted = lastPasteOutput = lastInput;
          schedule();
        }
        latest.current.onInput?.();
      }),
    ];
    const selectionChanged = () => {
      const hasSelection = selected();
      const released = hadSelection && !hasSelection;
      hadSelection = hasSelection;
      // Focus and native textarea caret changes also emit selectionchange.
      // They must not trigger a second full capture for each echoed key.
      if (released) schedule();
    };
    document.addEventListener("selectionchange", selectionChanged);
    schedule();
    return () => {
      disposed = true;
      clearTimeout(timer);
      reader.dispose();
      geometry.disconnect();
      listeners.forEach((listener) => listener.dispose());
      document.removeEventListener("selectionchange", selectionChanged);
    };
  }, [term]);
  useLayoutEffect(() => {
    refresh.current();
  }, [active, frozen, pinsInput, codexComposer, startRow, blocks]);
  useEffect(() => {
    // TerminalPane applies the palette in its layout effect. Idle rows also
    // need a capture, without waiting for output or subscribing to every paint.
    refresh.current();
  }, [theme]);
  // A text being written does not wait for the CLI's next output.
  useLayoutEffect(() => {
    if (!drafts || !active || frozen) return;
    const take = () => {
      if (!selecting.current()) setWritten(drafts.list(sessionId));
    };
    take();
    return drafts.subscribe(take);
  }, [drafts, sessionId, active, frozen]);
  // Once it has a place in the transcript, the draft is not needed any more.
  const someWritten = written.length > 0;
  useEffect(() => {
    if (!drafts || !someWritten || frozen) return;
    const tidy = () => {
      const own = () => drafts.list(latest.current.sessionId);
      drafts.retire(
        own().flatMap((draft) => {
          const place = places.current.get(draft.id);
          return place === "saved" || (typeof place !== "number" && dropped(draft, latest.current.working)) ? [draft.id] : [];
        }),
      );
      for (const id of origins.current.keys())
        if (!own().some((draft) => draft.id === id)) origins.current.delete(id);
    };
    const timer = setInterval(tidy, 1000);
    return () => clearInterval(timer);
  }, [drafts, someWritten, frozen]);
  // If xterm parsed a later paint but its notification was coalesced, reconcile the
  // displayed Claude clock with the real buffer. Never advance elapsed time locally.
  const clockVisible = !!view && !codexComposer &&
    view.frame.lines.slice(Math.max(view.frame.baseY,view.frame.end-32)).some(claudeWorkTimer);
  useEffect(() => {
    if (!active || frozen || !clockVisible) return;
    const check = () => {
      const frame=previous.current?.frame, buffer=term.buffer.active;
      if(!frame || frame.bufferType!==buffer.type || frame.baseY!==buffer.baseY) { refresh.current(); return; }
      for(let row=frame.end-1;row>=Math.max(frame.baseY,frame.end-32);row--) {
        if(claudeWorkTimer(frame.lines[row]) && frame.lines[row]!==buffer.getLine(row)?.translateToString(true)) {
          refresh.current(); return;
        }
      }
    };
    const timer=setInterval(check,1000);
    window.addEventListener("focus",check);
    return ()=>{clearInterval(timer);window.removeEventListener("focus",check);};
  },[term,active,frozen,clockVisible]);
  const hasView = !!view;
  const input = active ? view?.input : undefined,
    pinned = pinsInput && input === "text";
  useLayoutEffect(() => {
    // Also when somebody begins to read: until then it did not matter.
    latest.current.onInputKind?.(pinsInput ? input : undefined);
  }, [input, pinsInput, frozen]);
  useLayoutEffect(() => () => latest.current.onInputKind?.(undefined), []);
  // A long text takes its room from what is read, and something floats above it.
  // A property that the whole transcript inherits would style all of it anew.
  useLayoutEffect(() => {
    const reader = inputNode?.closest<HTMLElement>(".terminal-conversation-body");
    if (!inputNode || !reader || !pinned) return;
    const content = reader.firstElementChild as HTMLElement | null;
    let room = 0;
    const observer = new ResizeObserver(() => {
      const height = inputNode.offsetHeight,
        whole = reader.clientHeight,
        // All that the rest of a short conversation leaves, else half.
        next = Math.max(whole / 2, whole - 7 - ((content?.offsetHeight ?? whole) - height));
      if (whole && room !== next) inputNode.style.setProperty("--input-room", `${(room = next)}px`);
      latest.current.onInputHeight?.(height);
    });
    observer.observe(inputNode);
    observer.observe(reader);
    if (content) observer.observe(content);
    return () => {
      observer.disconnect();
      latest.current.onInputHeight?.(0);
    };
  }, [inputNode, pinned]);
  const noteCut = () => inputNode?.toggleAttribute("data-cut", !!composer.current && composer.current.scrollTop > 1);
  /** The line that is written stays in sight. */
  const showCaret = () => {
    const node = composer.current;
    if (!node) return;
    const caret = node.querySelector("[data-native-cursor]")?.closest(".terminal-native-row");
    if (caret && node.scrollHeight > node.clientHeight + 1) {
      const box = node.getBoundingClientRect(),
        row = caret.getBoundingClientRect(),
        // With the rule or the line next to it, where there is room for them.
        next = box.height >= 3 * row.height ? row.height : 0,
        above = row.top - next - box.top,
        below = row.bottom + next - box.bottom;
      if (above < 0) node.scrollTop += above;
      else if (below > 0) node.scrollTop += below;
    }
    noteCut();
  };
  const cuts = frozen && pinned;
  useLayoutEffect(() => {
    if (cuts) showCaret();
  }, [view, cuts]);
  useEffect(() => {
    // A letter that is still being composed is not in the rows yet.
    const input = cuts ? term.textarea : undefined;
    input?.addEventListener("compositionstart", showCaret);
    return () => input?.removeEventListener("compositionstart", showCaret);
  }, [term, cuts, inputNode]);
  useLayoutEffect(() => {
    if (!active || (frozen && !pinned) || nativeInteraction || !root.current) return;
    return projectNativeComposition(
      term,
      () => {
        const cursor = "[data-native-cursor]";
        return (
          root.current?.querySelector<HTMLElement>(cursor) ??
          root.current?.closest(".terminal-conversation")?.querySelector<HTMLElement>(cursor)
        );
      },
      root.current,
    );
  }, [term, active, frozen && !pinned, hasView, nativeInteraction]);
  const historyEntry = view?.promptHistory
    ? view.frame.lines.slice(view.split, view.split + 2).join("\n")
    : undefined;
  useLayoutEffect(() => {
    if (historyEntry !== undefined && composer.current)
      composer.current.scrollTop = 0;
  }, [historyEntry]);
  // Each container of rows fits a full terminal row into its own width.
  const font = view ? `${view.fontSize}px ${view.fontFamily}` : undefined;
  const rowSpacing = useNativeRowSpacing(rowsNode, font, (view?.inputOnly ? displayed(view) : view)?.frame.lines);
  // What is typed while somebody reads can need less, and a narrower window has
  // the CLI draw its input anew. The rows that are read stay as they are.
  const typed = useMemo(
    () => (view?.inputOnly && view.input === "text" ? view.frame.lines.slice(view.start) : undefined),
    [view],
  );
  const typedSpacing = useNativeRowSpacing(rowsNode, font, typed);
  const ownSpacing =
    !!typed &&
    (displayed(view!).frame.columns !== view!.frame.columns ||
      parseFloat(typedSpacing ?? "0") < parseFloat(rowSpacing ?? "0"));
  const workSpacing = useNativeRowSpacing(
    workNode,
    font,
    view ? displayed(view).frame.lines : undefined,
  );
  const drafting = useRef(false);
  const onDraftingRef = useRef(onDrafting);
  onDraftingRef.current = onDrafting;
  const shownDraft = useRef(false);
  shownDraft.current = false;
  useLayoutEffect(() => {
    if (drafting.current === shownDraft.current) return;
    drafting.current = shownDraft.current;
    onDraftingRef.current?.(drafting.current);
  });
  if (!view || !active) return null;
  const partsFor = (view: View, from: number, to: number) => {
    const hidden = (row: number) => !!view.hidden?.has(row + from);
    const textAt = (row: number) =>
      view.texts?.find((text) => row + from >= text.start && row + from < text.end);
    const toolAt = (row: number) =>
      view.tools?.find((tool) => row + from >= tool.start && row + from < tool.end);
    const questionAt = (row: number) =>
      view.questions?.find((question) => row + from >= question.start && row + from < question.end);
    const lines = view.frame.lines
      .slice(from, to)
      .map((line, row) => (hidden(row) || textAt(row) || toolAt(row) || questionAt(row) ? "" : line));
    const parts = (
      mobileFlowParts(lines, view.blocks) ||
      lines.map((_, row) => ({ kind: "row" as const, row, start: 0 }))
    ).flatMap((part): ViewPart[] => {
      if (part.kind !== "row") return [part];
      const tool = toolAt(part.row);
      if (tool) return part.row + from === tool.start ? [{ kind: "tool", tool }] : [];
      if (hidden(part.row)) return [];
      const question = questionAt(part.row);
      if (question) return part.row + from === question.start ? [{ kind: "question", question }] : [];
      const text = textAt(part.row);
      if (text) return part.row + from === text.start ? [{ kind: "text", text }] : [];
      return [{ ...part, row: part.row + from - view.start }];
    });
    // Texts and tools bring their own space; an empty row next to one would
    // be gone as soon as the transcript has it.
    if (!parts.some((part) => part.kind === "text" || part.kind === "tool" || part.kind === "question")) return parts;
    const result: ViewPart[] = [];
    let empty: ViewPart[] = [];
    for (const part of parts) {
      if (part.kind === "row" && !view.frame.lines[part.row + view.start]?.trim()) {
        empty.push(part);
        continue;
      }
      if (part.kind === "row" && result.at(-1)?.kind === "row") result.push(...empty);
      empty = [];
      result.push(part);
    }
    return result;
  };
  /** A text the model writes is shown as far as it has come. Once the CLI has
   * drawn it too, it stands where the CLI has it. */
  const placeDrafts = (view: View, work: ViewPart[], activity: ViewPart[]) => {
    if (!written.length) {
      places.current = new Map();
      return;
    }
    const all = [...work, ...activity];
    for (const draft of written)
      if (!origins.current.has(draft.id))
        origins.current.set(draft.id, {
          since: performance.now(),
          saved: new Set(draft.done ? [] : savedTexts.map(({ id }) => id)),
        });
    const place = (places.current = draftPlaces(
      written,
      origins.current,
      [
        ...savedTexts,
        ...all.flatMap((part) =>
          part.kind === "answer" && part.block ? [{ id: `answer:${part.id}`, text: part.block.text }] : [],
        ),
      ],
      all.flatMap((part) => (part.kind === "text" ? [part.text as LiveText & LiveTextRange] : [])),
      letters(work.flatMap((part) => (part.kind === "row" ? [view.frame.lines[part.row + view.start]] : [])).join("")),
    ));
    const last: ViewPart[] = [];
    for (const draft of written) {
      const at = place.get(draft.id);
      if (at === "end") {
        if (!dropped(draft, working)) last.push({ kind: "draft", draft });
      } else if (typeof at === "number")
        for (const parts of [work, activity]) {
          const index = parts.findIndex((part) => part.kind === "text" && part.text.id === at);
          if (index >= 0) parts[index] = { kind: "draft", draft };
        }
    }
    // What the user says meanwhile waits below it.
    const waits = work.findIndex((part) => part.kind === "question" && part.question.waiting);
    work.splice(waits < 0 ? work.length : waits, 0, ...last);
  };
  const emitted = new Set<string>();
  const onDisplay = displayed(view);
  let unseen = queued?.length
    ? waitingAbove(
        onDisplay.questions ?? [],
        queued,
        onDisplay.frame.lines.slice(onDisplay.start),
        messagesWait((view.inputOnly ? onDisplay : view).frame),
      )
    : [];
  /** The transcript has it by now, though not when these rows were read. */
  const savedSince = (view: View, words: string) => {
    const begins = letters(words).slice(0, 24);
    return !!begins && !!shownTexts?.some((text) => !view.shownTexts?.includes(text) && letters(text).startsWith(begins));
  };
  const drawUnseen = () => {
    const nodes = unseen.flatMap((text, index) =>
      savedSince(onDisplay, text) ? [] : [<Fragment key={`unseen:${index}`}>{renderQuestion?.(text, true)}</Fragment>],
    );
    unseen = [];
    return nodes;
  };
  const renderParts = (view: View, parts: ViewPart[], showCursor = true, origin?:number, output=false) => {
    const first = Math.max(view.frame.baseY, view.frame.end - 64);
    const footer = mirroredCrew && nativeCrewFooter(agyComposer ? "antigravity" : "claude", view.frame.lines.slice(first, view.frame.end));
    const nodes: ReactNode[] = [];
    let rows: RowView[] = [],
      tools: LiveTool[] = [];
    const flush = (reported = false) => {
      if (tools.length)
        nodes.push(<NativeTools key={`tools:${nodes.length}`} tools={tools} reported={reported} renderTools={renderTools!} />);
      tools = [];
      if (!rows.length) return;
      nodes.push(<NativeRows key={origin===undefined ? `rows:${rows[0].row}` : `editor:${nodes.length}`} rows={rows} origin={origin} />);
      rows = [];
    };
    for (const part of parts) {
      if (part.kind === "tool") {
        if (rows.length) flush();
        tools.push(part.tool);
        continue;
      }
      if (part.kind === "question") {
        const { text, waiting, hint, start } = part.question;
        flush(!waiting);
        if (waiting) nodes.push(...drawUnseen());
        if (!savedSince(view, text)) nodes.push(<Fragment key={`question:${start}`}>{renderQuestion!(text, waiting, hint)}</Fragment>);
        continue;
      }
      if (part.kind === "draft") {
        const { draft } = part,
          written = draftText(draft);
        if (!written.length) continue;
        shownDraft.current = true;
        flush(true);
        nodes.push(<NativeText key={`draft:${draft.id}`} id={draft.id} blocks={written} renderText={renderText!} />);
        continue;
      }
      if (part.kind === "text") {
        const known = savedSince(view, part.text.blocks.join("\n"));
        flush(part.text.blocks.length > 0);
        if (part.text.blocks.length && !known)
          nodes.push(
            <NativeText
              key={`text:${part.text.id}`}
              id={part.text.id}
              blocks={part.text.blocks}
              renderText={renderText!}
            />,
          );
        continue;
      }
      if (part.kind === "answer") {
        const block = part.block;
        if (
          block &&
          renderedAnswers &&
          block.sessionId === renderedAnswers.sessionId &&
          renderedAnswers.messages.get(answerKey(block.requestId)) === block.text
        )
          continue;
        // Work, activity and composer are projected separately. A reservation
        // straddling two of those ranges still denotes a single answer.
        if (emitted.has(part.id)) continue;
        emitted.add(part.id);
        flush(true);
        nodes.push(
          <NativeAnswer
            key={`rich:${part.id}`}
            id={part.id}
            text={part.block?.text}
            renderAnswer={renderAnswer}
          />,
        );
        continue;
      }
      if (tools.length) flush();
      const row = view.start + part.row;
      let rowRuns = view.rows[part.row] || [];
      if (footer && footer.key === mirroredCrew && row >= first + footer.start && row < first + footer.end) {
        if (!footer.suffixOffset) continue;
        let remaining = footer.suffixOffset;
        rowRuns = rowRuns.flatMap(run => {
          const text = run.text.slice(0, remaining);
          remaining -= text.length;
          return text ? [{...run, text}] : [];
        });
      }
      if ((origin===undefined || output) && rows.length && Math.floor((row-(origin??0))/64) !== Math.floor((rows[0].row-(origin??0))/64))
        flush();
      rows.push({
        row,
        runs: part.start
          ? clipNativeRuns(rowRuns, part.start)
          : rowRuns,
        cursorOffset:
          view.caret !== undefined
            ? (showCursor && row === view.caret?.row ? view.caret.offset : undefined)
            : (showCursor && row === view.frame.cursorRow ? view.cursorOffset : undefined),
        lineHeight: view.lineHeight,
        separator: nativeSeparator(view.frame.lines[row] || ""),
        backgroundColor:
          view.composerFill &&
          row >= view.composerFill.first &&
          row <= view.composerFill.last
            ? view.composerFill.color
            : undefined,
      });
    }
    flush();
    return nodes;
  };
  const style = {
    fontFamily: view.fontFamily,
    fontSize: view.fontSize,
    textAlign: "left" as const,
    width: "100%",
    minWidth: 0,
    "--native-row-height": `${view.lineHeight}px`,
  } as CSSProperties;
  const spaced = (spacing: string | undefined) =>
    spacing
      ? ({ ...style, "--native-row-spacing": spacing } as CSSProperties)
      : style;
  const click = (event: ReactMouseEvent<HTMLDivElement>, source: View) => {
    if (
      (event.target as Element).closest(
        "button,a,summary,input,textarea,[role=button]",
      )
    )
      return;
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed) return;
    if ((event.ctrlKey || event.metaKey) && onLink) {
      const rowNode = (event.target as Element).closest<HTMLElement>(
        "[data-native-row]",
      );
      const range = event.currentTarget.ownerDocument.caretRangeFromPoint(
        event.clientX,
        event.clientY,
      );
      if (rowNode && range && rowNode.contains(range.startContainer)) {
        const prefix = event.currentTarget.ownerDocument.createRange();
        prefix.selectNodeContents(rowNode);
        prefix.setEnd(range.startContainer, range.startOffset);
        const link = nativeFlowLinkAt(
          source.frame,
          Number(rowNode.dataset.nativeRow),
          prefix.toString().length,
        );
        if (link) {
          event.preventDefault();
          onLink(link);
          return;
        }
      }
    }
    term.focus();
  };
  const transcript = onDisplay;
  const workParts =
    transcript.split > transcript.start
      ? partsFor(transcript, transcript.start, transcript.split)
      : [];
  if (transcript.heldTool) workParts.push({ kind: "tool", tool: transcript.heldTool });
  // Rows kept from an earlier frame have a cursor of that time.
  const current = transcript === view;
  const boundary = inputTop(transcript);
  const activityParts = partsFor(transcript, transcript.split, boundary);
  if (renderText) placeDrafts(transcript, workParts, activityParts);
  const work =
    workParts.length
      ? renderParts(
          transcript,
          workParts,
          current,
          transcript.start, true,
        )
      : null;
  const activity = renderParts(
    transcript,
    activityParts,
    current,
    transcript.split, true,
  );
  // None of them is on the screen: what is there, a dialog, stands below them.
  activity.unshift(...drawUnseen());
  const inputStart = current ? boundary : view.inputOnly && view.input === "text" ? view.start : inputTop(view);
  const footer = agyComposer && view.agyPromptRow !== undefined && !view.promptHistory
    ? agyStatusFooter(view.frame.lines, view.frame.end) : undefined;
  // Claude may add or remove a shortcuts/status line below the input rule
  // even with no keystrokes. Give that footer its own space: a bottom-
  // following reader otherwise scrolls the entire document by one row.
  let claudeFooterStart: number | undefined;
  if (!agyComposer && !codexComposer && !view.promptHistory && inputStart < view.frame.end) {
    const lines = view.frame.lines;
    const prompt = nativeSeparator(lines[inputStart]) ? inputStart + 1 : inputStart;
    if (view.box) claudeFooterStart = view.box.bottom + 1;
    else if (/^\s*[❯›»>]\s*/u.test(lines[prompt] || "")) {
      for (let row = prompt + 1; row < view.frame.end; row++) {
        if (nativeSeparator(lines[row])) { claudeFooterStart = row + 1; break; }
      }
    }
  }
  const inputEnd = claudeFooterStart ?? footer?.start ?? view.frame.end;
  const inputRows = renderParts(view, partsFor(view, inputStart, inputEnd), true, view.agyPromptRow);
  let footerFirst = claudeFooterStart ?? view.frame.end;
  let footerEnd = view.frame.end;
  while (footerFirst < footerEnd && !view.frame.lines[footerFirst].trim()) footerFirst++;
  while (footerEnd > footerFirst && !view.frame.lines[footerEnd - 1].trim()) footerEnd--;
  const claudeFooter = claudeFooterStart === undefined ? null : (
    <div className="terminal-claude-footer" style={{minHeight: 2 * view.lineHeight}}>
      {renderParts(view, partsFor(view, footerFirst, footerEnd), true, footerFirst)}
    </div>
  );
  return (
    <>
      {work?.length && workTarget
        ? createPortal(
            <div
              ref={setWorkNode}
              className="terminal-native-flow terminal-native-work"
              style={spaced(workSpacing)}
              onClick={(event) => click(event, transcript)}
            >
              {work}
            </div>,
            workTarget,
          )
        : null}
      <div
        className="terminal-native-flow"
        ref={root}
        style={spaced(rowSpacing)}
        onClick={(event) =>
          click(
            event,
            (event.target as Element).closest(".terminal-flow-composer")
              ? view
              : transcript,
          )
        }
      >
        <div ref={setRowsNode}>
          {!workTarget && work}
          {!!transcript.room && <div aria-hidden="true" style={{ height: transcript.room * transcript.lineHeight }} />}
          {activity}
        </div>
        <div
          ref={setInputNode}
          className="terminal-flow-input"
          data-pinned={pinned || undefined}
          style={ownSpacing ? ({ "--native-row-spacing": typedSpacing ?? "normal" } as CSSProperties) : undefined}
        >
          <div
            ref={composer}
            className="terminal-flow-composer"
            onScroll={noteCut}
            data-history={view.promptHistory ? true : undefined}
            style={
              view.promptHistory
                ? {
                    height: view.historyHeight,
                    minHeight: view.lineHeight * 2,
                    maxHeight: view.historyHeight
                      ? undefined
                      : view.lineHeight * 8,
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                  }
                : undefined
            }
          >
            {inputRows}
            {claudeFooter}
            {footer && <div className="terminal-agy-footer">
              <span>{footer.hint}</span>
              <span className="terminal-agy-settings">{footer.mode && <><b>{footer.mode}</b> · </>}{footer.model} · {footer.effort}{mirroredCrew === "agy-tasks" ? "" : footer.extra ? " " + footer.extra : ""}</span>
            </div>}
          </div>
        </div>
      </div>
    </>
  );
}

import type { Terminal } from "@xterm/xterm";

type Cell = [number, number] | undefined;
interface Painter {
  _isPaused: boolean;
  _needsFullRefresh: boolean;
  _needsSelectionRefresh: boolean;
  _selectionState: { start: Cell; end: Cell; columnSelectMode: boolean };
  _pausedResizeTask?: { flush?(): void };
  handleSelectionChanged(start: Cell, end: Cell, columnSelectMode: boolean): void;
}
const painters = new WeakMap<Terminal, { painter: Painter; draw: Painter["handleSelectionChanged"] }>();

/**
 * xterm draws no output of a terminal that is out of sight. After each scroll,
 * though, it draws all rows again for the selection, and because nothing has a
 * width there it also measures every character of them, each time. This leaves
 * that until the terminal is seen, as xterm does with everything else.
 */
export function restWhileHidden(term: Terminal) {
  const painter = (
    term as unknown as { _core?: { _renderService?: Partial<Painter> } }
  )._core?._renderService as Painter | undefined;
  if (
    typeof painter?._isPaused !== "boolean" ||
    typeof painter._needsFullRefresh !== "boolean" ||
    typeof painter._needsSelectionRefresh !== "boolean" ||
    typeof painter.handleSelectionChanged !== "function" ||
    !painter._selectionState
  )
    return;
  const draw = painter.handleSelectionChanged.bind(painter);
  painters.set(term, { painter, draw });
  painter.handleSelectionChanged = (start, end, columnSelectMode) => {
    if (!painter._isPaused) return draw(start, end, columnSelectMode);
    Object.assign(painter._selectionState, { start, end, columnSelectMode });
    painter._needsSelectionRefresh = true;
    painter._needsFullRefresh = true;
  };
}

/** For rows that come into sight: xterm itself notices only after a frame, which
 * would show what was there before. */
export function drawHiddenRows(term: Terminal) {
  const { painter, draw } = painters.get(term) ?? {};
  if (!painter?._isPaused || !painter._needsFullRefresh) return;
  const { start, end, columnSelectMode } = painter._selectionState;
  draw!(start, end, columnSelectMode);
}

/** For a new size of a terminal in sight. Until xterm has noticed that it is
 * seen it keeps the size waiting, and output in that moment is then placed by
 * the old one: the terminal stays above its end and follows it no longer. */
export function applySize(term: Terminal) {
  painters.get(term)?.painter._pausedResizeTask?.flush?.();
}

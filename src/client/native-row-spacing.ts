import { useEffect, useMemo, useState } from "react";

/**
 * Letter spacing (px) that fits every shown terminal row into `width`.
 *
 * The CLI draws rows for the terminal's width, but the conversation view
 * shows them inside its own padding and scrollbar, a few pixels narrower, and
 * symbols the terminal font lacks (such as ⚠) are drawn wider than one cell
 * by a fallback font. A row the CLI fills to its last cell, like Codex's
 * footer with a right-aligned "f2 to view", then wraps its last word onto a
 * line of its own. Only ever condense, and only slightly: a row much wider
 * than the box belongs to a resize the CLI has not repainted yet, and
 * wrapping keeps it readable.
 */
export function nativeRowSpacing(
  width: number,
  rows: readonly { width: number; length: number }[],
  advance: number,
) {
  if (!(width > 0 && advance > 0)) return 0;
  let spacing = 0;
  for (const row of rows) {
    if (row.length < 2 || row.width <= width) continue;
    // Letter spacing follows every character, including the last one.
    const needed = (width - row.width) / row.length;
    if (needed >= -advance * 0.12) spacing = Math.min(spacing, needed);
  }
  // Round away from zero so rounding never leaves a row a hair too wide.
  return spacing ? Math.floor(spacing * 1000) / 1000 : 0;
}

interface MeasuredRow {
  width: number;
  length: number;
  /** When a terminal last had it. */
  seen: number;
}
const canvases = new WeakMap<
  Document,
  { context: CanvasRenderingContext2D | null; texts: number }
>();
/** A row as the browser lays it out in `font`, fallback glyphs included. */
function measureRow(document: Document, font: string, line: string): MeasuredRow {
  let canvas = canvases.get(document);
  // The browser holds on to the texts that a canvas has measured, to hundreds
  // of megabytes, and a CLI at work draws new ones several times a second.
  if (!canvas || canvas.texts >= 1000) {
    const context = document.createElement("canvas").getContext("2d");
    canvases.set(document, (canvas = { context, texts: 0 }));
  }
  if (!canvas.context) return { width: 0, length: 0, seen: 0 };
  canvas.texts++;
  canvas.context.font = font;
  const text = line.trimEnd();
  return {
    width: canvas.context.measureText(text).width,
    length: [...text].length,
    seen: 0,
  };
}

/** By font, then by row: old rows are the same strings at every frame and are
 * found at once, while a key made of both would be new and read in full. */
const measured = new Map<
  string,
  { rows: Map<string, MeasuredRow>; limit: number }
>();
/** The rows of a terminal, its whole scrollback among them, each measured once. */
export function measureRows(
  document: Document,
  font: string,
  lines: readonly string[],
) {
  const now = Date.now();
  let known = measured.get(font);
  if (!known) {
    if (measured.size > 4) measured.clear();
    measured.set(font, (known = { rows: new Map(), limit: 10_000 }));
  }
  const { rows } = known;
  if (rows.size > known.limit) {
    // Rows that no terminal has any more are forgotten. A limit below the
    // number of the others would have them measured again at every frame.
    for (const [line, row] of rows)
      if (now - row.seen > 10_000) rows.delete(line);
    known.limit = Math.max(10_000, 2 * rows.size);
  }
  return lines.map((line) => {
    let row = rows.get(line);
    if (!row) rows.set(line, (row = measureRow(document, font, line)));
    row.seen = now;
    return row;
  });
}

/** Keeps `nativeRowSpacing` current for one container of native rows. */
export function useNativeRowSpacing(
  element: HTMLElement | null,
  font: string | undefined,
  lines: readonly string[] | undefined,
) {
  const [box, setBox] = useState(0);
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(() => setBox(element.clientWidth));
    observer.observe(element);
    setBox(element.clientWidth);
    // A web font that finishes loading changes every measurement.
    const set = element.ownerDocument.fonts;
    const loaded = () => {
      measured.clear();
      setFonts((n) => n + 1);
    };
    set?.addEventListener("loadingdone", loaded);
    return () => {
      observer.disconnect();
      set?.removeEventListener("loadingdone", loaded);
    };
  }, [element]);
  const spacing = useMemo(() => {
    if (!element || !font || !lines?.length || !box) return 0;
    const rows = measureRows(element.ownerDocument, font, [
      ...lines,
      "W".repeat(100),
    ]);
    const advance = rows.pop()!.width / 100;
    // A pixel of slack: subpixel text layout can differ from the canvas.
    return nativeRowSpacing(box - 1, rows, advance);
    // `fonts` invalidates measurements taken before a web font loaded.
  }, [element, font, lines, box, fonts]);
  return spacing ? `${spacing}px` : undefined;
}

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

const contexts = new WeakMap<Document, CanvasRenderingContext2D | null>();
const widths = new Map<string, number>();
/** Text width as the browser lays it out in `font`, fallback glyphs included. */
function textWidth(document: Document, font: string, text: string) {
  const key = font + "\0" + text;
  const known = widths.get(key);
  if (known !== undefined) return known;
  if (!contexts.has(document))
    contexts.set(document, document.createElement("canvas").getContext("2d"));
  const context = contexts.get(document);
  if (!context) return 0;
  context.font = font;
  const width = context.measureText(text).width;
  if (widths.size > 4000) widths.clear();
  widths.set(key, width);
  return width;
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
      widths.clear();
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
    const document = element.ownerDocument;
    // A pixel of slack: subpixel text layout can differ from the canvas.
    return nativeRowSpacing(
      box - 1,
      lines.map((line) => {
        const text = line.trimEnd();
        return { width: textWidth(document, font, text), length: [...text].length };
      }),
      textWidth(document, font, "W".repeat(100)) / 100,
    );
    // `fonts` invalidates measurements taken before a web font loaded.
  }, [element, font, lines, box, fonts]);
  return spacing ? `${spacing}px` : undefined;
}

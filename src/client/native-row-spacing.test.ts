import test from "node:test";
import assert from "node:assert/strict";
import { measureRows, nativeRowSpacing } from "./native-row-spacing";

test("rows that already fit keep their natural spacing", () => {
  assert.equal(nativeRowSpacing(1056, [{ width: 1052, length: 120 }], 8.79), 0);
  assert.equal(nativeRowSpacing(1056, [], 8.79), 0);
  assert.equal(nativeRowSpacing(0, [{ width: 1060, length: 120 }], 8.79), 0);
});

test("the widest row a few pixels too wide is condensed just enough, never widened", () => {
  // Codex's footer filled to its last cell, with a fallback-font ⚠.
  const rows = [
    { width: 1040, length: 118 },
    { width: 1069.7, length: 121 },
    { width: 1060, length: 121 },
  ];
  const spacing = nativeRowSpacing(1056, rows, 8.79);
  assert.ok(spacing < 0);
  for (const row of rows)
    assert.ok(row.width + spacing * row.length <= 1056, JSON.stringify(row));
  assert.ok(spacing > -0.12, String(spacing));
});

test("a row far wider than the box (a resize not yet repainted) is left to wrap", () => {
  assert.equal(nativeRowSpacing(800, [{ width: 1063, length: 121 }], 8.79), 0);
  // ...without stopping a nearly fitting row from being condensed.
  assert.ok(
    nativeRowSpacing(
      1056,
      [
        { width: 1063, length: 121 },
        { width: 2000, length: 121 },
      ],
      8.79,
    ) < 0,
  );
});

/** A page that notes the texts each of its canvases has measured. */
function page() {
  const canvases: string[][] = [];
  const createElement = () => {
    const texts: string[] = [];
    canvases.push(texts);
    const measureText = (text: string) => {
      texts.push(text);
      return { width: text.length * 8 };
    };
    return { getContext: () => ({ font: "", measureText }) };
  };
  return { document: { createElement } as unknown as Document, canvases };
}

test("a full scrollback is measured once, not at every frame", () => {
  const { document, canvases } = page();
  const measured = () => canvases.reduce((sum, texts) => sum + texts.length, 0);
  const scrollback = Array.from({ length: 6000 }, (_, i) => `row ${i}   `);
  const { width, length } = measureRows(document, "14px once", scrollback)[5999];
  assert.deepEqual([width, length], [64, 8]);
  // Three terminals side by side: one more with a scrollback, one with a screen only.
  const beside = scrollback.map((line) => `beside ${line}`), menu = ["a menu"];
  for (let frame = 1; frame <= 400; frame++) {
    const live = Array.from({ length: 40 }, (_, i) => `live ${frame} ${i}`);
    assert.equal(measureRows(document, "14px once", [...scrollback, ...live]).length, 6040);
    measureRows(document, "14px once", beside);
    measureRows(document, "14px once", menu);
    assert.equal(measured(), 12_001 + frame * 40);
  }
  measureRows(document, "15px once", scrollback.slice(0, 3));
  assert.equal(measured(), 28_004, "a font has its own widths");
});

test("rows that are gone are let go of", (context) => {
  context.mock.timers.enable({ apis: ["Date"] });
  const { document, canvases } = page();
  const screen = (frame: number) => Array.from({ length: 40 }, (_, i) => `row ${frame * 40 + i}`);
  for (let frame = 0; frame < 300; frame++) {
    measureRows(document, "14px gone", screen(frame));
    context.mock.timers.tick(100);
  }
  // The browser holds on to what a canvas has measured.
  assert.ok(canvases.every((texts) => texts.length <= 1000));
  const before = canvases.flat().length;
  measureRows(document, "14px gone", screen(0));
  assert.equal(canvases.flat().length, before + 40);
});

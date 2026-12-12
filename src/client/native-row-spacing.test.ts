import test from "node:test";
import assert from "node:assert/strict";
import { nativeRowSpacing } from "./native-row-spacing";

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

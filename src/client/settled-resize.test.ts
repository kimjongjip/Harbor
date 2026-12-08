import assert from "node:assert/strict";
import test from "node:test";
import { RESIZE_SETTLE_MS, settledResize } from "./settled-resize";

test("a terminal follows its size only once the size holds, so a passing size never reaches the CLI", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let applied = 0;
  const settled = settledResize(() => applied++);
  // A monitor change: the size jumps and returns within a few frames.
  settled.schedule();
  t.mock.timers.tick(20);
  settled.schedule();
  t.mock.timers.tick(RESIZE_SETTLE_MS - 1);
  assert.equal(applied, 0);
  t.mock.timers.tick(1);
  assert.equal(applied, 1);
  // A drag of the window edge: one fit after the last move.
  for (let step = 0; step < 10; step++) {
    settled.schedule();
    t.mock.timers.tick(16);
  }
  assert.equal(applied, 1);
  t.mock.timers.tick(RESIZE_SETTLE_MS);
  assert.equal(applied, 2);
  // A closed terminal fits nothing afterwards.
  settled.schedule();
  settled.cancel();
  t.mock.timers.tick(RESIZE_SETTLE_MS * 2);
  assert.equal(applied, 2);
});

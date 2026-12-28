import test from "node:test";
import assert from "node:assert/strict";
import { when } from "./when";

test("a time names its day only when it is not today", () => {
  const now = new Date(2026, 11, 28, 15, 30).getTime();
  assert.equal(when(new Date(2026, 11, 28, 15, 12).getTime(), now), "15:12");
  assert.equal(when(new Date(2026, 11, 28, 0, 5).getTime(), now), "0:05");
  assert.equal(when(new Date(2026, 11, 27, 23, 59).getTime(), now), "어제 23:59");
  assert.equal(when(new Date(2026, 11, 24, 9, 1).getTime(), now), "12월 24일 9:01");
  assert.equal(when(new Date(2025, 11, 31, 9, 1).getTime(), now), "2025년 12월 31일 9:01");
});

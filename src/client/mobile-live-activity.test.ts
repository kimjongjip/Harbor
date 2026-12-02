import test from "node:test";
import assert from "node:assert/strict";
import { liveActivityLines } from "./mobile/live-activity";

const rule = "─".repeat(60);

test("the working card shows the latest lines above each CLI's input box", () => {
  // Codex: work status above the composer and its footer.
  assert.deepEqual(
    liveActivityLines([
      "› 테스트를 돌려줘",
      "",
      "• Ran npm test",
      "  └ 214 passed",
      "",
      "• Working (12s • esc to interrupt)",
      "",
      "› Ask Codex to do anything",
      "",
      "  gpt-6 high · ~/lab · 테스트",
      "  ? for shortcuts",
      "",
    ]),
    ["› 테스트를 돌려줘", "• Ran npm test", "└ 214 passed", "• Working (12s • esc to interrupt)"],
  );
  // Claude: spinner above a framed composer.
  assert.deepEqual(
    liveActivityLines(["⏺ Read(src/app.ts)", "✻ Thinking… (esc to interrupt)", rule, "❯ ", rule, "  ? for shortcuts"], 2),
    ["⏺ Read(src/app.ts)", "✻ Thinking… (esc to interrupt)"],
  );
  // AgY: the editor frame and status line are left out.
  assert.deepEqual(
    liveActivityLines(["● Ran (ls -la)", "⣾  Running command... 3s", rule, ">", rule, "esc to cancel    Gemini 4 Carbon · high"]),
    ["● Ran (ls -la)", "⣾  Running command... 3s"],
  );
  // A box-drawn table laid out for the PC's width is left out.
  assert.deepEqual(
    liveActivityLines([
      "  │ PCTree 후보 1,024개 │ 12.21 │ 13.20 │",
      "  └──────────────┴───────┴───────┘",
      "  - 후보만 계산하면 트리 조립이 묻힙니다.",
      "✻ Thinking… (esc to interrupt)",
      rule,
      "❯ ",
      rule,
    ]),
    ["- 후보만 계산하면 트리 조립이 묻힙니다.", "✻ Thinking… (esc to interrupt)"],
  );
  // No input box: just the last lines.
  assert.deepEqual(liveActivityLines(["a", "", "b", "c", ""], 2), ["b", "c"]);
  assert.deepEqual(liveActivityLines([]), []);
});

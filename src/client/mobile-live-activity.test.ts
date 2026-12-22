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
  // An answer Harbor typesets has rows without words on Claude's screen. The
  // card says how it begins, and nothing while its text has not arrived.
  const [first, second] = ["a", "b"].map((letter) => letter.repeat(20));
  const typeset = [
    `  ~HBR:${first}:0~`,
    `  ~HBR:${first}:1~`,
    "",
    "● Ran 1 shell command",
    "",
    `  ~HBR:${second}:0~`,
    "",
    "● Running 1 shell command…",
    "  ⎿  $ npm test",
    "",
    "✻ Thinking… (esc to interrupt)",
    "",
    rule,
    "❯ ",
    rule,
  ];
  const work = ["● Running 1 shell command…", "⎿  $ npm test", "✻ Thinking… (esc to interrupt)"];
  assert.deepEqual(
    liveActivityLines(
      typeset,
      undefined,
      new Map([
        [first, "\n## **먼저** 구조를 봅니다.\n\n둘째 문단입니다."],
        [second, "| 표 | 값 |\n| --- | --- |\n\n이제 `npm test`를 돌립니다."],
      ]),
    ),
    ["● 먼저 구조를 봅니다.", "● Ran 1 shell command", "● 이제 npm test를 돌립니다.", ...work],
  );
  assert.deepEqual(liveActivityLines(typeset), ["● Ran 1 shell command", ...work]);
  // The bullet of a running tool blinks and the spinner turns: same lines.
  const turning = (bullet: string, sign: string) =>
    liveActivityLines([
      "● 먼저 셉니다.",
      "",
      "  Ran 1 shell command",
      "",
      `${bullet} Running 1 shell command…`,
      "  ⎿  $ npm test",
      "",
      `${sign} Thinking… (3s · ↓ 40 tokens)`,
      "",
      rule,
      "❯ ",
      rule,
    ]);
  assert.deepEqual(turning("●", "✻"), [
    "● 먼저 셉니다.",
    "Ran 1 shell command",
    "● Running 1 shell command…",
    "⎿  $ npm test",
    "✻ Thinking… (3s · ↓ 40 tokens)",
  ]);
  for (const sign of "·✢✳✶✽*") assert.deepEqual(turning(" ", sign), turning("●", "✻"));
  // No input box: just the last lines.
  assert.deepEqual(liveActivityLines(["a", "", "b", "c", ""], 2), ["b", "c"]);
  assert.deepEqual(liveActivityLines([]), []);
});

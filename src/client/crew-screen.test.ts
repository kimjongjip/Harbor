import assert from "node:assert/strict";
import test from "node:test";
import { screenPose } from "./crew-screen";

/* The rows are those of the real programs: Claude Code 2.1.355, Codex 0.180
   and agy 1.5.20, with other words in them. */

const rule = "─".repeat(40);
/** What it did, the line that counts, the input box. */
const claude = (work: string[], counts = "✻ Baking… (12s · ↓ 340 tokens)", under: string[] = []) => [
  "❯ 표에서 빠진 값을 찾아 줘",
  "  두 번째 줄이다.",
  "",
  ...work,
  "",
  counts,
  ...under,
  "",
  rule,
  "❯ ",
  rule,
  "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
];
const codex = (work: string[], counts = "• Working (44s • esc to interrupt)", queue: string[] = []) => [
  "› 표에서 빠진 값을 찾아 줘",
  "",
  ...work,
  "",
  counts,
  "",
  ...queue,
  "",
  "› Ask Codex to do anything",
  "",
  "  gpt-6 high · ~/shop",
  "  ← for agents · ? for shortcuts",
];
const agy = (work: string[], hint = "esc to cancel") => [
  "> 표에서 빠진 값을 찾아 줘",
  "",
  ...work,
  rule,
  ">",
  rule,
  `${hint}                    Gemini 4 Carbon · high`,
];
const all = (
  provider: "claude" | "codex" | "antigravity",
  screen: (work: string[]) => string[],
  cases: readonly (readonly [readonly string[], string | undefined])[],
) => {
  for (const [work, pose] of cases)
    assert.equal(screenPose(provider, screen([...work])), pose, work.join(" / ") || "(nothing)");
};

test("what Claude does is read from the newest line of a tool", () => {
  all("claude", claude, [
    [["● Bash(npm test)", "  ⎿  Running…"], "run"],
    [["● Read(src/table.ts)", "  ⎿  Read 120 lines"], "read"],
    [['● Web Search("missing values")'], "search"],
    [['● Search(pattern: "value")', "  ⎿  Found 3 files"], "search"],
    [["● Update(src/table.ts)", "  ⎿  Added 2 lines"], "write"],
    [["● Update(C:\\shop\\src\\찾기.ts)", "  ⎿  Added 2 lines"], "write"],
    [['● harbor - harbor_ask (MCP)(to: "agy")'], "talk"],
    [["● Read 3 files, ran 2 shell commands (ctrl+o to expand)"], "read"],
    // It has a name before the rest is known, and later a title of its own.
    [["● Bash"], "run"],
    [["● 두 파일이 같은지 비교", "  ⎿  $ diff -s a.txt b.txt"], "run"],
    [["● Searching the folders for table.ts · 8s", "  ⎿  $ where.exe /R . table.ts"], "search"],
    [["● Bash(npm run build -- --mode", "      production)", "  ⎿  Running…"], "run"],
    [["● Read(src/table.ts)", "  ⎿  Read 120 lines", "", "● Bash(npm test)", "  ⎿  Running…"], "run"],
    [["● Bash(npm test)", "  ⎿  ok", "", "● 표에 빠진 값이 두 개 있습니다. 원본과 견주어"], "type"],
  ]);
});
test("the bullet of a tool that runs is off half of the time", () => {
  all("claude", claude, [
    [["  Bash(npm test)", "  ⎿  Running…"], "run"],
    [["  Running 1 shell command · 2s…", "  ⎿  $ npm test"], "run"],
    [["  Reading 2 files…"], "read"],
    [["  Ran 1 shell command"], "run"],
  ]);
});
test("an answer is written, whatever is in it", () => {
  all("claude", claude, [
    [["● 두 가지입니다.", "  Running the tests takes a while."], "type"],
    [["● 이렇게 고치면 됩니다.", "", "  Number(value)", "  const b = 2;"], "type"],
    [["● 이렇게 셉니다.", "", "  SELECT", "  COUNT(*)", "  FROM orders"], "type"],
    [["● 출력은 이렇습니다.", "", "  > shop@1.0.0 test", "  > vitest"], "type"],
    [["● Found the cause: the table has no index."], "type"],
    [["● 결과입니다.", "", "  All 12 tests pass."], "type"],
    [["● 결과입니다.", "", "  Found 3 places where a value is missing."], "type"],
    [["● 결과입니다.", "", "  Next Tasks", "", "  Tests"], "type"],
    [["● Added a test for it, and it passes."], "type"],
    [["● Bash(npm test)", "  ⎿  ok", "", "● 시험이 모두 통과했습니다 (12s)"], "type"],
    [["● Bash(npm test)", "  ⎿  ok", "", "● 표입니다.", "", "  ┌────┐", "  │ 5  │", "  └────┘"], "type"],
    // Harbor has set the answer itself and keeps the rows for it.
    [["● Bash(npm test)", "  ⎿  ok", "", "  ~HBR:0123456789abcdef0123:0~"], "type"],
  ]);
});
test("a model that thinks, and one that has not begun", () => {
  const says = (counts: string, under: string[] = []) => claude(["● Bash(npm test)", "  ⎿  ok"], counts, under);
  assert.equal(screenPose("claude", says("✻ Baking… (12s · ↓ 340 tokens · thinking with high effort)")), "think");
  assert.equal(screenPose("claude", says("✻ Baking… (12s · ↓ 340", ["tokens · thinking)"])), "think");
  // One of the words it turns.
  assert.equal(screenPose("claude", says("· Thinking… (7s · ↓ 20 tokens)")), "run");
  assert.equal(screenPose("claude", says("· Thinking… (7s · ↓ 20 tokens · thinking)")), "think");
  // It says for how long it has thought while the tool runs.
  assert.equal(screenPose("claude", says("✻ Baking… (1m 2s · thought for 4s)")), "run");
  assert.equal(screenPose("claude", says("✻ Baking…", ["  ⎿  Tip: Use /btw to ask a side question"])), "run");
  assert.equal(screenPose("claude", claude([])), "think");
  assert.equal(screenPose("codex", codex([], "• Working (2s • esc to interrupt)")), "think");
  assert.equal(screenPose("codex", codex([], "• Starting MCP servers (3/4): harbor (0s • esc to interrupt)")), "think");
  assert.equal(screenPose("antigravity", agy(["⣾  Generating..."])), "think");
});

test("what Codex does is read from its reports", () => {
  all("codex", codex, [
    [["• Running npm test"], "run"],
    [["    ▸ Running npm test"], "run"],
    [["    ▸ Ran 2 commands"], "run"],
    [["    ▸ 2 tool calls · Running npm test"], "run"],
    [["    ▸ Reading table.ts"], "read"],
    [["• Explored", "  └ Read table.ts", "    Search value in src"], "search"],
    [["• Explored", "  └ Search value in src", "    Read table.ts"], "read"],
    [["• Edited src/table.ts (+13 -0)", "    1 +const a = 1;", "    + Show details"], "write"],
    [["• Added src/table.ts (+13 -0)"], "write"],
    [["• Updated Plan", "  └ □ 표 고치기"], "think"],
    [['• Called harbor.harbor_ask({"to":"agy"})'], "talk"],
    [["• Ran npm test", "  └ > shop@1.0.0 test", "    > vitest"], "run"],
    [["• 표에 빠진 값이 두 개 있습니다."], "type"],
    [["• 요청은 이렇습니다.", "", "  > 표를 고쳐 줘", "", "  그래서 고쳤습니다."], "type"],
  ]);
});
test("Codex keeps the first row of the question above a long answer", () => {
  const filled = (row: number) => row === 0;
  const answer = ["› 표에서 빠진 값을 찾아 줘", "", "  1. 원본", "", "     두 값이 없습니다.", "  2. 사본", "", "› Ask"];
  assert.equal(screenPose("codex", answer, filled), "type");
  // A question of several parts is nothing that Codex has written.
  const asked = ["› 순서대로 해 줘.", "", "  1. 표 읽기", "", "", "• Working (1s • esc to interrupt)", "", "› Ask"];
  assert.equal(screenPose("codex", asked, (row) => row < 4), "think");
});

test("messages that wait stand between the work and the box", () => {
  // Claude fills their rows, and has its note only below the last one.
  const note = "  ⎿  Queued · ctrl+x ctrl+s to send now";
  const messages = [
    ["❯ 색은 파란색으로 해 줘"],
    ["❯ 색은 파란색으로 해 줘", "", "❯ 시험도 함께 돌려 줘", "", "❯ 그다음에 정리해 줘"],
    ["❯ Read the notes first.", "  Then run the tests."],
    ["❯ 첫째 줄", "  둘째 줄", "  … +5 lines"],
    ["❯ 첫째 줄", "  … +3 lines", "", "❯ 다음 것", "  … +3 lines"],
    ["! git status"],
    ["❯ 색은 파란색으로 해 줘", "", "! git status"],
  ];
  for (const message of messages) {
    const waits = [...message, note, ""];
    for (const filled of [undefined, (lines: string[]) => (row: number) => message.includes(lines[row]) && !/…/.test(lines[row]) && !!lines[row]])
      for (const [work, pose] of [
        [["● Bash(npm test)", "  ⎿  Running…"], "run"],
        [["  Waiting for the server · 2s", "  ⎿  $ npm start"], "run"],
        [["● Read(src/table.ts)", "  ⎿  Read 120 lines"], "read"],
        [["● Update(src/table.ts)", "  ⎿  Added 2 lines"], "write"],
        [["● Bash(npm test)", "  ⎿  ok", "", "● 표에 빠진 값이"], "type"],
      ] as const) {
        const lines = claude([...work, "", ...waits]);
        assert.equal(screenPose("claude", lines, filled?.(lines)), pose, [...work, ...message].join(" / "));
      }
  }
  all("claude", claude, [
    // It has been given this one.
    [["● Bash(npm test)", "  ⎿  ok", "", "❯ 색은 파란색으로 해 줘"], "think"],
    // A command of the user that runs, and a turn of which nothing is seen yet.
    [["! npm test", "  ⎿  Running… (2s)", "     (ctrl+b to run in background)", "", "❯ 그다음에 정리해 줘", note], "run"],
    [["● 다 고쳤습니다.", "", "✻ Baked for 4s · done 오후 2:01", "", "❯ 시험을 돌려 줘", "", "❯ 그다음에 정리해 줘", note], "think"],
  ]);
  const under = (queue: string[]) => (work: string[]) => codex(work, undefined, queue);
  for (const queue of [
    ["• Queued follow-up inputs", "  ↳ 그다음에 시험도 돌려 줘", "    ctrl+↑ to edit"],
    ["• Queued follow-up inputs", "  ? 2 questions", "    ctrl+↑ to answer"],
    [
      "• Messages to be submitted after next",
      "  tool call (press esc to interrupt",
      "  and send immediately)",
      "  ↳ 색은 파란색으로",
    ],
  ])
    all("codex", under(queue), [
      [["    ▸ Running npm test"], "run"],
      [["• 표에 빠진 값이"], "type"],
    ]);
  all("antigravity", (work) => agy(work, "Press up to edit queued messages"), [
    [["● Ran (npm test) (ctrl+o to expand)", "▸ 시험도 함께 돌려 줘 (alt+m to send immediately)"], "run"],
    [["  표에 빠진 값이 두 개 있습니다.", "▸ Run the tests too (alt+m to send immediately)"], "type"],
  ]);
});
test("Claude's list of its helpers is none of its own work", () => {
  const list = ["", "● main", "  ◯ general-purpose  Check the input  17m 15s · ↓ 244.7k tokens"];
  assert.equal(
    screenPose("claude", claude(["● Update(src/table.ts)", "  ⎿  Added 2 lines"], undefined, list)),
    "write",
  );
});
test("agy hides what its tools print, so all below them is its answer", () => {
  const read = "● Explored 1 file (table.ts) (ctrl+o to expand)",
    thought = "○ Thought for 5.8s (The folder holds several tables. Each one needs a look before the cou...)";
  all("antigravity", agy, [
    [[thought], "think"],
    [["▸ Thought for 8s, 474 tokens"], "think"],
    [["⣟  The folder holds several tables. Each one needs a look before the values are cou..."], "think"],
    // Not what the words of a thought say.
    [["⣽  Drafting rows four through eighteen one after another. Verifying the cou... 1s"], "think"],
    [[thought, "○ Running (npm test) (ctrl+o to expand)", "⣷  Running command... 1s"], "run"],
    [[thought, "● Ran (npm test)", read, "⣷  Reading file..."], "read"],
    [[read], "read"],
    [["○ Exploring 2 files (a.ts, b.ts) (ctrl+o to expand)"], "read"],
    [["● Ran (npm test)", "⣷  A thought about the output that goes on for longer than one row can sh..."], "think"],
    [["● Searched web (missing values) (ctrl+o to expand)"], "search"],
    // It still says what it did before it began to write.
    [[read, "", "  표에 빠진 값이", "⡿  Reading file..."], "type"],
    [["● Ran (npm test)", "", "  시험이 모두 통과했습니다.", "⣻  Working..."], "type"],
    [["● Edited 1 file (table.ts) (ctrl+o to expand)", "", "   파일      │ 값", "  ───────────┼────", "   table.ts  │ 5"], "type"],
    [[thought, "", "  1. 원본에는 값이 있습니다.", "⢿  Drafting rows four through eighteen one after ano..."], "type"],
    [[read, "", "  table.ts를 읽었습니다.", "", read, "⣟  Reading file..."], "read"],
  ]);
});
test("agy counts nothing, but says what it waits for", () => {
  all("antigravity", agy, [
    [["● Bash(npm test)"], "run"],
    [["● Ran (ls)"], "run"],
    [["● Read(src/table.ts)"], "read"],
    [["● Ran (ls)", "⣟  Reading file..."], "read"],
    [["● Read(src/table.ts)", "⣟  Running command... 3s"], "run"],
    [["  표에 빠진 값이 두 개 있습니다."], "type"],
    [[], "think"],
  ]);
});
test("a screen that does not tell leaves the figure as it is", () => {
  const earlier = ["❯ 표를 고쳐 줘", "", "● Update(src/table.ts)", "  ⎿  Added 2 lines", ""];
  const now = ["❯ 이제 시험을 돌려 줘", "", "● Bash(npm test)", "  ⎿  Running…", ""];
  for (const provider of ["claude", "codex", "antigravity"] as const) {
    assert.equal(screenPose(provider, []), undefined);
    assert.equal(screenPose(provider, ["", "", ""]), undefined);
    // Half of a frame: the input box is still missing.
    assert.equal(screenPose(provider, [...earlier, ...now]), undefined);
  }
  // It is through; that is told by other means.
  const done = claude(["● 다 고쳤습니다.", "", "✻ Baked for 4s · done 오후 2:01"], "");
  assert.equal(screenPose("claude", done), undefined);
  // Only what a tool has printed is left on the screen.
  const [, , , ...rest] = claude([]);
  assert.equal(screenPose("claude", ["     29", "     30", ...rest]), undefined);
});

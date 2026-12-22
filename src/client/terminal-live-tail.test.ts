import test from "node:test";
import assert from "node:assert/strict";
import {
  drawnCalls,
  liveTail,
  toolWords,
  questionEnd,
  type LiveTailInput,
  type LiveTool,
  type RowMark,
  type ShownText,
} from "./terminal-live-tail";

/** How a row is drawn, as its first character: a text, a tool's bold name, a
 * grey or coloured bullet, a filled question. */
const marks: Record<string, RowMark | undefined> = {
  " ": undefined,
  t: { tone: "text" },
  b: { tone: "text", bold: true },
  m: { tone: "muted" },
  M: { tone: "muted", bold: true },
  a: { tone: "accent" },
  A: { tone: "accent", bold: true },
  f: { tone: "text", filled: true },
};
const screen = (...rows: string[]) => ({
  lines: rows.map((row) => row.slice(2)),
  marks: rows.map((row) => marks[row[0]]),
  floor: 0,
  limit: rows.length,
});
const tail = (
  rows: string[],
  options: Partial<LiveTailInput> & { shown?: ShownText[] } = {},
) =>
  liveTail({
    ...screen(...rows),
    codex: false,
    shown: [],
    calls: 0,
    answers: new Map(),
    toolOnDisplay: false,
    toolBelow: false,
    ...options,
  });
const question = (text: string, callsAfter = 0): ShownText => ({
  kind: "question",
  id: "q",
  text,
  callsAfter,
});
const said = (id: string, text: string, callsAfter = 0): ShownText => ({
  kind: "text",
  id,
  text,
  callsAfter,
});
const answers = (...blocks: [id: string, messageId: string, text: string][]) =>
  new Map(blocks.map(([id, messageId, text]) => [id, { messageId, text }]));
const id = (digit: string) => digit.repeat(20);

const ask = "f|❯ 두 가지 시험을 차례로 돌려 줘";
const askText = question("두 가지 시험을 차례로 돌려 줘", 1);

test("the blinking bullet of a running tool changes nothing about what is new", () => {
  const shown = [askText, said("a", "먼저 단위 시험을 돌리겠습니다.", 0)];
  const rows = (bullet: string) => [
    ask,
    "  ",
    "t|● 먼저 단위 시험을 돌리겠습니다.",
    "  ",
    bullet,
    "m|  ⎿  $ npm test",
    "  ",
  ];
  const on = tail(rows("M|● Running 1 shell command…"), { shown }),
    off = tail(rows("b|  Running 1 shell command…"), { shown });
  assert.deepEqual(on, off);
  assert.equal(on.start, 4);
  assert.equal(on.runningTool, true);
  assert.deepEqual(on.texts, []);
  assert.deepEqual(on.tools, [
    {
      start: 4,
      end: 6,
      running: true,
      count: 1,
      joins: true,
      title: "Running 1 shell command…",
      detail: "$ npm test",
    },
  ]);
});

test("a saved text is found however the CLI prints it", () => {
  const text = [
    "결과를 정리했습니다. 자세한 내용은 [보고서](docs/report.md)에 있습니다.",
    "",
    "- 첫째 항목",
    "- 둘째 항목",
    "",
    "```bash",
    "npm run build",
    "```",
    "",
    "| 이름 | 값 |",
    "| --- | --- |",
    "| 시간 | 3초 |",
  ].join("\n");
  const claude = [
    "t|● 결과를 정리했습니다. 자세한 내용은 보고서 (docs/report.md)에",
    "  |  있습니다.",
    "  ",
    "  |  - 첫째 항목",
    "  |  - 둘째 항목",
    "  ",
    "  |  npm run build",
    "  ",
    "  |  ┌──────┬──────┐",
    "  |  │ 이름 │  값  │",
    "  |  ├──────┼──────┤",
    "  |  │ 시간 │ 3초  │",
    "  |  └──────┴──────┘",
  ].map((row) => (row.startsWith("  |") ? "t|" + row.slice(3) : row));
  const codex = [
    "t|• 결과를 정리했습니다. 자세한 내용은 보고서에 있습니다.",
    "  ",
    "t|  • 첫째 항목",
    "t|  • 둘째 항목",
    "  ",
    "t|  npm run build",
    "  ",
    "t|   이름   값",
    "t|  ━━━━━━  ━━━━━",
    "t|   시간   3초",
  ];
  for (const [rows, isCodex] of [
    [claude, false],
    [codex, true],
  ] as const) {
    const layout = tail([...rows, "  "], {
      codex: isCodex,
      shown: [askText, said("a", text)],
    });
    assert.equal(layout.anchored, true);
    assert.deepEqual(
      { start: layout.start, texts: layout.texts, tools: layout.tools },
      { start: rows.length + 1, texts: [], tools: [] },
    );
  }
});

test("only the text the transcript does not have is new, and it is whole", () => {
  const shown = [askText, said("a", "먼저 단위 시험을 돌리겠습니다.", 1)];
  const layout = tail(
    [
      ask,
      "  ",
      "t|● 먼저 단위 시험을 돌리겠습니다.",
      "  ",
      "m|  Ran 1 shell command",
      "  ",
      "t|● 단위 시험은 모두 통과했습니다. 이제 화면",
      "t|  시험을 시작합니다.",
      "  ",
      "t|  - 항목",
      "  ",
    ],
    { shown, calls: 1 },
  );
  assert.equal(layout.start, 6);
  assert.deepEqual(layout.texts, [{ start: 6, end: 10, whole: true }]);
  assert.deepEqual(layout.tools, []);
  assert.equal(layout.runningTool, false);
});

test("an answer Harbor typesets is known by its message, not by a bullet", () => {
  const shown = [askText, said("m1", "먼저 단위 시험을 돌리겠습니다.", 1)];
  const rows = [
    `  ~HBR:${id("a")}:0~`,
    `  ~HBR:${id("a")}:1~`,
    "  ",
    "m|  Ran 1 shell command",
    "  ",
    `  ~HBR:${id("b")}:0~`,
    `  ~HBR:${id("b")}:1~`,
    "  ",
  ];
  const known = answers(
    [id("a"), "m1", "먼저 단위 시험을 돌리겠습니다."],
    [id("b"), "m2", "이제 화면 시험을 시작합니다."],
  );
  const newer = tail(rows, { shown, calls: 1, answers: known });
  assert.equal(newer.start, 5);
  assert.deepEqual(newer.newAnswers, [id("b")]);
  // Once it is saved as well nothing is left to show.
  const saved = tail(rows, {
    shown: [...shown, said("m2", "이제 화면 시험을 시작합니다.")],
    calls: 1,
    answers: known,
  });
  assert.equal(saved.start, rows.length);
  assert.deepEqual(saved.newAnswers, []);
});

test("the end of the previous turn's answer is no new text while the next one starts", () => {
  const layout = tail(
    ["t|● 지난 답변의 마지막 문장입니다.", "  ", ask, "  "],
    {
      shown: [question("두 가지 시험을 차례로 돌려 줘")],
      previous: "앞부분입니다.\n\n지난 답변의 마지막 문장입니다.",
    },
  );
  assert.equal(layout.start, 4);
  assert.deepEqual(layout.texts, []);
});

test("a text whose beginning has scrolled away is recognized by its end", () => {
  const long = Array.from(
    { length: 12 },
    (_, index) => `${index + 1}번째 문장은 화면 한 줄을 차지합니다.`,
  ).join(" ");
  const shown = [askText, said("a", long, 1)];
  const rows = [
    "t|  10번째 문장은 화면 한 줄을 차지합니다. 11번째 문장은 화면 한",
    "t|  줄을 차지합니다. 12번째 문장은 화면 한 줄을 차지합니다.",
    "  ",
    "M|● Bash(npm run e2e)",
    "m|  ⎿  Running…",
  ];
  const layout = tail(rows, { shown, calls: 1, pending: 1 });
  assert.equal(layout.anchored, true);
  assert.equal(layout.start, 3);
  assert.deepEqual(layout.texts, []);
  assert.equal(layout.tools.length, 1);
  // The same rows of a text that is not saved: new, but without its beginning.
  const fresh = tail(rows.slice(0, 3), { shown: [askText], calls: 1 });
  assert.deepEqual(fresh.texts, [{ start: 0, end: 2, whole: false }]);
});

test("Codex types a text its record already has: the transcript is ahead", () => {
  const text =
    "표를 읽은 뒤 계산 순서를 다시 확인하겠습니다. 그다음에 결과를 두 문장으로 정리합니다.";
  const layout = tail(
    [
      "f|› 두 가지 시험을 차례로 돌려 줘",
      "f|",
      "t|• 표를 읽은 뒤 계산 순서를 다시 확인하겠습니다. 그다음에",
      "  ",
    ],
    { codex: true, shown: [question("두 가지 시험을 차례로 돌려 줘"), said("a", text)] },
  );
  assert.equal(layout.start, 4);
  assert.deepEqual(layout.texts, []);
});

test("a new text that begins like the last one is still a new one", () => {
  const first = "확인했습니다. 첫 번째 파일에는 문제가 없습니다.";
  const layout = tail(
    [
      `t|● ${first}`,
      "  ",
      "m|  Read 1 file",
      "  ",
      "t|● 확인했습니다. 첫 번째",
      "  ",
    ],
    { shown: [askText, said("a", first, 1)], calls: 1 },
  );
  assert.deepEqual(layout.texts, [{ start: 4, end: 5, whole: true }]);
});

test("Codex pins a question's first line; what stands below it need not follow it", () => {
  const shown = [
    question("긴 질문의 첫 줄입니다.\n\n1. 첫째 일\n2. 둘째 일"),
    said("a", "첫째 일을 끝냈고 이제 둘째 일을 시작하겠습니다.", 1),
  ];
  const layout = tail(
    [
      "f|› 긴 질문의 첫 줄입니다. 1. 첫째 일 2. …",
      "t|  이제 둘째 일을 시작하겠습니다.",
      "m|    ▸ Ran npm test",
      "  ",
      "t|• 둘째 일도 끝났습니다. 남은",
    ],
    { codex: true, shown, calls: 1 },
  );
  assert.equal(layout.start, 4);
  assert.deepEqual(layout.texts, [{ start: 4, end: 5, whole: true }]);
  assert.deepEqual(layout.tools, []);
});

test("Codex's line for all tools of a turn is neither a tool nor a text", () => {
  const layout = tail(
    [
      "t|• 시험을 시작하겠습니다.",
      "m|    ▸ Ran npm test",
      "  ",
      "m|    ▸ Worked for 48s • 1:15 PM",
      "  ",
      "t|• 시험이 모두 통과했습니다.",
    ],
    {
      codex: true,
      shown: [askText, said("a", "시험을 시작하겠습니다.", 1)],
      calls: 1,
    },
  );
  assert.equal(layout.start, 5);
  assert.deepEqual(layout.texts, [{ start: 5, end: 6, whole: true }]);
  assert.deepEqual(layout.tools, []);
});

test("a finished tool is new until its record is read, then it is not repeated", () => {
  const text = "먼저 단위 시험을 돌리겠습니다.";
  const rows = [
    `t|● ${text}`,
    "  ",
    "A|● Bash(npm test)",
    "m|  ⎿  72 tests passed",
    "m|     3 skipped",
    "m|     finished in 4.1 s",
    "  ",
  ];
  const before = tail(rows, { shown: [askText, said("a", text)] });
  assert.equal(before.start, 2);
  assert.equal(before.runningTool, false);
  assert.deepEqual(
    before.tools.map(({ title, detail, running }) => ({ title, detail, running })),
    [{ title: "Bash(npm test)", detail: "72 tests passed", running: false }],
  );
  // Its saved step is one line and a result: the rest of the output would
  // only push the page up and let it fall back.
  assert.deepEqual([...before.hidden], [4, 5]);
  const after = tail(rows, { shown: [askText, said("a", text, 1)], calls: 1 });
  assert.equal(after.start, rows.length);
  assert.deepEqual(after.tools, []);
});

test("a saved call without a result is the running tool on the screen", () => {
  const text = "먼저 단위 시험을 돌리겠습니다.";
  const rows = [`t|● ${text}`, "  ", "M|● Bash(npm test)", "m|  ⎿  Running…"];
  const shown = [askText, said("a", text, 1)];
  // Its record has been on display: the screen need not show it again.
  assert.equal(
    tail(rows, { shown, calls: 1, pending: 1, toolOnDisplay: true }).start,
    rows.length,
  );
  // It has not: the rows show it, and say so, for its record to stay away.
  const native = tail(rows, { shown, calls: 1, pending: 1 });
  assert.equal(native.start, 2);
  assert.equal(native.runningTool, true);
});

test("one row for several calls counts only those the transcript does not show", () => {
  const text = "네 가지를 한꺼번에 확인하겠습니다.";
  const rows = [
    `t|● ${text}`,
    "  ",
    "M|● Running 4 shell commands · 12s…",
    "m|  ⎿  $ npm run e2e",
    "  ",
  ];
  const at = (calls: number, pending: number) =>
    tail(rows, { shown: [askText, said("a", text, calls)], calls, pending }).tools.map(
      ({ count, joins }) => ({ count, joins }),
    );
  assert.deepEqual(at(0, 0), [{ count: 4, joins: true }]);
  assert.deepEqual(at(3, 1), [{ count: 2, joins: true }]);
  // All of them have ended. The CLI keeps "Running" until its next text.
  assert.deepEqual(at(4, 0), []);
});

test("a command that Claude can send to the background keeps that offer", () => {
  const text = "먼저 단위 시험을 돌리겠습니다.";
  const layout = tail(
    [
      `t|● ${text}`,
      "  ",
      "M|● Running 1 shell command · 5s…",
      "m|  ⎿  $ npm run e2e",
      "m|     (ctrl+b to run in background)",
    ],
    {
      shown: [askText, said("a", text, 1)],
      calls: 1,
      pending: 1,
      toolOnDisplay: true,
    },
  );
  assert.equal(layout.tools[0].hint, "(ctrl+b to run in background)");
  assert.equal(layout.tools[0].detail, "$ npm run e2e");
});

test("what follows a new text belongs below it, not to the group above", () => {
  const layout = tail(
    [
      "t|● 저장된 문장입니다. 이제 시작하겠습니다.",
      "  ",
      "t|● 아직 저장되지 않은 문장입니다.",
      "  ",
      "M|● Bash(npm test)",
      "m|  ⎿  Running…",
    ],
    { shown: [askText, said("a", "저장된 문장입니다. 이제 시작하겠습니다.")] },
  );
  assert.equal(layout.start, 2);
  assert.deepEqual(layout.texts, [{ start: 2, end: 3, whole: true }]);
  assert.deepEqual(
    layout.tools.map(({ start, joins }) => ({ start, joins })),
    [{ start: 4, joins: false }],
  );
  assert.equal(layout.runningTool, false);
});

test("a bold paragraph, a list and code inside a text are no tools", () => {
  const layout = tail(
    [
      "t|● 새로 쓰는 답변의 첫 문장입니다.",
      "  ",
      "b|  요약",
      "  ",
      "t|  1. 첫째",
      "t|  2. 둘째",
      "  ",
      "t|      const value = 1;",
      "  ",
      "t|  마지막 문장입니다.",
    ],
    { shown: [askText] },
  );
  assert.deepEqual(layout.texts, [{ start: 0, end: 10, whole: true }]);
  assert.deepEqual(layout.tools, []);
});

test("Claude's line for ended calls is no paragraph, whatever its colour", () => {
  for (const drawn of ["m", "t"])
    assert.deepEqual(
      tail(
        [
          "t|● 저장되지 않은 첫 문장입니다.",
          "  ",
          `${drawn}|  Searched for 2 patterns, read 1 file`,
          "  ",
          "t|● 그다음 문장입니다.",
        ],
        { shown: [askText], calls: 1 },
      ).texts,
      [
        { start: 0, end: 1, whole: true },
        { start: 4, end: 5, whole: true },
      ],
      drawn,
    );
});

test("nothing recognized: only the newest text can be new", () => {
  const layout = tail(
    [
      "t|● 알 수 없는 이전 화면의 문장",
      "  ",
      "t|● 새로 나온 문장",
      "  ",
    ],
    { shown: [askText, said("a", "화면에서 이미 지나간 다른 이야기입니다.")] },
  );
  assert.equal(layout.anchored, false);
  assert.equal(layout.start, 2);
});

test("the place of a tool tells a moment without it from its end", () => {
  const text = "먼저 단위 시험을 돌리겠습니다.";
  const shown = [askText, said("a", text)];
  const running = tail(
    [`t|● ${text}`, "  ", "M|● Bash(npm test)", "m|  ⎿  Running…"],
    { shown },
  );
  const gone = tail([`t|● ${text}`, "  ", "  ", "  "], { shown });
  assert.equal(running.place.after, gone.place.after);
  assert.equal(running.place.calls, gone.place.calls);
  assert.ok(gone.place.tools < running.place.tools);
});

test("a question ends where its filled rows end", () => {
  const { lines, marks: drawn } = screen(
    "f|❯ 첫 줄",
    "f|  둘째 줄",
    "f|",
    "  ",
    "t|● 답변",
  );
  assert.equal(questionEnd(lines, 0, 5, drawn), 3);
  assert.equal(questionEnd(lines, 1, 5, drawn), undefined);
  // An option of a dialog has the same arrow, but not the colour.
  const dialog = screen("t|❯ 1. Yes", "t|  2. No");
  assert.equal(questionEnd(dialog.lines, 0, 2, dialog.marks), undefined);
  assert.equal(questionEnd(dialog.lines, 0, 2), 2);
});

test("a question keeps the bullets and tool rows its user typed or pasted", () => {
  const text =
    "차례로 고쳐 줘:\n• 로그인 화면의 오타\n● Bash(npm test)\n  ⎿  Error: exit 1\n▸ 저장 버튼의 색";
  const asked = [
    "f|❯ 차례로 고쳐 줘:",
    "f|  • 로그인 화면의 오타",
    "f|  ● Bash(npm test)",
    "f|    ⎿  Error: exit 1",
    "f|  ▸ 저장 버튼의 색",
    "  ",
  ];
  const ran = "m|  Ran 1 shell command";
  // Also once its first rows have left the screen.
  for (const rows of [asked, asked.slice(1), asked.slice(2)]) {
    const waiting = tail(rows, { shown: [question(text)] });
    assert.equal(waiting.start, rows.length);
    assert.deepEqual([waiting.texts, waiting.tools], [[], []]);
    const worked = tail([...rows, ran], { shown: [question(text, 1)], calls: 1 });
    assert.equal(worked.hidden.size + worked.start, rows.length + 1);
    assert.deepEqual([worked.texts, worked.tools], [[], []]);
    // A text that repeats a line of the question is still a new one.
    const said = tail([...rows, "t|● 로그인 화면의 오타를 고쳤습니다."], { shown: [question(text)] });
    assert.deepEqual(said.texts, [{ start: rows.length, end: rows.length + 1, whole: true }]);
    assert.deepEqual(said.tools, []);
  }
});

const askedQuestions = [
  "a|? 어떤 색으로 할까요?",
  " |",
  "a|  • 빨강",
  "a|  • 파랑",
  " |",
  "a|? 이름은 무엇으로 할까요?",
  " |",
];
const savedQuestions = "어떤 색으로 할까요?\n- 빨강\n- 파랑\n\n이름은 무엇으로 할까요?";

test("what Codex asks meanwhile is one text, on the screen as in the transcript", () => {
  const before = ["m|• 먼저 묻고 바로 계속하겠습니다.", " |"],
    after = ["m|• 이제 첫 번째 명령을 돌립니다.", " |"],
    shown = [said("a", "먼저 묻고 바로 계속하겠습니다.")];
  // Not saved yet: one text with both questions, none of them drawn as code.
  const fresh = tail([...before, ...askedQuestions, ...after], { codex: true, shown });
  assert.deepEqual(
    fresh.texts.map(({ start, end }) => [start, end]),
    [
      [2, 8],
      [9, 10],
    ],
  );
  // Saved: only what comes after it is new.
  const known = tail([...before, ...askedQuestions, ...after], {
    codex: true,
    shown: [...shown, said("call", savedQuestions)],
  });
  assert.equal(known.start, 9);
  assert.equal(known.texts.length, 1);
  // Its first question has scrolled away.
  const cut = tail([...askedQuestions.slice(3), ...after], {
    codex: true,
    shown: [...shown, said("call", savedQuestions)],
  });
  assert.equal(cut.start, 4);
  assert.equal(cut.texts.length, 1);
});

test("an answer to Codex's question is the prompt that the transcript has", () => {
  const rows = [
    "m|• 이제 첫 번째 명령을 돌립니다.",
    " |",
    "f|",
    "f|↪ Re: 어떤 색으로 할까요?",
    "f|",
    "f|  파랑",
    "f|",
    " |",
    "m|• 파랑으로 하겠습니다.",
    " |",
  ];
  const layout = tail(rows, {
    codex: true,
    shown: [
      said("b", "이제 첫 번째 명령을 돌립니다."),
      question("Re: 어떤 색으로 할까요?\n\n파랑"),
    ],
  });
  assert.equal(layout.start, 8);
  assert.equal(layout.texts.length, 1);
});

test("rows that report no call do not stand for a saved one", () => {
  const known = [said("a", "두 가지를 함께 살펴보겠습니다.", 1)];
  const rows = (line: string) => ["m|● 두 가지를 함께 살펴보겠습니다.", " |", line, " |"];
  for (const line of [
    'm|● Background command "Rebuild" completed (exit code 0)',
    'a|● Agent "Review the diff" completed',
    "m|  Recalled 2 memories",
    "m|  Ran 1 stop hook",
    "m|  Thought for 4s",
  ])
    assert.deepEqual(tail(rows(line), { shown: known, calls: 1 }).tools, [], line);
  assert.equal(
    tail(rows("m|  Ran 1 shell command"), { shown: [said("a", "두 가지를 함께 살펴보겠습니다.")] }).tools.length,
    1,
  );
});

test("a coloured word or a quote's bar makes a text no tool", () => {
  const rows = ["a|● 색이 있는 낱말로 시작하는 문장입니다.", " |", "m|  ▎ 인용한 문장입니다.", " |"];
  const layout = tail(rows);
  assert.equal(layout.tools.length, 0);
  assert.equal(layout.texts.length, 1);
});

test("of several calls at once the row stands for the one it names", () => {
  const tool = (title: string, detail: string, count = 1): LiveTool => ({
    start: 0,
    end: 2,
    running: true,
    count,
    joins: true,
    title,
    detail,
  });
  const calls = [
    { id: "one", command: "npm run first-fixture" },
    { id: "two", command: "npm run second-fixture" },
    { id: "three", command: "" },
  ];
  assert.deepEqual(drawnCalls(calls, [tool("Running 1 shell command…", "$ npm run second-fixture")]), ["two"]);
  // It says none of them: the oldest one.
  assert.deepEqual(drawnCalls(calls, [tool("Reading 1 file…", "")]), ["one"]);
  assert.deepEqual(drawnCalls(calls, [tool("Running 2 shell commands…", "$ npm run second-fixture", 2)]), ["two", "one"]);
  assert.deepEqual(drawnCalls(calls.slice(0, 1), [tool("Running", "", 3)]), ["one"]);
});

test("a turn with thousands of saved texts is read again without delay", () => {
  const shown = Array.from({ length: 3000 }, (_, index) =>
    said(`s${index}`, `**${index}번째** 진행 보고입니다. ${"긴 문장이 이어집니다. ".repeat(12)}`),
  );
  const rows = ["m|● 새 문장입니다.", " |"];
  tail(rows, { shown });
  const began = performance.now();
  for (let round = 0; round < 5; round++) tail(rows, { shown });
  assert.ok(performance.now() - began < 500, `${performance.now() - began} ms`);
});

test("a list in a report begins no question of Codex", () => {
  // Codex draws the bullets of all lists in the colour of its choices.
  const report = "두 곳을 확인했습니다.\n\n- 입력란의 자리\n- 목록의 순서";
  const rows = [
    "m|• 두 곳을 확인했습니다.",
    " |",
    "a|  • 입력란의 자리",
    "a|  • 목록의 순서",
    " |",
    "a|? 어느 쪽을 먼저 고칠까요?",
    " |",
    "a|  • 입력란",
    "a|  • 목록",
    " |",
  ];
  const shown = [said("a", report)];
  const fresh = tail(rows, { codex: true, shown });
  assert.deepEqual(fresh.texts.map(({ start, end }) => [start, end]), [[5, 9]]);
  const known = tail(rows, {
    codex: true,
    shown: [...shown, said("call", "어느 쪽을 먼저 고칠까요?\n- 입력란\n- 목록")],
  });
  assert.equal(known.texts.length, 0);
  assert.ok(rows.every((row, index) => !row.slice(2).trim() || index < known.start || known.hidden.has(index)));
});

test("questions that scroll away below the pinned prompt do not come back", () => {
  const shown = [said("a", "먼저 묻고 바로 계속하겠습니다."), said("call", savedQuestions)];
  const after = ["m|• 이제 첫 번째 명령을 돌립니다.", " |"];
  for (const pinned of [["f|› 물어보면서 진행해 줘…"], []])
    for (let from = 0; from < askedQuestions.length - 1; from++) {
      const rows = [...pinned, ...askedQuestions.slice(from), ...after];
      const layout = tail(rows, { codex: true, shown });
      const texts = layout.texts.map(({ start, end }) => rows.slice(start, end).join(" "));
      assert.deepEqual(texts, [after[0]], `from ${askedQuestions[from]}`);
    }
});

test("a second call that asks something is a text of its own", () => {
  const one = askedQuestions.slice(0, 5),
    two = ["a|? 저장은 어디에 할까요?", " |"],
    ran = ["m|    ▸ Ran npm test", " |"];
  const first = said("call", "어떤 색으로 할까요?\n- 빨강\n- 파랑");
  for (const between of [[], ran]) {
    const rows = [...one, ...between, ...two];
    const known = tail(rows, {
      codex: true,
      shown: [first, said("call2", "저장은 어디에 할까요?")],
      calls: between.length ? 1 : 0,
    });
    assert.equal(known.texts.length, 0);
    assert.ok(rows.every((row, index) => !row.slice(2).trim() || index < known.start || known.hidden.has(index)), String(between));
  }
});

test("time and output of a running command do not make it another one", () => {
  const words = (title: string, detail: string) => toolWords({ title, detail });
  assert.equal(words("Bash(npm test)", "first output"), words("Bash(npm test)", "second output (3s · 2 lines)"));
  assert.equal(
    words("Running 1 shell command… · 3s", "$ npm test (4s · 2 lines)"),
    words("Running 1 shell command… · 12s", "$ npm test (13s · 9 lines)"),
  );
  assert.equal(words("Running", "$ npm test (4s)"), words("Running", "$ npm test (5s)"));
  assert.notEqual(words("Running 1 shell command…", "$ npm test"), words("Running 1 shell command…", "$ npm start"));
  assert.notEqual(words("Bash(npm test)", ""), words("Bash(npm start)", ""));
});

import test from "node:test";
import assert from "node:assert/strict";
import headless from "@xterm/headless";
import type { Terminal } from "@xterm/xterm";
import { nativeFlowFrame, nativeFlowRows } from "./terminal-native-flow";
import {
  columnsOf,
  LiveTexts,
  liveTextMarkdown,
  questionText,
} from "./terminal-live-text";

const foreground = "#182235";
const claude = (columns = 60) => ({ codex: false, columns, foreground });
const codex = (columns = 60) => ({ codex: true, columns, foreground });

/** What a CLI has written, as the rows Harbor reads from the terminal. */
async function drawn(lines: string[], columns = 60) {
  const term = new headless.Terminal({
    cols: columns,
    rows: 60,
    allowProposedApi: true,
  });
  try {
    await new Promise<void>((resolve) => term.write(lines.join("\r\n"), resolve));
    const typed = term as unknown as Terminal;
    return nativeFlowRows(typed, nativeFlowFrame(typed), 0);
  } finally {
    term.dispose();
  }
}
const sgr = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const bold = sgr("1"),
  italic = sgr("3"),
  underline = sgr("4"),
  title = sgr("1;3;4"),
  code = sgr("38;2;76;76;238"),
  grey = sgr("38;2;150;150;150"),
  blue = sgr("38;2;0;0;200"),
  green = sgr("38;2;0;130;0");

test("Claude's rows are read back as the Markdown they were written in", async () => {
  const rows = await drawn([
    `● ${title("결과")}`,
    "",
    "  첫 문단은 화면 한 줄보다 길어서 다음 줄로 넘어갑니다.",
    `  그래도 한 문단이고 ${bold("굵은 글씨")}와 ${italic("기울인 글씨")}, ${code("npm test")}가`,
    "  있습니다.",
    "",
    `  ${bold("작은 제목")}`,
    "",
    "  - 첫째 항목은 길어서 두 줄이 됩니다. 이어지는 줄은 글자",
    "    아래에 맞춰집니다.",
    "    - 안쪽 항목",
    "  - 둘째 항목",
    "",
    "  1. 먼저",
    "  2. 다음",
    "",
    `  ${grey("▎")} ${italic("인용한 문장")}`,
    "",
    "  ---",
    "",
    `  자세한 내용은 ${underline("안내서")} (${underline("https://example.test/a")})에 있습니다.`,
  ]);
  assert.deepEqual(liveTextMarkdown(rows, claude()), [
    "# 결과",
    "첫 문단은 화면 한 줄보다 길어서 다음 줄로 넘어갑니다. 그래도 한 문단이고 **굵은 글씨**와 *기울인 글씨*, `npm test`가 있습니다.",
    "## 작은 제목",
    "- 첫째 항목은 길어서 두 줄이 됩니다. 이어지는 줄은 글자 아래에 맞춰집니다.\n  - 안쪽 항목\n- 둘째 항목",
    "1. 먼저\n2. 다음",
    "> 인용한 문장",
    "---",
    "자세한 내용은 [안내서](https://example.test/a)에 있습니다.",
  ]);
});

test("Claude's box tables and code keep their cells and indents", async () => {
  const rows = await drawn([
    "● 표와 코드입니다.",
    "",
    "  ┌──────────┬──────────┐",
    `  │ ${bold("이름")}     │ ${bold("값")}       │`,
    "  ├──────────┼──────────┤",
    "  │ 시작     │ 3초      │",
    "  │ 시간     │          │",
    "  ├──────────┼──────────┤",
    `  │ ${code("a|b")}      │ 끝       │`,
    "  └──────────┴──────────┘",
    "",
    `  ${blue("def")} main():`,
    `      ${blue("return")} ${green('"좋음"')}`,
    "",
    `  ${blue("print")}(main())`,
  ]);
  assert.deepEqual(liveTextMarkdown(rows, claude()), [
    "표와 코드입니다.",
    "| **이름** | **값** |\n| --- | --- |\n| 시작 시간 | 3초 |\n| `a\\|b` | 끝 |",
    '```\ndef main():\n    return "좋음"\n\nprint(main())\n```',
  ]);
  // Without a language it is drawn like inline code, also of the next text.
  const plain = await drawn([
    "● 실행한 명령입니다.",
    "",
    `  ${code("npm test")}`,
    "",
    `  이제 ${code("npm run build")}를 실행합니다.`,
  ]);
  assert.deepEqual(liveTextMarkdown(plain, claude()), [
    "실행한 명령입니다.",
    "```\nnpm test\n```",
    "이제 `npm run build`를 실행합니다.",
  ]);
});

test("the grey end of a progress note is not part of its text", async () => {
  for (const lines of [
    [`● 준비를 마쳤습니다. ${grey("· summary")}`],
    ["● 준비를 마쳤습니다.", `  ${grey("· summary")}`],
  ])
    assert.deepEqual(liveTextMarkdown(await drawn(lines), claude()), [
      "준비를 마쳤습니다.",
    ]);
});

test("Codex breaks a row inside a word, and the word is whole again", async () => {
  // One column was left, too little for the syllable that follows.
  const rows = await drawn(
    [
      "• 열 폭이 정해진 화면에서는 단어 가운데서",
      "  도 줄이 바뀝니다. 다음 줄로 넘어간 글자",
      "  는 앞 줄에 이어져야 합니다.",
    ],
    42,
  );
  assert.deepEqual(liveTextMarkdown(rows, codex(42)), [
    "열 폭이 정해진 화면에서는 단어 가운데서도 줄이 바뀝니다. 다음 줄로 넘어간 글자는 앞 줄에 이어져야 합니다.",
  ]);
});

test("Codex's headings, quotes, code and ruled tables get their Markdown back", async () => {
  const rows = await drawn([
    `• ${bold("# 보고서")}`,
    "",
    "  본문입니다.",
    "",
    `  ${bold("## 표")}`,
    "",
    `   ${bold("이름")}      ${bold("값")}`,
    "  ━━━━━━━━  ━━━━━━━━",
    "   시간      3초",
    "  ────────  ────────",
    "   횟수      두 번",
    "",
    `  ${green("> 인용한 문장")}`,
    "",
    `  ${blue("const")}${green(" value = 1;")}`,
  ]);
  assert.deepEqual(liveTextMarkdown(rows, codex()), [
    "# 보고서",
    "본문입니다.",
    "## 표",
    "| 이름 | 값 |\n| --- | --- |\n| 시간 | 3초 |\n| 횟수 | 두 번 |",
    "> 인용한 문장",
    "```\nconst value = 1;\n```",
  ]);
});

test("a mark still being typed neither shows nor hides the text behind it", async () => {
  for (const [typed, shown] of [
    ["• 끝나지 않은 **굵은 글", "끝나지 않은 **굵은 글**"],
    ["• 끝나지 않은 `코드", "끝나지 않은 `코드`"],
    ["• 시작만 있는 **", "시작만 있는"],
    ["• [안내서](https://exam", "안내서"],
  ])
    assert.deepEqual(liveTextMarkdown(await drawn([typed]), codex()), [shown], typed);
  // Nothing but a mark: no empty heading or bullet for a moment.
  assert.deepEqual(liveTextMarkdown(await drawn(["• 문장", "", "  -"]), codex()), ["문장"]);
  assert.deepEqual(liveTextMarkdown(await drawn(["• 문장", "", "  ##"]), codex()), ["문장"]);
});

test("text that only looks like Markdown stays the text it is", async () => {
  const [text] = liveTextMarkdown(
    await drawn(["● # 은 제목 표시이고 > 는 인용 표시입니다."]),
    claude(),
  );
  assert.equal(text, "\\# 은 제목 표시이고 > 는 인용 표시입니다.");
});

test("the text a full-screen CLI has scrolled away stays with the rest", async () => {
  const texts = new LiveTexts(),
    lines = Array.from({ length: 14 }, (_, index) => `  ${index + 1}번째 줄입니다.`);
  lines[0] = "• 1번째 줄입니다.";
  const rows = await drawn(lines.flatMap((line) => [line, ""]));
  let last = texts.update([{ rows: rows.slice(0, 10), whole: true }], codex(), 0)[0];
  const { id } = last;
  for (let at = 1; at <= 8; at++)
    [last] = texts.update(
      [{ rows: rows.slice(at * 2, at * 2 + 10), whole: false }],
      codex(),
      at * 200,
    );
  assert.equal(last.id, id);
  assert.deepEqual(
    last.blocks,
    Array.from({ length: 13 }, (_, index) => `${index + 1}번째 줄입니다.`),
  );
});

test("a frame without one of the rows is not taken over, unless it stays so", async () => {
  const texts = new LiveTexts(),
    rows = await drawn(["• 첫째 줄입니다.", "", "  - 둘째 줄입니다.", "  - 셋째 줄입니다."]),
    torn = [...rows.slice(0, 2), rows[3]];
  const whole = texts.update([{ rows, whole: true }], codex(), 1000)[0];
  const held = texts.update([{ rows: torn, whole: true }], codex(), 1050)[0];
  assert.deepEqual(held.blocks, whole.blocks);
  assert.equal(held.retry, 70);
  const later = texts.update([{ rows: torn, whole: true }], codex(), 1130)[0];
  assert.equal(later.id, whole.id);
  assert.deepEqual(later.blocks, ["첫째 줄입니다.", "- 셋째 줄입니다."]);
});

test("a paragraph that Codex leaves out for a frame stays", async () => {
  const texts = new LiveTexts(),
    text = ["• 보고서를 씁니다.", "", "  100번째 문단은 여기까지입니다."];
  const [whole] = texts.update([{ rows: await drawn(text), whole: true }], codex(), 1000);
  // The next one has begun, and the one before it is not drawn yet.
  const cut = await drawn(["• 보고서를 씁니다.", "", "  1"]);
  const [held] = texts.update([{ rows: cut, whole: true }], codex(), 1040);
  assert.equal(held.id, whole.id);
  assert.deepEqual(held.blocks, whole.blocks);
  assert.equal(held.retry, 80);
  const [next] = texts.update([{ rows: await drawn([...text, "  101번째"]), whole: true }], codex(), 1080);
  assert.equal(next.id, whole.id);
  assert.match(next.blocks.join("\n"), /100번째 문단은 여기까지입니다\.[^]*101번째/);
  // What stays away is gone.
  const [later] = texts.update([{ rows: cut, whole: true }], codex(), 1300);
  assert.deepEqual(later.blocks, ["보고서를 씁니다.", "1"]);
});

test("a new width keeps what has left the screen", async () => {
  const texts = new LiveTexts();
  const sentence = (index: number) =>
    `${index}번째 문단은 폭이 바뀌면 다른 곳에서 줄이 바뀝니다.`;
  const wide = await drawn(
    [1, 2, 3, 4].flatMap((index) => [`${index === 1 ? "• " : "  "}${sentence(index)}`, ""]),
    80,
  );
  const [before] = texts.update([{ rows: wide, whole: true }], codex(80), 0);
  assert.equal(before.blocks.length, 4);
  // The CLI paints its last rows again, narrower and without the beginning.
  const narrow = await drawn(
    [
      "  서 줄이 바뀝니다.",
      "",
      "  3번째 문단은 폭이 바뀌면 다른 곳에",
      "  서 줄이 바뀝니다.",
      "",
      "  4번째 문단은 폭이 바뀌면 다른 곳에",
      "  서 줄이 바뀝니다.",
    ],
    37,
  );
  const [after] = texts.update([{ rows: narrow, whole: false }], codex(37), 500);
  assert.equal(after.id, before.id);
  assert.deepEqual(after.blocks, [1, 2, 3, 4].map(sentence));
});

test("two texts that begin alike are two texts", async () => {
  const texts = new LiveTexts();
  const first = await drawn(["• 확인 결과를 먼저 정리하겠습니다."]),
    second = await drawn(["• 확인 결과를 정리했습니다. 문제가 없습니다."]);
  const [one] = texts.update([{ rows: first, whole: true }], codex(), 0);
  const both = texts.update(
    [
      { rows: first, whole: true },
      { rows: second, whole: true },
    ],
    codex(),
    300,
  );
  assert.equal(both[0].id, one.id);
  assert.notEqual(both[1].id, one.id);
  assert.deepEqual(both[1].blocks, ["확인 결과를 정리했습니다. 문제가 없습니다."]);
  // The first one is saved meanwhile. The second one stays what it was.
  const [rest] = texts.update([{ rows: second, whole: true }], codex(), 600);
  assert.equal(rest.id, both[1].id);
});

test("a question is read from its box as it was typed", () => {
  // Claude keeps a number and its word together with a no-break space.
  const text =
    "아래를 순서대로 해 줘. 한 줄보다 길어서 상자 안에서\n1) 첫째 일\n2) 둘째 일";
  assert.equal(
    questionText(
      [
        "❯ 아래를 순서대로 해 줘. 한 줄보다 길어서 상자",
        "  안에서",
        "  1)\u00a0첫째 일",
        "  2)\u00a0둘째 일",
        "",
      ],
      { codex: false, columns: 49 },
    ),
    text,
  );
  assert.equal(
    questionText(["› 한 글자씩 넘어가는 상자에서는 단어 가운데에서", "  도 줄이 바뀐다."], {
      codex: true,
      columns: 49,
    }),
    "한 글자씩 넘어가는 상자에서는 단어 가운데에서도 줄이 바뀐다.",
  );
});

test("columns count what a terminal cell does", () => {
  assert.equal(columnsOf("abc 12"), 6);
  assert.equal(columnsOf("한글 ab"), 7);
  assert.equal(columnsOf("🙂"), 2);
  assert.equal(columnsOf("e\u0301"), 1);
});

test("a question Codex asks in colour is text, with its choices as a list", async () => {
  const accent = sgr("38;2;40;90;160");
  const rows = await drawn([
    accent("? 어떤 색으로 할까요?"),
    "",
    accent("  • 빨강"),
    accent("  • 파랑"),
    "",
    accent("? 이름은 무엇으로 할까요?"),
  ]);
  assert.deepEqual(liveTextMarkdown(rows, codex()), [
    "어떤 색으로 할까요?",
    "- 빨강\n- 파랑",
    "이름은 무엇으로 할까요?",
  ]);
});

test("a new width in the middle of a paragraph loses nothing of it", async () => {
  const words = Array.from({ length: 40 }, (_, index) => `word${index}`),
    text = words.join(" ");
  const wrap = (columns: number) => {
    const lines: string[] = [];
    for (const word of words) {
      const last = lines.at(-1);
      if (last !== undefined && `${last} ${word}`.length <= columns - 4) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    return lines.map((line, index) => `${index ? "  " : "• "}${line}`);
  };
  const texts = new LiveTexts();
  const [before] = texts.update([{ rows: await drawn(wrap(80), 80), whole: true }], codex(80), 0);
  assert.deepEqual(before.blocks, [text]);
  // Narrower, and its first rows have left the screen.
  const narrow = await drawn(wrap(37).slice(4), 37);
  const [held] = texts.update([{ rows: narrow, whole: false }], codex(37), 100);
  assert.equal(held.id, before.id);
  assert.deepEqual(held.blocks, [text]);
  const [after] = texts.update([{ rows: narrow, whole: false }], codex(37), 5000);
  assert.equal(after.id, before.id);
  assert.equal(after.blocks.join(" ").replace(/\s+/g, " "), text);
});

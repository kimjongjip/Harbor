import test from "node:test";
import assert from "node:assert/strict";
import {
  agyComposerStart,
  agyPickerPanel,
  claudeInputBox,
  codexComposerTop,
  codexEndsAtInput,
  codexInputRow,
  codexPanelStart,
  codexStatusRows,
  foregroundTask,
  nativeChoiceDialog,
  nativeChrome,
  nativeInteractiveReplacement,
  nativeMenuVisible,
  nativeTranscriptRepaint,
  promptHistoryStart,
  showsWork,
  suggestionsTop,
} from "./terminal-native-chrome";

// Bottom rows recorded from real fullscreen CLIs (Claude Code 2.1.319, Codex
// 0.167.0) in an isolated workspace with synthetic prompts; rules shortened.
const rule = "─".repeat(40);
test("a framed recalled prompt starts at the History rule even with the cursor on the spinner", () => {
  const lines = [
    "❯ saved question",
    "✻ Working…",
    "─── History 2/3 ─────────",
    "❯ /model",
    "  second line",
    rule,
    "  manual mode on",
  ];
  assert.equal(
    promptHistoryStart(lines, lines.length, { baseY: 0, cursorRow: 1 }, false),
    2,
  );
  const idle = [...lines, rule, "❯ new draft", rule, "  manual mode on"];
  const command = ["› /model", "  ? for shortcuts"];
  assert.equal(
    promptHistoryStart(command, 2, { baseY: 0, cursorRow: 0 }, true),
    0,
  );
  assert.equal(
    promptHistoryStart(command, 2, { baseY: 0, cursorRow: 0 }, false),
    undefined,
  );
  assert.equal(
    promptHistoryStart(idle, idle.length, { baseY: 0, cursorRow: 8 }, true),
    undefined,
  );
});
// Rows of Claude Code 2.1.358 with synthetic prompts; rules shortened.
test("Claude's input is found by its own rules, whatever is typed in it", () => {
  const above = ["● 합성 답변입니다.", "", "✻ Considering… (4s · ↓ 26 tokens)", ""],
    footer = "  ⏸ manual mode on",
    named = "─".repeat(28) + " synthetic ─",
    up = "─── ↑ 5 more " + "─".repeat(27),
    down = "─── ↓ 3 more " + "─".repeat(27);
  const inputs: [string, string[]][] = [
    ["empty", [rule, "❯\u00a0", rule]],
    ["a shell command", [rule, "!\u00a0echo 한글", rule]],
    ["dashes in the text", [rule, "❯\u00a0앞 줄", "  ---------------", "  뒤 줄", rule]],
    ["a pasted rule in the text", [rule, "❯\u00a0앞 줄", "  " + rule, "  뒤 줄", rule]],
    ["a quoted line", [rule, "❯\u00a0이 말을", "  > 인용한 줄", rule]],
    ["a list", [rule, "❯\u00a01. 하나", "  2. 둘", rule]],
    ["lines that begin like another CLI's prompt", [rule, "❯\u00a0하나", "  › 둘", "  ❯ 셋", rule]],
    ["a named conversation", [named, "❯\u00a0표를", rule]],
    ["an earlier prompt", ["─── History 2/3 " + "─".repeat(24), "❯\u00a0앞 줄", "", "  뒤 줄", rule]],
    ["its first rows out of sight", [up, "  줄 6", "  줄 7", rule]],
    ["and its last ones", [up, "  줄 6", "  줄 7", down]],
  ];
  for (const [name, input] of inputs) {
    const lines = [...above, ...input, footer],
      top = above.length;
    assert.deepEqual(claudeInputBox(lines, lines.length, 0), { top, bottom: top + input.length - 1 }, name);
    // With the status right above it.
    for (const cursorRow of [2, top + 1, top + input.length - 2])
      assert.deepEqual(
        nativeChrome(lines, lines.length, { baseY: 0, cursorRow, bracketedPasteMode: true }),
        { start: 2, framed: true },
        name,
      );
  }
  const none: [string, string[]][] = [
    ["a question", [rule, " Do you want to proceed?", "   1. Yes", " ❯ 2. No", " esc to cancel"]],
    ["one with rules in it", [rule, " Bash command", "╌".repeat(40), " git status", "╌".repeat(40), " ❯ 1. Yes"]],
    ["half of a frame", [rule, "❯\u00a0표를"]],
    ["the question of a turn below a divider", ["── compacted ──", "❯ 안녕", "● 답", rule, " Do you want to proceed?"]],
    ["an input that a question has replaced", [rule, "❯\u00a0", rule, " Do you want to proceed?", " ❯ 1. Yes", "   2. No"]],
  ];
  for (const [name, lines] of none) assert.equal(claudeInputBox(lines, lines.length, 0), undefined, name);
});
test("an already open Claude effort slider and a hidden-cursor command composer work after tab switching", () => {
  const frame = { baseY: 0, cursorRow: 0, cursorColumn: 0 };
  const slider = [
    "   Effort",
    " Faster     Smarter",
    " ──▲─────",
    " low   medium    high",
    " ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel",
  ];
  assert.equal(nativeMenuVisible(slider, slider.length, frame, false), true);
  assert.equal(nativeMenuVisible(["", ""], 2, frame, true), true);
  const suggestion = [
    "  ❯ /model   Set the model",
    rule,
    "❯ /model ",
    rule,
    "  auto mode on",
  ];
  assert.equal(
    nativeMenuVisible(suggestion, suggestion.length, frame, false),
    true,
  );
  // A pasted absolute path is a draft, so the reader keeps the transcript.
  const pasted = [
    "  ~HBR:0123456789abcdef0123:9~",
    rule,
    "❯ /home/fixture/decks/Quarterly Review (1).pptx 이거 양식처럼",
    rule,
    "  auto mode on",
  ];
  const cursor = { ...frame, cursorRow: 2 };
  assert.equal(nativeMenuVisible(pasted, pasted.length, cursor, false), false);
  assert.equal(
    nativeMenuVisible(pasted, pasted.length, cursor, true),
    false,
    "typing the path's second slash closes a menu the first one opened",
  );
  const argument = ["  answer", rule, "❯ /compact keep src/ notes", rule, "  auto mode on"];
  assert.equal(nativeMenuVisible(argument, argument.length, cursor, false), true);
  assert.equal(
    nativeMenuVisible(["❯ /home/fixture/notes.md"], 1, { ...frame, cursorRow: 0 }, false),
    false,
  );
  assert.equal(nativeMenuVisible(["❯ /model"], 1, { ...frame, cursorRow: 0 }, false), true);
  const repaint = ["> /some/printed/path", rule, "> ", rule, "auto · Gemini 4 Carbon"];
  assert.equal(nativeMenuVisible(repaint, repaint.length, frame, false), false);
  const returned = [
    "❯ /model",
    "  Kept model",
    rule,
    "❯  ",
    rule,
    "  auto mode on",
  ];
  assert.equal(
    nativeMenuVisible(
      returned,
      returned.length,
      { ...frame, cursorRow: 4 },
      true,
    ),
    false,
  );
});
test("numbered prompts and quoted control instructions are not native dialogs", () => {
  assert.equal(
    nativeInteractiveReplacement(["Press Enter to continue"], 1, false),
    false,
    "tool instructions during confirmed work are not terminal controls",
  );
  assert.equal(
    nativeInteractiveReplacement(["PS C:\\fixture>"], 1, false),
    false,
    "shell examples printed during work cannot end the CLI",
  );
  assert.equal(
    nativeChoiceDialog(["› 1. Yes", "  2. No"]),
    false,
    "literal answers need a real question or controls",
  );
  for (const lines of [
    [
      "❯ 1. Inspect the simulator",
      "  2. Compare the output",
      "  3. Explain the result",
    ],
    [
      "› Describe the message",
      "  The log says press Enter to continue, but do not run it.",
    ],
    [
      "› Describe the message",
      "  Press Enter to continue, but this is only a quoted example.",
    ],
    ["› Explain the result", "  Process exited."],
  ]) {
    assert.equal(nativeChoiceDialog(lines), false);
    assert.equal(nativeInteractiveReplacement(lines), false);
  }
  assert.equal(
    nativeChoiceDialog([
      "Choose a database",
      "› 1. PostgreSQL",
      "  2. SQLite",
      "Enter to select · Esc to cancel",
    ]),
    true,
  );
  const draft = [
    "› 1. Yes",
    "  2. No",
    "",
    "  GPT-6-Astra high",
    "  ? for shortcuts",
  ];
  assert.equal(
    nativeChoiceDialog([
      "Choose a database",
      "› 1. PostgreSQL",
      "  2. SQLite",
      "Tab/arrow keys to navigate · Enter to select · Esc to cancel",
    ]),
    true,
  );
  assert.equal(
    nativeChoiceDialog(draft, draft.length, 0, {
      cursorRow: 1,
      cursorColumn: 7,
      baseY: 0,
      bracketedPasteMode: true,
    }),
    false,
    "the live composer may contain literal approval examples",
  );
});
test("AgY's command permission prompt is a native choice dialog", () => {
  // Rows AgY 1.5.20 paints when it asks before running a command.
  const dialog = [
    "> Use your shell tool to run the command: dir C:\\Windows\\Fonts . Then tell me how many entries it printed.",
    "",
    "● Ran (dir C:\\Windows\\Fonts) (ctrl+o to expand)",
    "",
    "Command",
    "─".repeat(110),
    "",
    "Requesting permission for:",
    "   dir C:\\Windows\\Fonts",
    "",
    "Run this command?",
    "> 1. Yes, run command",
    "  2. Yes, and always allow in this conversation for commands that start with 'dir C:\\Windows\\Fonts'",
    "  3. Yes, and always allow for commands that start with 'dir C:\\Windows\\Fonts' (Persist to settings.json)",
    "  4. No, cancel",
    "",
    "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
    "esc to cancel                                                              accept-edits · Gemini 4 Neon · high",
    "",
    "",
    "",
  ];
  assert.equal(nativeChoiceDialog(dialog), true);
  // The ask-first default mode has no mode label in the same footer.
  const unlabeled = dialog.map((line) => line.replace("accept-edits · ", ""));
  assert.equal(nativeChoiceDialog(unlabeled), true);
  assert.equal(
    nativeInteractiveReplacement(unlabeled, unlabeled.length, false),
    true,
    "the prompt is recognized even while AgY reports work",
  );
  // After the answer the editor returns and no choice remains.
  assert.equal(
    nativeChoiceDialog([
      "● Ran (dir C:\\Windows\\Fonts) (ctrl+o to expand)",
      rule,
      ">",
      rule,
      "esc to cancel                    Gemini 4 Carbon · high",
    ]),
    false,
  );
});
test("AgY's /model picker with its effort slider is a native picker", () => {
  // Rows AgY 1.5.21 paints after "/model" + Enter (rules shortened). The
  // picker opens below the editor and has no numbered options.
  const picker = [
    rule,
    "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
    rule,
    "Switch Model",
    "",
    "  Search:  ",
    "          ────────────────────",
    "",
    "> Gemini 4 Neon     (current)",
    "  Gemini 4 Carbon",
    "  Claude Sonnet 5.5",
    "",
    "  Effort  ◂      ●━━━━━━━━━━●━━━━━━━━━━◉──────────○      ▸",
    "                low      medium      high       xhigh   ",
    "            Deeper reasoning for complex problems — slower but stronger",
    "",
    "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
    "",
    "                                                  auto · Gemini 4 Neon · high",
    "",
  ];
  assert.equal(agyPickerPanel(picker), true);
  assert.equal(nativeChoiceDialog(picker), false, "not a numbered choice");
  // After Esc (or a selection) the editor returns and the legend is gone.
  const closed = [
    "> /model",
    "  ⎿  Exited /model command",
    "",
    rule,
    "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
    rule,
    "? for shortcuts                                   auto · Gemini 4 Neon · high",
  ];
  assert.equal(agyPickerPanel(closed), false);
  // The same legend quoted earlier in the transcript is not a live picker.
  assert.equal(
    agyPickerPanel([
      "  It shows Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
      "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
      "",
      "  answer text",
      ...closed,
    ]),
    false,
  );
});
test("an unlabeled AgY footer still anchors the editor while output streams", () => {
  const lines = [
    "⣾  Running command... 3s",
    "  streamed output",
    rule,
    ">",
    rule,
    "esc to cancel                    Gemini 4 Carbon · high",
  ];
  assert.equal(
    agyComposerStart(lines, lines.length, {
      cursorRow: 1,
      cursorColumn: 4,
      baseY: 0,
      bracketedPasteMode: true,
    }),
    2,
  );
});
test("Claude history recall keeps a tall framed draft while work continues", () => {
  for (const length of [23, 60]) {
    const lines = [
      "• saved output",
      "✻ Working… (esc to interrupt)",
      rule,
      "❯ Previous prompt FIRST",
      ...Array.from({ length }, (_, i) => `  recalled prompt line ${i}`),
      "  Previous prompt LAST",
      rule,
      "  esc to interrupt",
    ];
    for (const cursorRow of [3, length + 4])
      assert.deepEqual(
        nativeChrome(lines, lines.length, {
          cursorRow,
          cursorColumn: 12,
          baseY: 0,
          bracketedPasteMode: true,
        }),
        { start: 1, framed: true },
      );
  }
});
test("foreground command progress is live chrome even without a composer", () => {
  const lines = [
    "• previous explanation",
    "",
    "  Run synthetic simulation · 13s",
    "    └ $ python simulator.py",
    "      --case fixture (4 lines)",
    "    (ctrl+b ctrl+b (twice) to run in background)",
  ];
  assert.deepEqual(nativeChrome(lines), { start: 2, framed: false });
  assert.deepEqual(foregroundTask(lines, lines.length - 1), { start: 2, end: 6 });
  assert.equal(nativeInteractiveReplacement(lines), false);
  assert.equal(
    nativeInteractiveReplacement([
      "  python simulator.py",
      "output chunk without a tool heading",
    ]),
    false,
  );
  assert.equal(
    nativeInteractiveReplacement([
      "Allow running this command?",
      "❯ 1. Yes",
      "  2. No",
    ]),
    true,
  );
  assert.equal(nativeInteractiveReplacement(["Process exited.", "$ "]), true);
});
test("only transcript redraws are retained; interactive replacements remain visible", () => {
  assert.equal(
    nativeTranscriptRepaint(["› update", "184 - old line", "184 + new line"]),
    true,
  );
  assert.equal(
    nativeTranscriptRepaint(["184 -- old bullet", "184 +- new bullet"]),
    true,
  );
  assert.equal(
    nativeTranscriptRepaint(["• Called example.tool", "  completed"]),
    true,
  );
  assert.equal(
    nativeTranscriptRepaint(["Bash(python3 sample.py)", "  output"]),
    true,
  );
  assert.equal(nativeTranscriptRepaint(["", ""]), true);
  for (const screen of [
    ["Allow this command?", "› 1. Yes", "  2. No"],
    ["• Ran example", "PS C:\\fixture> "],
    ["• Ran example", "$ "],
    ["• Called example.tool", "Press Enter to continue"],
    ["vim", "~", ":wq"],
  ])
    assert.equal(nativeTranscriptRepaint(screen), false);
});
const claudeIdle = [
  "",
  "  턴 1060의 설명입니다. Harbor 터미널 출력과 대화 기록이 같은 화면에서 이어지는지 확인하기 위한 합성 문장입니다.",
  "  stable while the prompt changes (item 1060).",
  "",
  rule,
  "❯",
  rule,
  "  ⏸ manual mode on · ? for shortcuts · ← for agents",
];
const claudeWorking = [
  "",
  "● 작업 1단계를 실행합니다. 출력이 길어도 화면이 잘리지 않아야 합니다.",
  "",
  "  Capturing round 1",
  '  ⎿  $ for i in $(seq 1 45); do echo "capture round 1 line $i"; sleep 0.02; done',
  "",
  "✢ Marinating… (3s · ↓ 47 tokens)",
  "",
  rule,
  "❯ que",
  rule,
  "  ⏸ manual mode on",
];
const claudeApproval = [
  "● 작업 1단계를 실행합니다. 출력이 길어도 화면이 잘리지 않아야 합니다.",
  "",
  "  Capturing round 1",
  '  ⎿  $ for i in $(seq 1 45); do echo "capture round 1 line $i"; sleep 0.02; done',
  "",
  rule,
  " Bash command",
  " Capture round 1",
  "╌".repeat(20),
  ' │ for i in $(seq 1 45); do echo "capture round 1 line $i"; sleep 0.02; done',
  "╌".repeat(20),
  " A variable in this command can't be checked before it runs",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  "",
  " Esc to cancel · Tab to amend",
];
const codexStreaming = [
  "• Streaming line 1: Codex keeps writing a long answer.",
  "  Streaming line 2: Codex keeps writing a long answer.",
  "",
  "",
  "",
  "› Ask Codex to do anything",
  "",
  "  gpt-5.4 default · ~\\workspace",
  "  ← for agents · ? for shortcuts",
];
const codexDone = [
  "  CODEX FINAL ANSWER END.",
  "",
  "  Worked for 7s • 6:26 PM",
  "",
  "",
  "› queued",
  "",
  "  gpt-5.4 default · ~\\workspace",
  "  tab to queue message",
];

test("Claude composer rules, prompt and status form the idle live area", () => {
  assert.deepEqual(nativeChrome(claudeIdle), { start: 4, framed: true });
});

test("Claude spinner stays with the composer while running work remains output", () => {
  assert.deepEqual(nativeChrome(claudeWorking), { start: 6, framed: true });
});

test("only the CLI's own area tells that a turn runs", () => {
  assert.equal(showsWork(["  ⏵⏵ auto mode on · esc to interrupt"], "codex"), true);
  assert.equal(showsWork(["✻ Marinating… (3s · ↓ 47 tokens)"], "claude"), true);
  assert.equal(showsWork(["✻ Churned for 8s · done"], "claude"), false);
  assert.equal(showsWork(["  ? for shortcuts"], "claude"), false);
});

test("Codex's tip stays with the status row it hangs below", () => {
  assert.deepEqual(
    nativeChrome([
      "• 답변의 마지막 문장입니다.",
      "",
      "• Working (12s • esc to interrupt)",
      "  └ Tip: Press ctrl+r to search previously entered prompts.",
      "",
      "› Ask Codex to do anything",
      "",
      "  gpt-5.4 default · ~\\workspace",
    ]),
    { start: 2, framed: false },
  );
});

test("finished Claude status line belongs to the live area", () => {
  const done = [
    "  마지막 문장입니다: CAPTURE FINAL ANSWER END.",
    "",
    "✻ Churned for 8s · done 오후 5:15",
    "",
    rule,
    "❯ queued",
    rule,
    "  ⏸ manual mode on",
  ];
  assert.deepEqual(nativeChrome(done), { start: 2, framed: true });
});

test("a Claude permission dialog is enclosed from its top rule", () => {
  assert.deepEqual(nativeChrome(claudeApproval), { start: 5, framed: true });
});

test("todo lines under the spinner stay in the live area, tool output does not", () => {
  const lines = [
    "  ⎿  $ npm test",
    "",
    "✶ Running tests… (12s · ↑ 1.2k tokens)",
    "  ⎿  ☐ Write tests",
    "     ☒ Run build",
    "",
    rule,
    "❯",
    rule,
    "  ? for shortcuts",
  ];
  assert.deepEqual(nativeChrome(lines), { start: 2, framed: true });
});

test("Codex composer, footer and work status form the live area", () => {
  assert.deepEqual(nativeChrome(codexStreaming), { start: 5, framed: false });
  assert.deepEqual(nativeChrome(codexDone), { start: 2, framed: false });
});

test("a Codex composer shown from its prompt keeps its top edge and the blank row above it", () => {
  const screen = (edge: string) => [
    "• Fixture answer.",
    "",
    edge,
    "› Ask Codex to do anything",
    edge,
    "  GPT-Fixture medium · ~/project",
    "  ← for agents · ? for shortcuts",
  ];
  // A filled padding row has no text; a rule is the same edge without color.
  assert.equal(codexComposerTop(screen(""), 3, 0), 1);
  assert.equal(codexComposerTop(screen("─".repeat(40)), 3, 0), 1);
  // Text right above the prompt is never taken.
  assert.equal(codexComposerTop(["• Fixture answer.", "› Ask Codex"], 1, 0), 1);
  assert.equal(codexComposerTop(["• Fixture answer.", "", "› Ask Codex"], 2, 0), 1);
  // Nor rows above the visible screen, or rows that are not a Codex prompt.
  assert.equal(codexComposerTop(screen(""), 3, 2), 2);
  assert.equal(codexComposerTop(screen(""), 3, 3), 3);
  assert.equal(codexComposerTop(screen(""), 5, 0), 5);
  assert.equal(codexComposerTop(screen(""), 7, 0), 7);
});

test("a Codex prompt in its transcript far above the footer is not the composer", () => {
  const lines = [
    "› RUN CODEX CAPTURE",
    "",
    "• answer line",
    ...Array.from({ length: 10 }, (_, i) => `  continued ${i}`),
  ];
  assert.equal(nativeChrome(lines), undefined);
});

test("unknown screens keep the native fallback", () => {
  assert.equal(nativeChrome(["vim buffer", "~", "~", ":wq"]), undefined);
  assert.equal(nativeChrome(["", "", ""]), undefined);
});

test("a Codex transcript prompt above unindented output is not the composer", () => {
  assert.equal(
    nativeChrome([
      "› SYNTHETIC QUESTION",
      "LIVE NATIVE WORK",
      "PARTIAL NATIVE ANSWER",
      "• Working (2s • esc to interrupt)",
    ]),
    undefined,
  );
  assert.deepEqual(
    nativeChrome([
      "› SYNTHETIC QUESTION",
      "VERIFIED COMPLETE FINAL ANSWER",
      "• Worked for 2s",
      "› DRAFT",
    ]),
    { start: 2, framed: false },
  );
});

test("the live cursor identifies a long genuinely wrapped Korean composer", () => {
  const prefix = Array.from({ length: 5000 }, (_, i) => `saved output ${i}`);
  const draft = [
    "› 긴 한국어 프롬프트를 입력하면",
    ...Array.from(
      { length: 12 },
      (_, i) => `다음 줄 ${i}도 같은 입력에 속합니다.`,
    ),
  ];
  const lines = [...prefix, ...draft, "", "  ? for shortcuts"];
  const wrapped = lines.map(
    (_, row) => row > prefix.length && row < prefix.length + draft.length,
  );
  for (const cursorRow of [prefix.length + 2, prefix.length + draft.length - 1])
    assert.deepEqual(
      nativeChrome(lines, lines.length, {
        cursorRow,
        cursorColumn: 12,
        baseY: 4990,
        wrapped,
        bracketedPasteMode: true,
      }),
      { start: prefix.length, framed: false },
      "editing in the middle or at the end keeps the same composer boundary",
    );
});

test("cursor-positioned multiline drafts require input mode and a real footer", () => {
  const draft = [
    "› 여러 줄 입력",
    ...Array.from({ length: 10 }, (_, i) => `  한국어 줄 ${i}`),
  ];
  const lines = [
    "• Previous output",
    "",
    ...draft,
    "",
    "  gpt-5.4 default · ~/workspace",
    "  ← for agents · ? for shortcuts",
  ];
  const frame = {
    cursorRow: 5,
    cursorColumn: 8,
    baseY: 0,
    wrapped: lines.map(() => false),
    bracketedPasteMode: true,
  };
  assert.deepEqual(nativeChrome(lines, lines.length, frame), {
    start: 2,
    framed: false,
  });
  assert.equal(
    nativeChrome(lines, lines.length, { ...frame, bracketedPasteMode: false }),
    undefined,
  );
  assert.equal(
    nativeChrome(lines.slice(0, -3), lines.length - 3, frame),
    undefined,
  );
  assert.equal(
    nativeChrome(lines, lines.length, {
      ...frame,
      cursorRow: lines.length - 1,
    }),
    undefined,
  );
  assert.equal(
    nativeChrome(lines, lines.length, { ...frame, baseY: 3 }),
    undefined,
    "a prompt in scrollback cannot own the live cursor",
  );
  const blank = [...lines];
  const withGoal = [...lines.slice(0, -1),
    "  ← for agents · ? for shortcuts     Goal achieved (6h 40m) · ⚠ 1 warning · f2 to view"];
  assert.equal(nativeChrome(withGoal, withGoal.length, frame)?.start, 2);
  blank[frame.cursorRow] = "";
  assert.deepEqual(
    nativeChrome(blank, blank.length, frame),
    { start: 2, framed: false },
    "an explicit empty draft line does not switch to the full-output fallback",
  );
});

test("cursor evidence never crosses ordinary output to an old transcript prompt", () => {
  const lines = [
    "› Earlier question",
    "• Unsaved answer must remain visible",
    ...Array.from({ length: 10 }, (_, i) => `  unsaved continuation ${i}`),
    "",
    "  ? for shortcuts",
  ];
  assert.equal(
    nativeChrome(lines, lines.length, {
      cursorRow: 10,
      cursorColumn: 8,
      baseY: 0,
      wrapped: lines.map(() => false),
      bracketedPasteMode: true,
    }),
    undefined,
  );
});

test("long positioned drafts recognize the native warning suffix without accepting arbitrary output", () => {
  for (const [suffix, recognized] of [
    ["   ⚠ 1 warning · f2 to view", true],
    [" · ⚠ 2 warnings", true],
    [" · Unsaved answer text", false],
  ] as const) {
    const lines = [
      "› 여러 줄 입력",
      ...Array.from({ length: 10 }, (_, i) => `  한국어 줄 ${i}`),
      "",
      `  ← for agents · ? for shortcuts${suffix}`,
    ];
    assert.deepEqual(
      nativeChrome(lines, lines.length, {
        cursorRow: 10,
        cursorColumn: 8,
        baseY: 0,
        wrapped: lines.map(() => false),
        bracketedPasteMode: true,
      }),
      recognized ? { start: 0, framed: false } : undefined,
      suffix,
    );
  }
});

// Rows of Codex 0.179.0 with synthetic questions. `#` is a filled row.
const panelScreen = (...rows: string[]) => {
  const lines = rows.map((row) => row.replace(/^#/, "")),
    end = lines.length;
  return {
    lines,
    end,
    frame: {
      baseY: 0,
      cursorRow: end - 3,
      cursorColumn: 2,
      bracketedPasteMode: true,
      marks: rows.map((row) => ({ tone: "text" as const, filled: row.startsWith("#") })),
    },
  };
};
const chromeOf = ({ lines, end, frame }: ReturnType<typeof panelScreen>) =>
  nativeChrome(lines, end, frame);
const askedAbove = [
  "• I will ask first and go on meanwhile.",
  "",
  "? Which color?",
  "",
  "  • Red",
  "  • Blue",
  "",
  "• Working (12s • esc to interrupt)",
  "  └ Tip: Press ctrl+r to search previously entered prompts.",
  "",
  "• Queued follow-up inputs",
];
const codexInput = [
  "#",
  "#› Ask Codex to do anything",
  "#",
  "  gpt-5.4 default · ~\\workspace",
  "  ← for agents · ? for shortcuts",
];

test("what Codex keeps above its input belongs to its live area", () => {
  for (const waiting of [
    ["  ? 1 question · 15s", "    ctrl+↑ to answer"],
    ["  ? 2 questions", "    ctrl+↑ to answer"],
  ]) {
    const screen = panelScreen(...askedAbove, ...waiting, "", ...codexInput);
    assert.equal(chromeOf(screen)?.start, 7);
    // Only the status itself comes and goes; the rest stays above the input.
    assert.equal(codexStatusRows(screen.lines, 7, screen.end, 0), 3);
  }
  const answered = panelScreen(
    ...askedAbove.slice(0, 7),
    "• Working (14s • esc to interrupt)",
    "",
    "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)",
    "  ↳ > Which color?",
    "",
    "    Blue",
    "",
    ...codexInput,
  );
  assert.equal(chromeOf(answered)?.start, 7);
  // Without a status the headings are the first of it.
  const idle = panelScreen("• Done.", "", "• Queued follow-up inputs", "  ? 1 question", "    ctrl+↑ to answer", "", ...codexInput);
  assert.equal(chromeOf(idle)?.start, 2);
  assert.equal(codexStatusRows(idle.lines, 2, idle.end, 0), 0);
  // A tip on a narrow screen.
  const narrow = panelScreen(
    "• Done.",
    "",
    "• Working (12s • esc to interrupt)",
    "  └ Tip: Press ctrl+r to search",
    "    previously entered prompts and",
    "    press it again for older ones.",
    "",
    ...codexInput,
  );
  assert.equal(chromeOf(narrow)?.start, 2);
  // A list of the answer with such words is no heading.
  const answer = panelScreen("• Messages to be sent are kept:", "  first, second", "", ...codexInput);
  assert.equal(chromeOf(answer)?.start, 4);
});

test("Codex's input between two rules is its input, wherever the cursor is", () => {
  const rule = "─".repeat(60);
  // The title of the conversation can wrap below the input.
  const input = [rule, "› Ask Codex to do anything", rule, "  gpt-5.4 default · ~\\workspace · A title that is", "  long", "  ← for agents · ? for shortcuts"];
  const waiting = ["  ? 2 questions", "    ctrl+↑ to answer", ""];
  for (const cursorRow of [2, askedAbove.length + 4, askedAbove.length + 8]) {
    const busy = panelScreen(...askedAbove, ...waiting, ...input);
    busy.frame.cursorRow = cursorRow;
    assert.deepEqual(chromeOf(busy), { start: 7, framed: false });
    assert.equal(codexStatusRows(busy.lines, 7, busy.end, 0), 3);
  }
  const working = panelScreen("• Done so far.", "", "• Working (3s • esc to interrupt)", "", ...input);
  assert.equal(chromeOf(working)?.start, 2);
  assert.equal(codexStatusRows(working.lines, 2, working.end, 0), 1);
  // At rest it begins at the prompt, and its rule belongs to it.
  const idle = panelScreen("• Done.", "", ...input);
  assert.equal(chromeOf(idle)?.start, 3);
  assert.equal(codexComposerTop(idle.lines, 3, 0), 1);
  // A draft of several lines that reads like choices is no dialog.
  const draft = panelScreen("• Done.", "", rule, "› 1. first", "  2. second", rule, ...input.slice(3));
  draft.frame.cursorRow = 4;
  assert.equal(chromeOf(draft)?.start, 3);
});

test("a Codex screen that ends with its input is only half drawn", () => {
  const cut = (...rows: string[]) => {
    const { lines, frame } = panelScreen(...rows);
    return codexEndsAtInput({ ...frame, lines });
  };
  const input = ["• An answer", "", "#", "#› Ask Codex to do anything"];
  assert.equal(cut(...input), true);
  assert.equal(cut(...input, "#"), true);
  assert.equal(cut("• An answer", "", "#", "#› a draft", "#  of two lines"), true);
  assert.equal(cut(...input, "#", "  gpt-6 · ~/project"), false);
  assert.equal(cut(...input, "#", "  ← for agents · esc to interrupt"), false);
  assert.equal(cut("• An answer", "", "#", "#  Should I run it?", "#  › 1. Yes", "#    2. No", "#  enter submit"), false);
  assert.equal(cut("• An answer that is still written"), false);
});

test("arrows in a panel recall no earlier prompt", () => {
  for (const chosen of [1, 2]) {
    const { lines, end, frame } = panelScreen(
      "• I need to know one thing.",
      "",
      "#",
      "#  Question 1/2 (2 unanswered)",
      "#  Which database should the example use?",
      "#",
      `#  ${chosen === 1 ? "›" : " "} 1. PostgreSQL`,
      `#  ${chosen === 2 ? "›" : " "} 2. SQLite`,
      "#",
      "#  tab to add notes | enter to submit answer | ←/→ to navigate questions",
      "#  esc to interrupt",
    );
    assert.equal(promptHistoryStart(lines, end, frame, true), undefined);
    assert.equal(nativeChrome(lines, end, frame)?.start, 2);
  }
});

test("a question that quotes a prompt keeps its panel whole", () => {
  const screen = panelScreen("• Done.", "", "#", "#  > npm test", "#  Should I run it?", "#", "#  › 1. Yes", "#    2. No", "#", "#  enter submit   ctrl+] skip");
  assert.equal(codexPanelStart(screen.lines, screen.end - 1, 0, screen.frame.marks), 2);
});

test("the panel for an answer is whole, wherever the arrows and the text are", () => {
  const keys = "#  enter submit   ctrl+] skip   shift+→ main prompt   ctrl+↑ next question";
  const panels = [
    ...[1, 2, 3, 4].map((chosen) => [
      "#  1 of 2",
      "#  Which color?",
      "#",
      ...["Red", "Blue", "Green", "Other"].map(
        (choice, index) => `#  ${index + 1 === chosen ? "›" : " "} ${index + 1}. ${choice}`,
      ),
      "#",
      keys,
    ]),
    ["#  1 of 2", "#  Which color?", "#", "#    1. Red", "#  › 2. blue 3", "#", keys],
    ["#  What name?", "#", "#  Type your answer", "#", "#  enter submit   ctrl+] skip   shift+→ main prompt"],
    ["#  What name?", "#", "#  harbor", "#", "#  enter submit   ctrl+] skip   shift+→ main prompt"],
    ["#  Question 1/1 (1 unanswered)", "#  Which color?", "#", "#  › 1. Red", "#    2. Blue", "#", "#  tab to add notes | enter to submit answer | esc to interrupt"],
    ["#  Question 1/2 (2 unanswered)", "#  Which color?", "#", "#    1. Red", "#  › 2. Blue", "#", "#  tab to add notes | enter to submit answer", "#  ←/→ to navigate questions | esc to interrupt"],
    ["#  Would you like to run the following command?", "#", "#  $ npm test", "#", "#› 1. Yes, proceed (y)", "#  2. No (esc)", "#", "#  Press enter to confirm or esc to cancel"],
  ];
  for (const panel of panels) {
    const screen = panelScreen(...askedAbove, "", "#", ...panel);
    assert.deepEqual(chromeOf(screen), { start: 7, framed: true }, panel.join("\n"));
    assert.equal(codexPanelStart(screen.lines, screen.end - 1, 0, screen.frame.marks), 12);
    // A theme without a colour for it: all below the heading.
    const plain = { ...screen, frame: { ...screen.frame, marks: undefined } };
    assert.equal(chromeOf(plain as unknown as typeof screen)?.start, 7, panel.join("\n"));
  }
});

test("the composer and submitted questions are no panel", () => {
  const start = (...rows: string[]) => {
    const { lines, end, frame } = panelScreen(...rows);
    return codexPanelStart(lines, end - 1, 0, frame.marks);
  };
  assert.equal(start(...askedAbove, "", ...codexInput), undefined);
  // The shortcuts of an ordinary composer name keys as well.
  assert.equal(start("• Done.", "", "#", "#› draft", "#", "  tab to queue message"), undefined);
  assert.equal(start("#", "#› Press enter to continue, then", "#  esc to go back", "#"), undefined);
  // Nor is an answer that ends with such a row.
  assert.equal(start("• These are the keys:", "", "  enter submit   ctrl+] skip"), undefined);
});

test("a question with a field to type in waits for an answer too", () => {
  const keys = "  enter submit   ctrl+] skip   shift+→ main prompt";
  assert.equal(nativeChoiceDialog(["  What name?", "", "  Type your answer", "", keys]), true);
  assert.equal(nativeChoiceDialog(["  Which color?", "", "  › 1. Red", "    2. Blue", "", keys]), true);
  // Claude names the editor below an own answer.
  const own = (footer: string) => ["  Which color?", "", "    1. Red", "       A warm one", "  ❯ 2. like the sea", "", footer];
  assert.equal(nativeChoiceDialog(own("  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel")), true);
  assert.equal(nativeChoiceDialog(own("  ↑/↓ to navigate · enter to submit · ctrl+g to edit in")), true, "a narrow window");
  assert.equal(nativeChoiceDialog(own("  ctrl+g to edit in Notepad")), false, "a draft with a list");
  assert.equal(nativeChoiceDialog(own("  ? for shortcuts · ctrl+g to edit in Notepad")), false);
  // It is still open while an earlier choice of the same row is in the text.
  assert.equal(nativeChoiceDialog(["• The keys: enter submit   ctrl+] skip", "", "› draft"]), false);
});

test("a dialog as tall as the screen is found from its rule", () => {
  const dialog = (rows: number) => [
    "● 보고서를 만들겠습니다.",
    "",
    rule,
    "  Bash command",
    "",
    ...Array.from({ length: rows }, (_, row) => `   printf 'line ${row}' >> report.txt`),
    "",
    "  Do you want to proceed?",
    "  ❯ 1. Yes",
    "    2. No",
    "",
    "  tab to amend · esc to cancel",
  ];
  for (const rows of [4, 28, 36]) assert.deepEqual(nativeChrome(dialog(rows)), { start: 2, framed: true }, String(rows));
  // Without a choice such a rule belongs to the conversation.
  assert.equal(nativeChrome(dialog(36).filter((line) => !/^\s+(?:❯ 1|2)\./.test(line))), undefined);
});

test("Codex's input begins with the first row of its filled block, whatever is written there", () => {
  // "#": filled by Codex.
  const at = (rows: string[], cursorRow: number, baseY = 0) => {
    const lines = rows.map((row) => row.replace(/^#/, "")),
      marks = rows.map((row) => ({ filled: row.startsWith("#") }));
    return codexInputRow(lines, { cursorRow, baseY, marks });
  };
  const above = ["#", "#› 보낸 말", "#", "", "• 합성 답변입니다.", ""],
    footer = ["  gpt-fixture high · /fixture · branch", "  12% context left · a second row of the status", "  ? for shortcuts"],
    top = above.length + 1;
  const drafts: [string, string[]][] = [
    ["empty", ["#› Ask Codex to do anything"]],
    ["a list", ["#› 1. 하나", "#  2. 둘", "#  3. 셋"]],
    ["a choice", ["#› 이렇게", "#  › 1. 하나", "#  › 2. 둘"]],
    ["a quote", ["#› 이 말을", "#  > 인용한 줄", "#  ❯ 다른 줄"]],
    ["empty lines", ["#› 앞 줄", "#", "#", "#  뒤 줄"]],
    ["dashes", ["#› 앞 줄", "#  ---------------", "#  뒤 줄"]],
  ];
  for (const [name, draft] of drafts)
    for (let row = 0; row < draft.length; row++)
      assert.equal(at([...above, "#", ...draft, "#", ...footer], top + row), top, `${name}, ${row}`);
  // A message that was sent is filled as well, and what follows it is not.
  assert.equal(at([...above, "#", "#› 적는 글", "#", ...footer], 1), undefined);
  // No text, and a terminal that does not tell what is filled.
  assert.equal(at([...above, "#", "#  Which color?", "#", "#  › 1. Red", "#", "#  enter submit"], top + 2), undefined);
  assert.equal(codexInputRow(["› 적는 글", "  ? for shortcuts"], { cursorRow: 0, baseY: 0 }), undefined);
  // It can be taller than the screen: its first row is out of sight.
  assert.equal(at(["#› 앞", "#  줄 2", "#  줄 3", "#", ...footer], 2, 1), undefined);
});

test("what a CLI lists above its input while somebody writes is found from there", () => {
  const claude = ["● 합성 답변입니다.", "", "    + src/a.ts", "    * reader (agent)   Reads", "    ◇ notes   A file", rule, "❯\u00a0see @", rule];
  assert.equal(suggestionsTop(claude, 5, 0, false), 2);
  assert.equal(suggestionsTop(claude, 5, 4, false), 4, "not above the screen");
  assert.equal(suggestionsTop(["● 답", "  + a line of it", "", rule, "❯\u00a0", rule], 3, 0, false), 3, "a list in the answer");
  const keys = "  enter/tab insert · esc close · ↑/↓ select";
  const codex = ["• 합성 답변입니다.", "", "  Mentions", "  Files and tasks", "", "› src/a.ts   ./src", "  src/b.ts   ./src", "", keys];
  assert.equal(suggestionsTop([...codex, "", "› see @a", ""], 9, 0, true), 2);
  // A short one is filled up with empty rows.
  assert.equal(suggestionsTop([...codex.slice(0, -1), "", "", "", keys, "", "› see @a", ""], 12, 0, true), 2);
  // Without its title, and right below the answer.
  assert.equal(suggestionsTop(["• 답", "", "", "› src/a.ts", "  src/b.ts", "", keys, "› @a"], 7, 0, true), 3);
  assert.equal(suggestionsTop(["• 답", "› src/a.ts", keys, "› @a"], 3, 0, true), 1);
  assert.equal(suggestionsTop(["• 답", "", "› draft"], 2, 0, true), 2);
});

test("a question of Claude is one also when its hints name more than its own keys", () => {
  const plan = (footer: string) => ["  Would you like to proceed?", "", "  ❯ 1. Yes, and accept edits", "    2. No, keep planning", "", footer];
  assert.equal(nativeChoiceDialog(plan("  ctrl+g to edit in Notepad · ~/plans/made-up.md · esc to cancel")), true);
  assert.equal(nativeChoiceDialog(plan("  tab to amend · esc to decline")), true);
  assert.equal(nativeChoiceDialog(plan("  esc to interrupt")), false);
});

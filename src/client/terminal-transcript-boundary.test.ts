import test from "node:test";
import assert from "node:assert/strict";
import {
  liveTranscriptLayout,
  transcriptBoundary,
  unsavedQuestion,
  type TranscriptFrame,
} from "./terminal-transcript-boundary";
import { conversationTurns, type ConversationTurn } from "./conversation-turns";
import type { MessageItem } from "../shared/types";
import type { RichTerminalBlock } from "../shared/rich-terminal";

const records = (complete = true): MessageItem[] => [
  { id: "q1", kind: "user", turnId: "1", text: "earlier task" },
  {
    id: "a1",
    kind: "assistant",
    turnId: "1",
    text: "Earlier answer.",
    phase: "final_answer",
    turnStatus: "completed",
  },
  {
    id: "q2",
    kind: "user",
    turnId: "2",
    text: "Please inspect the compiler output",
  },
  {
    id: "w2",
    kind: "command",
    turnId: "2",
    text: "Ran compiler",
    detail: "exact output",
  },
  {
    id: "a2",
    kind: "assistant",
    turnId: "2",
    text: "This is the complete final answer.",
    phase: "final_answer",
    turnStatus: complete ? "completed" : "inProgress",
  },
];

test("pending Claude tool uses one work source across old diff and active command redraws", () => {
  const items: MessageItem[] = [
    {
      id: "q",
      kind: "user",
      turnId: "t",
      text: "A long question no longer on the native screen",
    },
    {
      id: "run",
      kind: "command",
      turnId: "t",
      toolUseId: "run-tool",
      status: "started",
      text: "Bash",
      detail: "command: python fixture.py",
    },
  ];
  const chrome = [
    "─".repeat(50),
    "❯ draft",
    "─".repeat(50),
    "  esc to interrupt",
  ];
  for (const [running, output] of [
    [
      false,
      [
        "● Update(fixture.py)",
        ...Array.from({ length: 20 }, (_, i) => `${i + 80} + previous edit`),
      ],
    ],
    [
      true,
      [
        "● Running the fixture · 49s",
        "  command preview",
        "  more command preview",
      ],
    ],
  ] as const) {
    const lines = [...output, ...chrome];
    const frame = {
      ...liveFrame(lines),
      cursorRow: output.length + 1,
      cursorColumn: 7,
      bracketedPasteMode: true,
    };
    const layout = (toolOnDisplay: boolean) =>
      liveTranscriptLayout(conversationTurns(items), frame, [], {
        waiting: false,
        provider: "claude",
        toolOnDisplay,
      });
    // Its saved call is on display: neither the old diff nor the command adds
    // a second one.
    const recorded = layout(true);
    assert.equal(recorded.live, true);
    assert.equal(recorded.nativeStart, recorded.chromeStart);
    // Until then its own rows show it, as the one line its step will be. The
    // diff of a finished edit is still not repeated.
    const native = layout(false);
    assert.equal(native.nativeStart, running ? 0 : native.chromeStart);
    assert.equal(!!native.running, running);
    assert.deepEqual(
      native.tools?.map(({ title, running, joins }) => ({ title, running, joins })),
      running
        ? [
            {
              title: "Running the fixture · 49s command preview more command preview",
              running: true,
              joins: true,
            },
          ]
        : undefined,
    );
  }
  const complete = [
    ...items,
    {
      id: "result",
      kind: "tool",
      turnId: "t",
      toolUseId: "run-tool",
      status: "completed",
      text: "tool result",
      detail: "finished",
    } as MessageItem,
  ];
  const prose = ["● A new answer is streaming", ...chrome];
  const streamed = liveTranscriptLayout(
    conversationTurns(complete),
    liveFrame(prose),
    [],
    { waiting: false, provider: "claude" },
  );
  assert.equal(
    streamed.nativeStart,
    0,
    "new answer stays visible once the tool has returned",
  );
});
const frame = (
  lines: string[],
  cursorRow = lines.length - 1,
): TranscriptFrame => ({ lines, cursorRow, baseY: 0, end: lines.length });
test("live work is shown once after earlier history, without cropping its output or native composer", () => {
  const lines = [
    "older text",
    "› Please inspect the compiler output",
    "• Ran compiler",
    "  └ exact output",
    "working…",
    "› draft",
  ];
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records(false)),
      frame(lines),
      [],
      true,
    ),
    { historyCount: 1, nativeStart: 1 },
  );
});
test("completed turn replaces native output only up to the same final answer, retaining live draft/status", () => {
  const lines = [
    "› Please inspect the compiler output",
    "• Ran compiler",
    "This is the complete final answer.",
    "done",
    "› untouched draft",
  ];
  assert.deepEqual(
    transcriptBoundary(conversationTurns(records()), frame(lines), [], false),
    { historyCount: 2, nativeStart: 3 },
  );
});
test("rich reservations align by exact answer content and preserve subsequent output", () => {
  const blocks = [
    {
      id: "abcdef0123456789abcd",
      requestId: "another",
      text: "This is the complete final answer.",
      marker: "~HBR:abcdef0123456789abcd~",
    },
  ] as RichTerminalBlock[];
  const lines = [
    "~HBR:abcdef0123456789abcd:0~",
    "~HBR:abcdef0123456789abcd:1~",
    "› next prompt",
    "• Running new work",
  ];
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records()),
      frame(lines),
      blocks,
      true,
    ),
    { historyCount: 2, nativeStart: 2 },
  );
});
test("unknown latest remains fully native even when idle status and a multiline composer suggest rest", () => {
  const items = records(false).map((item) => ({
    ...item,
    turnStatus: undefined,
    phase: undefined,
  }));
  const lines = [
    "older screen",
    "❯ line one of draft",
    "  second line",
    "  third line",
  ];
  assert.deepEqual(
    transcriptBoundary(conversationTurns(items), frame(lines), [], false),
    { historyCount: 1, nativeStart: 0 },
  );
});
test("no overlap never guesses away native approval or unsaved work", () => {
  const lines = [
    "• New operation not yet saved",
    "Allow this command?",
    "1. Yes",
    "2. No",
  ];
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records(false)),
      frame(lines),
      [],
      true,
    ),
    { historyCount: 1, nativeStart: 0 },
  );
});

test("an entirely incomplete history with no native overlap never leaks saved work rows", () => {
  const turns = conversationTurns(records(false).slice(2));
  for (const working of [false, true])
    assert.deepEqual(
      transcriptBoundary(
        turns,
        frame(["Running unsaved operation", "Allow command?", "›"]),
        [],
        working,
      ),
      { historyCount: 0, nativeStart: 0 },
    );
});

test("stale idle cannot render an unfinished turn even when its partial final text matches the screen", () => {
  const lines = [
    "older screen",
    "› Please inspect the compiler output",
    "• Ran compiler",
    "This is the complete final answer.",
    "› draft",
  ];
  for (const working of [false, true])
    assert.deepEqual(
      transcriptBoundary(
        conversationTurns(records(false)),
        frame(lines),
        [],
        working,
      ),
      { historyCount: 1, nativeStart: 1 },
    );
});

test("history ahead of native output uses only a matched completed prefix", () => {
  const lines = [
    "› earlier task",
    "Earlier answer.",
    "• New native operation not yet saved",
    "Approval required",
  ];
  for (const working of [false, true])
    assert.deepEqual(
      transcriptBoundary(
        conversationTurns(records(false)),
        frame(lines),
        [],
        working,
      ),
      { historyCount: 1, nativeStart: 2 },
    );
});

test("a completed saved turn while new work runs preserves all unrecorded native output", () => {
  const lines = [
    "This is the complete final answer.",
    "› Entirely new question not in history",
    "• Running another tool",
    "unsaved result",
  ];
  assert.deepEqual(
    transcriptBoundary(conversationTurns(records()), frame(lines), [], true),
    { historyCount: 2, nativeStart: 1 },
  );
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records()),
      frame(lines.slice(1)),
      [],
      true,
    ),
    { historyCount: 2, nativeStart: 0 },
  );
});

test("verified history cannot crop an in-flight native turn before its final answer appears", () => {
  const lines = [
    "older screen",
    "› Please inspect the compiler output",
    "• Ran compiler",
    "output still arriving",
    "›",
  ];
  for (const working of [false, true])
    assert.deepEqual(
      transcriptBoundary(
        conversationTurns(records()),
        frame(lines),
        [],
        working,
      ),
      { historyCount: 1, nativeStart: 1 },
    );
});

test("an earlier identical answer cannot remove a later matching prompt and unsaved output", () => {
  const lines = [
    "This is the complete final answer.",
    "› Please inspect the compiler output",
    "• Running again",
  ];
  assert.deepEqual(
    transcriptBoundary(conversationTurns(records()), frame(lines), [], true),
    { historyCount: 1, nativeStart: 0 },
  );
});

test("missing native overlap searches only the nearest verified answer with hundreds of loaded turns", (context) => {
  let inspectedHistoryItems = 0,
    inspectedLineText = 0;
  const turns: ConversationTurn[] = Array.from({ length: 600 }, (_, index) => ({
    id: String(index),
    complete: true,
    finalIds: new Set([`answer-${index}`]),
    get items(): MessageItem[] {
      inspectedHistoryItems++;
      return [
        {
          id: `answer-${index}`,
          kind: "assistant",
          text: `Distinct completed saved answer number ${index}`,
        },
      ];
    },
  }));
  turns.push({
    id: "pending",
    complete: false,
    finalIds: new Set(),
    items: [
      {
        id: "question",
        kind: "user",
        text: "New prompt missing from the native screen",
      },
      { id: "tool", kind: "tool", text: "Partial saved tool output" },
    ],
  });
  const lines = new Proxy(
    Array.from(
      { length: 4000 },
      (_, index) => `native unsaved output ${index}`,
    ),
    {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) inspectedLineText++;
        return Reflect.get(target, key, receiver);
      },
    },
  );
  const started = performance.now();
  assert.deepEqual(transcriptBoundary(turns, frame(lines), [], true), {
    historyCount: 600,
    nativeStart: 0,
  });
  context.diagnostic(
    `600 saved turns / 4,000 native rows: ${(performance.now() - started).toFixed(2)} ms, ${inspectedHistoryItems} answer inspected, ${inspectedLineText} row reads`,
  );
  assert.equal(
    inspectedHistoryItems,
    1,
    "must not rescan every saved answer per key",
  );
  assert.ok(
    inspectedLineText <= lines.length + 1032,
    `${inspectedLineText} reads: normalize each candidate row once`,
  );
});
test("empty marker cannot match an unrelated screen and wrapped prompts stay intact", () => {
  const blocks = [
    { id: "different", text: "This is the complete final answer.", marker: "" },
  ] as RichTerminalBlock[];
  const lines = [
    "› Please inspect the",
    "  compiler output",
    "• Ran tool",
    "waiting",
  ];
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records(false)),
      frame(lines),
      blocks,
      true,
    ),
    { historyCount: 1, nativeStart: 0 },
  );
});

const completedAnswer = (text: string) =>
  conversationTurns(
    records().map((item) => (item.id === "a2" ? { ...item, text } : item)),
  );

test("Codex double-angle prompt identifies the current native turn and repeated questions", () => {
  const lines = [
    "earlier screen",
    "» Please inspect the compiler output",
    "Ran compiler",
    "» draft",
  ];
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records(false)),
      frame(lines),
      [],
      true,
    ),
    {
      historyCount: 1,
      nativeStart: 1,
    },
  );
  assert.deepEqual(
    transcriptBoundary(
      conversationTurns(records()),
      frame([
        "This is the complete final answer.",
        "» Please inspect the compiler output",
        "New unsaved work",
      ]),
      [],
      true,
    ),
    { historyCount: 1, nativeStart: 0 },
  );
});

test("completed Markdown link labels match native Codex output without losing the approval tail", () => {
  const text =
    "Input and copy checks passed. Updated **[Git](https://example.test/repository/commit/0123456789012345678901234567890123456789)**.";
  const lines = [
    "» Please inspect the compiler output",
    "Ran compiler",
    "Input and copy checks passed. Updated Git.",
    "Allow a new command?",
    "1. Yes",
    "2. No",
    "» draft",
  ];
  assert.deepEqual(
    transcriptBoundary(completedAnswer(text), frame(lines), [], true),
    {
      historyCount: 2,
      nativeStart: 3,
    },
  );
  assert.deepEqual(
    transcriptBoundary(
      completedAnswer(text),
      frame([lines[0], text, "» draft"]),
      [],
      false,
    ),
    {
      historyCount: 2,
      nativeStart: 2,
    },
    "raw Markdown remains a supported native representation",
  );
});

test("link label projection handles balanced destinations, image labels and wrapped visible text", () => {
  for (const [saved, visible] of [
    [
      "The final report is [read the **updated** report](docs/report_(final).md).",
      "The final report is read the updated report.",
    ],
    [
      "View the result: ![allocation diagram](images/allocation.png).",
      "View the result: allocation diagram.",
    ],
    [
      'Read [the [updated] report](<docs/final report.md> "Report").',
      "Read the [updated] report.",
    ],
  ]) {
    const split = Math.floor(visible.length / 2);
    assert.deepEqual(
      transcriptBoundary(
        completedAnswer(saved),
        frame([
          "» Please inspect the compiler output",
          visible.slice(0, split),
          visible.slice(split),
          "» draft",
        ]),
        [],
        false,
      ),
      { historyCount: 2, nativeStart: 3 },
    );
  }
});

test("Markdown-looking links in inline and fenced code stay literal", () => {
  const literal = "[literal link](https://example.test/code)";
  for (const saved of [
    `Use this exact syntax: \`${literal}\`.`,
    `Use this exact syntax: \`\`${literal}\`\`.`,
    `Code example:\n\`\`\`text\n${literal}\n\`\`\``,
    `Code example:\n~~~text\n${literal}\n~~~`,
    `Code example:\n\n    ${literal}`,
    `Code example:\n\n\t${literal}`,
  ]) {
    assert.deepEqual(
      transcriptBoundary(
        completedAnswer(saved),
        frame([
          "» Please inspect the compiler output",
          "Use this exact syntax: literal link.",
          "» draft",
        ]),
        [],
        false,
      ),
      { historyCount: 1, nativeStart: 0 },
      "code must not become a label-only completion anchor",
    );
  }
  assert.deepEqual(
    transcriptBoundary(
      completedAnswer(`Use this exact syntax: \`${literal}\`.`),
      frame([
        "» Please inspect the compiler output",
        `Use this exact syntax: ${literal}.`,
        "» draft",
      ]),
      [],
      false,
    ),
    { historyCount: 2, nativeStart: 2 },
  );
});

test("malformed and escaped links cannot guess away native work", () => {
  for (const saved of [
    "Result available in [the final report](https://example.test/unclosed",
    "Result available in [the final report](invalid destination with spaces)",
    "Result available in \\[the final report](https://example.test/final)",
  ]) {
    assert.deepEqual(
      transcriptBoundary(
        completedAnswer(saved),
        frame([
          "» Please inspect the compiler output",
          "Result available in the final report",
          "Unsaved work",
          "» draft",
        ]),
        [],
        true,
      ),
      { historyCount: 1, nativeStart: 0 },
    );
  }
});

test("rendered links cannot bypass completion proof or a repeated newer prompt", () => {
  const text =
    "Final checks passed. See [the detailed report](docs/report.md).";
  const visible = "Final checks passed. See the detailed report.";
  const partial = completedAnswer(text).map((turn) => ({
    ...turn,
    complete: false,
    finalIds: new Set<string>(),
  }));
  assert.deepEqual(
    transcriptBoundary(
      partial,
      frame(["» Please inspect the compiler output", visible, "» draft"]),
      [],
      false,
    ),
    {
      historyCount: 1,
      nativeStart: 0,
    },
  );
  assert.deepEqual(
    transcriptBoundary(
      completedAnswer(text),
      frame([
        visible,
        "» Please inspect the compiler output",
        "Ran another tool",
      ]),
      [],
      true,
    ),
    {
      historyCount: 1,
      nativeStart: 0,
    },
  );
});

test("a final paragraph with a Git link matches after native bullet lists without stripping body punctuation", () => {
  const saved =
    "Changes are ready.\n\n- Native input stays in the same process.\n- Gray prompt backgrounds are preserved.\n- Copy and selection still work.\n\nInput and display checks passed. The tested update is available in [Git](https://example.test/repository/commit/0123456789012345678901234567890123456789).";
  for (const bullet of ["•", "·"]) {
    const lines = [
      "» Please inspect the compiler output",
      "Changes are ready.",
      "",
      `  ${bullet} Native input stays in the same process.`,
      `  ${bullet} Gray prompt backgrounds are preserved.`,
      `  ${bullet} Copy and selection still work.`,
      "",
      "Input and display checks passed. The tested update is available in Git.",
      "Allow an unrelated operation?",
      "1. Yes",
      "2. No",
      "» draft",
    ];
    assert.deepEqual(
      transcriptBoundary(completedAnswer(saved), frame(lines), [], true),
      {
        historyCount: 2,
        nativeStart: 8,
      },
    );
  }
  const numbered =
    "1. Keep alpha-beta unchanged.\n2. Inspect version-2 and x-y values.\n\nRead [the complete report](docs/final.md).";
  assert.deepEqual(
    transcriptBoundary(
      completedAnswer(numbered),
      frame([
        "» Please inspect the compiler output",
        "1) Keep alpha-beta unchanged.",
        "2) Inspect version-2 and x-y values.",
        "Read the complete report.",
        "» draft",
      ]),
      [],
      false,
    ),
    { historyCount: 2, nativeStart: 4 },
  );
  assert.deepEqual(
    transcriptBoundary(
      completedAnswer(numbered),
      frame([
        "» Please inspect the compiler output",
        "1) Keep alphabeta unchanged.",
        "2) Inspect version2 and xy values.",
        "Read the complete report.",
        "» draft",
      ]),
      [],
      false,
    ),
    { historyCount: 1, nativeStart: 0 },
    "body hyphens are not discarded",
  );
});

test("list-looking code remains literal when matching rendered answers", () => {
  const code = "- Keep this literal code line exactly as written.";
  for (const saved of [
    `Example:\n\n    ${code}\n\nRead [the detailed report](docs/final.md).`,
    `Example:\n\n\`${code}\`\n\nRead [the detailed report](docs/final.md).`,
  ]) {
    const lines = [
      "» Please inspect the compiler output",
      "Example:",
      "Keep this literal code line exactly as written.",
      "Read the detailed report.",
      "» draft",
    ];
    assert.deepEqual(
      transcriptBoundary(completedAnswer(saved), frame(lines), [], false),
      {
        historyCount: 1,
        nativeStart: 0,
      },
    );
  }
});

// Fullscreen CLIs: saved turns render from history; only rows newer than the
// saved transcript and the CLI's live area stay native.
const rule = "─".repeat(40);
const composer = [
  rule,
  "❯ draft",
  rule,
  "  ⏸ manual mode on · esc to interrupt",
];
const liveFrame = (lines: string[]): TranscriptFrame => ({
  lines,
  cursorRow: lines.length - 3,
  baseY: 0,
  end: lines.length,
});

test("a completed turn keeps only the CLI's live area under the saved transcript", () => {
  const lines = [
    "● This is the complete final answer.",
    "",
    "✻ Churned for 8s · done",
    "",
    ...composer,
  ];
  assert.deepEqual(
    liveTranscriptLayout(conversationTurns(records()), liveFrame(lines), [], {
      waiting: false,
    }),
    { historyCount: 2, nativeStart: 2, chromeStart: 2, live: true },
  );
});

test("an unmatched completed screen (e.g. a final table) still shows only the live area", () => {
  const lines = ["│ build │ ok │", "└───────┴────┘", "", ...composer];
  assert.deepEqual(
    liveTranscriptLayout(conversationTurns(records()), liveFrame(lines), [], {
      waiting: false,
    }),
    { historyCount: 2, nativeStart: 3, chromeStart: 3, live: true },
  );
});

test("a running turn renders from history and keeps rows after its latest saved text native", () => {
  const items = [
    ...records(false).slice(0, 4),
    {
      id: "c2",
      kind: "assistant" as const,
      turnId: "2",
      text: "Now running the second compiler pass.",
      phase: "commentary",
      turnStatus: "inProgress" as const,
    },
  ];
  const lines = [
    "❯ Please inspect the compiler output",
    "● Now running the second compiler pass.",
    "  Running 1 shell command…",
    "  ⎿  $ make pass2",
    "",
    "✢ Marinating… (3s · ↓ 47 tokens)",
    "",
    ...composer,
  ];
  const { tools, place, ...rows } = liveTranscriptLayout(
    conversationTurns(items),
    liveFrame(lines),
    [],
    { waiting: false },
  );
  assert.deepEqual(rows, {
    historyCount: 2,
    nativeStart: 2,
    chromeStart: 5,
    live: true,
    running: true,
  });
  assert.deepEqual(tools, [
    {
      start: 2,
      end: 4,
      running: true,
      count: 1,
      joins: true,
      title: "Running 1 shell command…",
      detail: "$ make pass2",
    },
  ]);
  assert.deepEqual(place, {
    after: "Nowrunningthesecondcompi",
    calls: 0,
    tools: 1,
  });
});

test("a running turn with no saved text yet starts after its typed prompt", () => {
  const lines = [
    "● Earlier answer.",
    "❯ Please inspect the compiler",
    "  output",
    "● Ran compiler",
    "",
    "✢ Working… (1s)",
    "",
    ...composer,
  ];
  assert.equal(
    liveTranscriptLayout(
      conversationTurns(records(false)),
      liveFrame(lines),
      [],
      {
        waiting: false,
      },
    ).nativeStart,
    3,
  );
});

test("nothing saved on screen keeps the newest native block, and unknown screens fall back", () => {
  const lines = [
    "  streaming continuation 1",
    "● Fresh unsaved block",
    "  more text",
    "",
    ...composer,
  ];
  assert.equal(
    liveTranscriptLayout(
      conversationTurns(records(false)),
      liveFrame(lines),
      [],
      {
        waiting: false,
      },
    ).nativeStart,
    1,
  );
  const unknown = liveTranscriptLayout(
    conversationTurns(records()),
    liveFrame(["vim", "~", ":wq"]),
    [],
    { waiting: false },
  );
  assert.equal(unknown.live, false);
  // An unframed choice list during an approval keeps the whole native tail.
  const codexApproval = liveTranscriptLayout(
    conversationTurns(records(false)),
    liveFrame([
      "Would you like to run the following command?",
      "$ rm -rf build",
      "› 1. Yes",
      "  2. No",
    ]),
    [],
    { waiting: true },
  );
  assert.equal(codexApproval.live, false);
});

test("typing a long Korean draft never expands the live tail to thousands of saved rows", () => {
  const turns = conversationTurns(records());
  const prefix = Array.from(
    { length: 5000 },
    (_, i) => `unmatched old screen ${i}`,
  );
  for (const positioned of [false, true]) {
    for (let count = 1; count <= 16; count++) {
      const draft = [
        "› 프로젝트의 입력 지연을 확인해 주세요.",
        ...Array.from(
          { length: count - 1 },
          (_, i) =>
            `${positioned ? "  " : ""}한국어 입력이 계속 이어지는 줄 ${i}`,
        ),
      ];
      const lines = [...prefix, ...draft, "", "  ? for shortcuts"];
      const frame: TranscriptFrame = {
        lines,
        cursorRow: prefix.length + draft.length - 1,
        cursorColumn: 12,
        baseY: 4990,
        end: lines.length,
        bracketedPasteMode: true,
        wrapped: lines.map(
          (_, row) =>
            !positioned &&
            row > prefix.length &&
            row < prefix.length + draft.length,
        ),
      };
      assert.deepEqual(
        liveTranscriptLayout(turns, frame, [], { waiting: false }),
        {
          historyCount: 2,
          nativeStart: prefix.length,
          chromeStart: prefix.length,
          live: true,
        },
        `${positioned ? "positioned" : "wrapped"} draft with ${count} rows`,
      );
      if (count > 6) {
        const approval = liveTranscriptLayout(turns, frame, [], {
          waiting: true,
        });
        assert.equal(
          approval.live,
          true,
          "waiting state with a normal composer preserves typesetting",
        );
        assert.equal(approval.nativeStart, prefix.length);
      }
    }
  }
});

/** Rows from `from` on, before `to`, filled as a submitted question is. */
const filled = (lines: string[], from: number, to: number) =>
  lines.map((_, row) =>
    row >= from && row < to ? { tone: "text" as const, filled: true } : undefined,
  );
const asking = (lines: string[], from = -1, to = from + 1): TranscriptFrame => ({
  ...liveFrame(lines),
  marks: filled(lines, from, to),
});

test("a question the CLI has taken is known before it is saved", () => {
  const turns = conversationTurns(records());
  const state = { provider: "claude" as const, columns: 60 };
  const lines = [
    "● This is the complete final answer.",
    "",
    "✻ Churned for 8s · done",
    "",
    "❯ Now run the second pass and",
    "  report what it prints",
    "",
    "✢ Working… (1s)",
    "",
    ...composer,
  ];
  assert.equal(
    unsavedQuestion(turns, asking(lines, 4, 6), [], { ...state, columns: 34 }),
    "Now run the second pass and report what it prints",
  );
  // Its row lacks the colour of a submitted question: something else.
  assert.equal(unsavedQuestion(turns, asking(lines), [], state), undefined);
  // The answer before it is not on the screen: it can be an old question.
  assert.equal(
    unsavedQuestion(turns, asking(["● Something else", ...lines.slice(1)], 4, 6), [], state),
    undefined,
  );
  // While a turn runs its question is saved, and what is typed then only waits.
  assert.equal(
    unsavedQuestion(conversationTurns(records(false)), asking(lines, 4, 6), [], state),
    undefined,
  );
  // agy writes its record at once.
  assert.equal(
    unsavedQuestion(turns, asking(lines, 4, 6), [], { ...state, provider: "antigravity" }),
    undefined,
  );
});

test("a question after a turn the user stopped is known before it is saved", () => {
  const state = { columns: 60 };
  const stopped = (codex: boolean) =>
    conversationTurns([
      { id: "q", kind: "user", text: "First question", turnId: "t", ...(codex ? { turnStatus: "interrupted" } : {}) },
      ...(codex ? [] : [{ id: "i", kind: "user", text: "stopped", turnId: "t", origin: "interrupt" }]),
    ] as MessageItem[]);
  const claude = [
    "❯ First question",
    "",
    "  ⎿  Interrupted · What should Claude do instead?",
    "",
    "❯ Another question",
    "",
    "✢ Working… (1s)",
    "",
    ...composer,
  ];
  const ask = (lines: string[], from: number) =>
    unsavedQuestion(stopped(false), asking(lines, from), [], { ...state, provider: "claude" });
  assert.equal(ask(claude, 4), "Another question");
  // Below a text the note has a sign of its own.
  assert.equal(ask(claude.map((row, at) => (at === 2 ? "∷ Interrupted · What should Claude do instead?" : row)), 4), "Another question");
  // Only the stopped turn's own question: nothing new was asked.
  assert.equal(ask([...claude.slice(0, 4), ...claude.slice(6)], 0), undefined);
  const codex = [
    "› First question",
    "",
    "■ Conversation interrupted - tell the model what to do differently.",
    "",
    "› Another question",
    "",
    "• Working (3s • esc to interrupt)",
    "",
    "› Ask Codex to do anything",
    "",
    "  gpt-5.4 default",
  ];
  assert.equal(
    unsavedQuestion(stopped(true), { ...asking(codex, 4), cursorRow: 8, end: codex.length }, [], { ...state, provider: "codex" }),
    "Another question",
  );
});

test("an answer that repeats the last one word for word is still a new one", () => {
  const [first, second] = ["a", "b"].map((letter) => letter.repeat(20));
  const text = "This is the complete final answer.";
  const lines = [
    `  ~HBR:${first}:0~`,
    "",
    `  ~HBR:${second}:0~`,
    "",
    "✻ Churned for 8s · done",
    "",
    ...composer,
  ];
  const layout = liveTranscriptLayout(
    conversationTurns(records()),
    liveFrame(lines),
    [
      { id: first, requestId: "a2", text },
      { id: second, requestId: "a3", text },
    ] as RichTerminalBlock[],
    { waiting: false, provider: "claude" },
  );
  assert.equal(layout.nativeStart, 2);
});

test("an answer is found by any of the numbers its rows had", () => {
  const [old, now] = ["a", "b"].map((letter) => letter.repeat(20));
  const text = "This is the complete final answer.";
  const blocks = [old, now].map((id) => ({ id, requestId: "a2", text })) as RichTerminalBlock[];
  for (const [id, order] of [[now, blocks], [old, blocks], [now, [...blocks].reverse()]] as const) {
    const layout = liveTranscriptLayout(
      conversationTurns(records()),
      liveFrame([`  ~HBR:${id}:0~`, "", "✻ Churned for 8s · done", "", ...composer]),
      [...order],
      { waiting: false, provider: "claude" },
    );
    assert.equal(layout.nativeStart, 2);
  }
});

test("commands and earlier questions are no new question", () => {
  const state = { provider: "claude" as const, columns: 60 };
  const one = ["❯ First question of a new conversation", "", "✢ Working… (1s)", "", ...composer];
  assert.equal(
    unsavedQuestion([], asking(one, 0), [], state),
    "First question of a new conversation",
  );
  assert.equal(
    unsavedQuestion([], asking(["❯ /model", ...one.slice(1)], 0), [], state),
    undefined,
  );
  // Two of them and no record at all: the first one would be lost.
  const two = ["❯ First question", "● Answer", "❯ Second question", "", ...composer];
  const frame = {
    ...liveFrame(two),
    marks: two.map((line) =>
      line.startsWith("❯ F") || line.startsWith("❯ S")
        ? { tone: "text" as const, filled: true }
        : undefined,
    ),
  };
  assert.equal(unsavedQuestion([], frame, [], state), undefined);
  // The one already on display stays as long as the screen has it.
  assert.equal(
    unsavedQuestion([], frame, [], { ...state, known: "First  question" }),
    "First  question",
  );
});

test("a question Codex has shortened to its first line is not read back", () => {
  const lines = ["› A long question whose rest has scrolled away …", "", "• Working (3s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  gpt-5.4 default"];
  const frame: TranscriptFrame = {
    lines,
    cursorRow: 4,
    cursorColumn: 2,
    baseY: 0,
    end: lines.length,
    marks: filled(lines, 0, 1),
  };
  const state = { provider: "codex" as const, columns: 80 };
  assert.equal(unsavedQuestion([], frame, [], state), undefined);
  const whole = [lines[0].replace(" …", ""), ...lines.slice(1)];
  assert.equal(
    unsavedQuestion([], { ...frame, lines: whole }, [], state),
    "A long question whose rest has scrolled away",
  );
});

test("a short final answer is found on its bullet row", () => {
  const items: MessageItem[] = [
    { id: "q", kind: "user", turnId: "1", text: "Ready?" },
    {
      id: "a",
      kind: "assistant",
      turnId: "1",
      text: "Yes.",
      phase: "final_answer",
      turnStatus: "completed",
    },
  ];
  const lines = ["❯ Ready?", "", "● Yes.", "", "❯ Then begin with the first file", "", ...composer];
  assert.equal(
    unsavedQuestion(conversationTurns(items), asking(lines, 4), [], {
      provider: "claude",
      columns: 60,
    }),
    "Then begin with the first file",
  );
});

test("a screen that is not full does not push the composer away from the text", () => {
  const answer = "● This is the complete final answer.";
  const empty = Array.from({ length: 9 }, () => "");
  const lines = [answer, ...empty, ...composer];
  const done = liveTranscriptLayout(
    conversationTurns(records()),
    liveFrame(lines),
    [],
    { waiting: false, provider: "claude" },
  );
  assert.equal(done.chromeStart, 10);
  assert.equal(done.nativeStart, 10);
  // A turn that still runs: the empty rows between its tool and the composer.
  const items = [
    ...records(false).slice(0, 4),
    {
      id: "c2",
      kind: "assistant" as const,
      turnId: "2",
      text: "Now running the second compiler pass.",
      phase: "commentary",
      turnStatus: "inProgress" as const,
    },
  ];
  const running = [
    "● Now running the second compiler pass.",
    "",
    "● Bash(make pass2)",
    "  ⎿  first line",
    ...empty,
    ...composer,
  ];
  const layout = liveTranscriptLayout(
    conversationTurns(items),
    liveFrame(running),
    [],
    { waiting: false, provider: "claude" },
  );
  assert.equal(layout.nativeStart, 2);
  assert.equal(layout.chromeStart, 4 + empty.length);
  // One empty row stays between the output and the composer.
  assert.deepEqual(
    [...layout.hidden!],
    Array.from({ length: empty.length - 1 }, (_, index) => 4 + index),
  );
});

test("a command that can go to the background is one more step of the turn", () => {
  const items: MessageItem[] = [
    ...records(false).slice(0, 2),
    { id: "q2", kind: "user", turnId: "2", text: "Run the simulation" },
    {
      id: "c2",
      kind: "assistant",
      turnId: "2",
      text: "Starting the simulation now.",
      phase: "commentary",
      turnStatus: "inProgress",
    },
  ];
  const lines = [
    "● Starting the simulation now.",
    "",
    "  Run synthetic simulation · 13s",
    "  ⎿  $ python simulator.py",
    "     (ctrl+b to run in background)",
    "",
  ];
  const layout = liveTranscriptLayout(
    conversationTurns(items),
    { lines, cursorRow: 5, cursorColumn: 0, baseY: 0, end: lines.length },
    [],
    { waiting: false, provider: "claude" },
  );
  assert.equal(layout.live, true);
  assert.equal(layout.running, true);
  assert.deepEqual(
    layout.tools?.map(({ title, detail, hint }) => ({ title, detail, hint })),
    [
      {
        title: "Run synthetic simulation · 13s",
        detail: "$ python simulator.py",
        hint: "(ctrl+b to run in background)",
      },
    ],
  );
});

test("a question after a command such as /model is known before it is saved", () => {
  const items: MessageItem[] = [
    { id: "q1", kind: "user", turnId: "1", text: "First question", turnStatus: "completed" },
    { id: "a1", kind: "assistant", turnId: "1", text: "The first answer is here.", phase: "final_answer", turnStatus: "completed" },
    { id: "c1", kind: "user", turnId: "2", text: "/model sonnet", origin: "command" },
  ];
  const lines = ["❯ First question", "", "● The first answer is here.", "", "❯ Second question", "", "✢ Working… (1s)", "", ...composer];
  const frame: TranscriptFrame = {
    ...liveFrame(lines),
    marks: lines.map((line) =>
      /^❯ (?:First|Second)/.test(line) ? { tone: "text" as const, filled: true } : undefined,
    ),
  };
  assert.equal(
    unsavedQuestion(conversationTurns(items), frame, [], { provider: "claude", columns: 60 }),
    "Second question",
  );
});

test("a running Codex turn after a stopped one shows its question once", () => {
  // Codex's record calls a turn interrupted for as long as it runs.
  const turn = (turnId: string, question: string, text: string): MessageItem[] => [
    { id: `q${turnId}`, kind: "user", turnId, text: question, turnStatus: "interrupted" },
    { id: `a${turnId}`, kind: "assistant", turnId, text, phase: "commentary", turnStatus: "interrupted" },
  ];
  const lines = [
    "› 첫 번째 질문입니다",
    "",
    "• 첫 번째 일을 시작합니다.",
    "",
    "■ Conversation interrupted - use /feedback if something went wrong",
    "",
    "› 두 번째 질문입니다",
    "",
    "• 두 번째 일을 시작합니다.",
    "",
    "• Working (3s • esc to interrupt)",
    "",
    "› Ask Codex to do anything",
    "",
    "  gpt-5.4 default",
  ];
  const frame: TranscriptFrame = {
    ...liveFrame(lines),
    marks: lines.map((line) => (line.startsWith("› ") ? { tone: "text" as const, filled: true } : undefined)),
  };
  const state = { provider: "codex" as const, columns: 60 };
  const first = turn("1", "첫 번째 질문입니다", "첫 번째 일을 시작합니다.");
  // Not saved yet, then saved.
  assert.equal(unsavedQuestion(conversationTurns(first), frame, [], state), "두 번째 질문입니다");
  const both = conversationTurns([...first, ...turn("2", "두 번째 질문입니다", "두 번째 일을 시작합니다.")]);
  assert.equal(unsavedQuestion(both, frame, [], state), undefined);
  assert.equal(unsavedQuestion(both, frame, [], { ...state, known: "두 번째 질문입니다" }), undefined);
});

test("a message that waits below a command stands above the status, without empty rows", () => {
  const items: MessageItem[] = [
    ...records(false).slice(0, 2),
    { id: "q2", kind: "user", turnId: "2", text: "Run the simulation", turnStatus: "inProgress" },
    { id: "c2", kind: "assistant", turnId: "2", text: "Starting the simulation now.", phase: "commentary", turnStatus: "inProgress" },
  ];
  const message = "Use the blue colour, please";
  const screen = (offer: string[]) => [
    "● Starting the simulation now.",
    "",
    "● Run synthetic simulation · 13s",
    "  ⎿  $ python simulator.py",
    ...offer,
    "",
    `❯ ${message}`,
    "  ⎿  Queued · ctrl+x ctrl+s to send now",
    ...Array.from({ length: 7 }, () => ""),
    "✻ Simulating… (13s · ↓ 40 tokens)",
    "",
    rule,
    "❯ Press up to edit queued messages",
    rule,
    "  ⏸ manual mode on · esc to interrupt",
  ];
  // Claude offers to send the command to the background a moment later.
  for (const offer of [[], ["     (ctrl+b to run in background)"]]) {
    const lines = screen(offer),
      at = lines.indexOf(`❯ ${message}`),
      marks = filled(lines, at, at + 1);
    const layout = liveTranscriptLayout(conversationTurns(items), { ...liveFrame(lines), marks }, [], {
      waiting: false,
      provider: "claude",
    });
    assert.deepEqual(
      layout.questions,
      [{ start: at, end: at + 2, body: at + 1, waiting: true, hint: "ctrl+x ctrl+s to send now" }],
      String(offer.length),
    );
    assert.equal(layout.tools?.length, 1);
    assert.equal(layout.chromeStart, lines.findIndex((line) => line.startsWith("✻")));
    // One empty row stays between the message and the status.
    const blank = Array.from({ length: 7 }, (_, index) => at + 2 + index);
    assert.equal(blank.filter((row) => !layout.hidden?.has(row)).length, 1);
    // It is not taken for a question that begins a turn.
    assert.equal(
      unsavedQuestion(conversationTurns(items), { ...liveFrame(lines), marks }, [], { provider: "claude", columns: 80 }),
      undefined,
    );
  }
});

test("a message that waits is told from the rest in a narrow window and above a dialog", () => {
  const items: MessageItem[] = [
    { id: "q", kind: "user", turnId: "1", text: "Run the simulation", turnStatus: "inProgress" },
    { id: "c", kind: "assistant", turnId: "1", text: "Starting the simulation now.", phase: "commentary", turnStatus: "inProgress" },
  ];
  const layout = (lines: string[], at: number) =>
    liveTranscriptLayout(conversationTurns(items), { ...liveFrame(lines), marks: filled(lines, at, at + 1) }, [], {
      waiting: false,
      provider: "claude",
    });
  const above = ["● Starting the simulation now.", "", "● Running 1 shell command…", "  ⎿  $ python simulator.py", "", "❯ Use blue"];
  // The note is only the shortcut. Older versions print that below a message
  // in the input, which is another place.
  const narrow = layout([...above, "  ctrl+x ctrl+s to send now", "", "✻ Simulating… (13s)", "", ...composer], 5);
  assert.deepEqual(narrow.questions?.map(({ start, waiting, hint }) => [start, waiting, hint]), [[5, true, "ctrl+x ctrl+s to send now"]]);
  assert.equal(narrow.chromeStart, 8);
  assert.equal(narrow.tools?.length, 1);
  // Claude leaves the note out while it asks.
  const asks = layout([...above, "", "─".repeat(30), " Bash command", "", "   curl example.test", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"], 5);
  assert.deepEqual(asks.questions?.map(({ start, waiting }) => [start, waiting]), [[5, true]]);
});

test("an answer given in a dialog is looked for nowhere on the screen", () => {
  // The picture that began the turn cannot be read back from its row.
  const items: MessageItem[] = [
    { id: "q", kind: "user", turnId: "1", text: "[Image #1]", imageCount: 1, turnStatus: "inProgress" },
    { id: "a:tool:0", kind: "tool", turnId: "1", text: "AskUserQuestion", toolUseId: "a", status: "started", turnStatus: "inProgress" },
    { id: "r:result:0", kind: "tool", turnId: "1", text: "도구 결과", toolUseId: "a", status: "completed", turnStatus: "inProgress" },
    { id: "r:said", kind: "user", turnId: "1", text: "Re: Which colour?\n\nBlue", midTurn: true, dialog: true, turnStatus: "inProgress" },
  ];
  const lines = ["❯ [Image #1]", "", "  Answered Claude's question", "", "✻ Simulating… (13s)", "", ...composer];
  const layout = liveTranscriptLayout(
    conversationTurns(items),
    { ...liveFrame(lines), marks: lines.map((_, row) => (row === 0 ? { tone: "text", filled: true } : row === 2 ? { tone: "muted" } : undefined)) },
    [],
    { waiting: false, provider: "claude" },
  );
  assert.deepEqual([layout.questions ?? [], layout.tools ?? []], [[], []]);
});

test("a message can wait while no turn runs", () => {
  // Claude sums up the conversation, and the message begins a turn after it.
  const lines = [
    "● This is the complete final answer.",
    "",
    "✻ Churned for 8s · done",
    "",
    "❯ /compact",
    "",
    "❯ Now run the second pass",
    "  ⎿  Queued · ctrl+x ctrl+s to send now",
    "",
    "✢ Compacting conversation… (2s)",
    "",
    ...composer,
  ];
  const marks = lines.map((_, row) => (row === 4 || row === 6 ? { tone: "text" as const, filled: true } : undefined)),
    turns = conversationTurns(records()),
    state = { provider: "claude" as const, columns: 80 };
  const at = (rows: string[], colours = marks) => ({ ...liveFrame(rows), marks: colours });
  assert.equal(unsavedQuestion(turns, at(lines), [], state), undefined);
  const layout = liveTranscriptLayout(turns, at(lines), [], { waiting: false, provider: "claude" });
  // The command above it is what runs.
  assert.deepEqual(layout.questions?.map(({ start, waiting }) => [start, waiting]), [[6, true]]);
  assert.equal(layout.nativeStart, 2);
  // Taken, it is the question of the next turn, and waits no more.
  const taken = [...lines.slice(0, 7), "", "✢ Working… (1s)", "", ...composer];
  assert.equal(unsavedQuestion(turns, at(taken), [], state), "Now run the second pass");
  assert.equal(liveTranscriptLayout(turns, at(taken), [], { waiting: false, provider: "claude" }).questions, undefined);
  // It stays that, even if the next message waits right below it.
  const next = [...lines.slice(0, 7), "", "❯ And then the third", "  ⎿  Queued · ctrl+x ctrl+s to send now", "", "✢ Working… (1s)", "", ...composer],
    colours = next.map((_, row) => ([4, 6, 8].includes(row) ? { tone: "text" as const, filled: true } : undefined));
  assert.equal(unsavedQuestion(turns, at(next, colours), [], { ...state, known: "Now run the second pass" }), "Now run the second pass");
});

test("a turn that a command begins is found below it like any other", () => {
  const items: MessageItem[] = [
    ...records(false).slice(0, 2),
    // Claude stores a command with its tags, as typed by the user.
    {
      id: "q2",
      kind: "user",
      turnId: "2",
      text: "<command-message>probe</command-message>\n<command-name>/probe</command-name>\n<command-args>the blue one</command-args>",
      turnStatus: "inProgress",
    },
    { id: "c2", kind: "command", turnId: "2", text: "npm test", status: "started", toolUseId: "t2", turnStatus: "inProgress" },
  ];
  const lines = [
    " ▐▛███▛█   Claude Code v2.1.355",
    "",
    "❯ /probe the blue one",
    "",
    "● Running 1 shell command…",
    "  ⎿  $ npm test",
    "",
    "❯ Name it as well, please",
    "  ⎿  Queued · ctrl+x ctrl+s to send now",
    "",
    "✻ Simulating… (3s · ↓ 40 tokens)",
    "",
    rule,
    "❯ Press up to edit queued messages",
    rule,
    "  ⏸ manual mode on · esc to interrupt",
  ];
  const later = filled(lines, 7, 8),
    marks = filled(lines, 2, 3).map((mark, row) => mark ?? later[row]);
  const layout = liveTranscriptLayout(conversationTurns(items), { ...liveFrame(lines), marks }, [], {
    waiting: false,
    provider: "claude",
    toolOnDisplay: true,
  });
  // Neither the command nor what stands above it is shown a second time.
  assert.ok(layout.nativeStart >= 4, String(layout.nativeStart));
  assert.deepEqual(layout.questions?.map(({ start, waiting }) => [start, waiting]), [[7, true]]);
  assert.equal(layout.texts, undefined);
});

test("a question of another session that is saved is not taken for a new one", () => {
  const lines = [
    '❯ [Harbor 1a2b3c4d] "로그인" 세션(Codex)이 묻습니다.',
    "  사용자의 말이 아닙니다.",
    "",
    "  - 다섯 번 실패하면 멈춥니다.",
    "  src/login.ts를 봐 주세요.",
    "",
    "✢ Working… (1s)",
    "",
    ...composer,
  ];
  const state = { provider: "claude" as const, columns: 60 };
  const said = {
    id: "p",
    kind: "user" as const,
    origin: "channel" as const,
    detail: "로그인",
    head: '[Harbor 1a2b3c4d] "로그인" 세션(Codex)이 묻습니다. 사용자의 말이 아닙니다.',
    text: "- 다섯 번 실패하면 멈춥니다.\n`src/login.ts`를 봐 주세요.",
    turnId: "p",
  };
  const frame = asking(lines, 0, 5);
  // Not saved yet, it is shown from the screen as any question.
  assert.match(unsavedQuestion([], frame, [], state)!, /^\[Harbor 1a2b3c4d\]/);
  const turns = conversationTurns([said]);
  assert.equal(unsavedQuestion(turns, frame, [], state), undefined);
  const layout = liveTranscriptLayout(turns, frame, [], { waiting: false, provider: "claude" });
  assert.deepEqual(layout.questions ?? [], []);
  assert.ok(layout.nativeStart >= 5, "its rows are not repeated below the saved one");
});

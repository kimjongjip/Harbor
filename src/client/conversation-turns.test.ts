import test from "node:test";
import assert from "node:assert/strict";
import type { MessageItem } from "../shared/types";
import type { RichTerminalBlock } from "../shared/rich-terminal";
import {
  answerEnd,
  askedTurn,
  conversationTurns,
  mergeTimeline,
  expandTimeline,
  keptTurns,
  runningTurns,
  stoppedTurn,
  unsavedAnswers,
} from "./conversation-turns";
import { newestHistoryTurns } from "./history-turns";
import { transcriptSections } from "./transcript-steps";

const item = (
  id: string,
  kind: MessageItem["kind"],
  extra: Partial<MessageItem> = {},
): MessageItem => ({ id, kind, text: id, ...extra });

test("compact history restores Q/A and work order without duplicating message objects", () => {
  const q = item("q", "user"),
    a = item("a", "assistant", {
      turnStatus: "completed",
      phase: "final_answer",
    }),
    work = item("w", "command");
  const items = [q, a];
  const result = expandTimeline({
    items,
    activity: [work],
    timelineIds: [
      "user:q",
      "command:w",
      "assistant:a",
      "assistant:a",
      "unknown:gone",
    ],
  });
  assert.deepEqual(result, [q, work, a]);
  assert.equal(result[0], q);
  assert.equal(result[2], a);
  assert.equal(expandTimeline({ items }), items);
  assert.deepEqual(expandTimeline({ items, timelineIds: ["user:q"] }), items);
});

test("new tool work after a previously verified answer cannot be folded as a completed turn", () => {
  const turns = conversationTurns([
    item("q", "user", { turnId: "t" }),
    item("a", "assistant", {
      turnId: "t",
      phase: "final_answer",
      turnStatus: "completed",
    }),
    item("w", "tool", { turnId: "t", turnStatus: "unknown" }),
  ]);
  assert.equal(turns[0].complete, false);
  assert.equal(turns[0].finalIds.size, 0);
});

test("only a completed native final answer closes its turn; progress and tool text stay associated", () => {
  const result = conversationTurns([
    item("q", "user", { turnId: "turn" }),
    item("thinking", "assistant", {
      turnId: "turn",
      phase: "commentary",
      turnStatus: "completed",
    }),
    item("command", "command", { turnId: "turn", turnStatus: "completed" }),
    item("final", "assistant", {
      turnId: "turn",
      phase: "final_answer",
      turnStatus: "completed",
    }),
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].complete, true);
  assert.deepEqual([...result[0].finalIds], ["final"]);
  assert.deepEqual(
    result[0].items.map((entry) => entry.id),
    ["q", "thinking", "command", "final"],
  );
});

test("unknown, in-progress, failed and interrupted native turns do not become complete by their phase alone", () => {
  for (const turnStatus of [
    undefined,
    "unknown",
    "inProgress",
    "failed",
    "interrupted",
  ] as const) {
    const [turn] = conversationTurns([
      item("unconfirmed", "assistant", { phase: "final_answer", turnStatus }),
    ]);
    assert.equal(turn.complete, false, String(turnStatus));
    assert.equal(turn.finalIds.size, 0);
  }
  const [commentaryOnly] = conversationTurns([
    item("commentary", "assistant", {
      phase: "commentary",
      turnStatus: "completed",
    }),
  ]);
  assert.equal(commentaryOnly.complete, false);
});

test("legacy completion uses only the reader-verified final item and active or failed native status vetoes it", () => {
  const messages = [
    item("q", "user"),
    item("final", "assistant", { text: "Confirmed answer" }),
  ];
  assert.equal(conversationTurns(messages, "final")[0].complete, true);
  for (const completedItemId of [
    undefined,
    "different-item",
    "Confirmed answer",
  ]) {
    assert.equal(
      conversationTurns(messages, completedItemId)[0].complete,
      false,
    );
  }
  for (const turnStatus of ["inProgress", "failed", "interrupted"] as const) {
    assert.equal(
      conversationTurns(
        [item("final", "assistant", { text: "Confirmed answer", turnStatus })],
        "final",
      )[0].complete,
      false,
      turnStatus,
    );
  }
  assert.equal(
    conversationTurns(
      [item("tool", "command", { text: "Confirmed answer" })],
      "tool",
    )[0].complete,
    false,
  );
});

test("native turn IDs group multiple question parts and separate new turns even when pages start with an answer", () => {
  const native = conversationTurns([
    item("partial-old", "assistant", { turnId: "old" }),
    item("q", "user", { turnId: "new" }),
    item("image", "user", { turnId: "new", imageCount: 1 }),
    item("a", "assistant", { turnId: "new" }),
  ]);
  assert.deepEqual(
    native.map((turn) => turn.items.map((message) => message.id)),
    [["partial-old"], ["q", "image", "a"]],
  );
  const legacy = conversationTurns([
    item("partial", "assistant"),
    item("q1", "user"),
    item("a1", "assistant"),
    item("q2", "user"),
    item("a2", "assistant"),
  ]);
  assert.deepEqual(
    legacy.map((turn) => turn.items.map((message) => message.id)),
    [["partial"], ["q1", "a1"], ["q2", "a2"]],
  );
});

test("a message sent while the AI works stays between the work around it, also when a page begins there", () => {
  const said: MessageItem = { id: "q", kind: "user", text: "색은 빼줘", midTurn: true };
  const call = (id: string): MessageItem => ({ id, kind: "command", text: "Bash", detail: "command: make", status: "started", toolUseId: id });
  const answer: MessageItem = { id: "a", kind: "assistant", text: "끝났습니다.", phase: "final_answer", turnStatus: "completed" };
  const whole = conversationTurns(
    [{ id: "u", kind: "user", text: "표를 만들어줘" } as MessageItem, call("one"), said, call("two"), answer].map((item) => ({ ...item, turnId: "claude-user:u" })),
  );
  assert.equal(whole.length, 1);
  assert.equal(whole[0].complete, true);
  assert.deepEqual(
    transcriptSections(whole[0].items).map((section) => [section.kind, section.items.map((item) => item.id).join()]),
    [["message", "u"], ["work", "one"], ["message", "q"], ["work", "two"], ["message", "a"]],
  );
  // The turn's beginning is on an older page, and its records do not name it.
  const part = [call("one"), said, call("two"), answer];
  assert.deepEqual(conversationTurns(part).map((turn) => turn.items.length), [4]);
  assert.deepEqual(newestHistoryTurns(part).map((turn) => turn.items.length), [4]);
  // On its own it is still shown.
  assert.deepEqual(conversationTurns([said, answer]).map((turn) => turn.items.length), [2]);
});

test("a message that was taken in just before a stop moves below it when it is asked again", () => {
  const ask = item("u", "user", { turnId: "one" }),
    taken = item("q", "user", { turnId: "one", midTurn: true }),
    stop = item("s", "notice", { turnId: "one", origin: "interrupt" }),
    again = item("q", "user", { turnId: "two" }),
    answer = item("a", "assistant", { turnId: "two" });
  const ids = (list: MessageItem[]) => list.map(({ id }) => id);
  assert.deepEqual(ids(mergeTimeline([ask, taken], [ask, stop, again, answer], false)), ["u", "s", "q", "a"]);
  // Still the same message: it stays where it is.
  assert.deepEqual(ids(mergeTimeline([ask, taken], [ask, taken, stop], false)), ["u", "q", "s"]);
});

test("older pages preserve newer complete text and its position while refreshing updates in place", () => {
  const current = [
    item("q2", "user"),
    item("a2", "assistant", { text: "Complete answer" }),
  ];
  const older = [
    item("q1", "user"),
    item("a1", "assistant"),
    item("a2", "assistant", { text: "Stale partial" }),
  ];
  const merged = mergeTimeline(current, older, true);
  assert.deepEqual(
    merged.map((message) => message.id),
    ["q1", "a1", "q2", "a2"],
  );
  assert.equal(merged.at(-1)?.text, "Complete answer");
  const refreshed = mergeTimeline(
    merged,
    [item("a2", "assistant", { text: "Updated final" }), item("q3", "user")],
    false,
  );
  assert.deepEqual(
    refreshed.map((message) => message.id),
    ["q1", "a1", "q2", "a2", "q3"],
  );
  assert.equal(refreshed[3].text, "Updated final");
  assert.equal(current[1].text, "Complete answer");
});

test("large output batches retain their anchors and identical polls reuse the timeline", () => {
  const row = (id: string): MessageItem => ({id, kind:"command", text:id});
  const left=row("left"), right=row("right"), other=row("other");
  const middle=Array.from({length:4000},(_,i)=>row("batch-"+i));
  const merged=mergeTimeline([left,right,other],[left,...middle,right,row("tail")],false);
  assert.deepEqual(merged,[left,...middle,right,row("tail"),other]);
  assert.equal(mergeTimeline(merged,merged.map(item=>({...item})),false),merged);
});

test("overlapping incoming records render once and different message kinds retain their identity", () => {
  const repeated = [
    item("same", "assistant", { text: "Partial" }),
    item("same", "assistant", { text: "Final" }),
    item("same", "user"),
  ];
  for (const older of [true, false]) {
    const merged = mergeTimeline([], repeated, older);
    assert.equal(merged.length, 2);
    assert.deepEqual(
      merged.map((message) => message.kind),
      ["assistant", "user"],
    );
    assert.equal(merged[0].text, "Final");
  }
});

test("a refreshed active native turn cannot stay completed because an older final message remains", () => {
  for (const turnStatus of ["inProgress", "failed", "interrupted"] as const) {
    const [turn] = conversationTurns([
      item("previous-final", "assistant", {
        turnId: "same-turn",
        phase: "final_answer",
        turnStatus: "completed",
      }),
      item("latest-work", "command", { turnId: "same-turn", turnStatus }),
    ]);
    assert.equal(turn.complete, false, turnStatus);
    assert.equal(turn.finalIds.size, 0);
  }
});

test("refresh inserts newly discovered work in native order and retains unchanged message objects", () => {
  const question = item("q", "user"),
    answer = item("a", "assistant", { text: "Answer" });
  const refreshed = mergeTimeline(
    [question, answer],
    [{ ...question }, item("work", "command"), { ...answer }],
    false,
  );
  assert.deepEqual(
    refreshed.map((message) => message.id),
    ["q", "work", "a"],
  );
  assert.equal(refreshed[0], question);
  assert.equal(refreshed[2], answer);
});

test("verified earlier Stop proof stays tied to the same message text when a new prompt starts", () => {
  const verified = new Map([["a1", "Completed first answer"]]);
  const turns = conversationTurns(
    [
      item("q1", "user"),
      item("a1", "assistant", { text: "Completed first answer" }),
      item("q2", "user"),
      item("a2", "assistant", { text: "Next partial answer" }),
    ],
    verified,
  );
  assert.deepEqual(
    turns.map((turn) => turn.complete),
    [true, false],
  );
  assert.equal(
    conversationTurns(
      [item("a1", "assistant", { text: "Changed first answer" })],
      verified,
    )[0].complete,
    false,
  );
});

const received = (requestId: string, text = requestId, sessionId = "s") =>
  ({ id: `block-${requestId}`, sessionId, requestId, text }) as RichTerminalBlock;

test("a text that is received before it is saved already reads like the saved one", () => {
  const saved = conversationTurns([
    item("q", "user", { turnId: "t" }),
    item("a1", "assistant", { turnId: "t" }),
  ]);
  const [turn] = runningTurns(saved, [received("a2", "Next text")]);
  assert.equal(turn.complete, false);
  assert.deepEqual(
    turn.items.map(({ id, text, phase }) => ({ id, text, phase })),
    [
      { id: "q", text: "q", phase: undefined },
      // Until the turn ends none of its texts is known to be the answer.
      { id: "a1", text: "a1", phase: "commentary" },
      { id: "a2", text: "Next text", phase: "commentary" },
    ],
  );
  // The same objects on every render: nothing is drawn again.
  const again = runningTurns(saved, [])[0].items;
  assert.equal(again[1], turn.items[1]);
  // The record has the same place, id and text.
  const [later] = runningTurns(
    conversationTurns([
      ...saved[0].items,
      item("a2", "assistant", { turnId: "t", text: "Next text" }),
    ]),
  );
  assert.deepEqual(
    later.items.map(({ id, text, phase }) => ({ id, text, phase })),
    turn.items.map(({ id, text, phase }) => ({ id, text, phase })),
  );
});

test("a finished turn takes no received text and stays the same object", () => {
  const turns = conversationTurns([
    item("q", "user", { turnId: "t" }),
    item("a", "assistant", {
      turnId: "t",
      phase: "final_answer",
      turnStatus: "completed",
    }),
  ]);
  assert.equal(runningTurns(turns, [received("late")]), turns);
});

test("a turn the user stopped takes no received text: it answers what came next", () => {
  const stop = item("i", "user", { turnId: "t", origin: "interrupt" });
  const turns = conversationTurns([
    item("q", "user", { turnId: "t" }),
    item("a1", "assistant", { turnId: "t" }),
    stop,
  ]);
  assert.ok(stoppedTurn(turns[0]));
  const ids = (list: typeof turns) => list.map((turn) => turn.items.map(({ id }) => id));
  assert.deepEqual(ids(runningTurns(turns, [received("a2")])), [["q", "a1", "i"]]);
  assert.deepEqual(ids(runningTurns([...turns, askedTurn("next")], [received("a2")])), [
    ["q", "a1", "i"],
    ["asked", "a2"],
  ]);
  const codex = conversationTurns([item("q", "user", { turnId: "t", turnStatus: "interrupted" })]);
  assert.ok(stoppedTurn(codex[0]));
  assert.ok(!stoppedTurn(conversationTurns([item("q", "user")])[0]));
  assert.ok(!stoppedTurn(undefined));
});

test("only answers that arrived after everything saved are new", () => {
  const turns = conversationTurns([
    item("q", "user"),
    item("a1", "assistant"),
    item("a2", "assistant"),
  ]);
  const ids = (blocks: RichTerminalBlock[], arrived?: string[]) =>
    unsavedAnswers(turns, blocks, "s", arrived).map((block) => block.requestId);
  assert.deepEqual(ids([received("a1"), received("a2"), received("a3")]), ["a3"]);
  // A repainted screen asks for an old answer again, after the newest one.
  assert.deepEqual(
    ids([received("a2"), received("a3"), received("a1")], ["a1", "a2", "a3"]),
    ["a3"],
  );
  // One the transcript left out long ago stays out.
  assert.deepEqual(ids([received("old"), received("a2")]), []);
  // Another conversation of the same terminal, and an answer without a text.
  assert.deepEqual(
    ids([received("a2"), received("b", "b", "other"), received("c", " ")]),
    [],
  );
  // None of the saved ones was received: where it belongs is unknown.
  assert.deepEqual(ids([received("a9")]), []);
});

test("after a picture Claude's screen counts parts in the ids of its answers", () => {
  const id = (part: string) => `800d6928-a4f0-4ba3-88c0-${part}`,
    next = "d6e349d7-d9c1-48e0-bfe1-000000000000";
  const turns = conversationTurns([
    item("q", "user"),
    item("71b4aec7-9409-4cfa-af1d-39045b3fe67f", "assistant"),
    { ...item("p", "user"), imageCount: 1 },
    item(id("8e8655b78c31"), "assistant"),
  ]);
  const blocks = ["71b4aec7-9409-4cfa-af1d-39045b3fe67f", id("000000000000")].map((one) => received(one));
  assert.deepEqual(unsavedAnswers(turns, blocks, "s"), []);
  assert.deepEqual(unsavedAnswers(turns, [...blocks, received(next)], "s").map((block) => block.requestId), [next]);
});

test("a turn in which nothing changed stays the same object", () => {
  const saved = Array.from({ length: 4 }, (_, i) => [
    item(`q${i}`, "user", { turnId: `t${i}` }),
    item(`a${i}`, "assistant", { turnId: `t${i}`, phase: "final_answer", turnStatus: i < 3 ? "completed" : "inProgress" }),
  ]).flat();
  const before = conversationTurns(saved);
  assert.equal(keptTurns(before, conversationTurns([...saved])), before);
  // New work, and an older page above: only the last turn and the new one differ.
  const later = keptTurns(
    before,
    conversationTurns([item("old", "user", { turnId: "t" }), ...saved, item("w", "tool", { turnId: "t3" })]),
  );
  assert.deepEqual(later.map((turn) => turn.id), ["t", "t0", "t1", "t2", "t3"]);
  assert.deepEqual(later.slice(1).map((turn, i) => turn === before[i]), [true, true, true, false]);
  assert.deepEqual(later[4].items.map(({ id }) => id), ["q3", "a3", "w"]);
  // The same records can end a turn later, when its answer is proved to be the last.
  const loose = [item("q", "user"), item("a", "assistant")];
  const open = conversationTurns(loose),
    ended = keptTurns(open, conversationTurns(loose, "a"));
  assert.deepEqual([open[0].complete, ended[0].complete], [false, true]);
  assert.deepEqual([...ended[0].finalIds], ["a"]);
  // A corrected text is another record.
  const corrected = keptTurns(before, conversationTurns(saved.map((one) => (one.id === "a1" ? { ...one, text: "new" } : one))));
  assert.deepEqual(corrected.map((turn, i) => turn === before[i]), [true, false, true, true]);
  assert.deepEqual(keptTurns(before, []), []);
});

test("the first answer of a conversation is new before anything is saved", () => {
  const turns = [askedTurn("Question")];
  assert.equal(turns[0].complete, false);
  assert.deepEqual(
    unsavedAnswers(turns, [received("a1")], "s").map((block) => block.requestId),
    ["a1"],
  );
  assert.deepEqual(
    runningTurns(turns, [received("a1", "Answer")])[0].items.map(({ kind, text }) => [
      kind,
      text,
    ]),
    [
      ["user", "Question"],
      ["assistant", "Answer"],
    ],
  );
});

test("a turn that is over has the time of its last text", () => {
  const item = (id: string, kind: MessageItem["kind"], more: Partial<MessageItem> = {}) =>
    ({ id, kind, text: id, at: 1, ...more }) as MessageItem;
  const question = item("q", "user"),
    report = item("r", "assistant", { phase: "commentary" }),
    tool = item("t", "tool"),
    answer = item("a", "assistant", { phase: "final_answer", turnStatus: "completed" });
  assert.equal(answerEnd({ items: [question, report, tool, answer], complete: true }, true), answer);
  // Still at work.
  assert.equal(answerEnd({ items: [question, report, tool] }, true), undefined);
  // Stopped, or followed by another question: its last words are the end.
  assert.equal(answerEnd({ items: [question, report, tool] }, false), report);
  assert.equal(answerEnd({ items: [question, { ...report, turnStatus: "interrupted" }] }, true)?.id, "r");
  // A record without times, and a question that got no answer.
  assert.equal(answerEnd({ items: [{ ...answer, at: undefined }], complete: true }, true), undefined);
  assert.equal(answerEnd({ items: [question] }, false), undefined);
});

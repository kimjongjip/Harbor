import test from "node:test";
import assert from "node:assert/strict";
import { codexQueue } from "../shared/codex-queue";
import type { MessageItem } from "../shared/types";
import { normalizeItem } from "./session";

const rule = "─".repeat(60);
const input = [
  "",
  rule,
  "› Ask Codex to do anything",
  rule,
  "  gpt-6 high · /fixture · 지어낸 제목이 두 줄",
  "  이 될 때",
  "  ← for agents · ? for shortcuts        ⚠ 3 warnings · f2 to view",
  "",
];
const work = [
  "? 어떤 색으로 할까요?",
  "  • 빨강",
  "  • 파랑",
  "",
  "• Working (5s • esc to interrupt)",
  "",
];

test("Codex's list tells how many questions are open", () => {
  const list = ["• Queued follow-up inputs", "  ? 3 questions", "    ctrl+↑ to answer"];
  const found = codexQueue([...work, ...list, ...input]);
  assert.deepEqual([found.questions, found.panel, found.waiting], [3, false, []]);
  assert.deepEqual([found.start, found.end], [work.length, work.length + list.length + 1]);
  // Before 0.180 there were no rules around the input.
  assert.equal(
    codexQueue([...work, ...list, "", "› Ask Codex to do anything", "", "  gpt-6 high"]).questions,
    3,
  );
  assert.equal(codexQueue([...work, ...input]).questions, 0);
  assert.equal(codexQueue([]).questions, 0);
});

test("an open panel tells it too, with choices or with a field", () => {
  const keys = "  enter submit   ctrl+] skip   shift+→ main prompt   ctrl+↑ next question";
  const choice = codexQueue([
    ...work,
    "• Queued follow-up inputs",
    "",
    "  1 of 2",
    "  어떤 색으로 할까요?",
    "  › 1. 빨강",
    "    2. 파랑",
    "    3. Other",
    "",
    keys,
    "",
  ]);
  assert.deepEqual([choice.questions, choice.panel, choice.waiting], [2, true, []]);
  const field = codexQueue([
    ...work,
    "• Queued follow-up inputs",
    "  이름은요?",
    "  Type your answer",
    "",
    keys,
  ]);
  assert.deepEqual([field.questions, field.panel], [1, true]);
});

test("messages that wait are read from both lists, without the hints", () => {
  const found = codexQueue([
    ...work,
    "• Messages to be submitted after next tool call (press esc to interrupt and send",
    "  immediately)",
    "  ↳ 짧은 말",
    "• Queued follow-up inputs",
    "  ↳ > 어떤 색으로 할까요?",
    "",
    "    파랑",
    "  ↳ 줄이 바뀔 만큼 긴 말의 앞",
    "    부분과 뒷부분",
    "    …",
    "    ctrl+↑ edit last queued message",
    ...input,
  ]);
  assert.deepEqual(found.waiting, [
    ["짧은 말"],
    ["> 어떤 색으로 할까요?", "파랑"],
    ["줄이 바뀔 만큼 긴 말의 앞", "부분과 뒷부분", "…"],
  ]);
});

test("an answer that quotes the list is not the list", () => {
  const quoted = ["• Queued follow-up inputs", "  ? 2 questions", "    ctrl+↑ to answer"];
  assert.equal(
    codexQueue([...quoted, "", "  이것은 설명입니다.", "", "• 다음 글입니다.", ...input]).questions,
    0,
  );
  assert.equal(codexQueue([...quoted, "", "$ codex"]).questions, 0);
});

test("the record gives what was asked, within limits", () => {
  const item = (more: object) =>
    normalizeItem({
      type: "agentMessage",
      id: "call",
      text: "색은요?",
      phase: "final_answer",
      ...more,
    } as never) as MessageItem;
  const questions = [
    { title: "색은요?", options: ["빨강", "", 3] },
    { title: " " },
    { title: "이름은요?", options: null },
  ];
  assert.deepEqual(item({ delivery: "async", questions }).questions, [
    { title: "색은요?", options: ["빨강"] },
    { title: "이름은요?" },
  ]);
  // One that Codex waits for has its own panel.
  assert.equal(item({ questions }).questions, undefined);
  assert.equal(item({ delivery: "async", questions: [] }).questions, undefined);
  assert.equal(
    item({ delivery: "async", questions: Array(30).fill({ title: "색은요?" }) }).questions?.length,
    10,
  );
});

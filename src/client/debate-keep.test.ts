import assert from "node:assert/strict";
import test from "node:test";
import type { Debate } from "../shared/debate";
import { keepDebate } from "./debate-keep";

function debate(): Debate {
  return {
    id: "d1",
    title: "토론",
    hostId: "local",
    cwd: "C:/work",
    createdAt: 1,
    updatedAt: 2,
    participants: [
      { id: "a", provider: "claude", name: "Claude" },
      { id: "b", provider: "codex", name: "Codex" },
    ],
    moderator: { id: "m", provider: "claude" },
    status: "running",
    topic: 1,
    round: 2,
    settings: { maxRounds: 4, progress: "auto", order: "turns", files: "none" },
    messages: [
      { id: "1", kind: "user", topic: 1, round: 0, at: 1, text: "질문" },
      { id: "2", kind: "answer", topic: 1, round: 1, at: 2, participantId: "a", text: "**답** 하나" },
      { id: "3", kind: "answer", topic: 1, round: 1, at: 3, participantId: "b", text: "답 둘" },
    ],
    participantStatus: {
      a: { state: "working", turns: 1, workedMs: 10, characters: 5, activity: "읽는 중" },
      b: { state: "done", turns: 1, workedMs: 10, characters: 5 },
    },
  };
}

test("an unchanged poll keeps the room's objects and a status tick keeps its messages", () => {
  const first = debate();
  assert.equal(keepDebate(first, debate()), first);
  assert.equal(keepDebate(undefined, first), first);

  const tick = debate();
  tick.participantStatus.a.activity = "명령 실행 중";
  tick.updatedAt = 3;
  const kept = keepDebate(first, tick);
  assert.notEqual(kept, first);
  assert.equal(kept.participantStatus.a.activity, "명령 실행 중");
  assert.equal(kept.messages, first.messages);
  assert.equal(kept.participants, first.participants);
  assert.equal(kept.moderator, first.moderator);
});

test("a new or edited message is the only one replaced", () => {
  const first = debate();
  const next = debate();
  next.messages[2].text = "답 둘, 고침";
  next.messages.push({ id: "4", kind: "answer", topic: 1, round: 2, at: 4, participantId: "a", text: "다음 답" });
  next.participants[1].name = "Codex 2";
  const kept = keepDebate(first, next);
  assert.equal(kept.messages[0], first.messages[0]);
  assert.equal(kept.messages[1], first.messages[1]);
  assert.equal(kept.messages[2], next.messages[2]);
  assert.equal(kept.messages[3], next.messages[3]);
  assert.equal(kept.participants, next.participants);
  assert.equal(kept.moderator, first.moderator);

  const other = { ...debate(), id: "d2" };
  assert.equal(keepDebate(first, other), other);
});

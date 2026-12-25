import test from "node:test";
import assert from "node:assert/strict";
import type { MobileConversationPage } from "../shared/mobile";
import { answerMessage, openQuestions } from "./mobile/ai-questions";

type Item = MobileConversationPage["items"][number];
const said = (id: string, turnId: string, text: string, more: Partial<Item> = {}): Item => ({
  id,
  turnId,
  kind: "user",
  text,
  ...more,
});
const asks = (id: string, turnId: string): Item => ({
  id,
  turnId,
  kind: "assistant",
  text: "색은요?\n- 빨강\n- 파랑\n\n이름은요?",
  questions: [{ title: "색은요?", options: ["빨강", "파랑"] }, { title: "이름은요?" }],
});
const titles = (...args: Parameters<typeof openQuestions>) =>
  openQuestions(...args).map(({ title }) => title);

test("a question stays open until its own answer, though Codex drops it with any message", () => {
  const items = [said("u1", "t1", "해 줘"), asks("call", "t1")];
  assert.deepEqual(openQuestions(items), [
    { id: "call:0", title: "색은요?", options: ["빨강", "파랑"] },
    { id: "call:1", title: "이름은요?", options: [] },
  ]);
  items.push(said("u2", "t1", "그리고 표도 넣어 줘"));
  assert.equal(openQuestions(items).length, 2);
  // Answered in the terminal, or from here: both name the question.
  items.push(said("u3", "t1", "Re: 색은요?\r\n\r\n파랑"));
  assert.deepEqual(titles(items), ["이름은요?"]);
  assert.deepEqual(titles(items, [{ text: "Re: 이름은요?\n\nharbor" }]), []);
});

test("an answer after the turn keeps the other question open, a new request ends them", () => {
  const items = [said("u1", "t1", "해 줘"), asks("call", "t1")];
  assert.deepEqual(titles([...items, said("u2", "t2", "Re: 색은요?\n\n빨강")]), ["이름은요?"]);
  assert.deepEqual(titles([...items, said("u2", "t2", "다른 일을 하자")]), []);
  // What another AI or the CLI sent is no answer of the user.
  assert.equal(titles([...items, said("u2", "t2", "알림", { origin: "notification" })]).length, 2);
  // A question that begins like another is another.
  assert.equal(titles([...items, said("u2", "t1", "Re: 색은요? 정말로\n\n빨강")]).length, 2);
});

test("several answers go in one message that names each question", () => {
  const text = answerMessage([
    { title: "색은요?", answer: "파랑" },
    { title: "이름은요?\n짧게", answer: " harbor " },
  ]);
  assert.equal(text, "Re: 색은요?\n\n파랑\n\nRe: 이름은요?\n짧게\n\nharbor");
  const items: Item[] = [
    {
      id: "c",
      kind: "assistant",
      text: "",
      questions: [{ title: "색은요?" }, { title: "이름은요?\n짧게" }, { title: "남은 것" }],
    },
  ];
  assert.deepEqual(titles([...items, said("u", "t", text)]), ["남은 것"]);
});

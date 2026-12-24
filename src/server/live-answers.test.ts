import assert from "node:assert/strict";
import test from "node:test";
import { LiveAnswers } from "./live-answers.js";

const body = (sessionId: string, ...texts: object[]) => ({ sessionId, texts });

test("pieces of a text go on once, and a gap asks for the whole text", () => {
  const live = new LiveAnswers();
  const events: unknown[] = [];
  live.on("piece", (id, sessionId, piece) => events.push([id, sessionId, piece]));
  assert.deepEqual(live.append("t", body("s", { id: "a", from: 0, text: "첫째 " })), { have: { a: 3 } });
  assert.deepEqual(live.append("t", body("s", { id: "a", from: 3, text: "글" })), { have: { a: 4 } });
  assert.deepEqual(live.append("t", body("s", { id: "a", from: 9, text: "끝" })), { have: { a: 0 } });
  assert.equal(events.length, 2, "nobody is shown a text with a gap");
  assert.deepEqual(live.append("t", body("s", { id: "a", from: 0, text: "첫째 글의 끝", done: true })), {
    have: { a: 7 },
  });
  assert.deepEqual(events.at(-1), ["t", "s", { answer: "a", from: 0, text: "첫째 글의 끝", done: true }]);
  assert.deepEqual(live.list("t"), {
    sessionId: "s",
    pieces: [{ answer: "a", from: 0, text: "첫째 글의 끝", done: true }],
  });
});

test("a window that joins gets what is being written, not what the screen has long had", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const live = new LiveAnswers();
  live.append("t", body("s", { id: "a", from: 0, text: "끝난 글", done: true }));
  live.append("t", body("s", { id: "b", from: 0, text: "쓰는 중" }));
  t.mock.timers.setTime(9000);
  assert.deepEqual(
    live.list("t")!.pieces.map((piece) => piece.answer),
    ["b"],
  );
  assert.equal(live.list("other"), undefined);
});

test("a withdrawn text, a new session and a closed terminal leave nothing behind", () => {
  const live = new LiveAnswers();
  const gone: string[] = [];
  live.on("piece", (_id, _session, piece) => piece.gone && gone.push(piece.answer));
  live.append("t", body("s", { id: "a", from: 0, text: "버린 글" }, { id: "b", from: 0, text: "남은 글" }));
  live.append("t", body("s", { id: "a", from: 4, text: "", gone: true }));
  assert.deepEqual(gone, ["a"]);
  assert.deepEqual(live.list("t")!.pieces.map((piece) => piece.answer), ["b"]);
  live.append("t", body("s2", { id: "c", from: 0, text: "새 대화" }));
  assert.deepEqual(live.list("t")!.pieces.map((piece) => piece.answer), ["c"]);
  live.clear("t");
  assert.equal(live.list("t"), undefined);
});

test("it keeps few texts of a bounded size and refuses anything else", () => {
  const live = new LiveAnswers();
  for (let index = 0; index < 20; index++)
    live.append("t", body("s", { id: `text-${index}`, from: 0, text: String(index) }));
  assert.equal(live.list("t")!.pieces.length, 8);
  live.append("t", body("s", { id: "long", from: 0, text: "가".repeat(127_999) }));
  assert.deepEqual(live.append("t", body("s", { id: "long", from: 127_999, text: "나다" })), {
    have: { long: 127_999 },
  });
  assert.throws(() => live.append("t", body("s", { id: "a", from: 0, text: "가".repeat(128_001) })));
  assert.throws(() => live.append("t", body("s", { id: "a", from: -1, text: "" })));
  assert.throws(() => live.append("t", { texts: [] }));
});

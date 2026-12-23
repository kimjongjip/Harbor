import test from "node:test";
import assert from "node:assert/strict";
import { heldBack, stillWaiting, type SentMessage } from "./mobile/sent-messages";
import { liveActivityLines } from "./mobile/live-activity";
import { turnOver } from "./mobile/session-activity";
import { terminalPathForPaste } from "./terminalClipboard";

const key = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;
const user = (id: string, text: string, more = {}) => ({ id, kind: "user" as const, text, ...more });
const answer = (id: string, text: string) => ({ id, kind: "assistant" as const, text });
const sent = (id: string, text: string, after?: string): SentMessage => ({
  id,
  terminalId: "t",
  sessionId: "s",
  text,
  during: true,
  after,
});

test("a message sent from the phone waits until the conversation holds it, each one for itself", () => {
  const before = [user("u1", "계속해줘"), answer("a1", "네")];
  const two = [sent("1", "계속해줘", "assistant:a1"), sent("2", "계속해줘", "assistant:a1")];
  // The same words said earlier do not count.
  assert.equal(stillWaiting(two, before, key), two);
  const one = [...before, user("u2", "계속해줘")];
  assert.deepEqual(stillWaiting(two, one, key).map((message) => message.id), ["2"]);
  assert.deepEqual(stillWaiting(two, [...one, answer("a2", "네"), user("u3", "계속해줘")], key), []);
  // A notice with the same words is not it.
  const notice = user("n", "계속해줘", { origin: "notification" });
  assert.equal(stillWaiting([two[0]], [...before, notice], key).length, 1);
});

test("a sent message is found in other words of its record", () => {
  const before = [answer("a1", "네")];
  const found = (messages: SentMessage[], text: string) =>
    stillWaiting(messages, [...before, user("u2", text)], key).length === 0;
  // Claude names a picture instead of its path, which Harbor writes in quotes.
  for (const path of ["/home/x/files/a.png", "/home/x/첨부 파일/a.png", "C:\\Harbor data\\a.JPG"].map((path) => terminalPathForPaste(path, false)))
    for (const text of [`이 그림처럼\n${path}`, `${path} 이 그림처럼`])
      assert.ok(found([sent("1", text, "assistant:a1")], "[Image #1] 이 그림처럼"), text);
  assert.ok(found([sent("1", "/home/x/attachments/a.png 이 그림처럼", "assistant:a1")], "[Image #1] 이 그림처럼"));
  // A long text without spaces is compared quickly.
  const long = '{"값":[' + "1,".repeat(50_000) + "2]}";
  const begun = performance.now();
  assert.ok(found([sent("1", long, "assistant:a1")], long));
  assert.ok(performance.now() - begun < 500, "compared in no time");
  // Two that waited, saved as one.
  assert.ok(
    found([sent("1", "색은 빼줘", "assistant:a1"), sent("2", "제목도 빼줘", "assistant:a1")], "색은 빼줘\n제목도 빼줘"),
  );
  // The chat began anew at a later page: the message lies before it.
  assert.deepEqual(stillWaiting([sent("1", "색은 빼줘", "assistant:a1")], [answer("a90", "훨씬 뒤")], key), []);
  // Nothing is read yet.
  assert.equal(stillWaiting([sent("1", "색은 빼줘", "assistant:a1")], [], key).length, 1);
});

test("what the AI's record names as waiting is not kept twice", () => {
  const messages = [sent("1", "계속해줘"), sent("2", "'/home/x/a.png' 이 그림처럼"), sent("3", "색은 빼줘")];
  assert.deepEqual(heldBack(messages, ["계속해줘", "[Image #1] 이 그림처럼"]).map((message) => message.id), ["1", "2"]);
  assert.deepEqual(heldBack(messages, []), []);
});

test("the working card leaves out the user's own waiting message", () => {
  const rule = "─".repeat(60),
    text = "색은 빼고 다시 그려줘";
  const card = (...rows: string[]) => liveActivityLines(rows, 6, undefined, [text]);
  assert.deepEqual(card("✻ Thinking… (12s)", "", "  ❯ 색은 빼고", "    다시 그려줘", rule, "❯ ", rule), [
    "✻ Thinking… (12s)",
  ]);
  assert.deepEqual(card("● Ran (ls)", `▸ ${text} (alt+m to send immediately)`, rule, ">", rule), ["● Ran (ls)"]);
  // Claude's notes below it would seem to speak of the command above.
  const work = ["● Running 1 shell command…", "  ⎿  $ npm test", ""],
    left = ["● Running 1 shell command…", "⎿  $ npm test"],
    note = "  ⎿  Queued · ctrl+x ctrl+s to send now";
  for (const more of [[note], ["  … +20 lines", note], ["  ctrl+x ctrl+s to send now"]])
    assert.deepEqual(card(...work, "❯ 색은 빼고", "  다시 그려줘", ...more, "", rule, "❯ ", rule), left);
  assert.deepEqual(card(...work, "❯ 다른 말", note, "", rule, "❯ ", rule), [...left, "❯ 다른 말", note.trim()]);
});

test("without a word of its end a turn goes on", () => {
  // agy's record: the question has no state, and a step before a tool goes on.
  for (const turnStatus of ["completed", "failed", "interrupted"] as const) assert.ok(turnOver({ turnStatus }));
  for (const turnStatus of ["inProgress", "unknown", undefined] as const) assert.ok(!turnOver({ turnStatus }));
  assert.ok(!turnOver());
});

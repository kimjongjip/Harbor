import assert from "node:assert/strict";
import test from "node:test";
import type { MessageItem, TerminalInfo } from "../shared/types.js";
import type { NoteAuthor } from "../shared/notes.js";
import { Notes } from "./notes.js";
import { NotesTidy, parseTidy, tidyConversation, tidyPrompt } from "./notes-tidy.js";

const claude: NoteAuthor = { by: "agent", provider: "claude", title: "탭", sessionId: "s1" };
const message = (id: string, kind: MessageItem["kind"], text: string, extra = {}) =>
  ({ id, kind, text, ...extra }) as MessageItem;

function fixture(answer: (prompt: string) => string | Promise<string>) {
  // 01:00 local time, two hours before the night's work.
  let now = new Date(2026, 0, 5, 1).getTime();
  const terminals: TerminalInfo[] = [];
  const tab = (id: string, title: string, hostId = "gpu") =>
    terminals.push({
      id: "t" + id, hostId, title, cwd: "/srv/demo", agentKind: "claude", agentSessionId: "s" + id,
    } as TerminalInfo);
  tab("1", "실험 탭");
  const notes = new Notes(undefined, {
    terminals: () => terminals,
    host: (id) => ({ id, name: "서버 1", kind: "ssh" }),
    probe: async () => ({}),
    exists: async () => "found",
    clock: () => now,
  });
  notes.configure({ remind: true, journal: false, tidy: true, nightAt: 3 * 60, tidyProvider: "claude" });
  const chat: MessageItem[] = [
    message("m1", "user", "배치 64로 해 봐"),
    message("m2", "command", "python train.py --secret"),
    message("m3", "user", "자동 알림", { origin: "notification" }),
    message("m4", "assistant", "메모리가 부족해 실패했습니다."),
  ];
  /** Conversations other than the first tab's, and servers that are off. */
  const chats = new Map<string, MessageItem[]>([["s1", chat]]);
  const off = new Set<string>();
  const reads: string[] = [];
  const prompts: string[] = [];
  const providers: string[] = [];
  const tidy = new NotesTidy({
    notes,
    hostName: () => "서버 1",
    read: async ({ hostId, sessionId }) => {
      reads.push(sessionId);
      if (off.has(hostId) || !chats.has(sessionId)) throw new Error("연결할 수 없습니다.");
      return chats.get(sessionId)!;
    },
    ask: async (provider, prompt) => {
      providers.push(provider);
      prompts.push(prompt);
      return answer(prompt);
    },
    clock: () => now,
  });
  const { id } = notes.store.createProject("데모");
  for (const hostId of ["gpu", "cpu", "local"])
    notes.store.link(id, { hostId, path: "/srv/demo" });
  const talk = (tabId = "1") => {
    notes.started("t" + tabId, "s" + tabId, { cwd: "/srv/demo", provider: "claude" });
    notes.prompt("t" + tabId, "s" + tabId, "/srv/demo");
  };
  return {
    notes, tidy, id, chat, chats, off, reads, prompts, providers, tab, talk,
    at: (hour: number, day = 5) => (now = new Date(2026, 0, day, hour).getTime()),
    /** A tab of its own that said `text` a second after the one before. */
    say: (tabId: string, text: string, hostId = "gpu") => {
      now += 1000;
      tab(tabId, "탭 " + tabId, hostId);
      chats.set("s" + tabId, [message("m" + tabId, "user", text)]);
      talk(tabId);
    },
    report: () => notes.view().tidy.reports[0],
    fact: (text: string, author = claude) =>
      notes.store.add(id, { kind: "fact", text }, author).entry.id,
    entries: () => notes.store.get(id).entries,
  };
}

test("the nightly tidy-up runs once a night, only for a project someone worked on", async () => {
  const f = fixture(() =>
    JSON.stringify({
      add: [{ kind: "trial", text: "배치 64", outcome: "dropped", result: "", reason: "메모리 부족", session: "S1" }],
      merge: [], retire: [],
    }),
  );
  f.at(4, 4);
  await f.tidy.tick();
  assert.equal(f.prompts.length, 0, "nobody worked");
  f.at(1);
  f.talk();
  // A PC that was off at three does it once it is on.
  f.at(9);
  await f.tidy.tick();
  await f.tidy.tick();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.providers[0], "claude");
  assert.match(f.prompts[0], /사용자: 배치 64로 해 봐/);
  assert.doesNotMatch(f.prompts[0], /train\.py|자동 알림/, "no tool calls and no automatic messages");
  assert.equal(f.entries()[0].reason, "메모리 부족");
  assert.match(f.entries()[0].author.title!, /밤 정리 \(서버 1 · 실험 탭\)/);
  assert.equal(f.notes.view().tidy.reports[0].added, 1);

  // The next night reads only what was said since.
  f.at(20);
  f.talk();
  f.chat.push(message("m5", "user", "배치 32는 됐어"));
  await f.tidy.tick();
  assert.equal(f.prompts.length, 1, "not yet time");
  f.at(3, 6);
  await f.tidy.tick();
  assert.equal(f.prompts.length, 2);
  assert.match(f.prompts[1], /배치 32는 됐어/);
  assert.doesNotMatch(f.prompts[1], /배치 64로 해 봐/);
  assert.equal(f.entries().length, 1, "the same trial is not added again");
  // Undo takes back the whole night.
  f.notes.store.undo(f.id, f.notes.view().tidy.reports[1].revision!);
  assert.equal(f.entries().length, 0);
});

test("a tidy-up keeps the user's lines, numbers and trials, and never touches much at once", async () => {
  let ops: object = {};
  const f = fixture(() => "정리했습니다.\n```json\n" + JSON.stringify(ops) + "\n```");
  const add = f.fact;
  const a = add("학습은 2시간 걸린다"), b = add("학습에 약 2시간, GPU 1장이 든다"),
    mine = add("데이터는 바꾸지 않는다", { by: "user" }), old = add("서버는 재부팅 중이다"),
    pinned = add("고정한 줄");
  f.notes.store.pin(f.id, pinned, true);
  const trial = f.notes.store.add(f.id, { kind: "trial", text: "증강", outcome: "dropped", reason: "나빠짐" }, claude).entry.id;
  for (let i = 0; i < 10; i++) add(`다른 사실 ${i}번`);
  const oldPost = f.notes.store.add(f.id, { kind: "post", text: "오래된 글" }, claude).entry.id;
  f.at(3, 25);
  const newPost = f.notes.store.add(f.id, { kind: "post", text: "새 글" }, claude).entry.id;
  ops = {
    merge: [
      { ids: [a, b], text: "학습은 2시간 걸린다" }, // loses "1장"
      { ids: [a, mine], text: "2시간" },
      { ids: [a, b], text: "학습은 2시간 걸리고 GPU 1장을 쓴다" },
    ],
    retire: [
      { id: old, reason: "재부팅이 끝남" },
      { id: mine, reason: "낡음" },
      { id: pinned, reason: "낡음" },
      { id: trial, reason: "오래됨" },
      { id: "F999", reason: "없는 줄" },
      ...[7, 8, 9, 10, 11].map((n) => ({ id: `F${n}`, reason: "많이 보관" })),
    ],
    add: [
      { kind: "fact", text: "토큰은 hf_" + "a".repeat(34) },
      { kind: "trial", text: "이유 없는 버림", outcome: "dropped" },
      ...Array.from({ length: 8 }, (_, i) => ({ kind: "fact", text: `새 사실 ${"가나다라마바사아"[i]}` })),
    ],
  };
  const report = await f.tidy.run(f.id);
  const entry = (id: string) => f.entries().find((e) => e.id === id)!;
  const merged = f.entries().find((e) => e.text.startsWith("학습은 2시간 걸리고"))!;
  assert.equal(entry(a).archived?.reason, `${merged.id}로 합침`);
  assert.equal(entry(b).archived?.by, "harbor");
  assert.ok(entry(old).archived);
  for (const id of [mine, pinned, trial, newPost]) assert.equal(entry(id).archived, undefined, id);
  assert.ok(entry(oldPost).archived, "a board post two weeks old moves to the archive");
  // 16 facts and trials: at most 4 of them move in one night.
  assert.equal(report.merged, 2);
  assert.equal(report.retired, 2 + 1);
  assert.equal(report.added, 6);
  assert.ok(!f.entries().some((e) => e.text.includes("hf_")));
  // Every line is still there, and one undo brings the night back.
  f.notes.store.undo(f.id, report.revision!);
  assert.ok(f.entries().every((e) => !e.archived));
});

test("a sign, result or reason the notes lack is added, and only a whole repeat of a trial goes", async () => {
  let ops: object = {};
  const f = fixture(() => JSON.stringify(ops));
  const again = { kind: "trial" as const, text: "배치 64", outcome: "dropped" as const };
  const trial = (extra: object) =>
    f.notes.store.add(f.id, { ...again, reason: "메모리 부족", ...extra }, claude).entry.id;
  f.fact("정확도 변화는 +3.2%");
  const first = trial({}),
    others = [
      trial({ reason: "큰 GPU에서도 발산" }),
      trial({ metrics: [{ name: "손실", value: 3 }], evidence: ["/r.json"] }),
      trial({ result: "정확도 41%" }),
    ];
  ops = {
    add: [
      { kind: "fact", text: "정확도 변화는 +3.2%." },
      { ...again, reason: "메모리 부족" },
      { kind: "fact", text: "정확도 변화는 -3.2%" },
      { ...again, reason: "느림" },
      { ...again, reason: "메모리 부족", result: "정확도 12%" },
      { ...again, outcome: "kept" },
    ],
    retire: [first, ...others].map((id) => ({ id, reason: "같은 시도" })),
  };
  const report = await f.tidy.run(f.id);
  assert.deepEqual([report.added, report.retired, report.skipped], [4, 1, 2 + 3]);
  assert.deepEqual(f.entries().filter((e) => e.archived).map((e) => e.id), [first]);
});

test("a line changed while the AI was thinking is left alone, and a failure is told and retried twice", async () => {
  const f = fixture(() => {
    f.notes.store.edit(f.id, "F1", { text: "방금 고침" }, claude);
    return JSON.stringify({ retire: [{ id: "F1", reason: "낡음" }, { id: "F2", reason: "낡음" }] });
  });
  f.notes.store.add(f.id, { kind: "fact", text: "하나" }, claude);
  f.notes.store.add(f.id, { kind: "fact", text: "둘" }, claude);
  await f.tidy.run(f.id);
  assert.equal(f.entries()[0].archived, undefined);
  assert.ok(f.entries()[1].archived);

  const bad = fixture(() => "미안하지만 할 수 없습니다.");
  bad.talk();
  bad.at(3);
  for (let i = 0; i < 4; i++) await bad.tidy.tick();
  assert.equal(bad.prompts.length, 2);
  assert.equal(bad.notes.view().tidy.reports[0].ok, false);
  assert.throws(() => parseTidy('{"add": 3}'), /형식/);
});

test("a long conversation gives its newest part, and the prompt marks what may not change", () => {
  const items = Array.from({ length: 50 }, (_, i) =>
    message(`m${i}`, i % 2 ? "assistant" : "user", `${i}번째 말 ` + "글".repeat(300)),
  );
  const text = tidyConversation(items);
  assert.ok(text.length <= 4000);
  assert.match(text, /49번째 말/);
  assert.doesNotMatch(text, / 0번째 말/);
  const f = fixture(() => "{}");
  f.notes.store.add(f.id, { kind: "fact", text: "사용자 줄" }, { by: "user" });
  const cut = tidyConversation([message("m", "user", "가".repeat(799) + "🙂".repeat(300))]);
  const prompt = tidyPrompt(f.notes.store.get(f.id), [{ key: "S1", label: "탭", text: cut, author: claude }], 0);
  assert.match(prompt, /사용자 줄.*\[사용자 항목/);
  assert.doesNotMatch(prompt, /\p{Cs}/u, "no half of an emoji");
});

const LETTERS = "가나다라마바사아자차카타파하";
/** A text no other index gives, also without digits and punctuation. */
const word = (i: number) => LETTERS[i % 14] + LETTERS[Math.floor(i / 14)];

test("more than twenty conversations are read over two nights, the oldest first", async () => {
  const f = fixture(() => "{}");
  for (let i = 10; i < 35; i++) f.say(String(i), `${i}번 탭의 말`);
  f.at(3);
  await f.tidy.tick();
  await f.tidy.tick();
  assert.deepEqual(f.reads, Array.from({ length: 20 }, (_, i) => `s${i + 10}`));
  assert.match(f.prompts[0], /29번 탭의 말/);
  assert.doesNotMatch(f.prompts[0], /30번 탭의 말/);
  assert.match(f.report().detail!, /대화 5개는 다음/);
  f.at(3, 6);
  await f.tidy.tick();
  assert.deepEqual(f.reads.slice(20), ["s30", "s31", "s32", "s33", "s34"]);
  assert.match(f.prompts[1], /34번 탭의 말/);
  assert.equal(f.report().detail, undefined);
  f.at(3, 7);
  await f.tidy.tick();
  assert.equal(f.reads.length, 25, "everything was read");
  assert.equal(f.prompts.length, 2);
});

test("a server that is off is tried once a night and keeps its conversations", async () => {
  const f = fixture(() => "{}");
  f.say("2", "꺼진 서버의 말", "cpu");
  f.say("3", "꺼진 서버의 다른 말", "cpu");
  f.say("4", "켜진 서버의 말");
  f.off.add("cpu");
  f.at(3);
  await f.tidy.tick();
  assert.deepEqual(f.reads, ["s2", "s4"]);
  assert.match(f.prompts[0], /켜진 서버의 말/);
  assert.match(f.report().detail!, /대화 2개는 서버가 꺼져/);
  assert.deepEqual(f.notes.unread(f.id).map((c) => c.sessionId), ["s2", "s3"]);
  f.off.clear();
  f.at(3, 6);
  await f.tidy.tick();
  assert.match(f.prompts[1], /꺼진 서버의 말/);
  assert.match(f.prompts[1], /꺼진 서버의 다른 말/);
  assert.doesNotMatch(f.prompts[1], /켜진 서버의 말/);
  assert.equal(f.report().detail, undefined);
});

test("one conversation without a record does not keep the others from being read", async () => {
  const f = fixture(() => "{}");
  f.say("2", "서버의 사라진 말", "cpu");
  f.say("3", "서버의 말", "cpu");
  f.say("4", "이 PC의 사라진 말", "local");
  f.say("5", "이 PC의 말", "local");
  f.chats.delete("s2");
  f.chats.delete("s4");
  f.at(3);
  await f.tidy.tick();
  assert.deepEqual(f.reads, ["s2", "s4", "s5"], "this PC is never off");
  f.at(3, 6);
  await f.tidy.tick();
  assert.equal(f.reads[3], "s3", "what failed last time waits behind the others");
  assert.match(f.prompts[1], /서버의 말/);
});

test("conversations that do not fit into the prompt stay unread", async () => {
  const f = fixture(() => "{}");
  for (let i = 10; i < 25; i++) {
    f.say(String(i), "");
    f.chats.set("s" + i, Array.from({ length: 6 }, (_, n) => message(`m${n}`, "assistant", `${i}번 탭 ` + "글".repeat(900))));
  }
  f.at(3);
  await f.tidy.tick();
  const told = Array.from({ length: 15 }, (_, i) => i + 10).filter((i) => f.prompts[0].includes(`${i}번 탭 글`));
  assert.ok(told.length >= 10 && told.length < 15);
  assert.deepEqual(
    f.notes.unread(f.id).map((c) => c.sessionId),
    Array.from({ length: 15 - told.length }, (_, i) => `s${i + 10 + told.length}`),
  );
  assert.match(f.report().detail!, new RegExp(`대화 ${15 - told.length}개는 다음`));
});

test("what is said while a conversation is read counts as unread again", async () => {
  const f = fixture(() => {
    f.at(4);
    f.talk();
    return "{}";
  });
  f.talk();
  f.at(3);
  await f.tidy.tick();
  assert.deepEqual(f.notes.unread(f.id).map((c) => [c.sessionId, c.read]), [["s1", "m4"]]);
});

test("the AI is asked only when something is new; old posts move in any case", async () => {
  const f = fixture(() => "{}");
  f.fact("하나");
  f.fact("둘");
  f.at(3);
  await f.tidy.tick();
  assert.equal(f.prompts.length, 1, "the lines changed since the last tidy-up");
  f.at(3, 6);
  await f.tidy.tick();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.notes.view().tidy.reports.length, 1, "nothing is due");
  // A conversation with nothing but tool output is read, and not asked about.
  f.say("2", "");
  f.at(3, 7);
  await f.tidy.tick();
  assert.equal(f.reads.length, 1);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.notes.unread(f.id).length, 0);

  const board = fixture(() => "{}");
  board.notes.store.add(board.id, { kind: "post", text: "오래된 글" }, claude);
  board.at(3);
  await board.tidy.tick();
  assert.equal(board.entries()[0].archived, undefined);
  board.at(3, 25);
  await board.tidy.tick();
  assert.ok(board.entries()[0].archived, "nobody worked, and the post still moves");
  assert.equal(board.prompts.length, 0);
});

test("the nightly check never rejects", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const f = fixture(() => "{}");
  f.talk();
  f.at(3);
  t.mock.method(f.notes, "unread", () => { throw new Error("고장"); });
  await f.tidy.tick();
  assert.equal(warn.mock.callCount(), 1);
});

test("a line the user took back from a tidy-up is left alone", async () => {
  const f = fixture(() => JSON.stringify({ retire: [{ id: "F1", reason: "낡음" }] }));
  f.fact("하나");
  f.fact("둘");
  const first = await f.tidy.run(f.id);
  assert.ok(f.entries()[0].archived);
  f.notes.store.undo(f.id, first.revision!);
  assert.equal(f.entries()[0].keep, true);
  const second = await f.tidy.run(f.id);
  assert.equal(second.skipped, 1);
  assert.equal(f.entries()[0].archived, undefined);
  assert.match(f.prompts[1], /F1 하나.*\[사용자 항목/);
  assert.doesNotMatch(f.prompts[1], /F2 둘.*\[사용자 항목/);
});

test("a line written while the AI was thinking is looked at the next time", async () => {
  let id = "";
  const f = fixture(() => {
    if (id) f.notes.store.add(id, { kind: "fact", text: "늦은 줄" }, claude);
    id = "";
    return "{}";
  });
  f.fact("하나");
  f.fact("둘");
  id = f.id;
  await f.tidy.run(f.id);
  assert.equal(f.notes.changedSinceTidy(f.id), true);
  await f.tidy.run(f.id);
  assert.equal(f.prompts.length, 2);
  assert.equal(f.notes.changedSinceTidy(f.id), false, "a tidy-up's own change is known to it");
});

test("an old message the user took back stays on the board", async () => {
  const f = fixture(() => "{}");
  f.notes.store.add(f.id, { kind: "post", text: "오래된 글" }, claude);
  f.at(3, 25);
  await f.tidy.tick();
  assert.equal(f.notes.changedSinceTidy(f.id), false);
  f.notes.store.undo(f.id, f.report().revision!);
  f.at(3, 26);
  await f.tidy.tick();
  assert.equal(f.entries()[0].archived, undefined);
});

test("notes that do not fit into the prompt lose their oldest lines", () => {
  const f = fixture(() => "{}");
  for (let i = 0; i < 150; i++) {
    f.at(0, 6 + i);
    f.fact(`${word(i)} ` + "글".repeat(600));
  }
  const prompt = tidyPrompt(f.notes.store.get(f.id), [], f.at(0, 200));
  const ids = [...prompt.matchAll(/^- F(\d+) /gm)].map((m) => Number(m[1]));
  assert.ok(ids.length > 50 && ids.length < 150);
  assert.deepEqual(ids, Array.from({ length: ids.length }, (_, i) => 151 - ids.length + i));
});

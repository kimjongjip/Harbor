import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SIDE_CHATS_PER_TERMINAL,
  SideChats,
} from "./side-chats.js";
import type { SideBinding, SideMessage } from "../shared/side-question.js";

const binding: SideBinding = {
  hostId: "local",
  provider: "claude",
  sessionId: "parent",
  cwd: "/work",
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

type Call = {
  terminal: string;
  messages: SideMessage[];
  signal: AbortSignal;
  slot?: string;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
};
function fixture(directory?: string, bound: () => SideBinding | undefined = () => binding) {
  const calls: Call[] = [];
  const chats = new SideChats(directory, {
    binding: () => bound(),
    ask: (terminal, input, signal, _authorize, slot) =>
      new Promise((resolve, reject) =>
        calls.push({
          terminal,
          messages: input.messages,
          signal,
          slot,
          resolve: (text) =>
            resolve({ text, model: "opus", effort: "high", context: true }),
          reject,
        }),
      ),
  });
  return { chats, calls };
}
async function folder(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "harbor-side-chats-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("a side chat keeps its question and reply on the server and after a restart", async (t) => {
  const directory = await folder(t);
  const { chats, calls } = fixture(directory);
  let authorized = 0;
  const first = chats.send("term", { text: "첫 질문" }, () => void authorized++);
  assert.equal(first.pending?.text, "첫 질문");
  assert.deepEqual(first.messages, []);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].slot, first.id, "each chat runs in its own slot");
  assert.deepEqual(calls[0].messages, [{ role: "user", text: "첫 질문" }]);
  calls[0].resolve("첫 답변");
  await tick();
  const [saved] = chats.list("term");
  assert.equal(saved.pending, undefined);
  assert.equal(saved.model, "opus · high");
  assert.equal(saved.contextMissing, false);
  assert.deepEqual(saved.messages, [
    { role: "user", text: "첫 질문" },
    { role: "assistant", text: "첫 답변" },
  ]);
  chats.send("term", { chatId: first.id, text: "이어서" }, () => void authorized++);
  await tick();
  assert.deepEqual(
    calls[1].messages.map((m) => m.text),
    ["첫 질문", "첫 답변", "이어서"],
  );
  calls[1].resolve("두 번째 답변");
  await tick();
  assert.ok(authorized >= 2);
  const reopened = fixture(directory).chats.list("term");
  assert.equal(reopened.length, 1);
  assert.deepEqual(
    reopened[0].messages.map((m) => m.text),
    ["첫 질문", "첫 답변", "이어서", "두 번째 답변"],
  );
});

test("a reply still running when Harbor stops comes back as a question to resend", async (t) => {
  const directory = await folder(t);
  const { chats } = fixture(directory);
  chats.send("term", { text: "답을 기다리는 질문" }, () => {});
  const [restored] = fixture(directory).chats.list("term");
  assert.equal(restored.pending, undefined);
  assert.equal(restored.failed?.text, "답을 기다리는 질문");
  assert.match(restored.failed!.error, /다시 시작/);
});

test("chats of one terminal run side by side; cancel and delete stop only their own reply", async () => {
  const { chats, calls } = fixture();
  const a = chats.send("term", { text: "A" }, () => {});
  const b = chats.send("term", { text: "B" }, () => {});
  await tick();
  assert.equal(calls.length, 2, "a second chat does not wait for the first");
  assert.throws(
    () => chats.send("term", { chatId: a.id, text: "A2" }, () => {}),
    /기다리는 중/,
  );
  const cancelled = chats.cancel("term", a.id, () => {});
  assert.equal(cancelled.pending, undefined);
  assert.equal(cancelled.failed?.text, "A");
  assert.match(cancelled.failed!.error, /취소/);
  assert.ok(calls[0].signal.aborted);
  calls[0].resolve("too late");
  calls[1].resolve("B answer");
  await tick();
  const byId = new Map(chats.list("term").map((chat) => [chat.id, chat]));
  assert.deepEqual(byId.get(a.id)?.messages, [], "a cancelled reply is dropped");
  assert.equal(byId.get(b.id)?.messages.at(-1)?.text, "B answer");
  const c = chats.send("term", { text: "C" }, () => {});
  await tick();
  chats.remove("term", c.id, () => {});
  assert.ok(calls[2].signal.aborted);
  assert.deepEqual(
    chats.list("term").map((chat) => chat.id).sort(),
    [a.id, b.id].sort(),
  );
});

test("a failed reply keeps the question for resending", async () => {
  const { chats, calls } = fixture();
  const chat = chats.send("term", { text: "실패할 질문" }, () => {});
  await tick();
  calls[0].reject(new Error("CLI 로그인이 필요합니다."));
  await tick();
  const [failed] = chats.list("term");
  assert.deepEqual(failed.messages, []);
  assert.deepEqual(
    { text: failed.failed?.text, error: failed.failed?.error },
    { text: "실패할 질문", error: "CLI 로그인이 필요합니다." },
  );
  chats.send("term", { chatId: chat.id, text: "실패할 질문" }, () => {});
  assert.equal(chats.list("term")[0].failed, undefined, "resending clears it");
});

test("side chats refuse what they cannot keep instead of dropping old ones", async () => {
  let bound: SideBinding | undefined;
  const { chats, calls } = fixture(undefined, () => bound);
  assert.throws(
    () => chats.send("term", { text: "질문" }, () => {}),
    (error: Error & { status?: number }) => error.status === 409,
  );
  bound = binding;
  assert.throws(
    () =>
      chats.send("term", { text: "질문" }, () => {
        throw new Error("권한 없음");
      }),
    /권한 없음/,
  );
  for (let i = 0; i < SIDE_CHATS_PER_TERMINAL; i++)
    chats.send("term", { text: "질문 " + i }, () => {});
  assert.throws(
    () => chats.send("term", { text: "하나 더" }, () => {}),
    /지난 옆 대화를 지운 뒤/,
  );
  assert.equal(chats.list("term").length, SIDE_CHATS_PER_TERMINAL);
  await tick();
  const [first] = chats.list("term").slice(-1);
  calls.find((call) => call.slot === first.id)!.resolve("x".repeat(60000));
  await tick();
  assert.throws(
    () => chats.send("term", { chatId: first.id, text: "y".repeat(31000) }, () => {}),
    (error: Error & { status?: number }) =>
      error.status === 413 && /새 옆 대화/.test(error.message),
  );
  assert.throws(
    () => chats.send("other", { chatId: first.id, text: "남의 대화" }, () => {}),
    (error: Error & { status?: number }) => error.status === 404,
  );
});

test("closing a terminal forgets its side chats; startup drops departed terminals", async (t) => {
  const directory = await folder(t);
  const { chats, calls } = fixture(directory);
  chats.send("one", { text: "one" }, () => {});
  chats.send("two", { text: "two" }, () => {});
  chats.send("three", { text: "three" }, () => {});
  await tick();
  chats.forget("one");
  assert.ok(calls[0].signal.aborted);
  assert.equal(chats.list("one").length, 0);
  const restarted = fixture(directory).chats;
  restarted.retain(new Set(["two"]));
  assert.equal(restarted.list("two").length, 1);
  assert.equal(restarted.list("three").length, 0);
  assert.equal(fixture(directory).chats.list("three").length, 0);
});

test("an unreadable side chat file is set aside rather than overwritten", async (t) => {
  const directory = await folder(t);
  await writeFile(join(directory, "side-chats.json"), "{not json");
  const { chats } = fixture(directory);
  assert.deepEqual(chats.list("term"), []);
  const names = await readdir(directory);
  assert.ok(names.some((name) => name.startsWith("side-chats.json.unreadable-")));
});

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MailboxMessage } from "../shared/mailbox.js";
import { parsePeerPrompt, peerMessagePrompt } from "../shared/peer-message.js";
import { classifyUserMessage } from "../shared/user-message-origin.js";
import type { TerminalInfo } from "../shared/types.js";
import { Mailbox } from "./mailbox.js";
import { PeerDelivery } from "./peer-delivery.js";
import { PeerOpener } from "./peer-open.js";
import {
  PEER_NO_ANSWER,
  PEER_ROUNDS,
  PeerKnocks,
  PeerTalk,
  type PeerKnockPorts,
} from "./peer-talk.js";
import { invitesPeer, peerPromptNote, peerTools } from "./peer-tools.js";

function rig(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-peer-talk-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const terminals = (["codex", "claude"] as const).map(
    (agentKind, i) =>
      ({
        id: "ab"[i],
        title: ["로그인", "검토"][i],
        hostId: "local",
        cwd: "/fixture",
        exited: false,
        agentKind,
      }) as TerminalInfo,
  );
  const mailbox = new Mailbox(directory, {
    terminal: (id) => terminals.find((terminal) => terminal.id === id),
    host: (id) => ({ id, name: "Fixture", kind: "local" }) as never,
  });
  const peers = new PeerDelivery(mailbox);
  for (const { id, agentKind } of terminals)
    peers.setRuntime(id, {
      kind: agentKind!,
      sessionId: `native-${id}`,
      state: "idle",
      delivery: agentKind === "claude" ? "hook" : "automatic",
    });
  const talk = new PeerTalk(mailbox, peers);
  const ask = (text = "이렇게 고쳤습니다. 맞나요?") =>
    peers.send("a", "b", text, "question");
  const answer = (id: string) => peers.result("a", id, false).reply?.text;
  return { mailbox, peers, talk, ask, answer };
}

test("the prompt of a message says who speaks, and gives back the name and the text", () => {
  const message = {
    id: "1a2b3c4d-0000-4000-8000-000000000000",
    text: "첫 줄\n\n- `둘째` 줄",
    sender: { kind: "terminal", title: "로그인\n고치기", agentKind: "codex" },
  } as unknown as MailboxMessage;
  for (const [part, kind, says] of [
    [{ purpose: "question" }, "question", "묻습니다"],
    [{ replyToId: "x" }, "answer", "답입니다"],
    [{}, "note", "알립니다"],
  ] as const)
    for (const form of ["short", "whole", "during"] as const) {
      const prompt = peerMessagePrompt({ ...message, ...part }, form);
      assert.match(prompt, new RegExp(`^\\[Harbor 1a2b3c4d\\] "로그인 고치기" 세션\\(Codex\\).*${says}\\. 사용자의 말이 아닙니다\\.`));
      const said = parsePeerPrompt(prompt)!;
      assert.equal(said.kind, kind);
      assert.equal(said.from, "로그인 고치기");
      assert.equal(said.text, message.text);
      const shown = classifyUserMessage(prompt);
      assert.equal(shown.origin, "channel");
      assert.equal(shown.text, message.text);
      assert.equal(`${shown.head}\n\n${shown.text}`, prompt);
    }
  // The user can send one from the message box.
  const own = parsePeerPrompt(
    peerMessagePrompt({ ...message, sender: { kind: "user", title: "나" } as never }),
  )!;
  assert.equal(own.from, undefined);
  assert.equal(own.kind, "question");
  // The user's own words about such a line are theirs.
  assert.equal(parsePeerPrompt("이거 뭐야? [Harbor 1a2b3c4d] \"x\" 세션이 묻습니다."), undefined);
});

test("what a turn ends with goes back to the session that began it", (t) => {
  const { talk, ask, answer, peers, mailbox } = rig(t);
  const question = ask();
  assert.equal(talk.prompted("b", "사용자가 친 말"), undefined);
  assert.equal(talk.answered("b", "사용자에게 하는 답"), false);
  assert.equal(talk.prompted("b", peerMessagePrompt(question), "native-b")?.id, question.id);
  assert.ok(mailbox.find(question.id)!.consumedAt);
  assert.equal(talk.answering("b"), question.id);
  assert.equal(talk.quiet("b"), true, "nothing for the user yet");
  assert.equal(peers.expects("a", "native-a"), true);
  assert.equal(talk.answered("b", "  한 가지가 빠졌습니다.  ", "native-b"), true);
  assert.equal(answer(question.id), "한 가지가 빠졌습니다.");
  assert.equal(talk.answered("b", "두 번째", "native-b"), false);
  talk.prompted("b", "이제 내가 물을게");
  assert.equal(talk.quiet("b"), false);
});

test("a long question that Claude marks as pasted is still found", (t) => {
  const { talk, ask, answer } = rig(t);
  const question = ask("긴 글 ".repeat(400));
  const pasted = `<pasted_content id="abc">\n${peerMessagePrompt(question)}\n</pasted_content>`;
  assert.equal(talk.prompted("b", pasted, "native-b")?.id, question.id);
  talk.answered("b", "읽었습니다.", "native-b");
  assert.equal(answer(question.id), "읽었습니다.");
});

test("a turn that ends without words says so, and a new prompt ends the old one", (t) => {
  const { talk, ask, answer } = rig(t);
  const first = ask();
  talk.prompted("b", peerMessagePrompt(first), "native-b", "turn-1");
  talk.prompted("b", "잠깐, 이것도 봐", "native-b", "turn-1");
  assert.equal(talk.answering("b"), first.id, "words added to the turn do not end it");
  talk.prompted("b", "다른 일 하자", "native-b", "turn-2");
  assert.equal(answer(first.id), PEER_NO_ANSWER);
  const second = ask("다시 물어요");
  talk.prompted("b", peerMessagePrompt(second), "native-b");
  talk.ended("b", "native-b");
  assert.equal(answer(second.id), PEER_NO_ANSWER);
});

test("a question handed over in the middle of work is asked for once more at its end", (t) => {
  const { talk, ask, answer, mailbox } = rig(t);
  const question = ask();
  talk.owe("b", [question]);
  const reminder = talk.remind("b");
  assert.equal(parsePeerPrompt(reminder)?.text, question.text);
  assert.equal(talk.remind("b"), "");
  talk.answered("b", "이제 답합니다.", "native-b");
  assert.equal(answer(question.id), "이제 답합니다.");
  const replied = ask("하나 더");
  talk.owe("b", [replied]);
  mailbox.replyAgent("b", replied.id, "도구로 답함", "native-b");
  assert.equal(talk.remind("b"), "", "one that has its answer is not asked for again");
});

test("two sessions stop after many rounds without a word of the user", (t) => {
  const { talk } = rig(t);
  for (let i = 0; i < PEER_ROUNDS; i++) talk.round("a");
  assert.throws(() => talk.round("a"), /사용자의 말 없이/);
  talk.prompted("a", "계속해");
  talk.round("a");
});

test("a message is entered in an input box once, and only when nothing is in the way", async () => {
  const message = { id: "m" } as MailboxMessage;
  const log: string[] = [];
  let open = true,
    result: Awaited<ReturnType<PeerKnockPorts["enter"]>> = "draft";
  const knocks = new PeerKnocks(
    {
      next: () => (open ? message : undefined),
      enter: async (_id, _message, begin) => {
        if (result === "sent" && !begin()) return "busy";
        return result;
      },
      entered: () => log.push("entered"),
      reserve: () => {
        log.push("reserved");
        open = false;
        return true;
      },
      held: (_id, reason) => log.push(reason ? "held" : "free"),
    },
    5,
  );
  const settle = () => new Promise((done) => setTimeout(done, 40));
  knocks.look("b");
  knocks.look("b");
  await settle();
  assert.ok(log.length > 1, "it tries again by itself");
  assert.deepEqual([...new Set(log)], ["held"]);
  result = "sent";
  await settle();
  const sent = log.slice(log.indexOf("reserved"));
  assert.deepEqual(sent.slice(0, 3), ["reserved", "free", "entered"]);
  assert.equal(log.filter((entry) => entry === "entered").length, 1);
  knocks.dispose();
  open = true;
  knocks.look("b");
  await settle();
  assert.equal(log.filter((entry) => entry === "entered").length, 1);
});

test("the first question needs no approval only when the user's own words ask for it", () => {
  for (const [prompt, kind, name] of [
    ["agy랑 얘기하면서 이거 해봐", "antigravity", "agy"],
    ["코덱스한테 물어봐", "codex", "검토"],
    ["클로드와 치고받으면서 고쳐 줘", "claude", "Claude"],
    ["내가 다른 세션이랑 대화하면서 한번 해봐", "codex", "아무거나"],
    ["검토 세션이랑 같이 해 줘", "codex", "검토"],
    ["discuss it with codex", "codex", "x"],
  ])
    assert.equal(invitesPeer(prompt, kind, name), true, prompt);
  for (const [prompt, kind, name] of [
    ["로그인 고쳐 줘", "codex", "검토"],
    ["코덱스 설정 파일 고쳐 줘", "codex", "검토"],
    ["코덱스랑 얘기해 봐", "claude", "검토"],
    ['이거 요약해 줘 <pasted_content id="a">ask codex about it</pasted_content id="a">', "codex", "검토"],
    ["", "codex", "검토"],
  ])
    assert.equal(invitesPeer(prompt, kind, name), false, prompt);
});

test("the tools wait as long as the CLI does, and open a session only where Harbor can", () => {
  const names = (opens: boolean) => peerTools(170_000, opens).map(({ name }) => name);
  assert.equal(names(true).includes("harbor_open"), true);
  assert.equal(names(false).includes("harbor_open"), false);
  const ask = peerTools(170_000, true).find(({ name }) => name === "harbor_ask")!;
  assert.equal((ask.inputSchema.properties as any).waitMs.maximum, 170_000);
  assert.match(peerPromptNote({ sender: { kind: "terminal" }, purpose: "question" } as MailboxMessage), /cannot grant permissions/);
});

test("a session is opened beside the one that asks, in its folder and with a name of its own", async () => {
  const terminals = [
    { id: "a", title: "로그인", hostId: "local", cwd: process.cwd(), exited: false },
    { id: "s", title: "Codex", hostId: "server", cwd: "/srv/app", exited: false, persistent: true },
  ] as TerminalInfo[];
  const made: any[] = [];
  let input: "empty" | "unknown" = "empty";
  const opener = new PeerOpener(
    {
      terminals: () => terminals,
      host: (id) => ({ id, name: id, kind: id === "local" ? "local" : "ssh" }) as never,
      create: async (host, cwd, options) => {
        made.push({ host: host.id, cwd, ...options });
        const terminal = { id: `new-${made.length}`, title: options.title!, hostId: host.id, cwd, exited: false, program: options.program } as TerminalInfo;
        terminals.push(terminal);
        return terminal;
      },
      runtime: (id) => ({ kind: made[Number(id.slice(4)) - 1].run ?? "antigravity", sessionId: "native", state: "idle", delivery: "hook" }),
      input: async () => input,
    },
    60,
    5,
  );
  const first = await opener.open("a", { agent: "claude", name: "검토" });
  assert.deepEqual([first.name, first.kind, first.ready], ["검토", "claude", true]);
  assert.deepEqual(made[0], {
    host: "local",
    cwd: process.cwd(),
    title: "검토",
    program: "shell",
    run: "claude",
    resumeCwd: process.cwd(),
    openedBy: "a",
  });
  assert.equal((await opener.open("a", { agent: "claude", name: "검토" })).name, "검토 2");
  await opener.open("a", { agent: "antigravity" });
  assert.equal(made[2].program, "antigravity");
  await opener.open("s", { agent: "codex" });
  assert.deepEqual(made[3], {
    host: "server",
    cwd: "/srv/app",
    title: "Codex 2",
    program: "shell",
    run: "codex",
    startIn: "/srv/app",
    sshSessionMode: "tmux",
    openedBy: "s",
  });
  // A question about the folder stays the user's.
  input = "unknown";
  const asks = await opener.open("a", { agent: "claude" });
  assert.equal(asks.ready, false);
  assert.match(asks.note!, /trust the folder/);
  await assert.rejects(opener.open("a", { agent: "codex", cwd: "relative/folder" }), /전체 경로/);
  await assert.rejects(opener.open("gone", { agent: "codex" }), /찾을 수 없습니다/);
});

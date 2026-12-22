import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as send } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TerminalInfo } from "../shared/types.js";
import { AgentBridge } from "./agent-bridge.js";
import { createBridgeRouter } from "./bridge-router.js";
import { DayLog } from "./day-log.js";
import { Mailbox } from "./mailbox.js";
import { Requests } from "./requests.js";

const agy = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

async function rig(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-bridge-day-"));
  const terminals = (["claude", "codex", "antigravity"] as const).map(
    (agentKind) =>
      ({
        id: agentKind,
        hostId: "local",
        title: `탭 ${agentKind}`,
        cwd: "/synthetic/shop",
        exited: false,
        connectionState: "connected",
        agentKind,
        agentState: "working",
        screenWorking: true,
      }) as TerminalInfo,
  );
  const resolver = {
    terminal: (id: string) => terminals.find((item) => item.id === id),
    host: () => ({ id: "local", name: "이 컴퓨터" }),
  };
  const requests = new Requests(directory, resolver);
  const mailbox = new Mailbox(directory, resolver);
  const day = new DayLog(undefined, {
    terminals: () => terminals,
    lastOutput: () => undefined,
    requests: () => requests.list(),
    hostName: () => "이 컴퓨터",
    project: () => undefined,
    read: async () => [],
  });
  const bridge = new AgentBridge(mailbox, {
    terminals: () => terminals,
    host: resolver.host,
    requests,
    day: () => day,
  });
  const server = createServer(createBridgeRouter(bridge)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    requests.shutdown();
    day.close();
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { port } = server.address() as { port: number };
  /** The CLI's hook: its answer, and a way to give up on it as Esc does. */
  const post = (id: string, path: string, body: object) => {
    const req = send(
      {
        host: "127.0.0.1",
        port,
        path: `/bridge/${path}`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokens[id]}`,
          "Content-Type": "application/json",
        },
      },
    );
    const answer = new Promise<any>((done) => {
      req.on("error", () => done("closed"));
      req.on("response", (res) => {
        let text = "";
        res.on("data", (part) => (text += part));
        res.on("end", () => done(text ? JSON.parse(text) : undefined));
      });
    });
    req.end(JSON.stringify(body));
    return { answer, giveUp: () => req.destroy() };
  };
  const tokens = Object.fromEntries(terminals.map((x) => [x.id, bridge.issue(x.id).hookToken]));
  const claude = (hook_event_name: string, extra = {}) =>
    post("claude", "claude", { hook_event_name, session_id: "s1", cwd: "/synthetic/shop", ...extra });
  // A conversation Harbor never saw begin is not listened to.
  await claude("SessionStart").answer;
  const pending = async () => {
    for (let i = 0; i < 200; i++) {
      const open = requests.list().find((item) => item.status === "pending");
      if (open) return open;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error("no question was opened");
  };
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      if (!requests.list().some((item) => item.status === "pending")) return;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error("a question stayed open");
  };
  return { requests, day, claude, post, pending, settled };
}
const color = { question: "어느 색으로 할까요?", header: "색", options: [{ label: "빨강", description: "눈에 띔" }, { label: "파랑" }] };
const parts = { question: "무엇을 넣을까요?", header: "내용", multiSelect: true, options: [{ label: "표" }, { label: "그림" }] };
const ask = (...questions: object[]) => ({ tool_name: "AskUserQuestion", tool_input: { questions } });

test("Claude's own questions are answered one after another, and its input comes back unchanged", async (t) => {
  const f = await rig(t);
  await f.claude("UserPromptSubmit", { prompt: "화면을 꾸며줘" }).answer;
  const hook = f.claude("PermissionRequest", ask(color, parts));
  const first = await f.pending();
  assert.deepEqual(
    [first.native, first.kind, first.title, first.question, first.options[0]],
    [true, "question", "색 (1/2)", color.question, { id: "1", label: "빨강", description: "눈에 띔" }],
  );
  // The page of the day offers the same request.
  assert.deepEqual(
    f.day.view().questions.map((q) => [q.requestId, q.title, q.free, q.multi]),
    [[first.id, color.question, true, undefined]],
  );
  f.requests.respond(first.id, { text: "", optionId: "2" });
  const second = await f.pending();
  assert.deepEqual([second.title, second.multi], ["내용 (2/2)", true]);
  f.requests.respond(second.id, { text: "표, 그림, 부록" });
  assert.deepEqual((await hook.answer).hookSpecificOutput, {
    hookEventName: "PermissionRequest",
    decision: {
      behavior: "allow",
      updatedInput: {
        questions: [color, parts],
        answers: { [color.question]: "파랑", [parts.question]: "표, 그림, 부록" },
      },
    },
  });
});

test("a question answered or left in the terminal closes here, too", async (t) => {
  const f = await rig(t);
  await f.claude("UserPromptSubmit", { prompt: "화면을 꾸며줘" }).answer;
  const answered = f.claude("PermissionRequest", ask(color));
  const first = await f.pending();
  // Another tool of the same turn says nothing about the question.
  await f.claude("PostToolUse", { tool_name: "Read", tool_input: { file_path: "/synthetic/shop/a.ts" } }).answer;
  assert.equal((await f.pending()).id, first.id);
  await f.claude("PostToolUse", ask(color)).answer;
  await f.settled();
  assert.deepEqual(await answered.answer, {});
  assert.throws(() => f.requests.respond(first.id, { text: "빨강" }));

  const left = f.claude("PermissionRequest", ask(color));
  await f.pending();
  left.giveUp();
  await f.settled();
  assert.deepEqual(f.day.view().questions.filter((q) => q.requestId), []);
});

test("what cannot be asked here stays with the terminal", async (t) => {
  const f = await rig(t);
  await f.claude("UserPromptSubmit", { prompt: "계획을 세워줘" }).answer;
  assert.deepEqual(await f.claude("PermissionRequest", { tool_name: "ExitPlanMode", tool_input: { plan: "하나" } }).answer, {});
  assert.deepEqual(await f.claude("PermissionRequest", ask({ ...color, question: " " })).answer, {});
  assert.equal(f.requests.list().length, 0);
});

test("the hooks of all three CLIs fill the day", async (t) => {
  const f = await rig(t);
  await f.claude("UserPromptSubmit", { prompt: "주문 오류를 고쳐줘" }).answer;
  await f.claude("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "/synthetic/shop/order.ts" } }).answer;
  await f.claude("PostToolUseFailure", { tool_name: "Bash", tool_input: { command: "npm test" } }).answer;
  await f.claude("PostToolUse", { tool_name: "Bash", tool_input: { command: "npm run build" } }).answer;
  await f.claude("Stop").answer;
  const codex = { session_id: "s2", cwd: "/synthetic/shop" };
  await f.post("codex", "annotation", { hook_event_name: "UserPromptSubmit", prompt: "검색을 빠르게 해줘", ...codex }).answer;
  await f.post("antigravity", "antigravity", { event: "PreInvocation", conversationId: agy, cwd: "/synthetic/shop" }).answer;
  const tasks = Object.fromEntries(f.day.view().tasks.map((task) => [task.provider, task]));
  assert.deepEqual(
    [tasks.claude.ask, tasks.claude.state, tasks.claude.files, tasks.claude.checks],
    ["주문 오류를 고쳐줘", "ended", ["order.ts"], [{ text: "npm test", ok: false }, { text: "npm run build", ok: true }]],
  );
  assert.deepEqual([tasks.codex.ask, tasks.codex.state], ["검색을 빠르게 해줘", "working"]);
  // AgY does not say what was asked: nothing is made up.
  assert.deepEqual([tasks.antigravity.ask, tasks.antigravity.state], ["", "working"]);
});

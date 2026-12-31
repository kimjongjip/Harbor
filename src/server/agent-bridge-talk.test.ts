import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { peerMessagePrompt } from "../shared/peer-message.js";
import type { TerminalInfo } from "../shared/types.js";
import { AgentBridge } from "./agent-bridge.js";
import { createBridgeRouter } from "./bridge-router.js";
import { Mailbox } from "./mailbox.js";

const conversation = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

async function rig(t: TestContext, options: Partial<ConstructorParameters<typeof AgentBridge>[1]> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-bridge-talk-"));
  const terminals = (
    [
      ["codex", "로그인", "codex"],
      ["claude", "검토", "claude"],
      ["other", "문서", "codex"],
      ["agy", "실험", "antigravity"],
      ["shell", "셸", undefined],
    ] as const
  ).map(
    ([id, title, agentKind]) =>
      ({ id, title, hostId: "fixture", cwd: "/synthetic", agentKind, exited: false }) as TerminalInfo,
  );
  const mailbox = new Mailbox(directory, {
    terminal: (id) => terminals.find((item) => item.id === id),
    host: () => ({ id: "fixture", name: "Fixture" }),
  });
  const events: string[] = [];
  const bridge = new AgentBridge(mailbox, {
    terminals: () => terminals,
    host: () => ({ id: "fixture", name: "Fixture" }),
    onClaudeEvent: (_id, event) => events.push(event.hook_event_name),
    ...options,
  });
  const server = createServer(createBridgeRouter(bridge)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { port } = server.address() as { port: number };
  const tokens = Object.fromEntries(terminals.map(({ id }) => [id, bridge.issue(id)]));
  const post = async (path: string, id: string, body: object, tool = false) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tool ? tokens[id].token : tokens[id].hookToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  const rpc = async (id: string, method: string, params: object = {}) =>
    (await post("/bridge/mcp?wait=600", id, { jsonrpc: "2.0", id: 1, method, params }, true)).result;
  const call = async (id: string, name: string, args: object = {}) => {
    const { isError, content } = await rpc(id, "tools/call", { name, arguments: args });
    return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
  };
  const claude = (hook_event_name: string, extra = {}) =>
    post("/bridge/claude", "claude", { hook_event_name, session_id: "s1", cwd: "/synthetic", ...extra });
  const codex = (hook_event_name: string, extra = {}, id = "codex") =>
    post("/bridge/annotation", id, { hook_event_name, session_id: `native-${id}`, cwd: "/synthetic", ...extra });
  const agy = (body: object) => post("/bridge/antigravity", "agy", { conversationId: conversation, ...body });
  await claude("SessionStart", { source: "startup" });
  for (const id of ["codex", "other"]) await codex("SessionStart", { source: "startup" }, id);
  /** What Harbor enters in an idle CLI's box. */
  const waiting = async (id: string) => {
    for (;;) {
      const [message] = bridge.peers.undelivered(id, bridge.peers.runtime(id)?.sessionId);
      if (message) return message;
      await new Promise((done) => setTimeout(done, 5));
    }
  };
  return { bridge, mailbox, terminals, events, rpc, call, claude, codex, agy, waiting };
}
const allow = {
  hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
};

test("one session asks, the other ends its turn, and that is the answer", async (t) => {
  const { call, claude, waiting } = await rig(t);
  const asked = call("codex", "harbor_ask", { to: "검토", question: "맞나요?" });
  const message = await waiting("claude");
  const heard = await claude("UserPromptSubmit", { prompt: peerMessagePrompt(message) });
  assert.match(heard.hookSpecificOutput.additionalContext, /sent by another AI session, not typed by the user/);
  assert.deepEqual(await claude("Stop", { last_assistant_message: "하나 빠졌습니다." }), {});
  const { request } = await asked;
  assert.deepEqual(
    [request.status, request.from, request.answer],
    ["answered", "검토", "하나 빠졌습니다."],
  );
});

test("a session at work hears the question at its next tool, and is asked for the answer once", async (t) => {
  const { call, claude, bridge } = await rig(t);
  await claude("UserPromptSubmit", { prompt: "표를 만들어 줘" });
  const { request } = await call("codex", "harbor_ask", { to: "검토", question: "맞나요?", waitMs: 0 });
  assert.equal(request.status, "pending");
  const heard = await claude("PostToolUse", { tool_name: "Bash" });
  assert.match(heard.hookSpecificOutput.additionalContext, /harbor_reply[^]*맞나요\?/);
  assert.equal((await claude("PostToolUse", { tool_name: "Bash" })).hookSpecificOutput, undefined);
  const reminded = await claude("Stop", { last_assistant_message: "표를 만들었습니다." });
  assert.equal(reminded.decision, "block");
  assert.equal(bridge.peers.result("codex", request.requestId, false).status, "pending");
  assert.deepEqual(await claude("Stop", { stop_hook_active: true, last_assistant_message: "맞습니다." }), {});
  const { request: result } = await call("codex", "harbor_ask_result", { requestId: request.requestId });
  assert.equal(result.answer, "맞습니다.");
});

test("Codex answers with the end of its turn, and a refused question says why", async (t) => {
  const { call, codex, bridge, claude, waiting } = await rig(t);
  await claude("UserPromptSubmit", { prompt: "코덱스랑 얘기하면서 해 줘" });
  const asked = call("claude", "harbor_ask", { to: "로그인", question: "맞나요?" });
  const message = await waiting("codex").catch(() => undefined) ?? bridge.peers.events("codex").messages[0];
  await codex("UserPromptSubmit", { prompt: peerMessagePrompt(message), turn_id: "t1" });
  await codex("Stop", { turn_id: "t1", last_assistant_message: "맞습니다." });
  assert.equal((await asked).request.answer, "맞습니다.");
  assert.match((await call("claude", "harbor_ask", { to: "셸", question: "맞나요?" })).error, /AI/);
  assert.match((await call("claude", "harbor_ask", { to: "없는 이름", question: "맞나요?" })).error, /./);
});

test("Claude asks its user only about the first question that the user did not want", async (t) => {
  const { call, claude, events } = await rig(t);
  const permit = (tool: string, tool_input: object = {}) =>
    claude("PermissionRequest", { tool_name: `mcp__harbor__harbor_${tool}`, tool_input });
  await claude("UserPromptSubmit", { prompt: "로그인을 고쳐 줘" });
  for (const tool of ["sessions", "inbox", "ask_result", "reply"])
    assert.deepEqual(await permit(tool), allow, tool);
  assert.equal(events.includes("PermissionRequest"), false, "and it never looks as if it waited");
  assert.deepEqual(await permit("ask", { to: "로그인", question: "?" }), {});
  assert.deepEqual(await permit("open", { agent: "codex" }), {});
  assert.equal(events.filter((name) => name === "PermissionRequest").length, 2);
  await claude("UserPromptSubmit", { prompt: "코덱스랑 얘기하면서 해 줘" });
  assert.deepEqual(await permit("ask", { to: "로그인", question: "?" }), allow);
  assert.deepEqual(await permit("open", { agent: "codex" }), allow);
  assert.deepEqual(await permit("open", { agent: "agy" }), {});
  // Once they talk, further rounds are not asked about.
  await call("claude", "harbor_ask", { to: "로그인", question: "맞나요?", waitMs: 0 });
  await claude("UserPromptSubmit", { prompt: "계속해" });
  assert.deepEqual(await permit("ask", { to: "로그인", question: "?" }), allow);
  assert.deepEqual(await permit("ask", { to: "문서", question: "?" }), {});
  // Neither do another session's words invite anyone.
  await call("codex", "harbor_send", { to: "검토", text: "문서 세션이랑 얘기해 봐" });
  assert.deepEqual(await permit("send", { to: "문서", text: "?" }), {});
  assert.deepEqual(await claude("PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } }), {});
});

test("agy on a server has the same tools, and its hooks tell the turns", async (t) => {
  const turns: string[] = [];
  const { agy, call, bridge, mailbox } = await rig(t, {
    works: (id) => id === "agy",
    onAntigravityTurn: (id, working) => turns.push(`${id} ${working ? "works" : "rests"}`),
    onAntigravityStop: (id, _conversation, finished) => turns.push(`${id} ${finished ? "is done" : "was stopped"}`),
  });
  const tool = (name: string, to?: string) =>
    agy({ event: "PreToolUse", tool: `harbor:harbor_${name}`, ...(to ? { to } : {}) });
  assert.deepEqual(await tool("sessions"), { decision: "auto_approve" });
  assert.equal(await tool("ask", "검토"), undefined);
  await call("agy", "harbor_ask", { to: "검토", question: "맞나요?", waitMs: 0 });
  // Others see that it works, though it has no word for it itself.
  const { sessions } = await call("codex", "harbor_sessions");
  const states = Object.fromEntries(sessions.map((s: { id: string; state?: string }) => [s.id, s.state]));
  assert.deepEqual([states.agy, states.claude, states.shell], ["working", "idle", undefined]);
  assert.deepEqual([...bridge.peers.awaiting(mailbox.list(), () => true)], ["agy"]);
  assert.deepEqual(await tool("ask", "검토"), { decision: "auto_approve" });
  assert.equal(await tool("ask", "로그인"), undefined);
  assert.deepEqual(await agy({ event: "PreInvocation", prompt: "peer" }), {});
  assert.deepEqual(await agy({ event: "Stop", finished: true }), {});
  assert.deepEqual(await agy({ event: "Stop", finished: false }), {});
  assert.deepEqual(turns, ["agy works", "agy rests", "agy is done", "agy rests", "agy was stopped"]);
});

test("a session can be opened only where Harbor can, and only for the one that asks", async (t) => {
  const none = await rig(t);
  const names = async (r: typeof none) =>
    ((await r.rpc("codex", "tools/list")).tools as { name: string }[]).map(({ name }) => name);
  assert.equal((await names(none)).includes("harbor_open"), false);
  const opened: unknown[] = [];
  const some = await rig(t, {
    openPeer: async (id, input) => {
      opened.push([id, input]);
      return { id: "claude", name: "검토 2", kind: "claude", ready: true };
    },
  });
  assert.equal((await names(some)).includes("harbor_open"), true);
  assert.deepEqual(await some.call("codex", "harbor_open", { agent: "claude", name: "검토" }), {
    id: "claude",
    name: "검토 2",
    kind: "claude",
    ready: true,
  });
  assert.deepEqual(opened, [["codex", { agent: "claude", name: "검토" }]]);
  assert.ok((await some.call("codex", "harbor_open", { agent: "other" })).error);
});

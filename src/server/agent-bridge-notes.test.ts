import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TerminalInfo } from "../shared/types.js";
import { AgentBridge } from "./agent-bridge.js";
import { createBridgeRouter } from "./bridge-router.js";
import { Mailbox } from "./mailbox.js";
import { Notes } from "./notes.js";

const conversation = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const terminals = (["claude", "codex", "antigravity"] as const).map(
  (agentKind) =>
    ({
      id: agentKind,
      hostId: "fixture",
      title: agentKind,
      cwd: "/synthetic",
      agentKind,
    }) as TerminalInfo,
);

async function rig(t: TestContext, notes?: Notes) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-bridge-notes-"));
  const mailbox = new Mailbox(directory, {
    terminal: (id) => terminals.find((item) => item.id === id),
    host: () => ({ id: "fixture", name: "Fixture" }),
  });
  const bridge = new AgentBridge(mailbox, {
    notes: () => notes,
    terminals: () => terminals,
    host: () => ({ id: "fixture", name: "Fixture" }),
  });
  const server = createServer(createBridgeRouter(bridge)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { port } = server.address() as { port: number };
  const tokens = Object.fromEntries(terminals.map((x) => [x.id, bridge.issue(x.id)]));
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
    return { status: response.status, body: await response.text() };
  };
  const claude = async (hook_event_name: string, extra = {}) =>
    JSON.parse(
      (await post("/bridge/claude", "claude", {
        hook_event_name,
        session_id: "s1",
        cwd: "/synthetic",
        tool_name: "Bash",
        ...extra,
      })).body,
    );
  /** Another session's message to Claude. */
  const send = async (text: string) => {
    const params = { name: "harbor_send", arguments: { to: "claude", text } };
    const { body } = await post(
      "/bridge/mcp",
      "codex",
      { jsonrpc: "2.0", id: 1, method: "tools/call", params },
      true,
    );
    assert.equal(JSON.parse(body).result.isError, false, body);
  };
  return Object.assign(post, { bridge, claude, send });
}

test("every hook answers as if there were no notes when the notes fail", async (t) => {
  const called = new Set<string>();
  const broken = new Proxy({} as Notes, {
    get: (_target, name) => () => {
      called.add(String(name));
      throw new Error("disk full");
    },
  });
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...input: unknown[]) => void warnings.push(input));
  const [without, failing] = [await rig(t), await rig(t, broken)];
  const claude = { session_id: "s1", cwd: "/synthetic" };
  const requests: [string, string, object, boolean?][] = [
    ...["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].map(
      (hook_event_name): [string, string, object] => [
        "/bridge/claude",
        "claude",
        { hook_event_name, ...claude, prompt: "hello", tool_name: "Bash" },
      ],
    ),
    ...["SessionStart", "UserPromptSubmit", "Stop"].map(
      (hook_event_name): [string, string, object] => [
        "/bridge/annotation",
        "codex",
        { hook_event_name, ...claude, prompt: "hello" },
      ],
    ),
    ["/bridge/antigravity", "antigravity", { event: "PreInvocation", conversationId: conversation, missed: true }],
    ["/bridge/antigravity", "antigravity", { event: "PreToolUse", conversationId: conversation, tool: "run_command" }],
    ["/bridge/antigravity", "antigravity", { event: "Stop", conversationId: conversation, finished: true }],
    ["/bridge/peers/antigravity-notes", "antigravity", { sessionId: conversation, event: "prompt" }, true],
    ["/bridge/peers/antigravity-notes", "antigravity", { sessionId: conversation, event: "stop" }, true],
  ];
  for (const request of requests) {
    const answer = await failing(...request);
    assert.ok(answer.status < 300, `${JSON.stringify(request)} ${JSON.stringify(answer)}`);
    assert.deepEqual(answer, await without(...request), JSON.stringify(request));
  }
  const listed = await failing(
    "/bridge/mcp",
    "claude",
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    true,
  );
  assert.match(listed.body, /harbor_notes_add/);
  assert.deepEqual(
    [...called].sort(),
    ["invocation", "listed", "missed", "prompt", "remind", "started", "tool", "used"],
  );
  assert.equal(warnings.length, 1, "a failure is logged at most once a minute");

  const call = (name: string) =>
    failing(
      "/bridge/mcp",
      "claude",
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: {} } },
      true,
    );
  assert.equal(JSON.parse((await call("harbor_notes_read")).body).result.isError, true);
  assert.equal(JSON.parse((await call("harbor_sessions")).body).result.isError, false);
});

test("the MCP instructions limit the notes to conversations that were given them", async (t) => {
  const initialize = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } },
  };
  const instructions = async (notes?: Notes) =>
    JSON.parse((await (await rig(t, notes))("/bridge/mcp", "claude", initialize, true)).body)
      .result.instructions as string;
  assert.doesNotMatch(await instructions(), /harbor_notes/);
  assert.match(
    await instructions({} as Notes),
    /harbor_notes tools concern only a conversation that was given a text starting with "\[Harbor 노트 ·"; without it, ignore them/,
  );
});

test("what a message or an annotation takes of Claude's hook text is taken from the notes", async (t) => {
  // Claude Code writes hook text over 10,000 characters to a file, all of it.
  const fill = (room = 20_000) => "n".repeat(room);
  const { bridge, claude, send } = await rig(t, {
    started() {},
    prompt: (_id: string, _session: string, _cwd?: string, room?: number) => fill(room),
    tool: (_id: string, _session: string, _name?: string, room?: number) => fill(room),
  } as unknown as Notes);
  await claude("SessionStart");
  const told = async (event: string, extra = {}) =>
    (await claude(event, extra)).hookSpecificOutput.additionalContext as string;
  assert.equal((await told("UserPromptSubmit", { prompt: "안녕" })).length, 10_000);

  const text = "확인 부탁. ".padEnd(900, "가");
  for (const event of ["UserPromptSubmit", "PostToolUse"]) {
    await send(text);
    const context = await told(event, { prompt: "안녕" });
    assert.ok(context.includes(text), event);
    assert.equal(context.length, 10_000, event);
  }

  const selected = "고른 글 ".padEnd(3000, "나");
  const { number, reference } = bridge.annotations.capture("claude", {
    text: selected,
    source: { hostName: "Fixture", title: "claude", cwd: "/synthetic" },
  });
  bridge.annotations.attach("claude", [{ number, annotation: "설명해 줘" }]);
  const context = await told("UserPromptSubmit", { prompt: reference });
  assert.ok(context.includes(selected));
  assert.equal(context.length, 10_000);
});

test("a turn that another session's message continued is still asked once for unsaved notes", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "harbor-bridge-notes-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const notes = new Notes(directory, {
    terminals: () => terminals,
    host: (id) => ({ id, name: "Fixture", kind: "local" }),
    probe: async () => ({}),
    exists: async () => "found",
  });
  const { id } = notes.store.createProject("데모");
  notes.store.link(id, { hostId: "fixture", path: "/synthetic" });
  const { claude, send } = await rig(t, notes);
  notes.listed("claude");
  await claude("SessionStart", { source: "startup" });
  await claude("UserPromptSubmit", { prompt: "안녕" });
  const work = async () => {
    for (let i = 0; i < 5; i++) await claude("PostToolUse");
  };
  await work();
  await send("하나 더 봐 줘");
  assert.match((await claude("Stop")).reason, /하나 더 봐 줘/);
  await work();
  const asked = await claude("Stop", { stop_hook_active: true });
  assert.equal(asked.decision, "block");
  assert.match(asked.reason, /^\[Harbor 노트 · 데모\] Automatic check/);
  await work();
  assert.deepEqual(await claude("Stop", { stop_hook_active: true }), {});
});

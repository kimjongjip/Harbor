import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { Client } from "ssh2";
import { turnInput } from "../test/team-cli.js";
import { antigravityTurn, type AgyOpen } from "./team-agy.js";
import type { TurnEnd, TurnEvent, TurnHandle, TurnInput } from "./team-ports.js";

/** What the agent does for one question, in the shapes of agy 1.6.3. */
type Act =
  | ["think" | "text", string]
  | ["run", string]
  | ["edit" | "read", string]
  | ["call", string, unknown, number?]
  | ["pause", number]
  /** Until it is cancelled. */
  | ["wait"]
  | ["gone"]
  | ["error", string];
type Json = Record<string, any>;

const cwd = process.platform === "win32" ? "C:\\work" : "/work";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An ACP agent. `plan` holds what it does for each question. */
function agent(plan: Act[][], { client, takesTools = true }: { client?: Client; takesTools?: boolean } = {}) {
  const out = new PassThrough(),
    into = new PassThrough();
  const asked: string[] = [],
    methods: string[] = [],
    told: string[] = [],
    decisions: string[] = [];
  const waiting = new Map<string, (option: string) => void>();
  let server: Json = {},
    cancel: () => void = () => {},
    n = 0;
  const send = (value: unknown) => out.write(JSON.stringify(value) + "\n");
  const update = (value: Json) => send({ method: "session/update", params: { sessionId: "s1", update: value } });
  const chunk = (kind: "thought" | "message", text: string) => {
    // It comes in pieces.
    for (const part of [text.slice(0, 3), text.slice(3)]) update({ sessionUpdate: `agent_${kind}_chunk`, content: { type: "text", text: part }, messageId: "step-1" });
  };
  async function tool(call: Json, run: () => Promise<Json> | Json, ask = true) {
    const toolCallId = `call_${++n}`;
    update({ sessionUpdate: "tool_call", toolCallId, status: "in_progress", ...call });
    if (ask) {
      // The answer may be here before `send` returns.
      const answered = new Promise<string>((done) => waiting.set(`p${n}`, done));
      send({ id: `p${n}`, method: "session/request_permission", params: { toolCall: { toolCallId, status: "pending", ...call }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }] } });
      const option = await answered;
      decisions.push(option);
      if (option !== "allow") return update({ sessionUpdate: "tool_call_update", toolCallId, status: "failed", ...call }), false;
    }
    update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", ...call, ...(await run()) });
    return true;
  }
  const mcp = async (method: string, params: unknown, ms?: number) => {
    const headers = { "content-type": "application/json", ...Object.fromEntries(server.headers.map((h: Json) => [h.name, h.value])) };
    const res = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }), signal: ms ? AbortSignal.timeout(ms) : undefined });
    return ((await res.json()) as Json).result;
  };
  const text = (value: string) => [{ type: "content", content: { type: "text", text: value } }];
  const acts: Record<string, (...args: any[]) => Promise<unknown> | unknown> = {
    think: (value) => chunk("thought", value),
    text: (value) => chunk("message", value),
    run: (command) =>
      tool({ name: "run_command", kind: "execute", title: command, rawInput: { CommandLine: command, WaitMsBeforeAsync: 5000 } }, () => ({
        rawOutput: { output: "Command exited with code 0.\n\nCommand output:\nok\r\n", exit_code: 0 },
        content: text("Command exited with code 0.\n\nCommand output:\nok\r\n"),
      })),
    edit: (path) =>
      tool({ name: "edit_file", kind: "edit", title: "File", rawInput: { Path: path, Target: "one", Replacement: "two" }, locations: [{ path }] }, () => ({
        content: [{ type: "diff", path: `/${path.replaceAll("\\", "/")}`.replace(/^\/\//, "/"), oldText: "one\n", newText: "two\n" }],
      })),
    // It does not always say when it is done.
    read: (path) => update({ sessionUpdate: "tool_call", toolCallId: `call_${++n}`, status: "in_progress", name: "read_file", kind: "read", title: "File", rawInput: { Path: path } }),
    call: (name, args, ms) =>
      tool({ name: "call_mcp_tool", kind: "execute", title: `MCP Tool ${name}`, rawInput: { ServerName: "team", ToolName: name, Arguments: args } }, async () => {
        const result = await mcp("tools/call", { name, arguments: args }, ms).catch(() => ({ content: [{ text: "gave up" }] }));
        told.push(result.content[0].text);
        return { rawOutput: result.content[0].text, content: text(result.content[0].text) };
      }),
    pause: sleep,
    wait: () => new Promise<void>((done) => (cancel = done)),
    gone: () => out.end(),
  };
  async function answer(id: number, question: string) {
    asked.push(question);
    let stopReason = "end_turn";
    for (const [act, ...args] of plan[asked.length - 1] || []) {
      if (act === "error") return send({ id, error: { code: -32000, message: args[0] } });
      if (act === "wait") stopReason = "cancelled";
      // After a refusal agy ends its answer.
      if ((await acts[act](...args)) === false) break;
    }
    update({ sessionUpdate: "usage_update", used: 50_000, size: 1_000_000 });
    send({ id, result: { stopReason, usage: { inputTokens: 100, outputTokens: 10, cachedReadTokens: 900, cachedWriteTokens: 0, totalTokens: 1010 } } });
  }
  createInterface({ input: into }).on("line", async (line) => {
    const m = JSON.parse(line);
    if (!m.method) return waiting.get(m.id)?.(m.result.outcome.optionId);
    methods.push(m.method);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: takesTools ? { mcpCapabilities: { http: true } } : {} } });
    if (m.method === "session/new") {
      [server] = m.params.mcpServers;
      const { tools } = await mcp("tools/list", {});
      assert.deepEqual(tools.map((t: Json) => t.name), ["say", "done", "board"]);
      send({ id: m.id, result: { sessionId: "s1", configOptions: [] } });
    }
    if (m.method === "session/cancel") cancel();
    if (m.method === "session/prompt") void answer(m.id, m.params.prompt[0].text);
  });
  const state = { aborted: false };
  const open: AgyOpen = async (signal, use) => {
    signal.addEventListener("abort", () => (state.aborted = true));
    await use(out, into, cwd, client);
  };
  return { open, asked, methods, told, decisions, state, mcp };
}

type Seen = { event: TurnEvent; position: number };
async function run(it: ReturnType<typeof agent>, more: Partial<TurnInput> = {}, react: (event: TurnEvent, h: TurnHandle) => unknown = () => {}, remote = false) {
  const seen: Seen[] = [];
  const input = turnInput(cwd, { provider: "antigravity", session: undefined, prompt: "일을 해요", ...more });
  const starting = antigravityTurn(
    input,
    (event, position) => {
      seen.push({ event, position });
      void starting.then((h) => react(event, h));
    },
    it.open,
    remote,
  );
  const handle = await starting;
  const end: TurnEnd = await handle.ended;
  // Every event has a place of its own, in order, and none comes after the end.
  assert.deepEqual(seen.map((s) => s.position), seen.map((_, i) => i + 1));
  return { end, seen, events: seen.map((s) => s.event), input };
}
const steps = (events: TurnEvent[]) => events.flatMap((e) => (e.kind === "step" ? [[e.step.kind, e.step.text, e.step.ok] as const] : []));
const kinds = (events: TurnEvent[], ...wanted: TurnEvent["kind"][]) => events.filter((e) => wanted.includes(e.kind));

test("agy works with team tools, waits with a held command and hears messages", async () => {
  const push = "git push origin main";
  const it = agent([
    [["think", "먼저 볼게요."], ["read", join(cwd, "a.ts")], ["edit", join(cwd, "a.ts")], ["run", push]],
    [["run", push], ["call", "say", { text: "안녕" }], ["text", "다 했어요"]],
    [["call", "done", { report: "끝" }], ["text", "마쳤어요"]],
  ]);
  const must = { tools: ["done"], text: "You have not handed in T1 yet." };
  const { end, events, input } = await run(it, { must }, async (event, h) => {
    if (event.kind === "held") {
      await h.allow(event.command);
      await h.give("m1", "[팀 메시지] 하나");
    }
    if (event.kind !== "call") return;
    if (event.tool === "say") await h.give("m2", "[팀 메시지] 둘");
    await h.reply(event.id, `${event.tool}: Noted.`);
  });
  assert.deepEqual(end, { how: "done", text: "마쳤어요" });
  assert.equal(it.asked[0], `${input.card}\n\n---\n\n일을 해요`);
  assert.match(it.asked[1], /^\[팀 알림\] About the command `git push origin main`: Harbor held this command back because it puts work where others see it\./);
  assert.match(it.asked[1], /\n\n\[팀 메시지\] 하나$/);
  assert.equal(it.asked[2], must.text);
  assert.equal(it.asked.length, 3);
  assert.deepEqual(it.told, ["say: Noted.\n\n[팀 메시지] 둘", "done: Noted."]);
  assert.deepEqual(it.decisions, ["allow", "deny", "allow", "allow", "allow"]);
  assert.deepEqual(kinds(events, "held", "given", "call", "session"), [
    { kind: "session", id: "s1" },
    { kind: "held", id: "h1", command: push, rule: "push", why: "puts work where others see it" },
    { kind: "given", ids: ["m1"] },
    { kind: "call", id: "c1", tool: "say", args: { text: "안녕" } },
    { kind: "given", ids: ["m2"] },
    { kind: "call", id: "c2", tool: "done", args: { report: "끝" } },
  ]);
  assert.deepEqual(steps(events), [
    ["think", "먼저 볼게요.", undefined],
    ["edit", "a.ts +1 −1", true],
    ["command", push, false],
    ["read", "a.ts", true],
    ["command", push, true],
    ["tool", "팀에 말함", true],
    ["text", "다 했어요", undefined],
    ["tool", "맡은 일을 마쳤다고 알림", true],
    ["text", "마쳤어요", undefined],
  ]);
  assert.equal((events.find((e) => e.kind === "step" && e.step.ok && e.step.kind === "command") as { step: { detail: string } }).step.detail, "ok");
  assert.deepEqual(events.at(-1), { kind: "tokens", tokens: { input: 3000, cached: 2700, output: 30 }, context: 5 });
});

test("a command that is refused again and again does not keep the turn alive", async () => {
  const it = agent(Array.from({ length: 9 }, (): Act[] => [["run", "git push"]]));
  const { end } = await run(it);
  assert.equal(end.how, "done");
  assert.equal(it.asked.length, 4);
});

test("access and closed folders hold for agy too", async () => {
  const shared = join(cwd, "..", "shared");
  const plan: Act[][] = [[["edit", join(cwd, "a.ts")]], [["edit", join(shared, "b.md")]], [["edit", join(cwd, "..", "c.ts")]], [["run", "ls"]]];
  const full = agent([[["edit", join(cwd, "a.ts")], ["edit", join(cwd, "closed", "a.ts")]], []]);
  const { events } = await run(full, { closed: [{ path: join(cwd, "closed"), why: "This is the user's own folder." }] });
  assert.deepEqual(full.decisions, ["allow", "deny"]);
  assert.match(full.asked[1], /^\[팀 알림\] About File: This is the user's own folder\.$/);
  const refused = events.flatMap((e) => (e.kind === "step" && e.step.ok === false ? [e.step.detail] : []));
  assert.deepEqual(refused, ["This is the user's own folder."]);
  const edit = agent(plan.map((acts) => acts));
  await run(edit, { access: "edit", extraFolders: [shared] });
  assert.deepEqual(edit.decisions, ["allow"]);
  const outside = agent([[...plan[0], ...plan[1], ...plan[2]], plan[3], [["call", "say", { text: "x" }]]]);
  await run(outside, { access: "edit", extraFolders: [shared] }, (event, h) => event.kind === "call" && h.reply(event.id, "Noted."));
  assert.deepEqual(outside.decisions, ["allow", "allow", "deny", "deny", "allow"]);
  const read = agent([plan[0], [["call", "say", { text: "x" }]]]);
  await run(read, { access: "read" }, (event, h) => event.kind === "call" && h.reply(event.id, "Noted."));
  assert.deepEqual(read.decisions, ["deny", "allow"]);
});

test("stopping agy cancels its work first; the end of its time does the same", async () => {
  const it = agent([[["text", "잠깐"], ["wait"]]]);
  const { end, events } = await run(it, {}, (event, h) => event.kind === "doing" && setTimeout(() => h.stop(), 50));
  assert.deepEqual(end, { how: "stopped", text: "잠깐" });
  assert.ok(it.methods.includes("session/cancel") && it.state.aborted);
  assert.equal(kinds(events, "tokens").length, 1);
  const late = await run(agent([[["wait"]]]), { deadlineAt: Date.now() + 100 });
  assert.deepEqual(late.end, { how: "stopped", text: "", error: "정해 둔 시간이 지나 멈췄습니다." });
});

test("a night in which the computer slept does not use up its time", async (t) => {
  const night = 8 * 3_600_000;
  let slept = 0;
  for (const clock of [Date, performance]) {
    const now = clock.now.bind(clock);
    t.mock.method(clock, "now", () => now() + slept);
  }
  setTimeout(() => (slept = night), 300);
  const { end } = await run(agent([[["pause", 2200], ["text", "다 했어요"]]]), { deadlineAt: Date.now() + night / 2 });
  assert.deepEqual(end, { how: "done", text: "다 했어요" });
});

test("an answer that comes after agy gave up waiting is handed over later", async () => {
  const it = agent([[["call", "say", { text: "?" }, 100], ["pause", 400], ["text", "먼저 끝낼게요"]], [["text", "봤어요"]]]);
  const { end } = await run(it, {}, async (event, h) => {
    if (event.kind !== "call") return;
    await sleep(250);
    await h.reply(event.id, "Here it is.");
  });
  assert.deepEqual(it.told, ["gave up"]);
  assert.deepEqual(it.asked.slice(1), ["[팀 알림] The answer to your earlier call `say`:\nHere it is."]);
  assert.equal(end.text, "봤어요");
});

test("limits, logins and a lost connection are told apart", async () => {
  const limit = await run(agent([[["text", "⚠ Individual quota reached. Resets in 1h2m3s."]]]));
  assert.equal(limit.end.how, "limit");
  assert.ok(Math.abs(limit.end.resetsAt! - Date.now() - 3_723_000) < 5000);
  const [reached] = kinds(limit.events, "limits") as Extract<TurnEvent, { kind: "limits" }>[];
  assert.deepEqual([reached.reading.state, reached.reading.windows[0].left], ["reached", 0]);
  assert.equal((await run(agent([[["error", "Authentication required"]]]))).end.how, "login");
  const failed = await run(agent([[["error", "the model is overloaded"]]]));
  assert.deepEqual(failed.end, { how: "failed", text: "", error: "Antigravity 오류: the model is overloaded" });
  assert.deepEqual((await run(agent([[["text", "반쯤"], ["gone"], ["wait"]]]))).end, { how: "lost", text: "반쯤" });
  const old = await run(agent([], { takesTools: false }));
  assert.match(old.end.error!, /팀 도구를 쓸 수 없습니다\. 업데이트해 주세요/);
  // Without a connection there is no turn at all.
  const away = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  await assert.rejects(
    antigravityTurn(turnInput(cwd, { provider: "antigravity" }), () => {}, async () => Promise.reject(away), true),
    away,
  );
});

test("agy on a server reaches the team tools through the connection to it", async () => {
  // The port that the server opens for us.
  const far = createServer();
  const client = Object.assign(new EventEmitter(), {
    forwardIn(_address: string, _port: number, done: (error: undefined, port: number) => void) {
      far.on("connection", (socket: Socket) => client.emit("tcp connection", {}, () => socket));
      far.listen(0, "127.0.0.1", () => done(undefined, (far.address() as { port: number }).port));
    },
  });
  try {
    const it = agent([[["call", "say", { text: "멀리서" }]]], { client: client as unknown as Client });
    const { events } = await run(it, { closed: [] }, (event, h) => event.kind === "call" && h.reply(event.id, "Noted."), true);
    assert.deepEqual(it.told, ["Noted."]);
    assert.deepEqual(steps(events), [["tool", "팀에 말함", true]]);
  } finally {
    far.close();
  }
  const closed = Object.assign(new EventEmitter(), { forwardIn: (_a: string, _p: number, done: (error: Error) => void) => done(new Error("refused")) });
  const { end } = await run(agent([], { client: closed as unknown as Client }), {}, undefined, true);
  assert.match(end.error!, /SSH TCP forwarding/);
});

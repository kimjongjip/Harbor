import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import express from "express";
import type { TerminalInfo } from "../shared/types.js";
import { AgentBridge } from "./agent-bridge.js";
import { createBridgeRouter } from "./bridge-router.js";
import { DayLog } from "./day-log.js";
import { Mailbox } from "./mailbox.js";
import { noteHostKey, Notes, noteTools, type NoteFolderProbe } from "./notes.js";
import { createNotesRouter } from "./notes-router.js";

const uuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const MINUTE = 60_000;

async function fixture(t: TestContext, results?: { source: any; line: any }[]) {
  const parent = resolve(".cache/notes-tests");
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, "run-"));
  let now = Date.UTC(2026, 0, 5, 3);
  const tab = (id: string, kind: TerminalInfo["agentKind"], session: string, hostId = "gpu") =>
    ({ id, hostId, title: `탭 ${id}`, cwd: "~", exited: false, agentKind: kind, agentSessionId: session }) as TerminalInfo;
  const terminals = [tab("claude", "claude", "s1"), tab("codex", "codex", "s2", "two"), tab("agy", "antigravity", uuid)];
  const probes: Record<string, NoteFolderProbe> = {};
  const files = new Set<string>();
  const make = () =>
    new Notes(join(dir, "notes"), {
      terminals: () => terminals,
      host: (id) => ({ id, name: `서버 ${id}`, kind: id === "local" ? "local" : "ssh" }),
      probe: async (_host, cwd) => probes[cwd] || { home: "/home/demo" },
      exists: async (_host, path) => (files.has(path) ? "found" : "missing"),
      inLab: (id) => labs.has(id),
      clock: () => now,
      ...(results ? { result: (source: unknown, line: unknown) => void results.push({ source, line }) } : {}),
    });
  const labs = new Set<string>();
  let notes = make();
  const mailbox = new Mailbox(dir, {
    terminal: (id) => terminals.find((x) => x.id === id),
    host: (id) => ({ id, name: id }),
  });
  // It knows whether a turn is still going on.
  const day = new DayLog(undefined, {
    terminals: () => terminals,
    lastOutput: () => undefined,
    requests: () => [],
    hostName: () => undefined,
    project: () => undefined,
    read: async () => [],
    clock: () => now,
  });
  const bridge = new AgentBridge(mailbox, {
    notes: () => notes,
    day: () => day,
    terminals: () => terminals,
    host: (id) => ({ id, name: id }),
  });
  const tokens = Object.fromEntries(terminals.map((x) => [x.id, bridge.issue(x.id)]));
  const app = express();
  app.use("/api/notes", express.json(), (req, res, next) =>
    createNotesRouter(notes, { run: async () => ({}) as never }, (id) => `서버 ${id}`)(req, res, next),
  );
  app.use("/api", ((error, _req, res, _next) => {
    res.status(error.status || 400).json({ error: error.message });
  }) as express.ErrorRequestHandler);
  app.use(createBridgeRouter(bridge));
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    day.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(dir, { recursive: true, force: true });
  });
  const post = async (path: string, token: string, body: object) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  };
  const claude = (event: string, extra = {}) =>
    post("/bridge/claude", tokens.claude.hookToken, { hook_event_name: event, session_id: "s1", cwd: "/srv/demo", ...extra });
  const codex = (event: string, extra = {}) =>
    post("/bridge/annotation", tokens.codex.hookToken, { hook_event_name: event, session_id: "s2", cwd: "/data/demo", ...extra });
  const agy = (event: string, extra = {}) =>
    post("/bridge/antigravity", tokens.agy.hookToken, { event, conversationId: uuid, cwd: "/srv/demo", ...extra });
  const rpc = (id: string, method: string, params = {}) =>
    post("/bridge/mcp", tokens[id].token, { jsonrpc: "2.0", id: 1, method, params });
  const tool = async (id: string, name: string, args: object) => {
    const { result } = await rpc(id, "tools/call", { name, arguments: args });
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const api = async (method: string, path: string, body?: object) => {
    const res = await fetch(base + "/api/notes" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return (await res.json()) as any;
  };
  return {
    terminals, probes, files, labs, claude, codex, agy, rpc, tool, api, bridge, day,
    get notes() {
      return notes;
    },
    restart: () => {
      notes.close();
      notes = make();
    },
    tick: (ms: number) => (now += ms),
  };
}
const added = (reply: any) => reply.hookSpecificOutput?.additionalContext || "";

test("one answer links a folder, suggests the same repository elsewhere, and both servers' AIs share the notes", async (t) => {
  const f = await fixture(t);
  f.probes["/srv/demo"] = { root: "/srv/demo", remote: "git@github.com:owner/demo.git", home: "/home/demo" };
  f.probes["/data/demo"] = { root: "/data/demo", remote: "https://github.com/owner/demo", home: "/home/demo" };
  await f.claude("SessionStart", { source: "startup" });
  // Ignoring the question changes nothing for the AI.
  assert.deepEqual(await f.claude("UserPromptSubmit", { prompt: "안녕" }), {});
  assert.match((await f.tool("claude", "harbor_notes_add", { kind: "fact", text: "무엇" })).error, /연결되지 않아/);
  assert.deepEqual(f.notes.summary().questions.filter((q) => q.terminalId === "claude"), [
    { terminalId: "claude", hostId: "gpu", path: "/srv/demo" },
  ]);
  const state = await f.api("POST", "/terminals/claude", { action: "create", name: "데모" });
  const id = state.terminals.claude;
  assert.ok(id);

  await f.codex("SessionStart", { source: "startup" });
  assert.deepEqual((await f.notes.place("codex")).suggestion, { id, name: "데모" });
  await f.api("POST", "/terminals/codex", { action: "link", notebookId: id });
  assert.deepEqual(f.notes.summary().terminals, { claude: id, codex: id });

  // The tools are listed once per CLI; then the notes say how to write.
  const listed = await f.rpc("claude", "tools/list");
  assert.ok(listed.result.tools.some((x: { name: string }) => x.name === "harbor_notes_add"));
  const first = added(await f.claude("UserPromptSubmit", { prompt: "시작" }));
  assert.match(first, /harbor_notes_add/);
  assert.match(first, /joins these notes for the first time/);
  assert.deepEqual(await f.claude("UserPromptSubmit", { prompt: "계속" }), {}, "nothing new, nothing added");

  const saved = await f.tool("claude", "harbor_notes_add", {
    kind: "trial", text: "학습률 두 배", outcome: "dropped", reason: "발산",
    metrics: [{ name: "정확도", value: 50, unit: "%" }], evidence: ["out/result.json"],
  });
  assert.equal(saved.saved, "T1");
  assert.deepEqual(saved.missingEvidence, ["/srv/demo/out/result.json"]);
  assert.deepEqual(await f.claude("UserPromptSubmit", { prompt: "계속" }), {}, "not told its own line");
  await f.rpc("codex", "tools/list");
  const other = added(await f.codex("UserPromptSubmit", { prompt: "학습률을 올려 줘" }));
  assert.match(other, /\(버림\) 학습률 두 배/);
  assert.match(other, /서버 gpu · Claude · 탭 claude/);

  // Current work is seen by the others and ends with its session.
  const work = await f.tool("claude", "harbor_notes_work", { action: "start", text: "배치 실험" });
  assert.deepEqual(work.others, []);
  const seen = await f.tool("codex", "harbor_notes_work", { action: "start", text: "배치 실험" });
  assert.equal(seen.others[0].session, "탭 claude");
  f.notes.sweep();
  assert.equal(f.notes.store.get(id).work.length, 2);
  f.terminals[0].exited = true;
  f.notes.sweep();
  assert.deepEqual(f.notes.store.get(id).work.map((w) => w.author.title), ["탭 codex"]);
  f.terminals[0].exited = false;

  // Another project of the same line needs no second server.
  const read = await f.tool("codex", "harbor_notes_read", { section: "trials" });
  assert.match(read.text, /학습률 두 배/);
  assert.doesNotMatch(read.text, /## 게시판/);
  const server = await f.tool("claude", "harbor_notes_add", { kind: "fact", text: "GPU는 두 장", scope: "server" });
  assert.equal(server.notebook, "서버 gpu");
  assert.match((await f.tool("claude", "harbor_notes_update", { id: "T1", archive: true })).error, /이유/);

  // Harbor restarts: the choice, what each conversation knows and the notes stay.
  f.restart();
  assert.deepEqual(await f.codex("UserPromptSubmit", { prompt: "계속" }), {});
  assert.equal(f.notes.summary().terminals.codex, id);
  // Compaction loses the notes, so they come again, whole.
  await f.claude("SessionStart", { source: "compact", cwd: "/tmp/elsewhere" });
  assert.match(added(await f.claude("PostToolUse", { tool_name: "Read" })), /학습률 두 배/);
  assert.equal(f.notes.summary().terminals.claude, id, "a later folder does not move the conversation");
});

test("a working Claude hears news at most every five minutes, and never through a subagent", async (t) => {
  const f = await fixture(t);
  await f.claude("SessionStart", { source: "startup" });
  await f.api("POST", "/terminals/claude", { action: "create", name: "데모" });
  await f.rpc("claude", "tools/list");
  await f.claude("UserPromptSubmit", { prompt: "시작" });
  const id = f.notes.summary().terminals.claude;
  await f.api("POST", `/${id}/entries`, { kind: "fact", text: "사용자가 적음" });
  assert.deepEqual(await f.claude("PostToolUse", { tool_name: "Bash" }), {});
  f.tick(6 * MINUTE);
  assert.deepEqual(await f.claude("PostToolUse", { tool_name: "Bash", agent_id: "sub" }), {});
  assert.match(added(await f.claude("PostToolUse", { tool_name: "Bash" })), /사용자가 적음/);
  assert.deepEqual(await f.claude("PostToolUse", { tool_name: "Bash" }), {});
});

test("the end of a working turn is checked once, only when nothing was saved", async (t) => {
  const f = await fixture(t);
  await f.claude("SessionStart", { source: "startup" });
  await f.api("POST", "/terminals/claude", { action: "create", name: "데모" });
  await f.rpc("claude", "tools/list");
  const turn = async (tools: string[]) => {
    await f.claude("UserPromptSubmit", { prompt: "일" });
    for (const tool_name of tools) await f.claude("PostToolUse", { tool_name });
  };
  const work = ["Bash", "Edit", "Bash", "Write", "Bash"];
  // A question, or only reading, ends normally.
  await turn(["Read", "Grep", "Read", "Read", "Read", "Read"]);
  assert.deepEqual(await f.claude("Stop"), {});
  await turn(work);
  const asked = await f.claude("Stop");
  assert.equal(asked.decision, "block");
  assert.match(asked.reason, /harbor_notes_add/);
  assert.deepEqual(await f.claude("Stop", { stop_hook_active: true }), {}, "never twice in one turn");
  assert.deepEqual(await f.claude("Stop"), {});
  await turn(work);
  assert.deepEqual(await f.claude("Stop"), {}, "not again within ten minutes");
  f.tick(11 * MINUTE);
  await turn(work);
  await f.tool("claude", "harbor_notes_add", { kind: "fact", text: "적었음" });
  assert.deepEqual(await f.claude("Stop"), {}, "it already saved something");
  await turn(work);
  f.labs.add("claude");
  assert.deepEqual(await f.claude("Stop"), {}, "a research lab has its own reports");
  f.labs.clear();
  await f.claude("Stop");
  // What is added while it works does not begin the count again.
  f.tick(11 * MINUTE);
  await turn(work.slice(0, 3));
  await turn(work.slice(3));
  assert.equal((await f.claude("Stop")).decision, "block");
  await f.claude("Stop", { stop_hook_active: true });
  f.tick(11 * MINUTE);
  await turn(work.slice(0, 3));
  await f.claude("Stop");
  await turn(work.slice(3));
  assert.deepEqual(await f.claude("Stop"), {}, "the next turn counts its own");
  await turn(work);
  await f.api("PUT", "/settings", { remind: false, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" });
  assert.deepEqual(await f.claude("Stop"), {});
});

test("a turn that was stopped or failed does not count for what comes after it", async (t) => {
  const f = await fixture(t, []);
  const work = ["Bash", "Edit", "Bash", "Write", "Bash"];
  for (const cli of ["claude", "codex"] as const) {
    await f[cli]("SessionStart", { source: "startup" });
    await f.api("POST", `/terminals/${cli}`, { action: "create", name: cli });
    await f.rpc(cli, "tools/list");
  }
  const turn = async (prompt: string, tools: string[] = []) => {
    await f.claude("UserPromptSubmit", { prompt });
    for (const tool_name of tools) await f.claude("PostToolUse", { tool_name });
  };
  // No CLI reports Esc: its screen shows no work any more.
  const escaped = () => {
    f.tick(21_000);
    f.day.watch();
    f.tick(2 * 60 * MINUTE);
  };
  await turn("큰 일", work);
  escaped();
  await turn("이 말은 무슨 뜻이야?");
  assert.deepEqual(await f.claude("Stop"), {}, "a plain question ends normally");
  await turn("큰 일", work);
  await f.claude("StopFailure");
  await turn("이 말은 무슨 뜻이야?");
  assert.deepEqual(await f.claude("Stop"), {}, "also after an error");
  // Its lines were for the work that was stopped.
  await turn("첫 일", work);
  await f.tool("claude", "harbor_notes_add", { kind: "fact", text: "적었음" });
  await f.tool("claude", "harbor_notes_result", { title: "첫 일", result: "됐습니다", outcome: "done" });
  escaped();
  await turn("다른 일", work);
  assert.match((await f.claude("Stop")).reason, /harbor_notes_result/);
  await f.claude("Stop", { stop_hook_active: true });
  // Codex is asked by the time a turn took.
  await f.codex("UserPromptSubmit", { prompt: "일" });
  escaped();
  await f.codex("UserPromptSubmit", { prompt: "이 말은 무슨 뜻이야?" });
  f.tick(5_000);
  assert.deepEqual(await f.codex("Stop"), {});
});

test("a hook's own turn tells a stopped one from the next, also seconds later", async (t) => {
  const f = await fixture(t, []);
  const work = ["Bash", "Edit", "Bash", "Write", "Bash"];
  for (const cli of ["claude", "codex"] as const) {
    await f[cli]("SessionStart", { source: "startup" });
    await f.api("POST", `/terminals/${cli}`, { action: "create", name: cli });
    await f.rpc(cli, "tools/list");
  }
  const says = (prompt_id: string, prompt = "일") => f.claude("UserPromptSubmit", { prompt_id, prompt });
  const works = async (prompt_id: string, tools = work) => {
    for (const tool_name of tools) await f.claude("PostToolUse", { prompt_id, tool_name });
  };
  const ends = (prompt_id: string, extra = {}) => f.claude("Stop", { prompt_id, ...extra });
  // Added while it works: the same turn, whose count goes on.
  await says("p1");
  await works("p1", work.slice(0, 3));
  await says("p1", "색도 바꿔줘");
  await works("p1", work.slice(3));
  assert.equal((await ends("p1")).decision, "block");
  assert.deepEqual(await ends("p1", { stop_hook_active: true }), {});
  // Stopped with Esc, and a plain question right after it.
  f.tick(11 * MINUTE);
  await says("p2");
  await works("p2");
  f.tick(5_000);
  await says("p3", "이 말은 무슨 뜻이야?");
  assert.deepEqual(await ends("p3"), {});
  // Typed during the work that was stopped: Claude begins with it by itself.
  await says("p4");
  await works("p4");
  await says("p4", "이 말은 무슨 뜻이야?");
  assert.deepEqual(await ends("p5"), {});
  // What was saved belongs to the work that was stopped.
  await says("p6");
  await works("p6");
  await f.tool("claude", "harbor_notes_add", { kind: "fact", text: "적었음" });
  await f.tool("claude", "harbor_notes_result", { title: "첫 일", result: "됐습니다", outcome: "done" });
  f.tick(5_000);
  await says("p7", "다른 일");
  await works("p7");
  assert.match((await ends("p7")).reason, /harbor_notes_result/);
  // Codex is asked by the time a turn took.
  await f.codex("UserPromptSubmit", { turn_id: "c1", prompt: "일" });
  f.tick(4 * MINUTE);
  await f.codex("UserPromptSubmit", { turn_id: "c2", prompt: "이 말은 무슨 뜻이야?" });
  f.tick(5_000);
  assert.deepEqual(await f.codex("Stop", { turn_id: "c2" }), {});
  await f.codex("UserPromptSubmit", { turn_id: "c3", prompt: "일" });
  f.tick(4 * MINUTE);
  await f.codex("UserPromptSubmit", { turn_id: "c3", prompt: "색도 바꿔줘" });
  assert.equal((await f.codex("Stop", { turn_id: "c3" })).decision, "block");
});

test("Codex is asked after a long turn and AgY gets the notes and the check through its own hooks", async (t) => {
  const f = await fixture(t);
  await f.codex("SessionStart", { source: "startup" });
  await f.api("POST", "/terminals/codex", { action: "create", name: "데모" });
  await f.rpc("codex", "tools/list");
  await f.codex("UserPromptSubmit", { prompt: "짧은 질문" });
  assert.deepEqual(await f.codex("Stop"), {});
  await f.codex("UserPromptSubmit", { prompt: "긴 일" });
  f.tick(4 * MINUTE);
  assert.equal((await f.codex("Stop", { stop_hook_active: false })).decision, "block");
  assert.deepEqual(await f.codex("Stop", { stop_hook_active: true }), {});

  const id = f.notes.summary().terminals.codex;
  assert.deepEqual(await f.agy("PreInvocation"), {}, "an unlinked folder adds nothing");
  await f.agy("Stop", { finished: true });
  await f.api("POST", "/terminals/agy", { action: "link", notebookId: id });
  // Without a copy on the server AgY can read but not write.
  const system = (reply: any) => reply.injectSteps?.[0].systemMessage.systemMessage || "";
  assert.match(system(await f.agy("PreInvocation")), /can only read/);
  await f.agy("Stop", { finished: true });
  f.notes.copyDone("gpu", {});
  await f.api("POST", `/${id}/entries`, { kind: "post", text: "agy도 보세요" });
  const news = system(await f.agy("PreInvocation"));
  assert.match(news, /agy도 보세요/);
  assert.deepEqual(await f.agy("PreInvocation"), {}, "each later model call of the turn adds nothing");
  for (let i = 0; i < 5; i++) await f.agy("PreToolUse", { tool: "run_command" });
  assert.deepEqual(await f.agy("Stop", { finished: false }), {}, "an error or a cancel is not continued");
  await f.agy("PreInvocation");
  for (let i = 0; i < 5; i++) await f.agy("PreToolUse", { tool: "run_command" });
  const check = await f.agy("Stop", { finished: true, continued: false });
  assert.equal(check.decision, "continue");
  assert.match(check.reason, /notes\.py add/);
  assert.deepEqual(await f.agy("Stop", { finished: true, continued: true }), {});
});

test("a conversation can use another project or none, and a home folder covers only itself", async (t) => {
  const f = await fixture(t);
  f.probes["/home/demo"] = { root: "/home/demo", home: "/home/demo" };
  await f.claude("SessionStart", { source: "startup", cwd: "/home/demo" });
  assert.equal((await f.notes.place("claude")).home, true);
  await f.api("POST", "/terminals/claude", { action: "create", name: "홈" });
  await f.claude("SessionStart", { source: "startup", cwd: "/home/demo/other" });
  assert.equal(f.notes.summary().terminals.claude, undefined);
  const { id } = await f.api("POST", "", { name: "다른 것" });
  await f.api("POST", "/terminals/claude", { action: "session", notebookId: id });
  assert.equal(f.notes.summary().terminals.claude, id);
  assert.equal(f.notes.summary().chosen.claude, id);
  await f.api("POST", "/terminals/claude", { action: "session", notebookId: null });
  assert.deepEqual(f.notes.summary().questions, []);
  assert.deepEqual(await f.claude("UserPromptSubmit", { prompt: "일" , cwd: "/home/demo/other" }), {});
  await f.api("POST", "/terminals/claude", { action: "folder" });
  assert.equal(f.notes.summary().questions.length, 1);
  await f.api("POST", "/terminals/claude", { action: "ignore" });
  assert.deepEqual(f.notes.summary().questions, []);
  assert.equal(f.notes.view().ignored.length, 1);
  await f.api("POST", "/unignore", f.notes.view().ignored[0]);
  assert.equal(f.notes.summary().questions.length, 1);
});

test("the user's page writes, corrects, settles, undoes and removes", async (t) => {
  const f = await fixture(t);
  const { id } = await f.api("POST", "", { name: "데모" });
  await f.api("PUT", `/${id}/goal`, { goal: "목표", constraints: "조건" });
  let book = await f.api("POST", `/${id}/entries`, { kind: "fact", text: "사실" });
  assert.equal(book.entries[0].author.by, "user");
  book = await f.api("PATCH", `/${id}/entries/F1`, { text: "고친 사실", topic: "" });
  assert.equal(book.entries[0].text, "고친 사실");
  book = await f.api("POST", `/${id}/entries/F1/pin`, {});
  assert.equal(book.entries[0].pinned, true);
  book = await f.api("POST", `/${id}/entries/F1/archive`, {});
  assert.ok(book.entries[0].archived);
  book = await f.api("POST", `/${id}/undo`, { revision: book.revision });
  assert.equal(book.entries[0].archived, undefined);
  assert.match((await f.api("POST", `/${id}/entries/F1/constructor`, {})).error, /알 수 없는/);
  assert.match((await f.api("GET", "/none")).error, /찾지 못했습니다/);
  // A debate or a lab leaves its conclusion on the board of its folder's project.
  f.notes.store.link(id, { hostId: "gpu", path: "/srv/demo" });
  f.notes.conclude("gpu", "/srv/demo/sub", { title: "토론 결론: 주제", text: "이렇게 한다", source: "토론" });
  assert.equal(f.notes.store.get(id).entries.at(-1)?.author.title, "토론");
  assert.match(f.notes.discussion("gpu", "/srv/demo"), /이렇게 한다/);
  assert.equal(f.notes.discussion("two", "/srv/demo"), "");
  await f.api("DELETE", `/${id}`);
  assert.equal(f.notes.store.list().length, 0);
});

/** The service alone, without the hooks in front of it. */
async function core(t: TestContext, options: { saved?: string; backup?: string } = {}) {
  const parent = resolve(".cache/notes-tests");
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, "core-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateFile = join(dir, "state.json");
  if (options.backup !== undefined) {
    await mkdir(join(dir, "backup"));
    await writeFile(join(dir, "backup", "state.json"), options.backup);
  }
  if (options.saved !== undefined) await writeFile(stateFile, options.saved);
  let now = Date.UTC(2026, 0, 5, 3);
  /** Each server's address, by its id in Harbor. */
  const hosts: Record<string, string> = { gpu: "gpu.example", two: "two.example" };
  const tab = (id: string, hostId = "gpu") =>
    ({ id, hostId, title: `탭 ${id}`, cwd: "/srv/demo", exited: false, agentKind: "claude", agentSessionId: `s-${id}` }) as TerminalInfo;
  const f = {
    dir,
    stateFile,
    hosts,
    terminals: [tab("t1"), tab("t2", "two")],
    probe: async (): Promise<NoteFolderProbe> => ({ root: "/srv/demo", home: "/home/demo" }),
    exists: async (): Promise<"found" | "missing" | undefined> => "found",
    changed: () => {},
    tick: (ms: number) => (now += ms),
    now: () => now,
    make: () =>
      new Notes(dir, {
        terminals: () => f.terminals,
        host: (id) => (hosts[id] ? { id, name: `서버 ${id}`, kind: "ssh", address: hosts[id], port: 22, username: "demo" } : undefined),
        probe: () => f.probe(),
        exists: () => f.exists(),
        changed: () => f.changed(),
        clock: () => now,
      }),
    notes: undefined as unknown as Notes,
    project(name = "데모", hostId = "gpu", path = "/srv/demo") {
      const { id } = f.notes.store.createProject(name);
      f.notes.store.link(id, { hostId, path });
      return id;
    },
    read: async () => JSON.parse(await readFile(stateFile, "utf8")),
    item: (id: string, project: string, extra: object = {}) => ({
      id: `line-${id.padStart(4, "0")}`, project, at: now, action: "add",
      host: noteHostKey("gpu"), terminal: "", ...extra,
    }),
  };
  f.notes = f.make();
  return f;
}
const nobody = () => undefined;

test("what a hook causes is written by the next sweep, and a failed save is tried again", async (t) => {
  const f = await core(t);
  const id = f.project();
  await rm(f.stateFile, { force: true });
  f.notes.started("t1", "s-t1", { cwd: "/srv/demo" });
  assert.match(f.notes.prompt("t1", "s-t1"), /Harbor 노트/);
  f.notes.listed("t1");
  assert.equal(existsSync(f.stateFile), false, "no hook writes");
  // A folder in its place: the file cannot be written.
  await mkdir(f.stateFile);
  t.mock.method(console, "warn", () => {});
  f.notes.sweep();
  assert.throws(
    () => f.notes.configure({ remind: false, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" }),
    (error: { status?: unknown }) => typeof error.status !== "number",
  );
  await rm(f.stateFile, { recursive: true });
  f.notes.sweep();
  const saved = await f.read();
  assert.equal(saved.sessions["s-t1"].seen[id], f.notes.store.get(id).revision);
  assert.deepEqual(saved.tools, ["t1"]);
  assert.equal(saved.settings.remind, false);
  // Nothing changed, nothing written.
  await rm(f.stateFile);
  f.notes.sweep();
  assert.equal(existsSync(f.stateFile), false);
  f.notes.prompt("t1", "s-t1");
  f.notes.close();
  assert.equal(existsSync(f.stateFile), true);
});

test("settings saved before the journal keep their choices", async (t) => {
  const before = { remind: false, tidy: false, tidyProvider: "codex" };
  for (const [tidyHour, nightAt] of [[3, 23 * 60 + 50], [5, 5 * 60], [0, 0]]) {
    const f = await core(t, { saved: JSON.stringify({ version: 1, settings: { ...before, tidyHour } }) });
    assert.deepEqual(
      f.notes.settings,
      { ...before, journal: true, nightAt },
      "three in the morning was only the default; another hour was chosen",
    );
  }
});

test("odd values in the saved state cost only themselves", async (t) => {
  const f = await core(t, {
    saved: JSON.stringify({
      version: 1,
      settings: { remind: "x" },
      ignored: [{ hostId: "gpu", path: "/a" }, 7],
      sessions: { good: { hostId: "gpu", chosen: null, seen: { a: 1, b: "x" }, at: 5 }, bad: 3 },
      tools: "none",
      copies: { gpu: { files: { "notes.py": "h", x: 1 }, syncedAt: 9 } },
      imported: ["one", 2],
      tidied: { a: 5 },
    }),
  });
  f.notes.unignore({ hostId: "gpu", path: "/none" });
  const saved = await f.read();
  assert.deepEqual(saved.ignored, [{ hostId: "gpu", path: "/a" }]);
  assert.deepEqual(saved.sessions, { good: { hostId: "gpu", chosen: null, seen: { a: 1 }, joined: [], at: 5 } });
  assert.deepEqual(saved.copies, { gpu: { files: { "notes.py": "h" }, syncedAt: 9 } });
  assert.deepEqual(saved.imported, ["one"]);
  assert.equal(f.notes.settings.remind, true);
  assert.deepEqual(f.notes.problems(), []);
});

test("a damaged state file goes back to its backup, and the backup is an hour old at most", async (t) => {
  const f = await core(t);
  f.terminals[0].cwd = "/a";
  await f.notes.answer("t1", { action: "session", notebookId: null });
  const backup = join(f.dir, "backup", "state.json");
  const chosen = async () => JSON.parse(await readFile(backup, "utf8")).sessions["s-t1"].chosen;
  f.notes.unignore({ hostId: "gpu", path: "/none" });
  assert.equal(await chosen(), null);
  await f.notes.answer("t1", { action: "folder" });
  f.notes.unignore({ hostId: "gpu", path: "/none" });
  assert.equal(await chosen(), null, "not again within the hour");
  f.tick(61 * MINUTE);
  f.notes.unignore({ hostId: "gpu", path: "/none" });
  assert.equal(await chosen(), undefined);

  t.mock.method(console, "warn", () => {});
  await writeFile(f.stateFile, '{"version":1,"sess');
  await writeFile(backup, JSON.stringify({ version: 1, sessions: { "s-t1": { hostId: "gpu", chosen: null, at: 1 } } }));
  const again = f.make();
  assert.equal(again.summary().chosen.t1, null);
  assert.deepEqual(again.problems().map((p) => [p.id, p.restored]), [["state", true]]);
  assert.ok((await readdir(f.dir)).some((name) => name.startsWith("state.json.unreadable-")));
  assert.equal((await f.read()).sessions["s-t1"].chosen, null, "a stop before the next sweep loses nothing");
  again.dismissProblem("state");
  assert.deepEqual(again.summary().problems, []);

  // A backup that cannot be read now may be fine: nothing takes its place.
  await writeFile(f.stateFile, "{");
  await rm(backup);
  await mkdir(backup);
  const locked = f.make();
  assert.deepEqual(locked.problems().map((p) => [p.id, p.restored]), [["state", undefined]]);
  locked.prompt("t1", "s-t1");
  locked.close();
  assert.equal(await readFile(f.stateFile, "utf8"), "{");
});

test("a state file that is newer or cannot be read is left alone", async (t) => {
  t.mock.method(console, "warn", () => {});
  const newer = JSON.stringify({ version: 2, sessions: { a: 1 } });
  const f = await core(t, { saved: newer });
  assert.deepEqual(f.notes.summary().problems.map((p) => [p.id, p.restored]), [["state", undefined]]);
  f.notes.configure({ remind: false, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" });
  f.notes.close();
  assert.equal(await readFile(f.stateFile, "utf8"), newer);
  await rm(f.stateFile);
  await mkdir(f.stateFile);
  const locked = f.make();
  assert.equal(locked.problems()[0].id, "state");
  locked.prompt("t1", "s-t1");
  locked.close();
  assert.ok((await stat(f.stateFile)).isDirectory());
});

test("open conversations and the user's choices outlive a thousand newer conversations", async (t) => {
  const f = await core(t);
  await f.notes.answer("t1", { action: "session", notebookId: null });
  f.notes.started("t2", "s-t2");
  f.notes.close();
  const saved = await f.read();
  saved.sessions.closed = { hostId: "gpu", chosen: null, at: 1 };
  for (let i = 0; i < 1100; i++) saved.sessions[`new-${i}`] = { hostId: "gpu", at: f.now() + i };
  await writeFile(f.stateFile, JSON.stringify(saved));
  f.notes = f.make();
  f.notes.unignore({ hostId: "gpu", path: "/none" });
  const { sessions } = await f.read();
  assert.equal(Object.keys(sessions).length, 1000);
  assert.equal(sessions["s-t1"].chosen, null);
  assert.ok(sessions["s-t2"], "open");
  assert.equal(sessions.closed.chosen, null);
  assert.ok(sessions["new-1099"] && !sessions["new-0"]);
});

test("a deleted project gives a conversation back to its folder, an unreadable one means no notes", async (t) => {
  const f = await core(t);
  const folder = f.project(),
    other = f.project("다른 것", "two", "/x");
  await f.notes.answer("t1", { action: "session", notebookId: other });
  assert.equal(f.notes.summary().terminals.t1, other);
  f.notes.store.remove(other);
  assert.equal(f.notes.summary().terminals.t1, folder);
  assert.deepEqual(f.notes.summary().chosen, {});
  assert.deepEqual(f.notes.copyTerminals("gpu"), [{ id: "t1", chosen: undefined }]);

  const third = f.project("셋째", "two", "/y");
  await f.notes.answer("t1", { action: "session", notebookId: third });
  f.notes.close();
  await writeFile(join(f.dir, `${third}.json`), JSON.stringify({ id: third, name: "셋째" }));
  t.mock.method(console, "warn", () => {});
  const again = f.make();
  assert.equal(again.summary().terminals.t1, undefined);
  assert.equal(again.summary().chosen.t1, third);
  assert.equal(again.prompt("t1", "s-t1"), "");
  assert.deepEqual(again.held(), [third]);
  assert.deepEqual(again.copyTerminals("gpu"), [{ id: "t1", chosen: third }]);
  assert.deepEqual(again.questions().map((q) => q.terminalId), ["t2"]);
  await assert.rejects(again.call("t1", "harbor_notes_read", {}), /읽지 못합니다/);
});

test("while an inner project cannot be read, its conversations do not write into the one around it", async (t) => {
  const f = await core(t);
  const outer = f.project("바깥", "gpu", "/srv"),
    inner = f.project("안쪽");
  const labs = [{ id: "lab", hostId: "gpu", cwd: "/srv/demo", title: "안쪽 연구", text: "결과" }];
  const file = join(f.dir, `${inner}.json`),
    good = await readFile(file, "utf8");
  await writeFile(file, JSON.stringify({ id: inner, name: "안쪽", version: 2 }));
  t.mock.method(console, "warn", () => {});
  // Harbor stopped right after the folders were linked.
  f.notes = f.make();
  f.notes.shareLabs([]);
  assert.equal(f.notes.prompt("t1", "s-t1"), "");
  assert.equal(f.notes.discussion("gpu", "/srv/demo"), "");
  await assert.rejects(f.notes.call("t1", "harbor_notes_add", { kind: "fact", text: "안쪽 사실" }), /읽지 못합니다/);
  assert.deepEqual(f.notes.questions().map((q) => q.terminalId), ["t2"]);
  f.notes.shareLabs(labs);
  f.notes.close();
  await writeFile(file, good);
  f.notes = f.make();
  f.notes.shareLabs(labs);
  assert.deepEqual([outer, inner].map((id) => f.notes.store.get(id).entries.length), [0, 1]);
  assert.equal(f.notes.summary().terminals.t1, inner);
});

test("the project around one that cannot be read does not take over, also when the state cannot be read", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const held of [false, true]) {
    const f = await core(t);
    const outer = f.project("바깥", "gpu", "/srv"),
      inner = f.project("안쪽");
    const file = join(f.dir, `${inner}.json`);
    f.notes.close();
    const state = JSON.parse(await readFile(f.stateFile, "utf8"));
    await writeFile(file, JSON.stringify({ id: inner, name: "안쪽", version: 2 }));
    if (held) {
      await mkdir(join(f.dir, "backup"), { recursive: true });
      await writeFile(join(f.dir, "backup", "state.json"), JSON.stringify(state));
      await rm(f.stateFile);
      await mkdir(f.stateFile);
    } else await writeFile(f.stateFile, JSON.stringify({ ...state, version: 2 }));
    f.notes = f.make();
    assert.equal(f.notes.prompt("t1", "s-t1"), "");
    await assert.rejects(f.notes.call("t1", "harbor_notes_add", { kind: "fact", text: "안쪽 사실" }), /읽지 못합니다/);
    assert.deepEqual(f.notes.store.get(outer).entries, []);
  }
});

test("notes that have nowhere to be kept say so", () => {
  const notes = new Notes(undefined, { terminals: () => [], host: () => undefined, probe: async () => ({}), exists: async () => undefined }, "저장되지 않습니다");
  assert.deepEqual(notes.problems(), [{ id: "state", text: "저장되지 않습니다" }]);
  assert.deepEqual(notes.summary().problems, notes.problems());
});

test("a conversation gets the notes whole again after they went back to a backup", async (t) => {
  const f = await core(t);
  const id = f.project(),
    file = join(f.dir, `${id}.json`);
  const fact = (text: string) => f.notes.store.add(id, { kind: "fact", text }, { by: "user" });
  fact("처음 사실");
  const old = await readFile(file, "utf8");
  for (const text of ["둘", "셋", "넷"]) fact(text);
  f.terminals[1].hostId = "gpu";
  for (const tab of ["t1", "t2"]) assert.match(f.notes.prompt(tab, `s-${tab}`), /넷/);
  f.notes.close();
  await writeFile(file, "{");
  await writeFile(join(f.dir, "backup", `${id}.json`), old);
  t.mock.method(console, "warn", () => {});
  f.notes = f.make();
  f.notes.store.describe(id, "새 목표", "");
  assert.match(f.notes.prompt("t1", "s-t1"), /새 목표[^]*처음 사실/);
  assert.equal(f.notes.prompt("t1", "s-t1"), "", "once");
  // The other one speaks when there are as many changes as it had seen.
  for (const text of ["다섯", "여섯", "일곱"]) fact(text);
  assert.match(f.notes.prompt("t2", "s-t2"), /새 목표[^]*다섯/);
  // A file the user put back by hand is behind as well.
  f.notes.close();
  await writeFile(file, old);
  f.notes = f.make();
  f.notes.store.describe(id, "다른 목표", "");
  assert.match(f.notes.prompt("t2", "s-t2"), /다른 목표/);
});

test("a notebook that goes back to its backup while Harbor runs is read whole again as well", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const dismissed of [false, true]) {
    const f = await core(t);
    const id = f.project(),
      file = join(f.dir, `${id}.json`);
    const fact = (text: string) => f.notes.store.add(id, { kind: "fact", text }, { by: "user" });
    const old = await readFile(file, "utf8");
    fact("하나");
    assert.match(f.notes.prompt("t1", "s-t1"), /하나/);
    f.notes.close();
    // A folder in its place: it cannot be read yet, and then it is damaged.
    await rm(file);
    await mkdir(file);
    await mkdir(join(f.dir, "backup"), { recursive: true });
    await writeFile(join(f.dir, "backup", `${id}.json`), old);
    f.notes = f.make();
    await rm(file, { recursive: true });
    await writeFile(file, "{");
    f.tick(2 * MINUTE);
    if (dismissed) f.notes.dismissProblem(id);
    else f.notes.sweep();
    fact("둘");
    assert.match(f.notes.prompt("t1", "s-t1"), /^\[Harbor 노트 · 데모\][^]*둘/);
    // Another message that is confirmed says nothing about this notebook.
    f.notes.dismissProblem("another");
    f.tick(2 * MINUTE);
    f.notes.sweep();
    assert.equal(f.notes.prompt("t1", "s-t1"), "");
  }
});

test("a conversation that could only read is told how to write once it can", async (t) => {
  const f = await core(t);
  f.project();
  assert.match(f.notes.prompt("t1", "s-t1"), /can only read/);
  assert.equal(f.notes.prompt("t1", "s-t1"), "");
  f.notes.listed("t1");
  assert.match(f.notes.prompt("t1", "s-t1"), /harbor_notes_add[^]*joins these notes for the first time/);
  assert.equal(f.notes.prompt("t1", "s-t1"), "");
});

test("notes that find too little room come whole with the next prompt", async (t) => {
  const f = await core(t);
  const id = f.project();
  assert.equal(f.notes.prompt("t1", "s-t1", undefined, 599), "", "also where the shortest text would fit");
  f.notes.listed("t1");
  const fact = (text: string) => f.notes.store.add(id, { kind: "fact", text }, { by: "user" });
  for (let i = 0; i < 40; i++) fact(`${i}번 사실 ` + "가".repeat(200));
  // Cut that short it would leave out most of them, and still count as read.
  for (const room of [-5, 1000, 4000]) assert.equal(f.notes.prompt("t1", "s-t1", undefined, room), "");
  const first = f.notes.tool("t1", "s-t1", "Read", 5000);
  assert.ok(first.length > 3500 && first.length <= 5000, String(first.length));
  assert.match(first, /joins these notes for the first time/);
  assert.equal(f.notes.tool("t1", "s-t1", "Read"), "", "once");
  // The changes of three notebooks share the room.
  const server = f.notes.store.host("gpu", "서버").id,
    common = f.notes.store.common().id;
  for (const book of [id, server, common])
    for (let i = 0; i < 9; i++) f.notes.store.add(book, { kind: "fact", text: `새 사실 ${i} ` + "나".repeat(200) }, { by: "user" });
  assert.equal(f.notes.prompt("t1", "s-t1", undefined, 599), "");
  f.tick(6 * MINUTE);
  assert.equal(f.notes.tool("t1", "s-t1", "Read", 599), "");
  const some = f.notes.tool("t1", "s-t1", "Read", 3000);
  assert.ok(some.length > 1000 && some.length <= 3000);
  assert.match(some, /바뀌었습니다 · 데모/);
  assert.doesNotMatch(some, /바뀌었습니다 · 공통/);
  assert.match(f.notes.prompt("t1", "s-t1"), /^\[Harbor 노트가 바뀌었습니다 · 공통/, "only what was left out");
});

test("without a project nothing is told, written or created, also when server and common notes exist", async (t) => {
  const f = await core(t);
  f.notes.store.add(f.notes.store.common().id, { kind: "fact", text: "공통 사실" }, { by: "user" });
  f.notes.store.add(f.notes.store.host("gpu", "서버").id, { kind: "fact", text: "GPU 두 장" }, { by: "user" });
  assert.equal(f.notes.prompt("t1", "s-t1"), "");
  assert.equal(f.notes.discussion("gpu", "/srv/demo"), "");
  for (const scope of ["project", "server", "common"])
    await assert.rejects(f.notes.call("t1", "harbor_notes_read", { scope }), /연결되지 않아/);
  await assert.rejects(f.notes.call("t1", "harbor_notes_add", { kind: "fact", text: "x", scope: "server" }), /연결되지 않아/);
  f.project();
  assert.match(f.notes.prompt("t1", "s-t1"), /공통 사실/);
  assert.match(f.notes.discussion("gpu", "/srv/demo"), /GPU 두 장/);
  await f.notes.answer("t1", { action: "session", notebookId: null });
  await assert.rejects(f.notes.call("t1", "harbor_notes_read", { scope: "common" }), /쓰지 않도록 골랐습니다/);
  // Notes that do not exist are empty, and reading does not create them.
  const g = await core(t);
  g.project();
  for (const scope of ["server", "common"])
    assert.equal(((await g.notes.call("t1", "harbor_notes_read", { scope })) as { text: string }).text, "(없음)");
  await assert.rejects(g.notes.call("t1", "harbor_notes_update", { id: "F1", text: "x", scope: "server" }), /노트가 없습니다/);
  assert.equal(g.notes.store.list().length, 1);
  for (const { description } of noteTools) assert.ok(description.startsWith('Only for a conversation that was given a text starting with "[Harbor 노트 ·"'));
});

test("the folder to link is looked at when it is needed, and a home folder never takes everything in it", async (t) => {
  const f = await core(t);
  let looks = 0;
  f.terminals[0].cwd = "/srv/demo/src";
  f.probe = async () => (looks++, { root: "/srv/demo", home: "/home/demo" });
  assert.deepEqual(f.notes.questions().map((q) => q.path), ["/srv/demo/src", "/srv/demo"]);
  assert.equal(looks, 0, "the list never looks");
  // Right after a restart the answer still links the Git root.
  const [place] = await Promise.all([f.notes.place("t1"), f.notes.answer("t1", { action: "create", name: "데모" })]);
  assert.deepEqual(place, { hostId: "gpu", path: "/srv/demo" });
  assert.equal(looks, 1, "shared while it is on its way");
  assert.equal(f.notes.store.list()[0].folders[0].path, "/srv/demo");
  f.tick(6 * MINUTE);
  await f.notes.place("t1");
  assert.equal(looks, 2);

  // A repository in the home folder, or an unreachable server.
  f.terminals[1].cwd = "/home/demo";
  f.probe = async () => ({ root: "/home/demo", home: "/home/demo" });
  assert.deepEqual(await f.notes.place("t2"), { hostId: "two", path: "/home/demo", home: true });
  f.probe = async () => { throw new Error("offline"); };
  for (const [cwd, home] of [["/home/x", true], ["/root", true], ["/Users/x", true], ["C:\\Users\\x", true], ["/home/x/work", undefined], ["D:\\work", undefined]] as const) {
    f.terminals[1].cwd = cwd;
    const found = await f.notes.place("t2");
    assert.deepEqual([found.path, found.home], [cwd, home]);
  }
  f.terminals[1].cwd = "/home/x";
  await f.notes.answer("t2", { action: "ignore" });
  assert.deepEqual(f.notes.view().ignored, [{ hostId: "two", path: "/home/x", exact: true }]);
  f.terminals[1].cwd = "~";
  await assert.rejects(f.notes.place("t2"), /아직 확인하지 못했습니다/);
});

test("a project whose folder could not be linked does not refuse its name to the next try", async (t) => {
  const f = await core(t);
  const full = () => { throw new Error("disk"); };
  const link = t.mock.method(f.notes.store, "link", full);
  await assert.rejects(f.notes.answer("t1", { action: "create", name: "데모" }), /disk/);
  assert.deepEqual(f.notes.store.list(), []);
  link.mock.restore();
  // Once it is linked, only the next sweep is left to do.
  t.mock.method(console, "warn", () => {});
  await mkdir(f.stateFile);
  await f.notes.answer("t1", { action: "create", name: "데모" });
  assert.equal(f.notes.summary().terminals.t1, f.notes.store.list()[0].id);
});

test("a server that does not answer holds the choice up for five seconds at most", async (t) => {
  const f = await core(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.probe = () => new Promise(() => {});
  const place = f.notes.place("t1");
  t.mock.timers.tick(5000);
  assert.deepEqual(await place, { hostId: "gpu", path: "/srv/demo" });
});

test("evidence is kept as a path that works from anywhere, and looking for it never fails a call", async (t) => {
  const f = await core(t);
  const id = f.project();
  const paths = async (evidence: string[]) => {
    const { saved } = (await f.notes.call("t1", "harbor_notes_add", { kind: "fact", text: `사실 ${evidence}`, evidence })) as { saved: string };
    return f.notes.store.get(id).entries.find((e) => e.id === saved)!.evidence!.map((e) => e.path);
  };
  assert.deepEqual(await paths(["out/a.json", "../b.json", "/c.json", "~/d.json"]), ["/srv/demo/out/a.json", "/srv/b.json", "/c.json", "~/d.json"]);
  await f.notes.call("t1", "harbor_notes_update", { id: "F1", evidence: ["e.json"] });
  assert.equal(f.notes.store.get(id).entries[0].evidence![0].path, "/srv/demo/e.json");
  f.notes.store.link(id, { hostId: "gpu", path: "D:\\work" });
  f.terminals[0].cwd = "D:\\work";
  assert.deepEqual(await paths(["out/f.json"]), ["D:\\work\\out\\f.json"]);
  t.mock.method(f.notes.store, "evidence", () => { throw new Error("disk"); });
  assert.deepEqual(await paths(["g.json"]), ["D:\\work\\g.json"]);
  f.exists = () => { throw new Error("gone"); };
  assert.deepEqual(await paths(["h.json"]), ["D:\\work\\h.json"]);
});

test("fields a line has no place for are named, never dropped in silence", async (t) => {
  const f = await core(t);
  const id = f.project();
  const line = { kind: "fact", text: "정확도를 다시 쟀다", result: "93%", reason: "", metrics: [] };
  const saved = (await f.notes.call("t1", "harbor_notes_add", line)) as { saved: string; notSaved: string[]; notSavedNote: string };
  assert.deepEqual([saved.saved, saved.notSaved], ["F1", ["result"]]);
  assert.match(saved.notSavedNote, /harbor_notes_update/);
  const plain = await f.notes.call("t1", "harbor_notes_add", { kind: "fact", text: "다른 사실", topic: "주제" });
  assert.equal((plain as { notSaved?: string[] }).notSaved, undefined);
  await assert.rejects(f.notes.call("t1", "harbor_notes_update", { id: "F1", archive: true, reason: "틀림", text: "맞는 내용" }), /reason만/);
  assert.equal(f.notes.store.get(id).entries[0].archived, undefined);
  // On a server nobody would hear it, so the user gets the whole line.
  await f.notes.receive("gpu", [f.item("1", id, { note: { ...line, text: "서버에서 쟀다" } })], nobody);
  assert.match(f.notes.view().rejected[0].text, /서버에서 쟀다[^]*결과: 93%/);
  assert.match(f.notes.view().rejected[0].reason, /사실에는 없는 칸.*결과/);
});

test("a server's batch is merged once, only into projects it has, and refusals keep every field", async (t) => {
  const f = await core(t);
  const id = f.project(),
    foreign = f.project("남의 것", "two", "/x");
  const receive = (...items: unknown[]) => f.notes.receive("gpu", items, nobody);
  const fact = f.item("1", id, { note: { kind: "fact", text: "하나", disagreesWith: ["F9"] }, cwd: 5, host: {} });
  const post = f.item("2", id, { note: { kind: "post", text: "답", replyTo: "B7" } });
  assert.deepEqual(await receive(fact, post), { done: [fact.id, post.id], left: [] });
  assert.deepEqual(await receive(fact, post), { done: [fact.id, post.id], left: [] });
  const [first, second] = f.notes.store.get(id).entries;
  assert.equal(f.notes.store.get(id).entries.length, 2);
  assert.equal(first.conflicts, undefined);
  assert.equal(second.replyTo, undefined);
  const known = f.item("3", id, { note: { kind: "fact", text: "둘", disagreesWith: ["f1", "B1", " F1"] } });
  await receive(known);
  assert.deepEqual(f.notes.store.get(id).entries[2].conflicts, ["F1"]);

  const key = "sk-" + "a".repeat(30);
  await receive(
    f.item("4", foreign, {
      note: {
        kind: "trial", text: `시도 ${key}`, outcome: "dropped", result: "나쁨", reason: "느림",
        metrics: [{ name: "정확도", value: 5, unit: "%" }], evidence: ["/r.json"],
      },
    }),
    { id: "line-0005", broken: '{"note": 반쪽' },
  );
  const [broken, refused] = f.notes.view().rejected;
  assert.equal(f.notes.store.get(foreign).entries.length, 0);
  assert.equal(broken.text, '{"note": 반쪽');
  for (const part of ["내용: 시도 (가린 내용)", "구분: 버림", "결과: 나쁨", "이유: 느림", "숫자: 정확도 5%", "근거: /r.json"])
    assert.ok(refused.text.includes(part), part);
  // What was put away stays in the archive and is not shown as lost.
  f.notes.store.archive(id, ["F1"], { by: "user" });
  assert.equal((await receive(f.item("6", id, { note: { kind: "fact", text: "하나" } }))).done.length, 1);
  assert.equal(f.notes.view().rejected.length, 2);

  // A full list leaves the rest on the server.
  await receive(...Array.from({ length: 198 }, (_, i) => ({ id: `full-${i}`.padEnd(9, "x"), broken: "x" })));
  assert.deepEqual(await receive({ id: "one-more-1", broken: "x" }), { done: [], left: ["one-more-1"] });
  f.notes.dismissAll();
  assert.deepEqual((await f.read()).rejected, []);
  assert.deepEqual(await receive({ id: "one-more-1", broken: "x" }), { done: ["one-more-1"], left: [] });
});

test("a line in an unexpected shape, or known only in part, is shown whole", async (t) => {
  const f = await core(t);
  const id = f.project();
  const listed = async (item: object) => {
    f.notes.dismissAll();
    assert.equal((await f.notes.receive("gpu", [item], nobody)).done.length, 1);
    return f.notes.view().rejected[0]?.text || "";
  };
  const text = "손으로 쓴 줄";
  assert.match(await listed({ id: "line-hand1", project: id, kind: "fact", text }), /손으로 쓴 줄/);
  assert.match(await listed({ ...f.item("2", id), text }), /손으로 쓴 줄/);
  assert.match(await listed({ ...f.item("3", id, { note: { kind: "fact" } }), text: `${text} sk-${"a".repeat(30)}` }), /손으로 쓴 줄 \(가린 내용\)/);
  assert.match(await listed(f.item("4", id, { action: "remember" })), /remember/);
  assert.equal(await listed(f.item("5", "0000000000", { action: "done" })), "");
  // The archive has the text, but not the file it names.
  await f.notes.call("t1", "harbor_notes_add", { kind: "fact", text });
  f.notes.store.archive(id, ["F1"], { by: "user" });
  assert.equal(await listed(f.item("6", id, { note: { kind: "fact", text } })), "");
  assert.match(await listed(f.item("7", id, { note: { kind: "fact", text, evidence: ["/new.json"] } })), /\/new\.json/);
});

test("a run that cannot save its state leaves refused lines on the server", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = await core(t, { saved: JSON.stringify({ version: 2 }) });
  const id = f.project();
  const good = f.item("1", id, { note: { kind: "fact", text: "하나" } }),
    bad = f.item("2", id, { note: { kind: "trial", text: "이유 없음", outcome: "dropped" } }),
    chosen = f.item("3", f.project("손으로 고른 것", "two", "/x"), { note: { kind: "fact", text: "둘" } });
  assert.deepEqual(await f.notes.receive("gpu", [good, bad, chosen], nobody), { done: [good.id], left: [bad.id, chosen.id] });
  f.notes.store.archive(id, ["F1"], { by: "user" });
  const again = f.item("4", id, { note: { kind: "fact", text: "하나" } });
  assert.deepEqual((await f.notes.receive("gpu", [again], nobody)).done, [again.id], "the archive has it");
});

test("a server is asked until the lines it had to keep are taken", async (t) => {
  const f = await core(t);
  const id = f.project();
  const line = f.item("1", id, { note: { kind: "fact", text: "마지막 줄" } });
  await f.notes.receive("gpu", Array.from({ length: 200 }, (_, i) => ({ id: `full-${i}`.padEnd(9, "x"), broken: "x" })), nobody);
  f.notes.store.remove(id);
  assert.deepEqual((await f.notes.receive("gpu", [line], nobody)).left, [line.id]);
  f.notes.copyDone("gpu", {});
  f.notes.close();
  f.notes = f.make();
  assert.deepEqual(f.notes.copyHosts(), ["gpu"]);
  f.notes.dismissAll();
  assert.deepEqual((await f.notes.receive("gpu", [line], nobody)).done, [line.id]);
  f.tick(10 * MINUTE);
  f.notes.copyDone("gpu", {});
  assert.deepEqual(f.notes.copyHosts(), []);
});

test("a long batch lets the windows work, and its files are looked for afterwards, one at a time", async (t) => {
  const f = await core(t);
  const id = f.project();
  let turns = 0,
    open = 0,
    looks = 0;
  const entries = () => f.notes.store.get(id).entries;
  f.exists = async () => {
    assert.equal(entries().length, 25, "after the last line");
    assert.equal(++open, 1);
    await new Promise((done) => setImmediate(done));
    open--;
    looks++;
    return "found";
  };
  let beat = setImmediate(function next() {
    turns++;
    beat = setImmediate(next);
  });
  t.after(() => clearImmediate(beat));
  await f.notes.receive(
    "gpu",
    Array.from({ length: 25 }, (_, i) => f.item(String(i), id, { cwd: "/srv/demo", note: { kind: "fact", text: `사실 ${i}`, evidence: ["a.json", "b.json"] } })),
    nobody,
  );
  assert.ok(turns >= 2);
  while (looks < 50 && turns < 5000) await new Promise((done) => setImmediate(done));
  assert.ok(entries().every((e) => e.evidence!.every((file) => file.state === "found")));
});

test("an unreadable notebook's lines wait, a full disk acknowledges nothing", async (t) => {
  const f = await core(t);
  const id = f.project();
  const items = [f.item("1", id, { note: { kind: "fact", text: "하나" } }), f.item("2", id, { note: { kind: "fact", text: "둘" } })];
  const add = f.notes.store.add.bind(f.notes.store);
  const full = t.mock.method(f.notes.store, "add", (...args: Parameters<typeof add>) => {
    if (args[1].text === "둘") throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return add(...args);
  });
  await assert.rejects(f.notes.receive("gpu", items, nobody), /full/);
  assert.deepEqual(f.notes.view().rejected, []);
  full.mock.restore();
  assert.equal((await f.notes.receive("gpu", items, nobody)).done.length, 2);
  assert.equal(f.notes.store.get(id).entries.length, 2);
  f.notes.copyDone("gpu", {}, { received: true });
  assert.equal((await f.read()).imported.length, 2);

  await writeFile(join(f.dir, `${id}.json`), "{");
  await rm(join(f.dir, "backup"), { recursive: true, force: true });
  t.mock.method(console, "warn", () => {});
  const held = f.make();
  const waiting = f.item("3", id, { note: { kind: "fact", text: "셋" } });
  assert.deepEqual(await held.receive("gpu", [waiting], nobody), { done: [], left: [waiting.id] });
});

test("work marked on a server belongs to its tab, its key or the server", async (t) => {
  const f = await core(t);
  const id = f.project();
  const receive = (...items: unknown[]) => f.notes.receive("gpu", items, (hash) => (hash === "tab" ? f.terminals[0] : undefined));
  const work = () => f.notes.store.get(id).work.map((w) => w.text);
  const start = (n: string, text: string, terminal?: string, extra = {}) => f.item(n, id, { action: "work", note: { text }, terminal, ...extra });
  await receive(start("1", "탭의 일", "tab"), start("2", "모르는 탭", "other"), start("3", "그냥"));
  assert.deepEqual(work(), ["탭의 일", "모르는 탭", "그냥"]);
  assert.equal((await receive(start("4", "옛날 일", "old", { at: f.now() - 25 * 60 * MINUTE }))).done.length, 1);
  assert.equal(work().length, 3);
  await receive(start("5", "모르는 탭의 다음 일", "other"));
  assert.deepEqual(work(), ["탭의 일", "그냥", "모르는 탭의 다음 일"]);
  await receive(f.item("6", id, { action: "done", terminal: "other" }));
  assert.deepEqual(work(), ["탭의 일", "그냥"]);
  await receive(f.item("7", id, { action: "done", terminal: "" }));
  assert.deepEqual(work(), ["탭의 일"]);
  await receive(f.item("8", id, { action: "done", terminal: "tab" }));
  assert.deepEqual(work(), []);
  // A mark whose project is gone holds nothing worth keeping.
  await receive(f.item("9", "0000000000", { action: "done" }));
  assert.deepEqual(f.notes.view().rejected, []);
});

test("one failing notebook does not stop the upkeep of the others", async (t) => {
  const f = await core(t);
  const [a, b] = [f.project(), f.project("둘째", "two", "/y")];
  for (const id of [a, b]) f.notes.store.startWork(id, "일", { by: "agent" });
  const end = f.notes.store.endWork.bind(f.notes.store);
  let tries = 0;
  t.mock.method(f.notes.store, "endWork", (...args: Parameters<typeof end>) => {
    if (args[0] === a && ++tries < 2) throw new Error("disk");
    return end(...args);
  });
  f.tick(25 * 60 * MINUTE);
  f.notes.sweep();
  assert.deepEqual([a, b].map((id) => f.notes.store.get(id).work.length), [1, 0]);
  f.notes.sweep();
  assert.equal(tries, 1, "it rests a minute");
  f.tick(MINUTE);
  f.notes.sweep();
  assert.equal(f.notes.store.get(a).work.length, 0);
  t.mock.method(f.notes.store, "retry", () => { throw new Error("disk"); });
  t.mock.method(console, "warn", () => {});
  assert.doesNotThrow(() => f.notes.sweep());
});

test("the tidy-up is told what was said since it last read, the oldest first", async (t) => {
  const f = await core(t);
  const id = f.project();
  f.terminals[1].hostId = "gpu";
  const waiting = () => f.notes.unread(id).map((c) => c.sessionId);
  f.notes.prompt("t2", "s-t2");
  f.tick(MINUTE);
  f.notes.prompt("t1", "s-t1");
  f.notes.started("t1", "s-new", { cwd: "/srv/demo" });
  assert.deepEqual(waiting(), ["s-t2", "s-t1"], "one only opened said nothing");
  const report = { at: f.now(), notebookId: id, ok: true, added: 0, merged: 0, retired: 0, skipped: 0 };
  assert.equal(f.notes.changedSinceTidy(id), false);
  f.notes.store.add(id, { kind: "fact", text: "사실" }, { by: "user" });
  assert.equal(f.notes.changedSinceTidy(id), true);
  const at = f.now();
  f.tick(MINUTE);
  // Its turn ended after the tidy-up had read it.
  f.notes.remind("t1", "s-t1");
  f.notes.tidied(id, report, [{ sessionId: "s-t2", last: "m9", at }, { sessionId: "s-t1", last: "m3", at }]);
  assert.equal((await f.read()).sessions["s-t2"].read, "m9", "a stop now does not read it again");
  assert.equal(f.notes.tidiedAt(id), f.now());
  assert.equal(f.notes.changedSinceTidy(id), false);
  assert.deepEqual(f.notes.unread(id), [{ sessionId: "s-t1", hostId: "gpu", provider: "claude", title: "탭 t1", read: "m3" }]);
  f.notes.close();
  f.notes = f.make();
  assert.deepEqual(waiting(), ["s-t1"]);
  await f.notes.answer("t1", { action: "session", notebookId: null });
  assert.deepEqual(waiting(), []);
  await f.notes.answer("t1", { action: "folder" });
  f.tick(8 * 24 * 60 * MINUTE);
  assert.deepEqual(waiting(), []);
});

test("a finished lab is shared once, also when Harbor stopped in between", async (t) => {
  const f = await core(t);
  const id = f.project();
  const lab = (name: string) => ({ id: name, hostId: "gpu", cwd: "/srv/demo", title: name, text: "결과\r\n둘째 줄" });
  const posts = () => f.notes.store.get(id).entries.map((e) => e.text.split("\n")[0]);
  f.notes.shareLabs([lab("old")]);
  assert.deepEqual(posts(), [], "labs from before the notes stay out");
  f.notes.flush();
  f.notes.shareLabs([lab("old"), lab("new")]);
  f.notes.shareLabs([lab("old"), lab("new")]);
  assert.deepEqual(posts(), ["공동 작업 결과: new"]);
  // Stopped before the state was written.
  f.notes = f.make();
  f.notes.shareLabs([lab("old"), lab("new")]);
  assert.deepEqual(posts(), ["공동 작업 결과: new"]);

  // A disk that fails for a moment only delays it.
  const add = t.mock.method(f.notes.store, "add", () => { throw new Error("disk"); });
  f.notes.shareLabs([lab("old"), lab("new"), lab("late")]);
  assert.throws(() => f.notes.conclude("gpu", "/srv/demo", { title: "토론", text: "결론", source: "토론" }), /disk/);
  add.mock.restore();
  f.notes.sweep();
  assert.equal(posts().length, 1, "it rests a minute");
  f.tick(MINUTE);
  f.notes.sweep();
  f.notes.sweep();
  assert.deepEqual(posts(), ["공동 작업 결과: new", "공동 작업 결과: late"]);
  // One the notes refuse is not tried for ever.
  f.notes.shareLabs([{ ...lab("secret"), text: "sk-" + "a".repeat(30) }]);
  f.notes.flush();
  assert.ok((await f.read()).labs.includes("secret"));
});

test("a conclusion cut inside an emoji is whole text, and is known the next time", async (t) => {
  const f = await core(t);
  const id = f.project();
  const input = { title: "토론 결론", text: "가".repeat(1799) + "🙂🙂", source: "토론" };
  const first = f.notes.conclude("gpu", "/srv/demo", input)!;
  assert.doesNotMatch(first.text, /\p{Cs}/u);
  assert.equal(f.notes.conclude("gpu", "/srv/demo", input)?.id, first.id);
  assert.equal(f.notes.store.get(id).entries.length, 1);
});

test("a window that cannot be told does not break the notes", async (t) => {
  const f = await core(t);
  const log = t.mock.method(console, "error", () => {});
  f.changed = () => { throw new Error("window"); };
  const id = f.project();
  assert.equal(f.notes.store.list()[0].id, id);
  assert.ok(log.mock.callCount() > 0);
});

test("the copy of a deleted server is given up through its other entry, until that is done", async (t) => {
  const f = await core(t);
  const id = f.project();
  f.hosts.two = f.hosts.gpu;
  const files = { "notes.py": "a", [`notes/${id}/NOTES.md`]: "b" },
    old = { ...files, "notes/index-2.json": "d" };
  f.notes.copyDone("gpu", { ...files, "notes/index-1.json": "c" });
  f.notes.copyDone("two", old);
  assert.deepEqual(f.notes.leftovers("gpu"), []);
  delete f.hosts.two;
  assert.deepEqual(f.notes.leftovers("gpu"), [{ hostId: "two", names: Object.keys(old) }]);
  f.notes.copyDone("gpu", files, { cleaned: ["two", "gpu"] });
  assert.deepEqual(f.notes.leftovers("gpu"), []);
  assert.deepEqual(f.notes.copied("gpu"), files);
});

test("a server hears nothing of another deleted one, and cannot write into its projects", async (t) => {
  const f = await core(t);
  const own = f.project(),
    secret = f.project("비밀", "two", "/x");
  f.notes.copyDone("gpu", { [`notes/${own}/NOTES.md`]: "a" });
  f.notes.copyDone("two", { [`notes/${secret}/NOTES.md`]: "b" });
  delete f.hosts.two;
  f.notes.store.unlink(secret, { hostId: "two", path: "/x" });
  const write = async (n: string, hostId: string) => {
    await f.notes.receive(hostId, [f.item(n, secret, { note: { kind: "fact", text: `${hostId}의 줄` } })], nobody);
    return f.notes.store.get(secret).entries.map((e) => e.text);
  };
  assert.deepEqual(f.notes.leftovers("gpu"), []);
  assert.deepEqual(await write("1", "gpu"), []);
  // The same server registered again takes its lines over.
  f.hosts.again = "two.example";
  assert.deepEqual(f.notes.leftovers("again").map((l) => l.hostId), ["two"]);
  assert.deepEqual(await write("2", "again"), ["again의 줄"]);
});

test("a result line is short, belongs to the conversation that wrote it, and is asked for once a turn", async (t) => {
  const results: { source: any; line: any }[] = [];
  const f = await fixture(t, results);
  const line = { title: "긴 문장 잘림", result: "끝까지 번역됩니다", outcome: "done" };
  await f.claude("SessionStart", { source: "startup" });
  // Without a project there is no line to give.
  assert.match((await f.tool("claude", "harbor_notes_result", line)).error, /연결되지 않아/);
  await f.api("POST", "/terminals/claude", { action: "create", name: "데모" });
  await f.rpc("claude", "tools/list");
  await f.claude("UserPromptSubmit", { prompt: "고쳐줘" });

  for (const wrong of [
    { ...line, result: "가".repeat(61) },
    { ...line, title: "가".repeat(41) },
    { ...line, outcome: "good" },
    { ...line, number: { name: "정확도", value: 90 } },
    { ...line, number: { name: "정확도", value: "높음", evidence: "out.json" } },
  ])
    assert.ok((await f.tool("claude", "harbor_notes_result", wrong)).error, JSON.stringify(wrong));
  assert.match((await f.tool("claude", "harbor_notes_result", { ...line, result: "password=hunter2hunter2" })).error, /비밀번호/);
  assert.deepEqual(results, []);

  for (let i = 0; i < 8; i++) await f.claude("PostToolUse", { tool_name: "Bash" });
  const reminder = await f.claude("Stop");
  assert.equal(reminder.decision, "block");
  assert.match(reminder.reason, /harbor_notes_result.*up to 40 characters.*up to 60.*harbor_notes_add/);
  const saved = await f.tool("claude", "harbor_notes_result", {
    ...line, number: { name: "잘린 문장", value: 0, baseline: 37, unit: "개", evidence: "out/check.json" },
  });
  assert.deepEqual(saved, { saved: true, project: "데모" });
  assert.deepEqual((results as any[]).map(({ source, line }) => [source.terminalId, source.sessionId, source.provider, line]), [
    ["claude", "s1", "claude", {
      title: line.title, text: line.result, outcome: "done",
      number: { name: "잘린 문장", value: 0, from: 37, unit: "개", evidence: "/srv/demo/out/check.json" },
    }],
  ]);
  assert.deepEqual(await f.claude("Stop"), {});

  // The next piece of work has its own line; what to note is not asked again.
  await f.claude("UserPromptSubmit", { prompt: "다른 것도" });
  for (let i = 0; i < 8; i++) await f.claude("PostToolUse", { tool_name: "Bash" });
  const again = await f.claude("Stop");
  assert.match(again.reason, /harbor_notes_result/);
  assert.doesNotMatch(again.reason, /harbor_notes_add/);
  // One written before the end is not asked for.
  await f.claude("UserPromptSubmit", { prompt: "또 다른 것도" });
  for (let i = 0; i < 8; i++) await f.claude("PostToolUse", { tool_name: "Bash" });
  await f.tool("claude", "harbor_notes_result", { ...line, outcome: "failed" });
  assert.deepEqual(await f.claude("Stop"), {});
});

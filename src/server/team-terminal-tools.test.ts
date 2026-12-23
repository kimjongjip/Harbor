import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { defaultTeamLimits, type Team, type TeamEvent, type TeamInput, type TeamMember } from "../shared/team.js";
import type { TerminalInfo } from "../shared/types.js";
import { AgentBridge } from "./agent-bridge.js";
import { createBridgeRouter } from "./bridge-router.js";
import { Mailbox } from "./mailbox.js";
import { Requests } from "./requests.js";
import type { ResearchLabs } from "./research-lab.js";
import { createTerminalTeams, terminalTeamTools } from "./team-terminal-tools.js";
import type { Teams } from "./teams.js";

const member = (id: string, name: string, more: Partial<TeamMember> = {}): TeamMember => ({
  id, name, role: "maker", job: "", duty: "", provider: "claude", animal: "cat", outfit: 0, state: "asleep",
  place: "own", cwd: `/copies/${id}`, turns: 0, workedMs: 0, tokens: { input: 0, cached: 0, output: 0 },
  joinedAt: 1, addedBy: "user", ...more,
});
const teamOf = (id: string, input: Partial<Team>): Team => ({
  id, title: "검색 빠르게", goal: "검색을 빠르게", hostId: "local", cwd: "/work/shop", access: "full", copies: true,
  status: "working", phase: "work", limits: defaultTeamLimits(), createdAt: 1, updatedAt: 1,
  members: [member("m1", "가온", { role: "leader" })],
  tasks: [], opinions: [], gatherings: [], questions: [], checks: [], usage: [], seq: 0, rev: 0, seen: 0,
  ...input,
});

function fixture() {
  const all = new Map<string, Team>();
  const created: TeamInput[] = [];
  const said: unknown[][] = [];
  const logs = new Map<string, TeamEvent[]>();
  let hold: Promise<void> | undefined;
  let refuse = "";
  const get = (id: string) => {
    const team = all.get(id);
    if (!team) throw Object.assign(new Error("팀을 찾을 수 없습니다."), { status: 404 });
    return team;
  };
  const teams = {
    list: () => ({
      revision: 1,
      teams: [...all.values()].map((t) => ({
        ...t, members: t.members.length, working: 0, tasksDone: 0, tasks: t.tasks.length, asking: [], crew: [],
        result: t.result?.text, unseen: 0,
      })),
    }),
    get,
    log: (id: string, { limit, kinds }: { limit: number; kinds: string[] }) => ({
      log: (logs.get(id) || []).filter((e) => kinds.includes(e.kind)).slice(-limit),
      more: false,
    }),
    create: async (input: TeamInput) => {
      created.push(input);
      await hold;
      if (refuse) throw new Error(refuse);
      const team = teamOf(`t${created.length}`, { goal: input.goal, title: input.title || "이름", hostId: input.hostId, cwd: input.cwd });
      all.set(team.id, team);
      return team;
    },
    say: (...args: unknown[]) => (said.push(args), get(args[0] as string)),
    control: (id: string, action: string) => Object.assign(get(id), { status: action === "pause" ? "paused" : "stopped" }),
  } as unknown as Teams;
  const terminals: TerminalInfo[] = [
    { id: "a", hostId: "local", title: "검색", cwd: "/work/shop", agentKind: "claude" } as TerminalInfo,
    { id: "b", hostId: "local", title: "다른 일", cwd: "/work/other", agentKind: "codex" } as TerminalInfo,
    { id: "s", hostId: "server", title: "서버", cwd: "/work/shop", agentKind: "codex" } as TerminalInfo,
  ];
  const projects: Record<string, string> = { "/work/shop": "p1", "/work/other": "p2", "/data/shop-copy": "p1" };
  const tools = createTerminalTeams({
    teams,
    terminal: (id) => terminals.find((terminal) => terminal.id === id),
    project: (_host, cwd) => (projects[cwd] ? { id: projects[cwd] } : undefined),
  });
  const call = async (terminal: string, name: string, args: unknown = {}) => (await tools.call(terminal, `harbor_team_${name}`, args)) as any;
  return {
    all, created, said, logs, terminals, tools, call,
    set hold(value: Promise<void> | undefined) { hold = value; },
    set refuse(value: string) { refuse = value; },
  };
}

/** Harbor's own MCP server, as the CLIs in the terminals reach it. */
async function serve(t: TestContext, f: ReturnType<typeof fixture>, labs: object[] = []) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-team-tools-"));
  const host = () => ({ id: "local", name: "이 컴퓨터" });
  const terminal = (id: string) => f.terminals.find((one) => one.id === id);
  const requests = new Requests(directory, { terminal, host });
  const bridge = new AgentBridge(new Mailbox(directory, { terminal, host }), {
    terminals: () => f.terminals,
    host,
    requests,
    teams: () => f.tools,
    research: () => ({ list: () => labs }) as unknown as ResearchLabs,
  });
  const server = createServer(createBridgeRouter(bridge)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const post = (path: string, credential: string, body: object, signal?: AbortSignal) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  const rpc = async (token: string, method: string, params: object = {}) =>
    ((await (await post("/bridge/mcp", token, { jsonrpc: "2.0", id: 1, method, params })).json()) as any).result;
  /** The tools for joint work that a CLI is told of when it connects. */
  const offered = async (token: string): Promise<string[]> =>
    (await rpc(token, "tools/list")).tools.map((tool: { name: string }) => tool.name).filter((name: string) => /team|lab/.test(name));
  return { bridge, requests, post, rpc, offered };
}

const request = { requestId: "faster", goal: "검색을 빠르게", context: "색인을 이미 해 봤고 느렸다." };

test("an AI starts one team for the folder of its terminal, however often it asks", async () => {
  const f = fixture();
  let go!: () => void;
  f.hold = new Promise((done) => (go = done));
  // No answer in time: it asks again, in other words, while the first call runs.
  const twice = [f.call("a", "start", request), f.call("a", "start", { ...request, goal: "검색이 빨라지게" })];
  go();
  const [first, second] = await Promise.all(twice);
  assert.equal(first.teamId, "t1");
  assert.equal(second.teamId, "t1");
  assert.match(first.note, /tab 팀/);
  assert.match(second.note, /already/);
  assert.deepEqual(f.created, [{ goal: request.goal, context: request.context, hostId: "local", cwd: "/work/shop" }]);
  // Harbor was restarted and knows only the team: the same goal in the same folder.
  assert.equal((await f.call("a", "start", { ...request, requestId: "other" })).teamId, "t1");
  // Once that team is over, the same goal is a new wish.
  f.all.get("t1")!.status = "done";
  assert.equal((await f.call("a", "start", { ...request, requestId: "again" })).teamId, "t2");
  f.all.delete("t2");
  assert.equal((await f.call("a", "start", { ...request, requestId: "again" })).teamId, "t3");
});

test("another folder is meant from the terminal's own one, and a refused start can be repeated", async () => {
  const f = fixture();
  await f.call("a", "start", { ...request, cwd: "packages/a" });
  await f.call("a", "start", { ...request, requestId: "2", cwd: "/work/other", title: "둘째", check: "npm test" });
  await f.call("s", "start", { ...request, requestId: "3", cwd: "~/shop" });
  assert.deepEqual(
    f.created.map(({ hostId, cwd, title, check }) => [hostId, cwd, title, check]),
    [
      ["local", "/work/shop/packages/a", undefined, undefined],
      ["local", "/work/other", "둘째", "npm test"],
      ["server", "~/shop", undefined, undefined],
    ],
  );
  f.refuse = "폴더를 찾을 수 없습니다.";
  const other = { ...request, goal: "문서 고치기" };
  await assert.rejects(f.call("b", "start", other), /폴더를 찾을 수 없습니다/);
  f.refuse = "";
  assert.equal((await f.call("b", "start", other)).teamId, "t5");
  f.terminals.length = 0;
  await assert.rejects(f.call("b", "start", other), /닫혔습니다/);
});

test("without an id the team of the project is shown, from anywhere in it", async () => {
  const f = fixture();
  assert.deepEqual((await f.call("a", "status")).teams, []);
  f.all.set("old", teamOf("old", { status: "done", updatedAt: 90, result: { text: "끝난 결과", files: [], at: 90 } }));
  f.all.set(
    "now",
    teamOf("now", {
      updatedAt: 50,
      line: "색인을 나누는 중",
      members: [member("m1", "가온", { role: "leader" }), member("m2", "나래", { provider: "codex", state: "working", doing: "npm test 실행 중" })],
      tasks: [
        { id: "T1", title: "느린 곳 찾기", detail: "", state: "done", owner: "m2", after: [], by: "m1", result: "정렬이 느리다", createdAt: 1 },
        { id: "T2", title: "정렬 바꾸기", detail: "", state: "doing", owner: "m2", after: ["T1"], by: "m1", createdAt: 2 },
      ],
      opinions: [{ id: "O1", text: "정렬을 없애자", by: "m2", at: 3, state: "kept", stances: [], decision: "값이 같다" }],
      questions: [{ id: "Q1", member: "m1", kind: "question", text: "외부 라이브러리를 써도 되나요?", state: "open", at: 4 }],
      checks: [{ id: "C1", command: "npm test", by: "m2", startedAt: 1, endedAt: 2, code: 1, tail: "1 failed" }],
    }),
  );
  f.logs.set("now", [
    { seq: 1, at: 1, kind: "say", who: "m1", to: "all", text: "먼저 재 봅시다" },
    { seq: 2, at: 2, kind: "turn", who: "m1", what: "over" },
    { seq: 3, at: 3, kind: "reply", who: "m2", to: "m1", text: "쟀습니다" },
  ]);
  const seen = await f.call("a", "status");
  assert.equal(seen.teamId, "now");
  assert.equal(seen.state, "일하는 중");
  assert.deepEqual(seen.talk, ["가온 → 모두: 먼저 재 봅시다", "나래 → 가온: 쟀습니다"]);
  assert.deepEqual(seen.tasks.map((task: any) => [task.id, task.state, task.owner]), [["T2", "하는 중", "나래"], ["T1", "끝남", "나래"]]);
  assert.deepEqual([seen.opinions[0].state, seen.opinions[0].why], ["채택", "값이 같다"]);
  assert.equal(seen.questionsForTheUser[0].text, "외부 라이브러리를 써도 되나요?");
  assert.deepEqual([seen.lastCheck.passed, seen.lastCheck.output], [false, "1 failed"]);
  assert.deepEqual(seen.others.map((team: any) => team.teamId), ["old"]);
  // Two at work: a list, then one by its id. Neither is shown to another project or server.
  f.all.set("two", teamOf("two", { cwd: "/data/shop-copy", updatedAt: 60 }));
  assert.deepEqual((await f.call("a", "status")).teams.map((team: any) => team.teamId), ["old", "two", "now"]);
  assert.equal((await f.call("a", "status", { teamId: "two" })).folder, "/data/shop-copy");
  assert.deepEqual((await f.call("b", "status")).teams, []);
  assert.deepEqual((await f.call("s", "status")).teams, []);
  f.terminals[1].cwd = "/work";
  assert.equal((await f.call("b", "status")).teamId, "now");
  await assert.rejects(f.call("a", "status", { teamId: "gone" }), /찾을 수 없습니다/);
});

test("what an AI tells a team carries its name, and a wrong member is named", async () => {
  const f = fixture();
  f.all.set("t", teamOf("t", { members: [member("m1", "가온"), member("m2", "나래", { state: "left" })] }));
  await f.call("a", "say", { teamId: "t", text: "예산은 100만 원" });
  await f.call("b", "say", { teamId: "t", to: "가온", text: "먼저 재 보세요" });
  assert.deepEqual(f.said, [
    ["t", { to: "all", text: "[터미널 검색의 Claude] 예산은 100만 원" }],
    ["t", { to: "m1", text: "[터미널 다른 일의 Codex] 먼저 재 보세요" }],
  ]);
  await assert.rejects(f.call("a", "say", { teamId: "t", to: "나래", text: "안녕" }), /나래라는 팀원이 없습니다. 팀원: 가온/);
  assert.deepEqual(await f.call("a", "control", { teamId: "t", action: "pause" }), { teamId: "t", title: "검색 빠르게", state: "잠시 멈춤" });
  await assert.rejects(f.call("a", "control", { teamId: "t", action: "delete" }));
  await assert.rejects(f.call("a", "start", { goal: "이름 없는 요청", context: "" }));
});

test("the tools describe themselves with plain JSON schemas", () => {
  assert.deepEqual(terminalTeamTools.map((tool) => tool.name), [
    "harbor_team_start", "harbor_team_status", "harbor_team_say", "harbor_team_control",
  ]);
  const start = terminalTeamTools[0].inputSchema as { required: string[]; additionalProperties: boolean };
  assert.deepEqual(start.required, ["requestId", "goal", "context"]);
  assert.equal(start.additionalProperties, false);
  assert.deepEqual(terminalTeamTools[1].annotations, { readOnlyHint: true, openWorldHint: false });
  // Without a hint a CLI asks before it starts or ends a team.
  assert.equal(terminalTeamTools[0].annotations, undefined);
});

test("an AI in a terminal finds the tools in Harbor's own MCP server, and only looking needs no approval", async (t) => {
  const f = fixture();
  const { bridge, requests, post, rpc, offered } = await serve(t, f);
  const { token, hookToken } = bridge.issue("a");
  const initialized = await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } });
  assert.match(initialized.instructions, /이거 팀으로 해줘.*harbor_team_start/);
  assert.deepEqual(await offered(token), terminalTeamTools.map((tool) => tool.name));

  const started = await rpc(token, "tools/call", { name: "harbor_team_start", arguments: request });
  assert.equal(JSON.parse(started.content[0].text).teamId, "t1");
  const wrong = await rpc(token, "tools/call", { name: "harbor_team_start", arguments: { ...request, goal: "" } });
  assert.equal(wrong.isError, true);
  assert.match(wrong.content[0].text, /^도구 입력을 확인하세요\. goal: /);

  const permission = (tool: string, signal?: AbortSignal) =>
    post("/bridge/permission", hookToken, {
      hook_event_name: "PermissionRequest", session_id: "s1", turn_id: "turn-1", cwd: "/work/shop",
      tool_name: `mcp__harbor__${tool}`, tool_input: {},
    }, signal);
  const allowed = (await (await permission("harbor_team_status")).json()) as any;
  assert.equal(allowed.hookSpecificOutput.decision.behavior, "allow");
  assert.equal(requests.list().length, 0);
  const waiting = new AbortController();
  const asked = permission("harbor_team_start", waiting.signal).catch(() => undefined);
  const until = Date.now() + 5000;
  while (!requests.list().length && Date.now() < until) await new Promise((done) => setTimeout(done, 10));
  assert.equal(requests.list().length, 1);
  waiting.abort();
  await asked;
});

test("a finished lab can be taken up again: its two AIs keep its tools, also in a terminal opened later", async (t) => {
  const f = fixture();
  const lab = {
    status: "completed",
    participants: [{ terminalId: "a", sessionId: "s1" }, { terminalId: "closed", sessionId: "s2" }],
  };
  // Ended before its Codex had a session, like the one in b.
  const early = { status: "completed", participants: [{ terminalId: "closed" }] };
  const { bridge, offered } = await serve(t, f, [early, lab]);
  const hasLab = async (terminal: string) => (await offered(bridge.issue(terminal).token)).includes("harbor_lab_report");
  assert.deepEqual([await hasLab("a"), await hasLab("b"), await hasLab("s")], [true, false, false]);
  // Harbor opened the other conversation again in b.
  f.terminals[1].resumeThreadId = "s2";
  assert.deepEqual([await hasLab("a"), await hasLab("b"), await hasLab("s")], [true, true, false]);
  lab.status = "paused";
  assert.equal(await hasLab("s"), true);
});

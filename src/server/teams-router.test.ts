import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import type { LimitReading } from "./team-ports.js";
import { createTeamLook, createTeamsRouter } from "./teams-router.js";
import type { Teams } from "./teams.js";

const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

/** The conductor as a list of what it was asked. */
async function fixture(t: TestContext, answers: Record<string, (...args: any[]) => unknown> = {}) {
  const calls: unknown[][] = [];
  const teams = new Proxy({} as Teams, {
    get: (_, name: string) =>
      (...args: unknown[]) => {
        calls.push([name, ...args]);
        return answers[name] ? answers[name](...args) : { id: args[0], from: name };
      },
  });
  const app = express();
  app.use(express.json());
  app.use(
    "/api/teams",
    createTeamsRouter(teams, async (input) => ({ ...input, exists: true, code: null, providers: [], shell: "bash", usage: [] })),
  );
  app.use(((error, _req, res, _next) => {
    res.status(error.status || 400).json({ error: error.message });
  }) as express.ErrorRequestHandler);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const send = async (method: string, path: string, body?: unknown) => {
    calls.length = 0;
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/teams${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any, calls: calls.map((call) => [...call]) };
  };
  return send;
}

test("every address of the page reaches the conductor with checked input", async (t) => {
  const send = await fixture(t, {
    list: () => ({ revision: 3, teams: [] }),
    difference: () => "+1",
    seen: () => undefined,
    remove: async () => ({ left: ["harbor/team-1/m2"] }),
  });
  const goal = { goal: " 검색을 빠르게 ", hostId: "local", cwd: "/work/shop" };
  const made = await send("POST", "", {
    ...goal,
    limits: { members: 4, keep: { claude: 30 }, until: 1_800_000_000_000 },
    leader: { provider: "claude", model: "opus", effort: "high" },
    members: [{ role: "maker", provider: "codex", job: "색인" }],
  });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body, { team: { id: made.body.team.id, from: "create" } });
  assert.deepEqual(made.calls, [
    [
      "create",
      {
        ...goal,
        goal: "검색을 빠르게",
        limits: { members: 4, keep: { claude: 30 }, until: 1_800_000_000_000 },
        leader: { provider: "claude", model: "opus", effort: "high" },
        members: [{ role: "maker", provider: "codex", job: "색인" }],
      },
    ],
  ]);
  assert.deepEqual((await send("GET", "")).body, { revision: 3, teams: [] });
  assert.deepEqual((await send("POST", "/look", { hostId: "s1", cwd: "" })).body, {
    hostId: "s1", cwd: "", exists: true, code: null, providers: [], shell: "bash", usage: [],
  });

  const team = (from: string) => ({ team: { id: "t1", from } });
  const cases: [method: string, path: string, body: unknown, call: unknown[], answer: unknown][] = [
    ["GET", "/t1", undefined, ["get", "t1"], team("get")],
    ["GET", "/t1/changes?after=12&rev=40", undefined, ["changes", "t1", 12, 40], { id: "t1", from: "changes" }],
    ["GET", "/t1/changes", undefined, ["changes", "t1", -1, -1], { id: "t1", from: "changes" }],
    [
      "GET", "/t1/log?before=90&limit=50&member=m2&task=T3", undefined,
      ["log", "t1", { before: 90, limit: 50, member: "m2", task: "T3" }], { id: "t1", from: "log" },
    ],
    ["GET", "/t1/turns?member=m2", undefined, ["turns", "t1", "m2"], { turns: { id: "t1", from: "turns" } }],
    ["GET", "/t1/turns/u7?after=5", undefined, ["turn", "t1", "u7", 5], { id: "t1", from: "turn" }],
    ["GET", "/t1/away", undefined, ["away", "t1"], { id: "t1", from: "away" }],
    ["PATCH", "/t1", { title: "새 이름", rules: "" }, ["change", "t1", { title: "새 이름", rules: "" }], team("change")],
    ["POST", "/t1/control", { action: "finish" }, ["control", "t1", "finish"], team("control")],
    ["POST", "/t1/say", { to: "all", text: " 안녕 ", key: "k1" }, ["say", "t1", { to: "all", text: "안녕", key: "k1" }], team("say")],
    ["POST", "/t1/questions/Q1", { answer: "이번만 허용" }, ["answer", "t1", "Q1", "이번만 허용"], team("answer")],
    ["POST", "/t1/members", { role: "critic", provider: "codex" }, ["addMember", "t1", { role: "critic", provider: "codex" }], team("addMember")],
    ["PATCH", "/t1/members/m2", { model: "", effort: "high" }, ["changeMember", "t1", "m2", { model: "", effort: "high" }], team("changeMember")],
    ["POST", "/t1/members/m2/wake", {}, ["memberControl", "t1", "m2", "wake"], team("memberControl")],
    ["POST", "/t1/tasks", { title: "문서 쓰기" }, ["addTask", "t1", { title: "문서 쓰기" }], team("addTask")],
    ["PATCH", "/t1/tasks/T3", { state: "dropped" }, ["changeTask", "t1", "T3", { state: "dropped" }], team("changeTask")],
    ["POST", "/t1/opinions/O4", { keep: false, why: "느리다" }, ["decide", "t1", "O4", { keep: false, why: "느리다" }], team("decide")],
    ["GET", "/t1/code", undefined, ["code", "t1"], { id: "t1", from: "code" }],
    ["GET", "/t1/code/diff?path=src%2F%ED%95%9C%EA%B8%80.ts", undefined, ["difference", "t1", "src/한글.ts"], { diff: "+1" }],
    ["POST", "/t1/apply", {}, ["apply", "t1"], { id: "t1", from: "apply" }],
    ["POST", "/t1/seen", { seq: 44 }, ["seen", "t1", 44], { ok: true }],
    ["DELETE", "/t1", undefined, ["remove", "t1"], { ok: true, left: ["harbor/team-1/m2"] }],
  ];
  for (const [method, path, body, call, answer] of cases) {
    const reply = await send(method, path, body);
    assert.equal(reply.status, 200, `${method} ${path}`);
    assert.deepEqual(reply.calls, [call], `${method} ${path}`);
    assert.deepEqual(reply.body, answer, `${method} ${path}`);
  }
  const files = await fixture(t, {
    get: () => ({ files: "/data/teams-files/t1" }),
    files: async () => [{ path: "조사.md", size: 12, at: 7 }],
  });
  assert.deepEqual((await files("GET", "/t1/files")).body, {
    folder: "/data/teams-files/t1",
    files: [{ path: "조사.md", size: 12, at: 7 }],
  });
});

test("a wrong request is refused in plain words and never reaches the team", async (t) => {
  const send = await fixture(t);
  const goal = { goal: "일", hostId: "local", cwd: "/work" };
  for (const [method, path, body, said] of [
    ["POST", "", { ...goal, goal: " " }, /^무엇을 함께 할지/],
    ["POST", "", { ...goal, goal: "가".repeat(20_001) }, /^할 일은 20000자/],
    ["POST", "", { ...goal, limits: { members: 40 } }, /^limits\.members: /],
    ["POST", "", { ...goal, leader: { provider: "claude", model: "opus; rm -rf /" } }, /모델 이름/],
    ["POST", "", { ...goal, unknown: 1 }, /./],
    ["PATCH", "/t1", { title: " " }, /이름을 입력/],
    ["POST", "/t1/say", { to: "all", text: "\n " }, /내용을 입력/],
    ["POST", "/t1/control", { action: "delete" }, /./],
    ["POST", "/t1/members/m2/kill", {}, /./],
    ["GET", "/t1/changes?after=x", undefined, /./],
    ["GET", "/t1/code/diff", undefined, /./],
  ] as const) {
    const reply = await send(method, path, body);
    assert.equal(reply.status, 400, `${method} ${path}`);
    assert.match(reply.body.error, said);
    assert.deepEqual(reply.calls, []);
  }
});

test("the end time can be taken away, and a refusal keeps its own status", async (t) => {
  const send = await fixture(t, {
    get: () => {
      throw fail("팀을 찾을 수 없습니다.", 404);
    },
    answer: () => {
      throw fail("이미 답했습니다.", 409);
    },
  });
  const { calls } = await send("PATCH", "/t1", { limits: { until: null, atOnce: 2 } });
  const change = calls[0][2] as { limits: object };
  assert.ok("until" in change.limits);
  assert.deepEqual(change.limits, { until: undefined, atOnce: 2 });
  assert.ok(!("until" in ((await send("PATCH", "/t1", { limits: { atOnce: 2 } })).calls[0][2] as typeof change).limits));
  const missing = await send("GET", "/t9");
  assert.deepEqual([missing.status, missing.body], [404, { error: "팀을 찾을 수 없습니다." }]);
  assert.equal((await send("POST", "/t1/questions/Q1", { answer: "네" })).status, 409);
});

test("before a team starts, its folder, code, AIs and what is left are looked at", async () => {
  const asked: string[] = [];
  const reading = (provider: "claude" | "codex", windows: LimitReading["windows"]): LimitReading => ({
    provider, hostId: "local", state: windows.length ? "open" : "unknown", windows, at: 7,
  });
  const look = createTeamLook({
    host: (id) => (id === "local" ? { kind: "local", name: "이 컴퓨터" } : undefined),
    resolve: async (_host, cwd) => {
      if (cwd === "/off") throw new Error("서버가 제때 답하지 않았습니다.");
      if (cwd !== "~/shop") throw fail("폴더를 찾을 수 없습니다.", 404);
      return "/home/me/shop";
    },
    git: {
      look: async (_host: string, cwd: string) => {
        asked.push(cwd);
        return { repository: cwd, inside: "", head: "abc", changed: 2 };
      },
    } as never,
    shell: { name: async () => "bash" } as never,
    usage: {
      read: async (_host: string, provider: "claude" | "codex") =>
        provider === "claude"
          ? reading("claude", [
              { kind: "week", left: 61, resetsAt: 4e12 },
              { kind: "session", left: 12, resetsAt: 3e12 },
            ])
          : reading("codex", []),
    } as never,
    providers: async () => ["claude", "codex", "antigravity"],
  });
  assert.deepEqual(await look({ hostId: "local", cwd: "~/shop" }), {
    cwd: "/home/me/shop",
    exists: true,
    code: { repository: "/home/me/shop" },
    providers: ["claude", "codex", "antigravity"],
    shell: "bash",
    usage: [
      { provider: "claude", left: 12, resetsAt: 3e12, at: 7 },
      { provider: "codex", at: 7 },
    ],
  });
  const missing = await look({ hostId: "local", cwd: "/nowhere" });
  assert.deepEqual([missing.exists, missing.cwd, missing.code], [false, "/nowhere", null]);
  assert.deepEqual(asked, ["/home/me/shop"]);
  await assert.rejects(look({ hostId: "local", cwd: "/off" }), /제때/);
  await assert.rejects(look({ hostId: "gone", cwd: "/" }), /서버를 고르세요/);
});

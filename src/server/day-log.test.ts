import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { daySpent } from "../shared/day.js";
import type { HarborRequest } from "../shared/requests.js";
import type { MessageItem, TerminalInfo } from "../shared/types.js";
import { DayLog, goesOn, type DayDependencies } from "./day-log.js";

const S = 1000,
  MIN = 60 * S;
const noon = new Date(2026, 0, 15, 12).getTime();

function fixture(t: TestContext, start = noon) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const directory = mkdtempSync(join(tmpdir(), "harbor-day-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = start;
  const terminal = (id: string, kind: TerminalInfo["agentKind"] = "claude", more: Partial<TerminalInfo> = {}) => ({
    id, hostId: "local", cwd: "/work/shop", title: `탭 ${id}`, exited: false, agentKind: kind,
    agentSessionId: `s-${id}`, connectionState: "connected" as const, ...more,
  }) satisfies TerminalInfo;
  const f = {
    directory,
    terminals: [] as TerminalInfo[],
    requests: [] as HarborRequest[],
    records: {} as Record<string, MessageItem[]>,
    drawn: {} as Record<string, number>,
    reads: 0,
    terminal,
    now: () => now,
    open: () => {
      const deps: DayDependencies = {
        terminals: () => f.terminals,
        requests: () => f.requests,
        lastOutput: (id) => f.drawn[id],
        hostName: (id) => (id === "local" ? "이 컴퓨터" : "서버"),
        project: (_host, cwd) => (cwd.startsWith("/work/shop") ? { id: "p1", name: "가게" } : undefined),
        read: async (_host, _provider, sessionId) => {
          f.reads++;
          if (!f.records[sessionId]) throw new Error("no record");
          return f.records[sessionId];
        },
        exists: async (_host, path) => (path.includes("없는") ? "missing" : "found"),
        clock: () => now,
      };
      return new DayLog(directory, deps);
    },
    /** Time passes with the terminals looked at every five seconds. */
    async pass(day: DayLog, ms: number) {
      for (const end = now + ms; now < end; ) {
        now = Math.min(end, now + 5 * S);
        day.watch();
        t.mock.timers.tick(5 * S);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      }
    },
    skip: (ms: number) => (now += ms),
    set: (id: string, more: Partial<TerminalInfo>) => {
      f.terminals = f.terminals.map((item) => (item.id === id ? { ...item, ...more } : item));
    },
  };
  return f;
}
const said = (text: string, more: Partial<MessageItem> = {}): MessageItem => ({ id: text, kind: "user", text, ...more });

test("Claude Code: a turn with a wait, a file and a check becomes one line", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "결제 버튼을  고쳐줘\n파란색으로", cwd: "/work/shop" });
  assert.equal(day.view().tasks[0].state, "working");
  await f.pass(day, 60 * S);
  f.set("a", { agentState: "waiting", screenWorking: false });
  day.watch();
  assert.equal(day.view().tasks[0].state, "waiting");
  assert.equal(day.view().questions[0].terminalId, "a");
  assert.equal(day.view().questions[0].requestId, undefined);
  assert.equal(day.summary().questions, 1);
  await f.pass(day, 120 * S);
  f.set("a", { agentState: "working", screenWorking: true });
  day.watch();
  await f.pass(day, 30 * S);
  day.tool("a", "s-a", { file: "/work/shop/src/pay.css" });
  day.tool("a", "s-a", { checks: [{ text: "npm test", ok: true }] });
  day.result("a", { title: "결제 버튼 색", text: "파란색으로 바뀌었습니다", outcome: "done" }, { hostId: "local", cwd: "/work/shop" });
  day.end("a", "s-a");
  f.set("a", { agentState: "idle", screenWorking: false });
  day.watch();
  const [task] = day.view().tasks;
  assert.equal(task.ask, "결제 버튼을 고쳐줘 파란색으로");
  assert.equal(task.group, "가게");
  assert.equal(task.state, "done");
  assert.equal(task.talk, false);
  assert.equal(task.live, true);
  assert.deepEqual(task.files, ["src/pay.css"]);
  assert.deepEqual(task.checks, [{ text: "npm test", ok: true }]);
  assert.deepEqual(task.spans.map(([from, to, kind]) => [(to - from) / S, kind]), [
    [60, "work"], [120, "wait"], [30, "work"],
  ]);
  assert.equal(day.view().questions.length, 0);
  assert.equal(f.reads, 0, "the hooks said it all");
});

test("an approval that Harbor gave at once is no wait", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "배포해줘" });
  await f.pass(day, 10 * S);
  f.set("a", { agentState: "waiting", screenWorking: false });
  day.watch();
  f.skip(S);
  f.set("a", { agentState: "working", screenWorking: true });
  day.watch();
  await f.pass(day, 9 * S);
  day.end("a", "s-a");
  assert.deepEqual(day.view().tasks[0].spans.map(([from, to, kind]) => [(to - from) / S, kind]), [[20, "work"]]);
});

test("a go-ahead belongs to the work before it, a new request does not", async (t) => {
  for (const ask of ["응", "네, 진행해줘", "계속해줘", "ㅇㅇ", "ok go", "2번으로 해줘", "1"]) assert.equal(goesOn(ask), true, ask);
  for (const ask of ["네트워크를 확인해줘", "어디까지 했어?", "그래프를 그려줘", "계속 실패하는 이유가 뭐야?", "예시를 만들어줘", ""])
    assert.equal(goesOn(ask), false, ask);
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  const turn = async (text: string) => {
    day.prompt("a", { sessionId: "s-a", provider: "claude", text });
    await f.pass(day, 10 * S);
    day.end("a", "s-a");
    f.skip(20 * S);
  };
  await turn("계획을 세워줘");
  await turn("응 진행해줘");
  await turn("이제 문서를 써줘");
  const tasks = day.view().tasks;
  assert.deepEqual(tasks.map((task) => [task.ask, task.more]), [
    ["계획을 세워줘", ["응 진행해줘"]],
    ["이제 문서를 써줘", []],
  ]);
  assert.equal(tasks[0].spans.length, 2);
  // A message sent while it works joins that work, whatever it says.
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "그림도 넣어줘" });
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "표도 넣어줘" });
  assert.deepEqual(day.view().tasks[2].more, ["표도 넣어줘"]);
  // What a notice starts is no request of the user.
  day.end("a", "s-a");
  f.skip(20 * S);
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "<task-notification>\n<status>completed</status>\n<summary>끝남</summary>\n</task-notification>" });
  assert.equal(day.view().tasks.length, 3);
});

test("a request right after a stopped turn is one of its own when the CLI names its turns", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  const says = (text: string, turn: string) => day.prompt("a", { sessionId: "s-a", provider: "claude", text, turn });
  assert.equal(says("빌드해줘", "p1"), false);
  await f.pass(day, 60 * S);
  assert.equal(says("색도 바꿔줘", "p1"), true, "added to the work that goes on");
  // Esc, and the next request before the screen was looked at again.
  f.skip(5 * S);
  assert.equal(says("이제 문서를 써줘", "p2"), false);
  assert.deepEqual(day.view().tasks.map((task) => [task.ask, task.more, task.state]), [
    ["빌드해줘", ["색도 바꿔줘"], "stopped"],
    ["이제 문서를 써줘", [], "working"],
  ]);
  // Typed during a turn that is stopped then: Claude begins the next with it by
  // itself, and only its tools tell.
  assert.equal(says("표도 넣어줘", "p2"), true);
  day.tool("a", "s-a", { turn: "p3" });
  assert.equal(says("그림도 넣어줘", "p3"), true);
  assert.deepEqual(day.view().tasks[1].more, ["표도 넣어줘", "그림도 넣어줘"]);
  day.end("a", "s-a");
  f.skip(20 * S);
  assert.equal(says("응 진행해줘", "p4"), false);
  assert.equal(says("제목도 바꿔줘", "p4"), true, "the same work goes on under the new name");
  assert.equal(day.view().tasks.length, 2);
});

test("a turn that begins without a hook goes on with work that was answered", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  const says = (text: string, turn: string) => day.prompt("a", { sessionId: "s-a", provider: "claude", text, turn });
  // What was typed while Claude wrote its last words begins the next turn by
  // itself. One more follows during that one.
  assert.equal(says("표를 만들어줘", "p1"), false);
  assert.equal(says("색은 빼줘", "p1"), true);
  day.end("a", "s-a");
  await f.pass(day, 20 * S);
  assert.equal(says("제목도 빼줘", "p2"), true);
  day.end("a", "s-a");
  f.set("a", { agentState: "idle", screenWorking: false });
  day.watch();
  assert.deepEqual(day.view().tasks.map((task) => [task.ask, task.more, task.state]), [
    ["표를 만들어줘", ["색은 빼줘", "제목도 빼줘"], "ended"],
  ]);
  // The tool of a background agent bears the name of the turn that began it.
  day.tool("a", "s-a", { turn: "p2" });
  f.skip(20 * S);
  day.tool("a", "s-a", { turn: "p2" });
  assert.equal(says("응 진행해줘", "p3"), false);
  day.end("a", "s-a");
  day.tool("a", "s-a", { turn: "p3" });
  assert.equal(says("이제 문서를 써줘", "p4"), false);
  assert.equal(day.view().tasks[0].state, "ended");
});

test("a turn that was interrupted ends when nothing shows it going", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  f.records["s-a"] = [said("빌드해줘"), { id: "1", kind: "assistant", text: "하는 중", turnStatus: "interrupted" }];
  const day = f.open();
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "빌드해줘" });
  await f.pass(day, 20 * S);
  // Esc: no hook, but its screen says so.
  f.set("a", { agentState: "idle", screenWorking: false });
  await f.pass(day, 60 * S);
  let [task] = day.view().tasks;
  assert.equal(task.state, "stopped");
  assert.equal(daySpent(task.spans), 20 * S);
  // A tool that runs later says it was only not to be seen.
  day.tool("a", "s-a", {});
  [task] = day.view().tasks;
  assert.equal(task.state, "working");
  assert.equal(daySpent(task.spans), 80 * S);
});

test("work goes on while the user reads further up, and ends by its own word", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  const state = () => day.view().tasks.map((task) => [task.state, daySpent(task.spans) / S]);
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "보고서를 써줘", turn: "p1" });
  await f.pass(day, 20 * S);
  // Its window shows an earlier part of the answer, and no row of the work.
  f.set("a", { screenWorking: false });
  await f.pass(day, 5 * 60 * S);
  assert.deepEqual(state(), [["working", 320]]);
  await f.pass(day, 6 * 60 * S);
  assert.deepEqual(state(), [["stopped", 20]]);
  // The end of another turn is not its end.
  day.end("a", "s-a", { turn: "p0" });
  day.end("a", "s-a");
  assert.deepEqual(state(), [["stopped", 20]]);
  day.end("a", "s-a", { turn: "p1" });
  assert.deepEqual(state(), [["ended", 680]]);
  await f.pass(day, 60 * S);
  assert.deepEqual(state(), [["ended", 680]]);
});

test("Codex: the files, checks and end come from its own record", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("c", "codex", { agentState: "working" })];
  const day = f.open();
  day.prompt("c", { sessionId: "s-c", provider: "codex", text: "느린 곳을 찾아줘" });
  await f.pass(day, 30 * S);
  f.records["s-c"] = [
    said("느린 곳을 찾아줘"),
    { id: "1", kind: "change", text: "/work/shop/a.py", status: "completed", turnStatus: "completed" },
    { id: "2", kind: "command", text: "pytest -q", status: "failed", turnStatus: "completed" },
  ];
  day.end("c", "s-c");
  f.set("c", { agentState: "idle" });
  await f.pass(day, 10 * S);
  const [task] = day.view().tasks;
  assert.deepEqual([task.files, task.checks, task.tools, task.state], [["a.py"], [{ text: "pytest -q", ok: false }], 2, "ended"]);
});

test("AgY: a turn begins with its first model call and its record says what was asked", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("g", "antigravity")];
  const day = f.open();
  const turn = async (text: string) => {
    f.records["s-g"] = [...(f.records["s-g"] || []), said(text)];
    day.call("g", { sessionId: "s-g", provider: "antigravity" });
    for (let i = 0; i < 4; i++) {
      f.drawn.g = f.now();
      await f.pass(day, 5 * S);
      day.call("g", { sessionId: "s-g", provider: "antigravity" });
    }
    day.end("g", "s-g");
    f.skip(30 * S);
  };
  await turn("소개 글을 써줘");
  assert.equal(day.view().tasks[0].ask, "소개 글을 써줘");
  await turn("응 계속해줘");
  assert.deepEqual(day.view().tasks.map((task) => [task.ask, task.more, task.spans.length]), [["소개 글을 써줘", ["응 계속해줘"], 2]]);
  await turn("제목을 바꿔줘");
  assert.equal(day.view().tasks.length, 2);
  // It draws nothing for a minute and reported no end.
  day.call("g", { sessionId: "s-g", provider: "antigravity" });
  f.drawn.g = f.now();
  await f.pass(day, 90 * S);
  assert.notEqual(day.view().tasks.at(-1)!.state, "working");
});

test("work without any hook is found on screen", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("c", "codex", { agentKind: undefined, screenAgent: "codex", screenWorking: true })];
  f.records["s-c"] = [said("도와줘")];
  const day = f.open();
  await f.pass(day, 20 * S);
  assert.equal(day.view().tasks[0].ask, "도와줘");
  assert.equal(day.view().tasks[0].provider, "codex");
  f.terminals = [];
  day.watch();
  assert.equal(day.view().tasks[0].state, "stopped");
  assert.equal(day.view().tasks[0].live, false);
});

test("a result line finds its work, also later, and marks a file that is not there", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  const from = { hostId: "local", cwd: "/work/shop" };
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "첫 일" });
  await f.pass(day, 10 * S);
  day.end("a", "s-a");
  const at = f.now();
  f.skip(MIN);
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "둘째 일" });
  // A server's line arrives after the next request began.
  day.result("a", { title: "첫 일", text: "끝났습니다", outcome: "partial", at }, from);
  day.result("a", { title: "둘째 일", text: "빨라졌습니다", outcome: "done", number: { name: "시간", value: 3, from: 9, unit: "초", evidence: "/work/없는.json" } }, from);
  await f.pass(day, 5 * S);
  const [first, second] = day.view().tasks;
  assert.deepEqual([first.result?.title, first.state], ["첫 일", "partial"]);
  assert.equal(second.result?.number?.missing, true);
  assert.equal(second.state, "working");
  // From a tab Harbor does not know.
  day.result(undefined, { title: "서버 일", text: "실패했습니다", outcome: "failed", at: f.now() }, { hostId: "s1", cwd: "/data/other" });
  const other = day.view().tasks.at(-1)!;
  assert.deepEqual([other.state, other.group, other.host, other.live], ["failed", "other", "서버", false]);
});

test("a turn over midnight is on both days, each with its own part", async (t) => {
  const midnight = new Date(2026, 0, 16).getTime();
  const f = fixture(t, midnight - MIN);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "밤새 돌려줘" });
  await f.pass(day, 3 * MIN);
  const today = day.view();
  assert.deepEqual([today.date, today.days], ["2026-01-16", ["2026-01-15"]]);
  assert.equal(daySpent(today.tasks[0].spans), 2 * MIN);
  assert.equal(daySpent(day.view("2026-01-15").tasks[0].spans), MIN);
  day.end("a", "s-a");
  // Nothing was asked on the second day, yet it is one with work.
  assert.deepEqual(day.dates(), ["2026-01-16", "2026-01-15"]);
  assert.deepEqual(day.dates().map((date) => day.brief(date)), [
    { line: "시킨 일 1개", worked: 2 * MIN },
    { line: "시킨 일 1개", worked: MIN },
  ]);
  // The next day's request is its own work, even a go-ahead.
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "계속해줘" });
  assert.equal(day.view().tasks.length, 2);
});

test("a restart keeps the day and says which turn it cut", async (t) => {
  const f = fixture(t);
  f.terminals = [
    f.terminal("a", "claude", { agentState: "working", screenWorking: true }),
    f.terminal("r", "codex", { agentState: "working", hostId: "s1" }),
  ];
  const first = f.open();
  first.prompt("a", { sessionId: "s-a", provider: "claude", text: "고쳐줘 password=abcd1234" });
  first.prompt("r", { sessionId: "s-r", provider: "codex", text: "실험해줘" });
  await f.pass(first, 30 * S);
  first.close();
  const file = readFileSync(join(f.directory, "2026-01-15.json"), "utf8");
  assert.ok(!file.includes("abcd1234"));
  f.skip(MIN);
  f.set("a", { agentState: undefined, screenWorking: false });
  const second = f.open();
  assert.deepEqual(second.view().tasks.map((task) => task.state), ["stopped", "stopped"]);
  // The server's own turn went on.
  await f.pass(second, 20 * S);
  const [local, remote] = second.view().tasks;
  assert.equal(local.state, "stopped");
  assert.equal(remote.state, "working");
  assert.equal(remote.spans.length, 2);
  second.close();
});

test("a tool that adds nothing but its number waits for the heartbeat, a new file does not", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true })];
  const day = f.open();
  const file = join(f.directory, "2026-01-15.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8")).tasks[0];
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "고쳐줘" });
  await f.pass(day, 10 * S);
  day.tool("a", "s-a", { file: "/work/shop/a.ts" });
  await f.pass(day, 5 * S);
  assert.deepEqual([saved().files, saved().tools], [["a.ts"], 1]);
  const before = readFileSync(file, "utf8");
  for (let n = 0; n < 4; n++) {
    day.tool("a", "s-a", { file: "/work/shop/a.ts" });
    await f.pass(day, 5 * S);
  }
  assert.equal(readFileSync(file, "utf8"), before);
  await f.pass(day, 60 * S);
  assert.equal(saved().tools, 5);
  day.tool("a", "s-a");
  day.close();
  assert.equal(saved().tools, 6);
});

test("a day's file that cannot be read is kept beside a new one, and an old day stays", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.directory, "2026-01-15.json"), "{ broken");
  writeFileSync(join(f.directory, "2025-01-01.json"), '{"version":1,"tasks":[]}');
  f.terminals = [f.terminal("a")];
  const day = f.open();
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "새 일" });
  day.close();
  const names = readdirSync(f.directory).sort();
  assert.deepEqual(names, ["2025-01-01.json", "2026-01-15.json", "2026-01-15.json.broken"]);
  assert.equal(readFileSync(join(f.directory, names[2]), "utf8"), "{ broken");
});

test("the open questions can be answered from the page, and short talk is marked", async (t) => {
  const f = fixture(t);
  f.terminals = [f.terminal("a", "claude", { agentState: "working", screenWorking: true }), f.terminal("b")];
  const day = f.open();
  day.prompt("a", { sessionId: "s-a", provider: "claude", text: "정리해줘" });
  await f.pass(day, 10 * S);
  f.requests = [{
    id: "r1", kind: "permission", title: "Bash 실행 승인", question: "정리", options: [{ id: "allow", label: "이번만 허용" }, { id: "deny", label: "거절" }],
    permission: { toolName: "Bash", command: "rm -r build" }, status: "pending", createdAt: f.now(),
    terminal: { kind: "terminal", terminalId: "a", title: "탭 a", hostId: "local", hostName: "이 컴퓨터", cwd: "/work/shop" },
  } as HarborRequest];
  f.set("a", { agentState: "waiting" });
  day.watch();
  const { questions, tasks } = day.view();
  assert.equal(tasks[0].state, "waiting");
  assert.deepEqual([questions.length, questions[0].requestId, questions[0].detail, questions[0].free, questions[0].group], [1, "r1", "rm -r build", false, "가게"]);
  f.requests = [];
  f.set("a", { agentState: "waiting", screenWorking: false });
  day.asking("a", "s-a", { text: "어느 쪽으로 할까요?", options: ["왼쪽", "오른쪽"] });
  assert.deepEqual(day.view().questions.map((q) => [q.title, q.options.length, q.requestId]), [["어느 쪽으로 할까요?", 2, undefined]]);
  day.prompt("b", { sessionId: "s-b", provider: "claude", text: "이게 뭐야?" });
  await f.pass(day, 10 * S);
  day.end("b", "s-b");
  assert.equal(day.view().tasks.find((task) => task.terminalId === "b")!.talk, true);
});

test("the hours this PC slept are no work, but a server goes on meanwhile", async (t) => {
  const f = fixture(t);
  const busy = { agentState: "working" as const, screenWorking: true };
  f.terminals = [f.terminal("a", "claude", busy), f.terminal("b", "claude", { ...busy, hostId: "gpu" })];
  const day = f.open();
  for (const id of ["a", "b"]) day.prompt(id, { sessionId: `s-${id}`, provider: "claude", text: "실험을 돌려줘" });
  await f.pass(day, 10 * MIN);
  f.skip(3 * 60 * MIN);
  await f.pass(day, 5 * MIN);
  const spent = Object.fromEntries(day.view().tasks.map((task) => [task.terminalId, Math.round(daySpent(task.spans) / MIN)]));
  assert.deepEqual(spent, { a: 15, b: 195 });
  day.close();
});

test("a team is one piece of work: what the user asked for, what came of it, and its AIs' own tasks below", async (t) => {
  const f = fixture(t);
  const day = f.open();
  const { date } = day.view();
  const entry = {
    teamId: "11111111-2222-4333-8444-555555555555",
    title: "검색을 빠르게",
    hostId: "local",
    cwd: "/work/shop",
    provider: "codex" as const,
    outcome: "done" as const,
  };
  f.skip(3 * 60 * MIN);
  day.record(
    {
      ...entry,
      taskId: "T1",
      ask: "색인 만들기\n상품 이름과 설명을 색인에 넣는다.",
      result: "## 결과\n**색인**이 `src/index.ts`에 있습니다. 1,200개 상품에서 찾는 데 8 ms 걸립니다.\n\n- 자세한 측정은 bench.md에 있습니다. " + "측정값 ".repeat(100),
      startedAt: noon,
      endedAt: f.now(),
      files: ["/work/shop/src/index.ts", "/harbor/teams-files/11111111/조사/색인.md"],
    },
    // Two turns; in between the team waited for its usage limit.
    [
      [noon - MIN, noon + 20 * MIN],
      [noon + 170 * MIN, noon + 190 * MIN],
    ],
  );
  f.skip(MIN);
  day.record({ ...entry, taskId: "T2", ask: "자주 찾는 말 먼저 보기", result: "표를 만들었습니다.", startedAt: f.now(), endedAt: f.now(), files: ["/work/shop/src/index.ts"] });
  // Nobody has said yet how it ended, and what its AIs told each other are no words of the user.
  const [early] = day.view().tasks;
  assert.deepEqual([day.view().tasks.length, early.state, early.ask, early.result], [1, "working", "", undefined]);
  assert.deepEqual([early.open, early.live, early.talk], [false, false, false]);
  assert.equal(day.brief(date)?.line, "팀 · 검색을 빠르게");
  assert.equal(day.summary().working, 0);

  f.skip(MIN);
  const over = {
    ...entry,
    taskId: "team",
    ask: "검색이 너무 느려. 빠르게 해 줘",
    result: "검색이 40배 빨라졌습니다.",
    outcome: "partial" as const,
    startedAt: noon,
    files: [],
  };
  day.record({ ...over, endedAt: f.now() });
  const [team, ...others] = day.view().tasks;
  assert.deepEqual(others, []);
  assert.deepEqual([team.ask, team.askedAt], ["검색이 너무 느려. 빠르게 해 줘", noon]);
  assert.deepEqual([team.result?.title, team.result?.text, team.state], ["검색을 빠르게", "검색이 40배 빨라졌습니다.", "partial"]);
  assert.deepEqual(
    team.parts?.map(({ title, text }) => [title, text]),
    [
      ["색인 만들기", "색인이 src/index.ts에 있습니다. 1,200개 상품에서 찾는 데 8 ms 걸립니다. 자세한 측정은 bench.md에 있습니다."],
      ["자주 찾는 말 먼저 보기", "표를 만들었습니다."],
    ],
  );
  assert.equal(day.brief(date)?.line, "검색을 빠르게");
  assert.deepEqual([team.group, team.tab, team.team, team.sessionId], ["가게", "팀 · 검색을 빠르게", entry.teamId, `team:${entry.teamId}`]);
  assert.deepEqual(team.files, ["src/index.ts", "조사/색인.md"]);
  // The journal looks for pictures among them.
  const [kept] = day.between(date, noon, f.now());
  assert.deepEqual(kept.files, ["src/index.ts", "/harbor/teams-files/11111111/조사/색인.md"]);
  // Only the time its members were at it.
  assert.equal(daySpent(team.spans), 30 * MIN);
  assert.equal(day.brief(date)?.worked, 30 * MIN);

  // Opened again, it goes on, and a task that is finished again keeps its line.
  f.skip(10 * MIN);
  day.record({ ...entry, taskId: "T1", ask: "색인 만들기", result: "한글도 찾습니다.", startedAt: noon + 180 * MIN, endedAt: f.now(), files: [] });
  const [again] = day.view().tasks;
  assert.deepEqual([again.id, again.state], [team.id, "working"]);
  assert.deepEqual(again.parts?.map(({ text }) => text), ["표를 만들었습니다.", "한글도 찾습니다."]);
  day.record({ ...over, result: "한글 검색도 됩니다.", outcome: "done", endedAt: f.now() });
  day.close();
  day.record({ ...entry, taskId: "T9", ask: "늦은 일", result: "", startedAt: noon, endedAt: noon, files: [] });

  // It is no terminal that was cut when Harbor closed.
  const next = f.open();
  const seen = () => next.view().tasks.map((one) => [one.team, one.ask, one.askedAt, one.state, one.result?.text, one.parts?.length]);
  assert.deepEqual(seen(), [[entry.teamId, over.ask, noon, "done", "한글 검색도 됩니다.", 2]]);
  await f.pass(next, 10 * S);
  assert.equal(seen().length, 1);
  assert.equal(f.reads, 0);
});

test("a team stands on each day its members worked on it, with its goal and when that was set", (t) => {
  const evening = new Date(2026, 0, 15, 23, 30).getTime();
  const f = fixture(t, evening);
  const day = f.open();
  const entry = {
    teamId: "t1", title: "긴 일", hostId: "s1", cwd: "/data/run", provider: "claude" as const,
    outcome: "failed" as const, result: "학습이 끝나지 않았습니다.", files: [],
  };
  const goal = { text: "모델을 끝까지 학습시켜 줘", at: evening - 30 * MIN };
  f.skip(60 * MIN);
  day.record({ ...entry, taskId: "T1", ask: "학습 돌리기", startedAt: evening, endedAt: f.now() }, [], goal);
  const told = (date: string) =>
    day.view(date).tasks.map((task) => [task.ask, task.askedAt, task.state, task.parts?.map(({ title }) => title), daySpent(task.spans) / MIN]);
  const line = [goal.text, goal.at, "working", ["학습 돌리기"], 30];
  assert.deepEqual(told("2026-01-15"), [line]);
  assert.deepEqual(told("2026-01-16"), [line]);
  assert.equal(day.view("2026-01-16").tasks[0].group, "run");

  // One that ran longer than Harbor looks back stands where it ended.
  f.skip(6 * 24 * 60 * MIN);
  day.record({ ...entry, taskId: "T2", ask: "긴 학습", startedAt: evening, endedAt: f.now() }, [], goal);
  day.record({ ...entry, taskId: "team", ask: goal.text, startedAt: goal.at, endedAt: f.now() });
  assert.deepEqual(told("2026-01-22"), [[goal.text, goal.at, "failed", ["긴 학습"], 30]]);
  assert.deepEqual(told("2026-01-16"), [line]);
});

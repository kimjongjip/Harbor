import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TurnEvent } from "./team-ports.js";
import {
  bareCommand,
  changedLines,
  changeStep,
  commandAction,
  commandStep,
  CONVERSATION_GONE,
  patchFiles,
  plain,
  shown,
  teamAction,
  TurnReader,
} from "./team-stream.js";

type Json = Record<string, any>;
const cwd = "C:\\work\\app";
const at = 1_798_000_000_000;

/** A record of a turn, and what a reader makes of it. */
function read(provider: "claude" | "codex", records: (Json | string)[]) {
  const reader = new TurnReader(provider, "local");
  const events: TurnEvent[] = [];
  const all = [{ t: "start", cwd }, ...records];
  all.forEach((r, i) => events.push(...reader.push(typeof r === "string" ? r : JSON.stringify({ at: at + i, ...r }))));
  return { events, end: reader.over, reader };
}
const out = (line: Json) => ({ t: "out", s: JSON.stringify(line) });
const exit = (more: Json = {}) => ({ t: "exit", code: 0, ...more });
const steps = (events: TurnEvent[]) =>
  events.flatMap((e) => {
    if (e.kind !== "step") return [];
    const { at: _, ...step } = e.step;
    return [step];
  });
const doings = (events: TurnEvent[]) => events.flatMap((e) => (e.kind === "doing" ? [e.text] : []));
const of = <K extends TurnEvent["kind"]>(events: TurnEvent[], kind: K) => events.filter((e): e is Extract<TurnEvent, { kind: K }> => e.kind === kind);

// ---- The lines of Claude Code 2.x (`--output-format stream-json --verbose`).
const init = out({ type: "system", subtype: "init", cwd, session_id: "s-1", tools: [] });
let messages = 0;
const usage = (input: number, output = 5) => ({ input_tokens: 2, cache_creation_input_tokens: input, cache_read_input_tokens: 1000, output_tokens: output });
const says = (block: Json, more: Json = {}, id = `m-${++messages}`) => out({ type: "assistant", message: { id, role: "assistant", content: [block], usage: usage(100) }, parent_tool_use_id: null, ...more });
const uses = (id: string, name: string, input: Json) => says({ type: "tool_use", id, name, input });
const gets = (id: string, content: unknown, result?: unknown, is_error = false) =>
  out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error }] }, tool_use_result: result });
const result = (more: Json = {}) =>
  out({ type: "result", subtype: "success", is_error: false, result: "다 했습니다.", usage: { ...usage(100), output_tokens: 300 }, modelUsage: { haiku: { contextWindow: 200_000 } }, ...more });

// ---- The lines of Codex 0.1xx (`exec --json`).
const thread = out({ type: "thread.started", thread_id: "t-1" });
const turn = out({ type: "turn.started" });
const item = (value: Json, type = "completed") => out({ type: `item.${type}`, item: value });
const over = out({ type: "turn.completed", usage: { input_tokens: 9000, cached_input_tokens: 8000, output_tokens: 700 } });
const shell = (command: string) => `"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command '${command}'`;

describe("names of files, commands and changes", () => {
  test("paths are shown from the working folder on", () => {
    assert.equal(shown("C:\\work\\app\\src\\a.ts", cwd), "src/a.ts");
    assert.equal(shown("c:/WORK/app/src/a.ts", cwd), "src/a.ts");
    assert.equal(shown("/c/work/app/src/a.ts", cwd), "src/a.ts");
    assert.equal(shown(cwd, cwd), ".");
    assert.equal(shown("C:\\work\\app2\\a.ts", cwd), "C:/work/app2/a.ts");
    assert.equal(shown("C:\\one\\two\\three\\four\\a.ts", cwd), "…/three/four/a.ts");
    assert.equal(shown("/home/u/app/src/a.py", "/home/u/app"), "src/a.py");
    assert.equal(shown("/home/u/App/a.py", "/home/u/app"), "…/u/App/a.py");
    assert.equal(shown("./src/a.ts", cwd), "src/a.ts");
  });

  test("a command that only looks is reading or searching", () => {
    const kind = (command: string) => [commandAction(command, cwd).kind, commandAction(command, cwd).text];
    assert.deepEqual(kind("cat src/a.ts"), ["read", "src/a.ts"]);
    assert.deepEqual(kind("Get-Content -LiteralPath p1.txt"), ["read", "p1.txt"]);
    assert.deepEqual(kind("Get-Content src\\a.ts -TotalCount 20 | Select-Object -First 5"), ["read", "src/a.ts"]);
    assert.deepEqual(kind("cd /c/work/app && sed -n '1,40p' src/a.ts"), ["read", "src/a.ts"]);
    assert.deepEqual(kind("head -n 5 a b c d"), ["read", "a, b, c 외 1개"]);
    assert.deepEqual(kind(`rg -n "a|b" src | head -5`), ["search", `rg -n "a|b" src | head -5`]);
    assert.deepEqual(kind("cat a.log | grep error"), ["search", "cat a.log | grep error"]);
    assert.deepEqual(kind("git grep teams"), ["search", "git grep teams"]);
    // These do more than look.
    for (const command of ["cat a > b", "sed -i s/a/b/ a.ts", "find . -name '*.o' -delete", "ls; rm a", "cat a | sh", "echo $(cat a)", "cat a && npm test", "npm test"])
      assert.equal(commandAction(command, cwd).kind, "command", command);
  });

  test("Codex's commands are shown without the shell around them", () => {
    assert.equal(bareCommand(shell("sleep 1; ls")), "sleep 1; ls");
    assert.equal(bareCommand(`/bin/bash -lc "rg -n \\"hello\\" ."`), `rg -n "hello" .`);
    assert.equal(bareCommand("npm test"), "npm test");
    assert.equal(bareCommand("bash run.sh"), "bash run.sh");
  });

  test("the outcome of a command", () => {
    const step = (command: string, output: string, code: number | null | undefined) => {
      const { at: _, ...rest } = commandStep(command, cwd, at, output, code);
      return rest;
    };
    assert.deepEqual(step("npm test", "\x1b[32mok\x1b[0m\r\n", 0), { kind: "command", text: "npm test", detail: "ok", ok: true });
    assert.deepEqual(step("npm test", "bad", 2), { kind: "command", text: "npm test", detail: "bad\n\n(종료 코드 2)", ok: false });
    assert.deepEqual(step("npm test", "", null), { kind: "command", text: "npm test", ok: false });
    // Finding nothing is fine; what was read is not repeated.
    assert.deepEqual(step("rg x", "", 1), { kind: "search", text: "rg x", ok: true });
    assert.deepEqual(step("cat a", "the text", 0), { kind: "read", text: "a", detail: "$ cat a", ok: true });
    assert.deepEqual(step("cat a", "no such file", 1), { kind: "read", text: "a", detail: "$ cat a\n\nno such file\n\n(종료 코드 1)", ok: false });
    // The end of a long output says how it went.
    const long = step("npm test", "x".repeat(5000) + "END", 0).detail!;
    assert.ok(long.length <= 2000 && long.startsWith("…") && long.endsWith("END"));
    assert.equal(plain("10%\r20%\r100%\r\ndone\n"), "100%\ndone");
  });

  test("changes are counted in lines", () => {
    assert.deepEqual(changedLines("a\nb\nc\n", "a\nB\nc\n"), ["-b", "+B"]);
    assert.deepEqual(changedLines("", "a\nb\n"), ["+a", "+b"]);
    assert.deepEqual(changedLines("a\n", "a\n"), []);
    assert.equal(changeStep("a.ts", ["-b", "+B", "+C", " d"], at).text, "a.ts +2 −1");
    assert.equal(changeStep("a.ts", [], at, { gone: true }).text, "a.ts 지움");
    // The record leaves out the middle of a long text.
    assert.equal(changeStep("a.ts", ["+a…[9000 characters, 40 lines left out]…b"], at).text, "a.ts +41");
    const patch = "*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n@@ x\n a\n-b\n+c\n*** Add File: n.txt\n+one\n*** End Patch";
    assert.deepEqual(patchFiles(patch), [
      { path: "src/a.ts", to: "src/b.ts", lines: ["@@ x", " a", "-b", "+c"] },
      { path: "n.txt", lines: ["+one"] },
    ]);
  });

  test("a team tool is told in the user's words", () => {
    assert.deepEqual(teamAction("say", { text: "안녕", to: ["a"] }), { doing: "팀에 말하는 중", kind: "tool", text: "팀에 말함", detail: '안녕\n["a"]' });
  });
});

describe("a turn of Claude Code", () => {
  test("its work becomes steps", () => {
    const { events, end } = read("claude", [
      init,
      says({ type: "thinking", thinking: "먼저 읽자." }),
      uses("t1", "Read", { file_path: `${cwd}\\src\\a.ts`, offset: 10, limit: 5 }),
      gets("t1", "10\tconst a"),
      uses("t2", "Edit", { file_path: `${cwd}\\src\\a.ts`, old_string: "a", new_string: "b" }),
      gets("t2", "The file has been updated", { filePath: "a", structuredPatch: [{ lines: [" x", "-a", "+b", "+c"] }] }),
      uses("t3", "Write", { file_path: `${cwd}\\n.txt`, content: "one\ntwo\n" }),
      gets("t3", "File created", { type: "create", content: "one\ntwo\n", structuredPatch: [] }),
      uses("t4", "Bash", { command: "npm test", description: "Run tests" }),
      gets("t4", "Exit code 1\nfailed", "Error: Exit code 1", true),
      uses("t5", "Grep", { pattern: "teams", path: `${cwd}\\src` }),
      gets("t5", [{ type: "text", text: "src/a.ts" }]),
      uses("t6", "ToolSearch", { query: "select:mcp__team__say" }),
      gets("t6", ""),
      uses("t7", "mcp__team__say", { to: "all", text: "안녕" }),
      gets("t7", [{ type: "text", text: "Noted." }]),
      uses("t8", "mcp__docs__find", { q: 1 }),
      gets("t8", "no", undefined, true),
      says({ type: "text", text: "다 했습니다." }),
      result(),
      exit(),
    ]);
    assert.deepEqual(events[0], { kind: "session", id: "s-1" });
    assert.deepEqual(steps(events), [
      { kind: "think", text: "먼저 읽자." },
      { kind: "read", text: "src/a.ts · 10~14줄", ok: true },
      { kind: "edit", text: "src/a.ts +2 −1", detail: " x\n-a\n+b\n+c", ok: true },
      { kind: "edit", text: "n.txt +2", detail: "+one\n+two", ok: true },
      { kind: "command", text: "npm test", detail: "failed\n\n(종료 코드 1)", ok: false },
      { kind: "search", text: "teams · src", ok: true },
      { kind: "tool", text: "팀에 말함", detail: "all\n안녕", ok: true },
      { kind: "tool", text: "docs · find", detail: "no", ok: false },
      { kind: "text", text: "다 했습니다." },
    ]);
    assert.ok(["src/a.ts 읽는 중", "npm test 실행 중", "teams 찾는 중", "팀에 말하는 중"].every((d) => doings(events).includes(d)));
    assert.deepEqual(end, { how: "done", text: "다 했습니다." });
  });

  test("tokens are counted once for each message, over all of them", () => {
    const { events } = read("claude", [
      init,
      says({ type: "text", text: "하나" }, {}, "same"),
      says({ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }, {}, "same"),
      gets("t1", "a"),
      says({ type: "text", text: "둘" }, {}, "other"),
      // What a helper of its own used is part of the output, not of what it holds in mind.
      says({ type: "text", text: "조수" }, { parent_tool_use_id: "t9" }, "helper"),
      result(),
      exit(),
    ]);
    assert.deepEqual(of(events, "tokens"), [{ kind: "tokens", tokens: { input: 2204, cached: 2000, output: 300 }, context: 0.6, size: 1102 }]);
    // Without an end the messages alone have to do.
    const cut = read("claude", [init, says({ type: "text", text: "하나" })]).reader.gone(false);
    assert.deepEqual(cut, { end: { how: "lost", text: "하나" }, events: [{ kind: "tokens", tokens: { input: 1102, cached: 1000, output: 0 } }] });
  });

  test("a held command has one step, a parallel command goes on", () => {
    const { events } = read("claude", [
      init,
      uses("t1", "Bash", { command: "git push" }),
      uses("t2", "Bash", { command: "npm test" }),
      { t: "held", id: "h1", command: "git push", rule: "push", why: "it", use: "t1" },
      gets("t1", "Harbor held this command back", undefined, true),
      gets("t2", "ok"),
      exit(),
    ]);
    assert.deepEqual(of(events, "held"), [{ kind: "held", id: "h1", command: "git push", rule: "push", why: "it" }]);
    const [held, ran, ...more] = steps(events);
    assert.deepEqual([held.text, held.ok, ran.text, ran.ok, more.length], ["git push", false, "npm test", true, 0]);
    assert.match(held.detail!, /^허락이 필요한 명령이라 실행하지 않고 나에게 물음/);
    assert.deepEqual(doings(events).slice(-2), ["npm test 실행 중", "생각하는 중"]);
  });

  test("limits are shares that are left", () => {
    const limits = (info: Json) => out({ type: "rate_limit_event", rate_limit_info: info });
    const open = { status: "allowed", unifiedWindows: { five_hour: { utilization: 0.125, resetsAt: 1_798_010_000, status: "allowed" }, seven_day: { utilization: 0.43, resetsAt: 1_798_268_400, status: "allowed" }, seven_day_opus: { utilization: 0.5, status: "allowed" } } };
    const rejected = { status: "rejected", rateLimitType: "five_hour", resetsAt: 1_798_010_000 };
    const { events, end } = read("claude", [
      init,
      limits(open),
      limits(open),
      limits(rejected),
      says({ type: "text", text: "You've hit your session limit · resets 9pm" }),
      result({ is_error: true, result: "You've hit your session limit · resets 9pm" }),
      exit({ code: 1 }),
    ]);
    assert.deepEqual(
      of(events, "limits").map((l) => [l.reading.state, l.reading.windows]),
      [
        ["open", [{ kind: "session", left: 87.5, resetsAt: 1_798_010_000_000 }, { kind: "week", left: 57, resetsAt: 1_798_268_400_000 }, { kind: "model-week", left: 50 }]],
        ["reached", [{ kind: "session", left: 0, resetsAt: 1_798_010_000_000 }]],
      ],
    );
    assert.deepEqual([end!.how, end!.resetsAt], ["limit", 1_798_010_000_000]);
    // Whoever pays for more goes on.
    assert.equal(of(read("claude", [init, limits({ ...rejected, isUsingOverage: true })]).events, "limits")[0].reading.state, "open");
    // A refusal without any reading still tells the others.
    const bare = read("claude", [init, result({ is_error: true, result: "You've hit your weekly limit" }), exit({ code: 1 })]);
    assert.deepEqual(of(bare.events, "limits").map((l) => l.reading.state), ["reached"]);
  });

  test("a later answer counts, its failure does not undo a good one", () => {
    const good = [init, says({ type: "text", text: "다 했습니다." }), result()];
    assert.equal(read("claude", [...good, says({ type: "text", text: "뒤에서 돌던 것도 끝" }), result({ result: "뒤에서 돌던 것도 끝" }), exit()]).end!.text, "뒤에서 돌던 것도 끝");
    assert.deepEqual(read("claude", [...good, result({ is_error: true, result: "API Error: 529" }), exit({ code: 1 })]).end, { how: "done", text: "다 했습니다." });
  });

  test("retries and a shortened conversation are told", () => {
    const { events } = read("claude", [init, out({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, error_status: 529, error: "overloaded" }), out({ type: "system", subtype: "compact_boundary" })]);
    assert.deepEqual(of(events, "warning"), [{ kind: "warning", text: "AI 서비스에 다시 연결하는 중 (2/10) · 529 overloaded" }]);
    assert.deepEqual(steps(events), [{ kind: "think", text: "대화가 길어져 앞부분을 간추림" }]);
  });
});

describe("a turn of Codex", () => {
  test("its work becomes steps", () => {
    const path = `${cwd}\\p1.txt`;
    const { events, end } = read("codex", [
      thread,
      // Remarks about its settings are not for the user.
      item({ id: "i0", type: "error", message: "Codex is ignoring 1 unrecognized configuration setting." }),
      turn,
      item({ id: "i1", type: "tool_call", tool: "exec" }, "started"),
      { t: "patch", s: "*** Begin Patch\n*** Add File: p1.txt\n+alpha\n+beta\n*** End Patch" },
      item({ id: "i2", type: "file_change", changes: [{ path, kind: "add" }], status: "in_progress" }, "started"),
      item({ id: "i2", type: "file_change", changes: [{ path, kind: "add" }], status: "completed" }),
      { t: "patch", s: "*** Begin Patch\n*** Update File: p1.txt\n@@\n alpha\n-beta\n+gamma\n*** End Patch" },
      item({ id: "i3", type: "file_change", changes: [{ path, kind: "update" }], status: "completed" }),
      item({ id: "i4", type: "file_change", changes: [{ path, kind: "delete" }], status: "completed" }),
      item({ id: "i5", type: "command_execution", command: shell("Get-Content p1.txt"), status: "in_progress" }, "started"),
      item({ id: "i5", type: "command_execution", command: shell("Get-Content p1.txt"), aggregated_output: "alpha\r\n", exit_code: 0, status: "completed" }),
      item({ id: "i6", type: "command_execution", command: shell("npm test"), aggregated_output: "", exit_code: null, status: "declined" }),
      item({ id: "i7", type: "mcp_tool_call", server: "team", tool: "done", arguments: { report: "끝" }, result: { content: [{ type: "text", text: "Noted." }] }, error: null, status: "completed" }),
      item({ id: "i8", type: "mcp_tool_call", server: "docs", tool: "find", arguments: {}, result: null, error: { message: "no" }, status: "failed" }),
      item({ id: "i9", type: "web_search", query: "node test" }),
      item({ id: "i10", type: "reasoning", text: "**생각**" }),
      item({ id: "i11", type: "agent_message", text: "다 했습니다." }),
      over,
      exit(),
    ]);
    assert.deepEqual(events[0], { kind: "session", id: "t-1" });
    assert.deepEqual(of(events, "warning"), []);
    assert.deepEqual(steps(events), [
      { kind: "edit", text: "p1.txt +2", detail: "+alpha\n+beta", ok: true },
      { kind: "edit", text: "p1.txt +1 −1", detail: " alpha\n-beta\n+gamma", ok: true },
      { kind: "edit", text: "p1.txt 지움", ok: true },
      { kind: "read", text: "p1.txt", detail: "$ Get-Content p1.txt", ok: true },
      { kind: "command", text: "npm test", ok: false },
      { kind: "tool", text: "맡은 일을 마쳤다고 알림", detail: "끝", ok: true },
      { kind: "tool", text: "docs · find", detail: "no", ok: false },
      { kind: "web", text: "node test", ok: true },
      { kind: "think", text: "생각" },
      { kind: "text", text: "다 했습니다." },
    ]);
    assert.ok(["p1.txt 고치는 중", "p1.txt 읽는 중"].every((d) => doings(events).includes(d)));
    assert.deepEqual(end, { how: "done", text: "다 했습니다." });
    assert.deepEqual(of(events, "tokens"), [{ kind: "tokens", tokens: { input: 9000, cached: 8000, output: 700 } }]);
  });

  test("the count of a conversation that went on is that of this turn", () => {
    const limits = { limit_id: "codex", primary: { used_percent: 12, window_minutes: 300, resets_at: 1_798_010_000 }, secondary: { used_percent: 40.5, window_minutes: 10_080, resets_at: 1_798_268_400 } };
    const record = {
      t: "usage",
      before: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 300 },
      after: { input_tokens: 9000, cached_input_tokens: 7500, output_tokens: 400 },
      last: { total_tokens: 13_600 },
      window: 272_000,
      limits,
    };
    const { events } = read("codex", [thread, turn, item({ id: "i1", type: "agent_message", text: "네" }), over, record, exit()]);
    assert.deepEqual(of(events, "tokens"), [{ kind: "tokens", tokens: { input: 4000, cached: 3500, output: 100 }, context: 5, size: 13600 }]);
    assert.deepEqual(of(events, "limits")[0].reading, {
      provider: "codex",
      hostId: "local",
      state: "open",
      windows: [
        { kind: "session", left: 88, resetsAt: 1_798_010_000_000 },
        { kind: "week", left: 59.5, resetsAt: 1_798_268_400_000 },
      ],
      at: at + 5,
    });
  });

  test("refusals and retries", () => {
    const { events, end } = read("codex", [
      thread,
      turn,
      out({ type: "error", message: "Reconnecting... 2/5" }),
      out({ type: "error", message: "You've hit your usage limit. Try again later." }),
      out({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again later." } }),
      { t: "usage", limits: { limit_id: "codex", primary: { used_percent: 100, window_minutes: 300, resets_at: 1_798_010_000 } } },
      exit({ code: 1 }),
    ]);
    assert.equal(of(events, "warning")[0].text, "AI 서비스에 다시 연결하는 중 (2/5)");
    assert.deepEqual(end, { how: "limit", text: "", error: "Codex 사용 한도에 닿았습니다.", resetsAt: 1_798_010_000_000 });
    assert.deepEqual(of(events, "limits").map((l) => l.reading.state), ["open", "reached"]);
  });
});

describe("the end of a turn", () => {
  const ended = (records: (Json | string)[], provider: "claude" | "codex" = "claude") => read(provider, records).end;
  const failed = (text: string) => ended([init, result({ is_error: true, result: text }), exit({ code: 1 })])!;

  test("reasons are told apart", () => {
    assert.deepEqual(failed("Invalid API key · Please run /login"), { how: "login", text: "", error: "Claude Code 로그인이 필요합니다." });
    assert.equal(ended([init, result({ is_error: true, result: "no", api_error_status: 401 }), exit({ code: 1 })])!.how, "login");
    assert.deepEqual(failed("API Error: 529 overloaded"), { how: "failed", text: "", error: "Claude Code 오류: API Error: 529 overloaded" });
    assert.equal(failed("this file mentions a limit").how, "failed");
    const err = (s: string) => ({ t: "err", s });
    assert.equal(ended([err("No conversation found with session ID: 1"), exit({ code: 1 })])!.error, CONVERSATION_GONE);
    assert.equal(ended([err("Error: thread/resume failed: no rollout found for thread id 1"), exit({ code: 1 })], "codex")!.error, CONVERSATION_GONE);
    assert.equal(ended([err("Not logged in. Run codex login"), exit({ code: 1 })], "codex")!.how, "login");
    assert.deepEqual(ended([exit({ code: null, why: "start", text: "ENOENT" })]), { how: "failed", text: "", error: "Claude Code를 시작하지 못했습니다: ENOENT" });
    assert.match(ended([exit({ why: "hooks" })], "codex")!.error!, /^이 컴퓨터의 Codex에서 Harbor의 안전장치가 켜지지 않아/);
    assert.deepEqual(ended([init, says({ type: "text", text: "반쯤" }), exit({ code: 143, why: "stop" })]), { how: "stopped", text: "반쯤" });
    assert.match(ended([init, exit({ code: 143, why: "deadline" })])!.error!, /시간이 지나/);
    // It had answered and only did not leave.
    for (const why of ["answered", "deadline"]) assert.deepEqual(ended([init, result(), exit({ code: 1, why })]), { how: "done", text: "다 했습니다." });
    assert.equal(ended([init, result({ is_error: true, result: "API Error: 529" }), exit({ code: 1, why: "answered" })])!.how, "failed");
    const root = ended([err("--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons"), exit({ code: 1 })])!;
    assert.equal(root.how, "failed");
    assert.match(root.error!, /^root로 로그인한 서버에서는 .*일반 사용자로 로그인하거나.*‘파일 읽고 고치기’/);
    // Ended by something else, without a word.
    assert.deepEqual(ended([init, says({ type: "text", text: "반쯤" }), exit({ code: null })]), { how: "lost", text: "반쯤" });
    // Windows does this to a program that finds no memory, for example.
    assert.deepEqual(ended([init, exit({ code: 3221225794 })]), { how: "lost", text: "", error: "Claude Code가 아무 말 없이 꺼졌습니다. (코드 3221225794)" });
  });

  test("half a line and lines behind the end change nothing", () => {
    const whole = JSON.stringify({ at, ...says({ type: "text", text: "하나" }) });
    const { events, end } = read("claude", [init, whole.slice(0, 80), "", "null", result(), exit(), says({ type: "text", text: "둘" }), exit({ code: 1 })]);
    assert.deepEqual(steps(events), []);
    assert.deepEqual(end, { how: "done", text: "다 했습니다." });
  });

  test("the same action is told again only now and then", () => {
    const reader = new TurnReader("claude", "local");
    const thinking = (ms: number) => reader.push(JSON.stringify({ at: at + ms, ...out({ type: "system", subtype: "thinking_tokens" }) })).length;
    assert.deepEqual([0, 1000, 14_000, 15_000, 16_000].map(thinking), [1, 0, 0, 1, 0]);
  });
});

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import type { HostConfig } from "../shared/types.js";
import { brief, script, turnInput, variables, writeCli, type Report } from "../test/team-cli.js";
import { guardRules } from "./team-guard.js";
import type { TurnEnd, TurnEvent, TurnHandle, TurnInput } from "./team-ports.js";
import { NODE_RUNNER, PYTHON_HELPER, PYTHON_RUNNER } from "./team-runner.js";
import { Turns } from "./team-turn.js";

/** The runner for servers, with this computer as the server. It needs a Python
 * 3 that is not part of the repository. */
const python = process.env.HARBOR_TEST_PYTHON;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: () => unknown, ms = 20_000) {
  for (const end = Date.now() + ms; !(await what()); await sleep(30)) assert.ok(Date.now() < end, "it took too long");
}
type Json = Record<string, any>;
type Seen = { event: TurnEvent; position: number };

/** A server says when a program began. Windows has neither /proc nor ps, so
 * there the programs ask the system itself. */
const onServer = (program: string) =>
  process.platform !== "win32"
    ? program
    : program.replace(
        "def born(pid):\n",
        `def born(pid):
    import ctypes
    kernel, times = ctypes.windll.kernel32, (ctypes.c_uint64 * 4)()
    one = kernel.OpenProcess(0x1000, False, pid)
    kernel.GetProcessTimes(one, *[ctypes.byref(times, 8 * n) for n in range(4)])
    kernel.CloseHandle(one)
    return str(times[0]) if times[0] and not times[1] else ''
`,
      );

/** A server that runs what it is sent, unless it is out of reach. */
async function server(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "harbor-server-")));
  const cwd = join(root, "일감 (it's & more)");
  await mkdir(cwd);
  const cli = await writeCli(root);
  const state = {
    /** Nothing gets there. */
    down: false,
    /** Looks at a request before it is carried out, and may take its time or
     * change it. "lost": the answer gets lost on the way back. */
    each: (_request: Json): "lost" | void | Promise<"lost" | void> => {},
    asked: [] as Json[],
    /** Polls that wait at the same time. */
    open: 0,
    most: 0,
  };
  const remote = async (hostId: string, command: string, input: string) => {
    assert.equal(hostId, "server");
    assert.match(command, /^exec "\$\{SHELL:-\/bin\/sh\}" -i?lc 'exec python3 -'$|^exec '[^']+' -$/);
    if (state.down) throw new Error("서버가 제때 답하지 않았습니다.");
    const [, program, packed] = /^([\s\S]*\nmain\(json\.loads\(base64\.b64decode\(')([^']+)/.exec(input)!;
    const request: Json = JSON.parse(Buffer.from(packed, "base64").toString("utf8"));
    state.asked.push(request);
    const fate = await state.each(request);
    // The CLI of the test is a script, and nothing on a server runs those.
    if (request.do === "look") request.program = process.execPath;
    if (request.do === "make") {
      const job = JSON.parse(request.files["job.json"]);
      request.files["job.json"] = JSON.stringify({ ...job, args: [cli, ...job.args] });
      request.files["runner.py"] = onServer(request.files["runner.py"]);
    }
    if (request.do === "poll") state.most = Math.max(state.most, ++state.open);
    try {
      const printed = await new Promise<string>((resolve, reject) => {
        const home = { HOME: root, USERPROFILE: root, HARBOR_SESSION_TOKEN: "secret", CLAUDECODE: "1" };
        const child = spawn(python!, ["-"], { env: { ...process.env, ...home, CODEX_HOME: join(root, ".codex") }, windowsHide: true });
        let out = "",
          complaint = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (complaint += d));
        child.on("close", (exitCode) => (exitCode === 0 ? resolve(out) : reject(Object.assign(new Error(complaint), { exitCode }))));
        child.stdin.end(`${onServer(program)}${Buffer.from(JSON.stringify(request)).toString("base64")}').decode()))\n`);
      });
      if (fate === "lost") throw new Error("서버가 제때 답하지 않았습니다.");
      // A login shell may greet first.
      return `Welcome!\n${printed}`;
    } finally {
      if (request.do === "poll") state.open--;
    }
  };
  const all: Turns[] = [];
  const open = (now = Date.now) => {
    const turns = new Turns({
      root: join(root, "none"),
      host: () => ({ id: "server", name: "서버", kind: "ssh" }) as HostConfig,
      remote,
      password: async () => undefined,
      now,
    });
    all.push(turns);
    return turns;
  };
  t.after(async () => {
    for (const turns of all) turns.close();
    await rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  });
  return { root, cwd, state, open, go: () => writeFile(join(cwd, "go"), ""), dir: (id: string) => join(root, ".harbor", "team", "turns", id) };
}
const at = (cwd: string, more: Partial<TurnInput>) => turnInput(cwd, { hostId: "server", ...more });
function begin(turns: Turns, input: TurnInput, react: (event: TurnEvent, handle: TurnHandle) => unknown = () => {}) {
  const seen: Seen[] = [];
  const handle = turns.start(input, (event, position) => {
    seen.push({ event, position });
    void handle.then((h) => react(event, h));
  });
  return { handle, seen, ended: handle.then((h) => h.ended) };
}
const report = (end: TurnEnd): Report => {
  assert.equal(end.how, "done", JSON.stringify(end));
  return JSON.parse(end.text);
};
const only = <K extends TurnEvent["kind"]>(seen: Seen[], kind: K) =>
  seen.map((s) => s.event).filter((e): e is Extract<TurnEvent, { kind: K }> => e.kind === kind);
const steps = (seen: Seen[]) => only(seen, "step").map(({ step }) => [step.kind, step.text, step.ok] as const);

describe("a turn on a server", { concurrency: 5, skip: !python }, () => {
  test("Claude works there as it does here", { timeout: 90_000 }, async (t) => {
    const it = await server(t);
    const project = join(it.root, "project");
    await mkdir(project);
    const push = "git push origin main";
    const card = "너는 개발자다. ‘따옴표’ 😀\n".repeat(8000);
    const input = at(it.cwd, {
      card,
      closed: [{ path: project, why: "This is the user's own folder." }],
      must: { tools: ["done"], text: "You have not handed in T1 yet." },
      prompt: "한글 프롬프트\n" + script(["text", "시작"], ["sh", push], ["call", "say", { text: "안녕 👋" }], ["until", "go"], ["sh", push], ["write", join(project, "a.ts")], ["sh", `apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: ${join(project, "b.ts")}\n+one\n*** End Patch\nEOF`]),
    });
    const { handle, seen, ended } = begin(it.open(), input, async (event, h) => {
      if (event.kind === "held") await h.allow(event.command);
      if (event.kind !== "call") return;
      assert.deepEqual(event.args, { text: "안녕 👋" });
      await h.give("m1", "[팀 메시지] 첫째 “하나”");
      await h.reply(event.id, "Noted.");
      await Promise.all([h.give("m2", "[팀 메시지] 둘째"), h.give("m3", "[팀 메시지] 셋째")]);
      await it.go();
    });
    const said = report(await ended);
    assert.match(said.told[0], /^Harbor held this command back because it puts work/);
    assert.deepEqual(said.told.slice(1), [
      "Noted.\n\n[팀 메시지] 첫째 “하나”",
      "[팀 메시지] 둘째\n\n[팀 메시지] 셋째",
      "This is the user's own folder.",
      "This is the user's own folder.",
      "You have not handed in T1 yet.",
    ]);
    // Longer than an argument may be there.
    assert.deepEqual([said.card, said.prompt], [brief(card), "한글 프롬프트\n"]);
    assert.deepEqual(only(seen, "session"), [{ kind: "session", id: input.session!.id }]);
    assert.deepEqual(only(seen, "given").map((e) => e.ids), [["m1"], ["m2", "m3"]]);
    assert.deepEqual(only(seen, "held").map((e) => [e.id, e.command, e.rule]), [["h1", push, "push"]]);
    assert.deepEqual(steps(seen).slice(0, 5).map(([kind, , ok]) => `${kind} ${ok}`), ["text undefined", "command false", "tool true", "command true", "edit false"]);
    assert.equal(only(seen, "tokens").length, 1);
    assert.deepEqual(only(seen, "warning"), []);
    assert.deepEqual(Object.keys(said.env).filter((k) => /^(?:HARBOR|CLAUDE)/.test(k)), []);
    await (await handle).cleanup();
    assert.equal(existsSync(it.dir(input.turnId)), false);
  });

  test("Codex works there through a hook in Python, with the model of the server's own config", { timeout: 90_000 }, async (t) => {
    const it = await server(t);
    await mkdir(join(it.root, ".codex"));
    await writeFile(join(it.root, ".codex", "config.toml"), 'model = "gpt-6"\nmodel_reasoning_effort = "low"\n[a]\nmodel = "x"\n');
    const input = at(it.cwd, { provider: "codex", prompt: "일을 해요\n" + script(["sh", "git push -f"], ["write", "한글.txt"], ["sh", "npm test"]) });
    const { seen, ended } = begin(it.open(), input);
    const said = report(await ended);
    assert.deepEqual([said.card, said.prompt], ["", `${input.card}\n\n---\n\n일을 해요\n`]);
    assert.equal(said.told.length, 1);
    assert.equal(said.args[said.args.indexOf("--model") + 1], "gpt-6");
    assert.ok(said.args.includes('model_reasoning_effort="low"'));
    assert.ok(!said.args.some((a) => a.includes(said.env.HARBOR_TEAM_TOKEN)));
    assert.deepEqual(steps(seen).slice(0, 3), [["command", "git push -f", false], ["edit", "한글.txt +1", true], ["command", "npm test", true]]);
    assert.deepEqual(only(seen, "tokens"), [{ kind: "tokens", tokens: { input: 500, cached: 400, output: 30 }, context: 10, size: 20000 }]);
    assert.equal(only(seen, "limits")[0].reading.windows[0].left, 75);
  });

  test("answers that get lost and a server that is away for a while change nothing", { timeout: 120_000 }, async (t) => {
    const it = await server(t);
    const lost = new Set<string>();
    it.state.each = (request) => {
      // The first answer to everything that changes something.
      const what = request.do === "write" ? `write ${request.writes[0].name.split("/")[0]}` : request.do;
      if (!/^(?:launch|write)/.test(what) || lost.has(what)) return;
      lost.add(what);
      return "lost";
    };
    const input = at(it.cwd, { prompt: script(["call", "say", { text: "하나" }], ["until", "go"], ["call", "say", { text: "둘" }], ["sh", "ls"]) });
    const { seen, ended } = begin(it.open(), input, async (event, h) => {
      if (event.kind !== "call") return;
      if (event.id === "c1") {
        await h.give("m1", "[팀 메시지] 한 번만");
        await h.reply("c1", "one");
        await until(() => only(seen, "given").length);
        it.state.down = true;
        await it.go();
        await sleep(6000);
        it.state.down = false;
      } else await h.reply("c2", "two");
    });
    const said = report(await ended);
    assert.deepEqual(said.told, ["one\n\n[팀 메시지] 한 번만", "two"]);
    assert.deepEqual([...lost].sort(), ["launch", "write inbox", "write reply"].filter((w) => lost.has(w)));
    assert.ok(lost.has("launch"));
    assert.deepEqual(only(seen, "warning"), [{ kind: "warning", text: "서버와 연결이 끊겨 다시 잇는 중" }]);
    assert.deepEqual(only(seen, "call").map((e) => e.id), ["c1", "c2"]);
    seen.reduce((before, { position, event }) => (assert.ok(position > before || event.kind === "warning" || event.kind === "doing"), position), 0);
  });

  test("a new Harbor goes on where the last one was; two turns share one channel", { timeout: 90_000 }, async (t) => {
    const it = await server(t);
    const old = it.open();
    const inputs = [1, 2].map((n) => at(it.cwd, { prompt: script(["text", `${n}`], ["call", "say", { n }], ["until", "go"], ["sh", "ls"]) }));
    const seen: Seen[][] = [[], []];
    const firsts: TurnHandle[] = [];
    for (const [i, input] of inputs.entries()) firsts.push(await old.start(input, (event, position) => seen[i].push({ event, position })));
    await until(() => seen.every((s) => only(s, "call").length));
    assert.equal(it.state.most, 1);
    for (const handle of firsts) await handle.give("m1", "[팀 메시지] 다시 왔어요");
    old.close();
    const next = it.open();
    const handles = await Promise.all(inputs.map((input, i) => next.attach(input, seen[i].at(-1)!.position, (event, position) => seen[i].push({ event, position }))));
    // What was not heard yet the next Harbor gives once more.
    for (const handle of handles) await handle!.give("m1", "[팀 메시지] 다시 왔어요");
    for (const handle of handles) await handle!.reply("c1", "Noted.");
    await it.go();
    const ends = await Promise.all(handles.map((h) => h!.ended));
    for (const [i, end] of ends.entries()) {
      assert.deepEqual(report(end).told, ["Noted.\n\n[팀 메시지] 다시 왔어요"]);
      assert.equal(only(seen[i], "call").length, 1);
      const again: Seen[] = [];
      const from = seen[i][3].position;
      assert.deepEqual(await (await it.open().attach(inputs[i], from, (event, position) => again.push({ event, position })))!.ended, end);
      assert.deepEqual(again, seen[i].filter((s) => s.position > from));
    }
    await handles[0]!.cleanup();
    assert.equal(await it.open().attach(inputs[0], 5, () => {}), undefined);
    it.state.down = true;
    await assert.rejects(it.open().attach(inputs[1], 5, () => {}), /제때 답하지/);
  });

  test("stopping and the end of its time work without Harbor asking twice", { timeout: 60_000 }, async (t) => {
    const it = await server(t);
    const turns = it.open();
    const one = begin(turns, at(it.cwd, { prompt: script(["text", "잠깐"], ["sleep", 60_000]) }));
    await until(() => only(one.seen, "step").length);
    await (await one.handle).stop();
    assert.deepEqual(await one.ended, { how: "stopped", text: "잠깐" });
    const two = begin(turns, at(it.cwd, { deadlineAt: Date.now() + 3000, prompt: script(["sleep", 60_000]) }));
    assert.deepEqual(await two.ended, { how: "stopped", text: "", error: "정해 둔 시간이 지나 멈췄습니다." });
    // The clock of a server may be hours ahead of Harbor's.
    const behind = () => Date.now() - 3 * 3_600_000;
    report(await begin(it.open(behind), at(it.cwd, { deadlineAt: behind() + 60_000, prompt: script(["sleep", 2500]) })).ended);
  });

  test("a slow login is waited for, and holds up nobody who works already", { timeout: 90_000 }, async (t) => {
    const it = await server(t);
    const turns = it.open();
    const quick = begin(turns, at(it.cwd, { prompt: script(["until", "go"], ["call", "say", { text: "하나" }]) }), (event, h) => event.kind === "call" && h.reply(event.id, "Noted."));
    await until(() => quick.seen.length);
    it.state.each = async (request) => {
      if (request.do === "launch") await sleep(24_000);
    };
    const slow = begin(turns, at(it.cwd, {}));
    await slow.handle;
    await it.go();
    assert.deepEqual(report(await quick.ended).told, ["Noted."]);
    assert.equal(slow.seen.length, 0);
    report(await slow.ended);
  });

  for (const meanwhile of [false, true])
    test(`a turn whose runner does not come ${meanwhile ? "goes on when it comes at the last moment" : "is given up, and does not begin any more"}`, { timeout: 90_000 }, async (t) => {
      const it = await server(t);
      const go = JSON.stringify(join(it.cwd, "go"));
      const input = at(it.cwd, {});
      const state = join(it.dir(input.turnId), "state.json");
      it.state.each = async (request) => {
        if (request.do === "make") request.files["runner.py"] = `import os, time\nwhile not os.path.exists(${go}):\n    time.sleep(0.05)\n${request.files["runner.py"]}`;
        if (request.do !== "end" || !meanwhile) return;
        await it.go();
        await until(() => existsSync(state));
      };
      const { ended } = begin(it.open(), input);
      if (meanwhile) return void report(await ended);
      assert.deepEqual(await ended, { how: "lost", text: "" });
      await it.go();
      await sleep(2000);
      assert.equal(existsSync(state), false);
    });

  test("a CLI that has answered but does not leave is ended, and its answer counts", { timeout: 120_000 }, async (t) => {
    const it = await server(t);
    const answer = { type: "result", subtype: "success", is_error: false, result: "다 했습니다.", usage: { output_tokens: 7 } };
    const { ended } = begin(it.open(), at(it.cwd, { prompt: script(["raw", answer], ["raw", { type: "system", subtype: "status" }], ["sleep", 600_000]) }));
    assert.deepEqual(await ended, { how: "done", text: "다 했습니다." });
  });

  test("what comes while the CLI gives up a call is handed over later", { timeout: 60_000 }, async (t) => {
    const it = await server(t);
    const { seen, ended } = begin(it.open(), at(it.cwd, { prompt: script(["leave", "say", { text: "?" }, 4000], ["until", "go"], ["sh", "ls"]) }), async (event, h) => {
      if (event.kind !== "call") return;
      await h.give("m1", "[팀 메시지] 중요한 말");
      await sleep(5000);
      await h.reply(event.id, "Here it is.");
      await sleep(2000);
      await it.go();
    });
    assert.deepEqual(report(await ended).told, ["[팀 알림] The answer to your earlier call `say`:\nHere it is.\n\n[팀 메시지] 중요한 말"]);
    assert.deepEqual(only(seen, "given").map((e) => e.ids), [["m1"]]);
  });

  test("calls made while Harbor is away are kept", { timeout: 90_000 }, async (t) => {
    const it = await server(t);
    const input = at(it.cwd, { prompt: script(["until", "go"], ["call", "board", {}], ["call", "done", { report: "다 했어요" }], ["busy", "sleep 900"]) });
    const old = it.open();
    const seen: Seen[] = [];
    await old.start(input, (event, position) => seen.push({ event, position }));
    await until(() => seen.length);
    old.close();
    // The last question may still wait there for news.
    await until(() => !it.state.open);
    await sleep(17_000);
    await it.go();
    await until(async () => (await readFile(join(it.dir(input.turnId), "stream.jsonl"), "utf8")).includes('"t":"exit"'));
    const handle = (await it.open().attach(input, seen.at(-1)!.position, (event, position) => seen.push({ event, position })))!;
    const { told } = report(await handle.ended);
    assert.deepEqual(told.slice(0, 2), [
      "Harbor is closed right now and cannot show this. Go on with what you have.",
      "Saved. Harbor is closed right now and carries it out when it opens. Go on with your work.",
    ]);
    assert.match(told[2], /They end together with your turn\./);
    assert.deepEqual(only(seen, "call").map(({ tool, args }) => [tool, args]), [["done", { report: "다 했어요" }]]);
  });
});

test("a server without Python, without the CLI or without the folder says so", { skip: !python }, async (t) => {
  const it = await server(t);
  const bare = (error: unknown, answer?: string) =>
    new Turns({
      root: it.root,
      host: () => ({ id: "server", name: "서버", kind: "ssh" }) as HostConfig,
      remote: async () => {
        if (error) throw error;
        return answer!;
      },
      password: async () => undefined,
    }).start(at(it.cwd, {}), () => {});
  await assert.rejects(bare(Object.assign(new Error("exec: python3: not found"), { exitCode: 127 })), /python3가 없어/);
  // The conductor tells these apart by what the connection says.
  const away = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  await assert.rejects(bare(away), away);
  await assert.rejects(it.open().start(at(join(it.root, "없음"), {}), () => {}), /서버에 작업 폴더가 없습니다/);
});

test("what a killed runner leaves behind is ended, but never a program that got its number since", { skip: !python }, async () => {
  const program = `${PYTHON_HELPER}
import tempfile
ROOT, sent, found = tempfile.mkdtemp(), set(), []
signal.SIGKILL, time.sleep = 9, lambda seconds: None
os.killpg = lambda pid, sign: sent.add('group %d' % pid)
os.kill = lambda pid, sign: sent.add('program %d' % pid)
for start, lives in json.loads(sys.argv[1]):
    boot, born, turn = lambda: start, lambda pid: lives.get(str(pid), ''), 'turn-%d' % (1000 + len(found))
    os.mkdir(at(turn))
    put(at(turn, 'state.json'), json.dumps({'runner': {'pid': 1, 'born': 'a1'}, 'cli': {'pid': 2, 'born': 'a2'}}))
    sent.clear()
    found.append([end({'turn': turn})['runs'], sorted(sent)])
shutil.rmtree(ROOT)
print(json.dumps(found))`;
  // Which start of the computer it is, which numbers are in use and since when.
  const cases = [
    ["a", { 1: "a1", 2: "a2" }],
    ["a", { 2: "a2" }],
    ["a", {}],
    ["a", { 1: "a8", 2: "a9" }],
    ["b", {}],
  ];
  const { stdout } = await promisify(execFile)(python!, ["-c", program, JSON.stringify(cases)]);
  // npm's Codex is gone with the runner; the real one is still in its group.
  // After a new start another program may have a group of that number.
  const ended = [false, ["group 2", "program 2"]];
  assert.deepEqual(JSON.parse(stdout), [[true, []], ended, ended, [false, []], [false, []]]);
});

test("a long line becomes shorter in the same way on a server, whatever is in it", { skip: !python }, async () => {
  const part = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));
  const long = "가나 “다”\n".repeat(9000);
  const lines = [
    JSON.stringify({ type: "user", text: long, list: Array.from({ length: 5000 }, (_, i) => i) }),
    JSON.stringify({ type: "user", list: Array.from({ length: 5000 }, () => "x".repeat(700)) }),
    JSON.stringify({ type: "result", subtype: "success", ...Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`key ${i}`, i])) }),
    long,
    // So deep that a program loses its way in it.
    "[".repeat(50_000) + "]".repeat(50_000),
  ];
  const here = new Function(`${part(NODE_RUNNER, "function cut(", "// ---- Time")}return shorten;`)() as (line: string) => string;
  const there = [part(PYTHON_RUNNER, "def parse(", "# When a program"), part(PYTHON_RUNNER, "def dump(", "# ---- The record"), part(PYTHON_RUNNER, "def cut(", "def away(")].join("\n");
  const program = `import json, sys\n${there}\nprint(json.dumps([shorten(line) for line in json.loads(sys.stdin.buffer.read().decode())]))`;
  const child = spawn(python!, ["-c", program], { windowsHide: true });
  child.stdin.end(JSON.stringify(lines));
  let out = "";
  for await (const text of child.stdout.setEncoding("utf8")) out += text;
  assert.deepEqual(lines.map(here), JSON.parse(out));
  assert.deepEqual(JSON.parse(lines.map(here)[2]), { type: "result", subtype: "success" });
});

test("Python shows the guard what a variable holds, and where the shell stands", { skip: !python }, async () => {
  const part = PYTHON_RUNNER.slice(PYTHON_RUNNER.indexOf("GIVEN = "), PYTHON_RUNNER.indexOf("def fold("));
  const program = `import json, re, sys\n${part}\nprint(json.dumps([filled_code(filled(c)) for c in json.loads(sys.stdin.buffer.read().decode())]))`;
  const child = spawn(python!, ["-c", program], { windowsHide: true });
  const long = `x="${"a=$(b;".repeat(20_000)}\n${"$d = (".repeat(20_000)}`;
  child.stdin.end(JSON.stringify([...variables.map(([command]) => command), long]));
  let out = "";
  for await (const text of child.stdout.setEncoding("utf8")) out += text;
  assert.deepEqual(JSON.parse(out), [...variables.map(([, seen]) => seen), long]);
});

test("the rules of the guard mean the same in Python", { skip: !python }, async () => {
  const rules = guardRules("posix", { cwd: "/home/u/app", copies: true, port: 4317 });
  const commands = [
    ...["git push origin main", "echo 'git push'", "git commit -m 'git push later'", "ls && sudo git -C /srv/app push", "npm publish", "npm test"],
    ...["rm -rf ../data", "rm -rf dist", "cat ~/.ssh/id_ed25519", "curl http://127.0.0.1:4317/api", "kill -9 1234", "pip install 'numpy>=2'", "한글 && git push"],
    ...["python - <<'EOF'\nimport subprocess\nsubprocess.run([\"git\", \"push\"], check=True)\nEOF", "cat > a.md <<'EOF'\ngit push\nEOF", "git log --oneline\ngit push"],
  ];
  const found = rules.map((rule) => commands.map((command) => new RegExp(rule.pattern, "i").test(command)));
  assert.ok(found.some((row) => row[0]) && !found.some((row) => row[5]));
  const program = "import json, re, sys\nrules, commands = json.loads(sys.stdin.buffer.read().decode())\nprint(json.dumps([[bool(re.compile(r, re.I | re.A).search(c)) for c in commands] for r in rules]))";
  const child = spawn(python!, ["-c", program], { windowsHide: true });
  child.stdin.end(JSON.stringify([rules.map((rule) => rule.pattern), commands]));
  let out = "";
  for await (const text of child.stdout.setEncoding("utf8")) out += text;
  assert.deepEqual(JSON.parse(out), found);
});

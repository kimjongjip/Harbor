import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import type { HostConfig } from "../shared/types.js";
import { brief, script, turnInput, variables, writeCli, type Report } from "../test/team-cli.js";
import type { TurnEnd, TurnEvent, TurnHandle, TurnInput } from "./team-ports.js";
import { CONVERSATION_GONE } from "./team-stream.js";
import { NODE_RUNNER } from "./team-runner.js";
import { codexDefaults, launchOf, Turns } from "./team-turn.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(what: () => unknown, ms = 20_000) {
  for (const end = Date.now() + ms; !(await what()); await sleep(30)) assert.ok(Date.now() < end, "it took too long");
}

// What a terminal of Harbor leaves in the environment must not reach a member.
process.env.HARBOR_SESSION_TOKEN = "secret";
process.env.CLAUDECODE = "1";

/** Folders and a fake CLI for one test. */
async function place(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "harbor-turns-")));
  // A name that has to be quoted everywhere.
  const cwd = join(root, "일감 (it's & more)");
  await mkdir(cwd);
  const cli = await writeCli(root);
  const all: Turns[] = [];
  const open = (claude = cli, now = Date.now) => {
    const turns = new Turns({
      root: join(root, "turns 'x'"),
      host: (id) => (id === "local" ? ({ id, name: "이 PC", kind: "local", codexPath: cli } as HostConfig) : undefined),
      remote: () => assert.fail("no server here"),
      password: async () => undefined,
      claude: async () => claude,
      now,
    });
    all.push(turns);
    return turns;
  };
  t.after(async () => {
    for (const turns of all) turns.close();
    // The runner is about to leave its folder.
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const go = () => writeFile(join(cwd, "go"), "");
  return { root, cwd, open, go, dir: (id: string) => join(root, "turns 'x'", id) };
}

type Seen = { event: TurnEvent; position: number };
/** Starts a turn and notes everything it reports. */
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

describe("a turn on this computer", { concurrency: 6 }, () => {
  test("Claude reports what it does, uses team tools and hears messages on the way", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const input = turnInput(at.cwd, {
      prompt: "일을 해요 “따옴표” 👋\n" + script(["text", "시작할게요"], ["sh", "npm test"], ["call", "say", { text: "안녕 👋" }], ["until", "go"], ["sh", "git status"]),
      model: "haiku",
      effort: "low",
      extraFolders: [at.root],
    });
    const { handle, seen, ended } = begin(at.open(), input, async (event, h) => {
      if (event.kind === "call") {
        assert.deepEqual([event.tool, event.args], ["say", { text: "안녕 👋" }]);
        await h.give("m1", "[팀 메시지] 첫째 “하나”");
        await h.reply(event.id, "Noted.");
      }
      if (event.kind === "given" && event.ids[0] === "m1") {
        // Two at once, in this order.
        await Promise.all([h.give("m2", "[팀 메시지] 둘째"), h.give("m3", "[팀 메시지] 셋째")]);
        await at.go();
      }
    });
    const said = report(await ended);
    assert.deepEqual(said.told, ["Noted.\n\n[팀 메시지] 첫째 “하나”", "[팀 메시지] 둘째\n\n[팀 메시지] 셋째"]);
    assert.equal(said.card, input.card);
    assert.equal(said.prompt, "일을 해요 “따옴표” 👋\n");
    assert.deepEqual(only(seen, "session"), [{ kind: "session", id: input.session!.id }]);
    assert.deepEqual(only(seen, "given").map((e) => e.ids), [["m1"], ["m2", "m3"]]);
    assert.deepEqual(steps(seen).slice(0, 4), [
      ["text", "시작할게요", undefined],
      ["command", "npm test", true],
      ["tool", "팀에 말함", true],
      ["command", "git status", true],
    ]);
    assert.deepEqual(only(seen, "doing").slice(0, 3).map((e) => e.text), ["생각하는 중", "npm test 실행 중", "생각하는 중"]);
    assert.deepEqual(only(seen, "tokens"), [{ kind: "tokens", tokens: { input: 400, cached: 360, output: 7 }, context: 0.1, size: 100 }]);
    assert.deepEqual(said.args.slice(4, 10), ["--model", "haiku", "--effort", "low", "--session-id", input.session!.id]);
    assert.ok(said.args.includes("bypassPermissions") && said.args[said.args.indexOf("--add-dir") + 1] === at.root);
    assert.deepEqual(Object.keys(said.env).filter((k) => /^(?:HARBOR|CLAUDE)/.test(k)), []);
    assert.equal(said.env.DISABLE_AUTOUPDATER, "1");
    assert.match(said.env.NO_PROXY, /127\.0\.0\.1,localhost$/);
    seen.reduce((before, { position }) => (assert.ok(position > before), position), 0);
    assert.equal(seen.at(-1)!.event.kind, "tokens");
    await (await handle).cleanup();
    assert.equal(existsSync(at.dir(input.turnId)), false);
  });

  test("Codex does the same through its own hooks, and its count of tokens is that of this turn", { timeout: 90_000 }, async (t) => {
    const at = await place(t);
    const input = turnInput(at.cwd, {
      provider: "codex",
      card: "너는 비판하는 사람이다.\n\"따옴표\"와 \\ 줄바꿈도 있다.",
      prompt: script(["sh", "git push --force"], ["write", "a.txt"], ["call", "say", { text: "하나" }], ["until", "go"], ["sh", "npm test"]),
    });
    const { seen, ended } = begin(at.open(), input, async (event, h) => {
      if (event.kind === "held") await h.give("m1", "[팀 메시지] 한글도 그대로");
      if (event.kind !== "call") return;
      await h.reply(event.id, "Noted.");
      await h.give("m2", "[팀 메시지] 끝나기 전에");
      await at.go();
    });
    const said = report(await ended);
    assert.match(said.told[0], /^Harbor held this command back because it puts work where others see it\. The user was asked\./);
    // The file tool may have come before the message.
    assert.deepEqual(said.told.slice(1).join("\n\n"), "[팀 메시지] 한글도 그대로\n\nNoted.\n\n[팀 메시지] 끝나기 전에");
    assert.equal(said.card, input.card);
    assert.deepEqual(only(seen, "held").map(({ command, rule }) => [command, rule]), [["git push --force", "push"]]);
    assert.deepEqual(steps(seen).slice(0, 4), [
      ["command", "git push --force", false],
      ["edit", "a.txt +1", true],
      ["tool", "팀에 말함", true],
      ["command", "npm test", true],
    ]);
    assert.equal(only(seen, "step")[1].step.detail, "+one");
    assert.deepEqual(only(seen, "session").map((e) => e.id), ["11111111-2222-4333-8444-555555555555"]);
    assert.deepEqual(only(seen, "tokens"), [{ kind: "tokens", tokens: { input: 500, cached: 400, output: 30 }, context: 10, size: 20000 }]);
    const [{ reading }] = only(seen, "limits");
    assert.deepEqual([reading.provider, reading.state, reading.windows], ["codex", "open", [{ kind: "week", left: 75, resetsAt: 1900000000000 }]]);
    assert.ok(!said.args.some((a) => a.includes(said.env.HARBOR_TEAM_TOKEN)), "others can read a command line");
  });

  test("before it ends it hears what waits, then what its task still needs, each once", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const must = { tools: ["done", "blocked"], text: "You have not handed in T1 yet." };
    const first = begin(at.open(), turnInput(at.cwd, { must, prompt: script(["until", "go"]) }));
    await (await first.handle).give("m1", "[팀 메시지] 아직 있어요?");
    await at.go();
    assert.deepEqual(report(await first.ended).told, ["[팀 메시지] 아직 있어요?", must.text]);
    const second = begin(at.open(), turnInput(at.cwd, { must, prompt: script(["call", "done", {}]) }), async (event, h) => {
      if (event.kind === "call") await h.reply(event.id, "Handed in.");
    });
    assert.deepEqual(report(await second.ended).told, ["Handed in."]);
    // A call that was refused is not enough.
    const third = begin(at.open(), turnInput(at.cwd, { must, prompt: script(["call", "done", {}]) }), async (event, h) => {
      if (event.kind === "call") await h.reply(event.id, "Say what you did.", true);
    });
    assert.deepEqual(report(await third.ended).told, ["Say what you did.", must.text]);
  });

  test("a held command goes through once the user allowed it, and closed folders stay closed", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const project = join(at.root, "project"),
      copy = join(project, "copy");
    await mkdir(copy, { recursive: true });
    const push = "git push origin main";
    const input = turnInput(copy, {
      closed: [{ path: project, why: "This is the user's own folder." }],
      allowed: ["git push origin docs"],
      prompt: script(
        ["sh", push],
        ["sh", "git push origin docs \n"],
        ["until", "go"],
        ["sh", push],
        ["write", join(project, "a.ts")],
        ["write", "../b.ts"],
        ["write", "c.ts"],
        ["write", join(at.root, "elsewhere.ts")],
        ["sh", "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: ../d.ts\n+one\n*** End Patch\nEOF"],
      ),
    });
    const { seen, ended } = begin(at.open(), input, async (event, h) => {
      if (event.kind !== "held") return;
      assert.deepEqual([event.command, event.rule, event.why], [push, "push", "puts work where others see it"]);
      await h.allow(event.command);
      await writeFile(join(copy, "go"), "");
    });
    const said = report(await ended);
    assert.equal(said.told.length, 4);
    assert.match(said.told[0], /Do not look for another way to do the same\./);
    assert.deepEqual(said.told.slice(1), Array(3).fill("This is the user's own folder."));
    assert.equal(only(seen, "held").length, 1);
    assert.deepEqual(steps(seen).map(([kind, , ok]) => `${kind} ${ok}`).slice(0, 8), [
      "command false",
      "command true",
      "command true",
      "edit false",
      "edit false",
      "edit true",
      "edit true",
      "command false",
    ]);
  });

  test("the guard goes by where the shell stands", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const copy = join(at.root, "copy"),
      sub = join(copy, "sub");
    await mkdir(sub, { recursive: true });
    const input = turnInput(copy, {
      guard: [{ id: "delete", pattern: '^cd "[^"]*" && rm -rf', why: "deletes a folder" }],
      prompt: script(["sh", "rm -rf build"], ["stand", sub], ["sh", "rm -rf build"], ["stand", copy], ["sh", "rm -rf build"]),
    });
    const { seen, ended } = begin(at.open(), input);
    await ended;
    assert.deepEqual(only(seen, "held").map((e) => [e.command, e.rule]), [["rm -rf build", "delete"]]);
    assert.deepEqual(steps(seen).filter(([kind]) => kind === "command").map(([, , ok]) => ok), [true, false, true]);
  });

  test("stopping ends the CLI and what it started; so does the end of its time", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const { handle, ended } = begin(at.open(), turnInput(at.cwd, { prompt: script(["child", 60_000], ["text", "잠깐"], ["sleep", 60_000]) }));
    const file = join(at.cwd, "child.pid");
    await until(() => existsSync(file));
    await sleep(300);
    const child = Number(await readFile(file, "utf8"));
    assert.ok(alive(child));
    await (await handle).stop();
    assert.deepEqual(await ended, { how: "stopped", text: "잠깐" });
    await until(() => !alive(child));
    const late = begin(at.open(), turnInput(at.cwd, { deadlineAt: Date.now() + 1500, prompt: script(["sleep", 60_000]) }));
    assert.deepEqual(await late.ended, { how: "stopped", text: "", error: "정해 둔 시간이 지나 멈췄습니다." });
    // That time is a length: a clock that is hours ahead, as after a night of sleep, does not use it up.
    const behind = () => Date.now() - 3 * 3_600_000;
    report(await begin(at.open(undefined, behind), turnInput(at.cwd, { deadlineAt: behind() + 60_000, prompt: script(["sleep", 2500]) })).ended);
  });

  test("a CLI that has answered but does not leave is ended, and its answer counts", { timeout: 120_000 }, async (t) => {
    const at = await place(t);
    const answer = { type: "result", subtype: "success", is_error: false, result: "다 했습니다.", usage: { output_tokens: 7 } };
    const { ended } = begin(at.open(), turnInput(at.cwd, { prompt: script(["raw", answer], ["raw", { type: "system", subtype: "status" }], ["sleep", 600_000]) }));
    assert.deepEqual(await ended, { how: "done", text: "다 했습니다." });
  });

  test("a program it leaves behind goes on and does not hold up the end", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const { ended } = begin(at.open(), turnInput(at.cwd, { prompt: script(["child", 30_000]) }));
    report(await ended);
    const child = Number(await readFile(join(at.cwd, "child.pid"), "utf8"));
    assert.ok(alive(child));
    process.kill(child);
  });

  test("background commands of Claude end with the turn, after it was told so once", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const { seen, ended } = begin(at.open(), turnInput(at.cwd, { prompt: script(["busy", "sleep 900"]) }));
    const { told } = report(await ended);
    assert.equal(told.length, 1);
    assert.match(told[0], /still run in the background of this turn:\n- sleep 900\nThey end together with your turn\./);
    assert.equal(only(seen, "tokens").length, 1);
  });

  test("a new Harbor goes on exactly where the last one was, wherever that is", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const input = turnInput(at.cwd, {
      prompt: script(["text", "하나"], ["sh", "git push"], ["call", "say", { text: "둘" }], ["until", "go"], ["write", "a.ts"], ["sh", "ls"]),
    });
    const old = at.open();
    const seen: Seen[] = [];
    let called!: () => void;
    const waits = new Promise<void>((done) => (called = done));
    const first = await old.start(input, (event, position) => {
      seen.push({ event, position });
      if (event.kind === "call") called();
    });
    // Harbor goes in the middle of a call, and the next one answers it. What
    // was not heard yet it gives once more.
    await waits;
    await first.give("m1", "[팀 메시지] 다시 왔어요");
    old.close();
    const { position } = seen.at(-1)!;
    const handle = (await at.open().attach(input, position, (event, position) => seen.push({ event, position })))!;
    await handle.give("m1", "[팀 메시지] 다시 왔어요");
    await handle.reply("c1", "Noted.");
    await at.go();
    const end = await handle.ended;
    assert.deepEqual(report(end).told.slice(1), ["Noted.\n\n[팀 메시지] 다시 왔어요"]);
    assert.deepEqual(only(seen, "call").map((e) => e.id), ["c1"]);
    // Whatever was saved last, the rest comes once and in the same places.
    for (const from of [0, ...seen.map((s) => s.position)]) {
      const again: Seen[] = [];
      const one = (await at.open().attach(input, from, (event, position) => again.push({ event, position })))!;
      assert.deepEqual(await one.ended, end);
      assert.deepEqual(again, seen.filter((s) => s.position > from));
    }
    await handle.cleanup();
    assert.equal(await at.open().attach(input, position, () => {}), undefined);
  });

  test("calls made while Harbor is closed are kept for the next one", { timeout: 90_000 }, async (t) => {
    const at = await place(t);
    const input = turnInput(at.cwd, {
      must: { tools: ["done"], text: "You have not handed in T1 yet." },
      prompt: script(["until", "go"], ["call", "board", {}], ["call", "done", { report: "다 했어요" }]),
    });
    const old = at.open();
    await old.start(input, () => {});
    await sleep(1000);
    old.close();
    await sleep(17_000);
    await at.go();
    await until(async () => (await readFile(join(at.dir(input.turnId), "stream.jsonl"), "utf8")).includes('"t":"exit"'));
    const seen: Seen[] = [];
    const handle = (await at.open().attach(input, 0, (event, position) => seen.push({ event, position })))!;
    assert.deepEqual(report(await handle.ended).told, [
      "Harbor is closed right now and cannot show this. Go on with what you have.",
      "Saved. Harbor is closed right now and carries it out when it opens. Go on with your work.",
    ]);
    assert.deepEqual(only(seen, "call").map(({ tool, args }) => [tool, args]), [["done", { report: "다 했어요" }]]);
  });

  test("what comes while the CLI gives up a call is handed over later", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const { seen, ended } = begin(at.open(), turnInput(at.cwd, { prompt: script(["leave", "say", { text: "?" }, 2000], ["until", "go"], ["sh", "ls"]) }), async (event, h) => {
      if (event.kind !== "call") return;
      await h.give("m1", "[팀 메시지] 중요한 말");
      await sleep(3000);
      await h.reply(event.id, "Here it is.");
      await sleep(1500);
      await at.go();
    });
    assert.deepEqual(report(await ended).told, ["[팀 알림] The answer to your earlier call `say`:\nHere it is.\n\n[팀 메시지] 중요한 말"]);
    assert.deepEqual(only(seen, "given").map((e) => e.ids), [["m1"]]);
  });

  test("long cards and prompts arrive whole with both CLIs", { timeout: 90_000 }, async (t) => {
    const at = await place(t);
    const card = "너는 팀의 개발자다. \"따옴표\" 'and' \\ $HOME %PATH% `x`\n".repeat(900);
    const work = "긴 설명 😀 ".repeat(40_000);
    const [claude, codex] = [
      begin(at.open(), turnInput(at.cwd, { card, prompt: work + script() })),
      begin(at.open(), turnInput(at.cwd, { provider: "codex", card, prompt: work + script() })),
    ];
    const one = report(await claude.ended);
    assert.deepEqual([one.card, one.prompt], [brief(card), brief(work)]);
    // Codex has no option that takes a file.
    const two = report(await codex.ended);
    assert.deepEqual([two.card, two.prompt], ["", brief(`${card}\n\n---\n\n${work}`)]);
  });

  test("two turns that begin at the same moment do not meet, and one id is one turn", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const turns = at.open();
    const inputs = ["하나", "둘"].map((text) => turnInput(at.cwd, { prompt: script(["call", "say", { text }]) }));
    const both = inputs.map((input) =>
      begin(turns, input, async (event, h) => {
        if (event.kind === "call") await h.reply(event.id, `heard ${(event.args as { text: string }).text}`);
      }),
    );
    assert.deepEqual((await Promise.all(both.map((b) => b.ended))).map((end) => report(end).told), [["heard 하나"], ["heard 둘"]]);
    await assert.rejects(turns.start(inputs[0], () => {}), { code: "EEXIST" });
    assert.ok(existsSync(at.dir(inputs[0].turnId)), "the first one keeps its folder");
  });

  test("a CLI that does not call the guard is ended at once", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const { ended } = begin(at.open(), turnInput(at.cwd, { prompt: script(["mute"], ["text", "그냥 할게요"], ["sleep", 60_000]) }));
    const { how, error } = await ended;
    assert.equal(how, "failed");
    assert.match(error!, /Harbor의 안전장치가 켜지지 않아/);
  });

  test("what goes wrong with the CLI is said in plain words", { timeout: 60_000 }, async (t) => {
    const at = await place(t);
    const ends = await Promise.all([
      begin(at.open(join(at.root, "없는 프로그램")), turnInput(at.cwd)).ended,
      begin(at.open(), turnInput(at.cwd, { prompt: script(["exit", 1, "Error: the model is overloaded\n"]) })).ended,
      begin(at.open(), turnInput(at.cwd, { prompt: script(["exit", 1, "No conversation found with session ID: 1"]) })).ended,
      begin(at.open(), turnInput(at.cwd, { provider: "codex", prompt: script(["exit", 1, "Not logged in. Please run codex login."]) })).ended,
      begin(at.open(), turnInput(at.cwd, { prompt: script(["exit", 0, ""]) })).ended,
    ]);
    assert.deepEqual(ends.map((e) => e.how), ["failed", "failed", "failed", "login", "lost"]);
    assert.match(ends[0].error!, /^Claude Code를 시작하지 못했습니다: .*ENOENT/);
    assert.equal(ends[1].error, "Claude Code 오류: Error: the model is overloaded");
    assert.equal(ends[2].error, CONVERSATION_GONE);
    await assert.rejects(at.open().start(turnInput(join(at.root, "gone")), () => {}), /작업 폴더가 없습니다/);
    await assert.rejects(at.open().start(turnInput(at.cwd, { hostId: "other" }), () => {}), /서버를 찾을 수 없습니다/);
  });

  test("a turn whose runner was killed is lost, and its CLI does not go on alone", { timeout: 90_000 }, async (t) => {
    const at = await place(t);
    const input = turnInput(at.cwd, { prompt: script(["text", "하는 중"], ["sleep", 80_000]) });
    const { seen, ended } = begin(at.open(), input);
    await until(() => only(seen, "step").length);
    const state = JSON.parse(await readFile(join(at.dir(input.turnId), "state.json"), "utf8"));
    process.kill(state.runner.pid, "SIGKILL");
    assert.deepEqual(await ended, { how: "lost", text: "하는 중" });
    assert.equal(only(seen, "tokens").length, 1);
    await until(() => !alive(state.cli.pid));
  });
});

/** A record written by hand: what a runner may leave behind. */
async function byHand(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "harbor-turns-"));
  const id = randomUUID();
  const file = join(root, id, "stream.jsonl");
  await mkdir(join(root, id));
  const turns = new Turns({
    root,
    host: (id) => ({ id, name: "이 PC", kind: "local" }) as HostConfig,
    remote: () => assert.fail("no server here"),
    password: async () => undefined,
  });
  t.after(async () => {
    turns.close();
    await rm(root, { recursive: true, force: true });
  });
  const seen: Seen[] = [];
  const attach = async (position = 0) =>
    (await turns.attach({ teamId: "team", turnId: id, hostId: "local", provider: "claude" }, position, (event, position) => seen.push({ event, position })))!;
  return { root, id, file, seen, attach };
}
const line = (value: unknown) => JSON.stringify(value) + "\n";
const saying = (text: string) => line({ t: "out", at: 1, s: JSON.stringify({ type: "assistant", message: { id: text, content: [{ type: "text", text }] } }) });

test("the guard is shown what a variable holds", () => {
  const filled = new Function(`${NODE_RUNNER.slice(NODE_RUNNER.indexOf("const GIVEN ="), NODE_RUNNER.indexOf("const fold ="))}; return (text) => filledCode(filled(text));`)();
  for (const [command, seen] of variables) assert.equal(filled(command), seen);
  const long = `x="${"a=$(b;".repeat(20_000)}\n${"$d = (".repeat(20_000)}`;
  const began = performance.now();
  assert.equal(filled(long), long);
  assert.ok(performance.now() - began < 2000);
});

test("half a line is not read before its end is there", { timeout: 30_000 }, async (t) => {
  const { file, seen, attach } = await byHand(t);
  const whole = Buffer.from(saying("한글") + saying("둘"));
  // In the middle of a letter.
  const cut = whole.indexOf(Buffer.from("한")) + 1;
  await writeFile(file, whole.subarray(0, cut));
  const handle = await attach();
  await sleep(700);
  assert.equal(seen.length, 0);
  await writeFile(file, whole.subarray(cut, whole.length - 1), { flag: "a" });
  await until(() => seen.length === 1);
  await writeFile(file, "\n" + line({ t: "call", at: 2, id: "c1", tool: "say", args: {} }), { flag: "a" });
  await until(() => seen.length === 3);
  assert.deepEqual(steps(seen).map(([, text]) => text), ["한글", "둘"]);
  assert.deepEqual(seen.map((s) => s.position).slice(0, 2), [Buffer.byteLength(saying("한글")), whole.length]);
  await writeFile(file, line({ t: "exit", at: 3, code: null, why: "stop" }), { flag: "a" });
  assert.deepEqual(await handle.ended, { how: "stopped", text: "둘" });
});

test("a line that was cut off by a crash is passed over, and the end that is missing is not waited for", { timeout: 60_000 }, async (t) => {
  const { root, id, file, seen, attach } = await byHand(t);
  // The number of the runner belongs to another program now: this one.
  await writeFile(join(root, id, "state.json"), JSON.stringify({ runner: { pid: process.pid, born: 1_000_000 }, cli: { pid: process.pid, born: 1_000_000 } }));
  await writeFile(file, saying("앞") + '{"t":"out","at":2,"s":"{\\"ty\n' + saying("뒤") + '{"t":"exit","co');
  const handle = await attach();
  await handle.stop();
  assert.deepEqual(await handle.ended, { how: "stopped", text: "뒤" });
  assert.deepEqual(steps(seen).map(([, text]) => text), ["앞", "뒤"]);
  // Nothing goes into a turn that is over.
  await handle.give("m1", "x");
  await handle.reply("c1", "x");
});

test("a turn that a restart of the computer cut off is over, and nothing begins it again", { timeout: 60_000 }, async (t) => {
  const { root, id, file, attach } = await byHand(t);
  // The number of the runner went to the system, which tells nobody since when.
  const born = Date.now() - 24 * 3_600_000;
  await writeFile(join(root, id, "state.json"), JSON.stringify({ runner: { pid: process.platform === "win32" ? 4 : 1, born } }));
  await writeFile(file, saying("앞"));
  const handle = await attach();
  await handle.stop();
  assert.deepEqual(await handle.ended, { how: "stopped", text: "앞" });
  // A runner that needed that long to get going.
  await writeFile(join(root, id, "runner.cjs"), NODE_RUNNER);
  await writeFile(join(root, id, "job.json"), "{}");
  await promisify(execFile)(process.execPath, [join(root, id, "runner.cjs")]);
  assert.equal(await readFile(file, "utf8"), saying("앞"));
});

test("the user's own model is used when none was asked for, and a provider of the user's own stays", () => {
  const machine = { windows: false, asRoot: false, dir: "/t/1", program: "/usr/bin/codex", python: "/usr/bin/python3", codex: codexDefaults('model = "gpt-6"\nmodel_reasoning_effort = "low" # quick\n[tools]\nmodel = "other"\n') };
  const base = turnInput("/w", { provider: "codex" });
  const { args, files } = launchOf(base, machine);
  assert.deepEqual(args.slice(0, 11), ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--disable", "apps", "--disable", "multi_agent", "--model", "gpt-6", "-c"]);
  assert.ok(args.includes('model_reasoning_effort="low"') && args.includes('sandbox_mode="danger-full-access"'));
  assert.deepEqual(Object.keys(files), ["hook.py"]);
  const asked = launchOf({ ...base, model: "gpt-6-luna", session: { id: "s", resume: true }, access: "edit", extraFolders: ["/shared"] }, machine).args;
  assert.deepEqual([asked[1], asked[asked.indexOf("--model") + 1], ...asked.slice(-2)], ["resume", "gpt-6-luna", "s", "-"]);
  assert.ok(!asked.some((a) => a.startsWith("model_reasoning_effort")), "the effort belongs to the user's model");
  assert.ok(asked.includes('sandbox_mode="workspace-write"') && asked.includes('sandbox_workspace_write.writable_roots=["/shared"]'));
  const own = launchOf(base, { ...machine, codex: codexDefaults('model_provider = "mine"\nmodel = "x"') }).args;
  assert.ok(!own.includes("--ignore-user-config") && !own.includes("--model"));
});

test("what a member commits in its copy has the team's signature, elsewhere the user's", () => {
  const machine = { windows: false, asRoot: false, dir: "/t/1", program: "/usr/bin/claude", python: "/usr/bin/python3", codex: {} };
  assert.deepEqual(launchOf(turnInput("/w", { ownCopy: true }), machine).env, {
    DISABLE_AUTOUPDATER: "1",
    GIT_AUTHOR_NAME: "Harbor",
    GIT_AUTHOR_EMAIL: "team@harbor.invalid",
    GIT_COMMITTER_NAME: "Harbor",
    GIT_COMMITTER_EMAIL: "team@harbor.invalid",
  });
  assert.deepEqual(launchOf(turnInput("/w"), machine).env, { DISABLE_AUTOUPDATER: "1" });
});

test("others on a server cannot read the card, and every new conversation gets it", () => {
  const machine = { windows: false, asRoot: false, dir: "/t/1", program: "/usr/bin/cli", python: "/usr/bin/python3", codex: {} };
  const session = { id: "s", resume: true };
  const of = (more: Partial<TurnInput>) => {
    const { args, card, prompt } = launchOf(turnInput("/w", { card: "너는 비판하는 사람이다.", prompt: "일", ...more }), machine);
    assert.ok(!args.some((a) => a.includes("비판")));
    return { file: args.includes("--append-system-prompt-file") && card, prompt };
  };
  for (const more of [{}, { session }]) assert.deepEqual(of(more), { file: "너는 비판하는 사람이다.", prompt: "일" });
  assert.equal(of({ provider: "codex" }).prompt, "너는 비판하는 사람이다.\n\n---\n\n일");
  // The conversation has it already.
  assert.equal(of({ provider: "codex", session }).prompt, "일");
});

test("Claude gets only the tools its access allows, and always those of the team", () => {
  const machine = { windows: true, asRoot: false, dir: "C:\\t\\1", program: "C:\\claude.exe", python: "", codex: {} };
  const of = (access: TurnInput["access"]) => launchOf(turnInput("C:\\w", { access }), machine).args;
  const tools = (access: TurnInput["access"]) => of(access)[of(access).indexOf("--tools") + 1];
  assert.equal(of("full").includes("--tools"), false);
  assert.match(tools("edit"), /Edit,Write/);
  assert.doesNotMatch(tools("edit"), /Bash/);
  assert.doesNotMatch(tools("read"), /Edit|Write|Bash/);
  for (const access of ["edit", "read"] as const) assert.match(of(access)[of(access).indexOf("--allowedTools") + 1], /^mcp__team,/);
  // As root it refuses to go without its questions, so it is told what needs none.
  const root = launchOf(turnInput("/w"), { ...machine, windows: false, asRoot: true }).args;
  assert.ok(!root.includes("bypassPermissions") && !root.includes("--tools"));
  assert.equal(root[root.indexOf("--permission-mode") + 1], "acceptEdits");
  assert.match(root[root.indexOf("--allowedTools") + 1], /^mcp__team,Bash,.*\bRead,Edit,Write,/);
});

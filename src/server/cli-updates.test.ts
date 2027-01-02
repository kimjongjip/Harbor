import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import headless from "@xterm/headless";
import {
  agedRelease,
  cliProcess,
  CliUpdates,
  compareVersions,
  processOwners,
  reportSummary,
  type AgentSession,
  type CliInstall,
  type CliSystem,
  type CliUpdateHost,
  type ProcessRow,
} from "./cli-updates.js";
import { inUpdateWindow, updateNight } from "../shared/cli-updates.js";
import { promptView } from "../shared/cli-prompt-input.js";
import type { LocalSessionRecord } from "./local-sessions.js";

const HOUR = 60 * 60 * 1000;

test("the update window follows the PC's clock and may cross midnight", () => {
  const at = (hour: number) => new Date(2026, 11, 20, hour, 30);
  const night = { startHour: 2, endHour: 6 };
  assert.deepEqual(
    [1, 2, 5, 6].map((h) => inUpdateWindow(night, at(h))),
    [false, true, true, false],
  );
  const late = { startHour: 23, endHour: 3 };
  assert.deepEqual(
    [22, 23, 0, 2, 3].map((h) => inUpdateWindow(late, at(h))),
    [false, true, true, true, false],
  );
  assert.equal(inUpdateWindow({ startHour: 4, endHour: 4 }, at(4)), false);
  // A window crossing midnight belongs to the evening it started on.
  assert.equal(updateNight(late, at(1)), "2026-12-19");
  assert.equal(updateNight(late, at(23)), "2026-12-20");
  assert.equal(updateNight(night, at(3)), "2026-12-20");
});

test("the notice names the versions, then what became of the tabs", () => {
  const night = "2026-12-19";
  const versions = [
    { at: 1, kind: "codex", type: "updated", from: "0.179.0", to: "0.180.0" },
    { at: 2, kind: "claude", type: "updated", from: "2.1.352", to: "2.1.353" },
  ] as const;
  assert.equal(
    reportSummary({ night, events: [...versions] }),
    "Codex 0.179.0 → 0.180.0, Claude Code 2.1.352 → 2.1.353",
  );
  const tabs = [
    { at: 3, kind: "codex", type: "restarted", terminalId: "a" },
    { at: 4, kind: "claude", type: "restart-failed", terminalId: "b" },
    { at: 5, kind: "claude", type: "deferred", terminalId: "c" },
  ] as const;
  assert.equal(
    reportSummary({ night, events: [...versions, ...tabs] }),
    "Codex 0.179.0 → 0.180.0, Claude Code 2.1.352 → 2.1.353. 대화 1개를 다시 열었습니다. 1개 탭은 다시 열지 못했습니다.",
  );
  assert.equal(
    reportSummary({ night, events: [...tabs] }),
    "대화 1개를 다시 열었습니다. 1개 탭은 다시 열지 못했습니다.",
  );
});

test("only a plain release out for a day is installed, never past latest", () => {
  const now = Date.parse("2026-12-20T03:00:00Z");
  const times = {
    created: "2020-01-01T00:00:00Z",
    "2.1.351": "2026-12-16T22:48:00Z",
    "2.1.352": "2026-12-17T15:32:00Z",
    "2.1.353": "2026-12-19T17:37:00Z",
    "2.1.354-beta.1": "2026-12-15T00:00:00Z",
    "2.2.0": "2026-12-10T00:00:00Z",
  };
  assert.equal(agedRelease(times, "2.1.353", now), "2.1.352");
  assert.equal(agedRelease(times, "2.1.353", now + 24 * HOUR), "2.1.353");
  assert.equal(agedRelease({ "1.0.0": "2026-12-19T12:00:00Z" }, "1.0.0", now), undefined);
  assert.equal(compareVersions("0.180.0", "0.179.9"), 1);
  assert.equal(compareVersions("2.1.10", "2.1.9"), 1);
});

test("a terminal's CLI is found under its process, and every process of an install has an owner or not", () => {
  const install = { paths: ["c:\\cli\\claude.exe"] };
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1, path: "C:\\node.exe", started: 10 },
    { pid: 101, ppid: 100, path: "C:\\powershell.exe", started: 11 },
    { pid: 102, ppid: 101, path: "C:\\cmd.exe", started: 12 },
    { pid: 103, ppid: 102, path: "C:\\CLI\\claude.exe", started: 13 },
    // Its search helper runs the same file, later.
    { pid: 104, ppid: 103, path: "C:\\CLI\\claude.exe", started: 50 },
    // Another program's Claude (an editor) outside every terminal.
    { pid: 200, ppid: 1, path: "C:\\editor.exe", started: 5 },
    { pid: 201, ppid: 200, path: "C:\\CLI\\claude.exe", started: 6 },
    // A recycled parent pid: the "parent" started after the child.
    { pid: 300, ppid: 100, path: "C:\\CLI\\claude.exe", started: 1 },
  ];
  assert.equal(cliProcess(rows, 100, install)?.pid, 103);
  assert.equal(cliProcess(rows, 999, install), undefined);
  const owners = processOwners(rows, install, new Map([[100, "tab"]]));
  assert.deepEqual(
    owners.map((o) => [o.row.pid, o.owner]),
    [
      [103, "tab"],
      [104, "tab"],
      [201, undefined],
      [300, "tab"],
    ],
  );
});

function screen(lines: string[], rows = 8) {
  const term = new headless.Terminal({ cols: 60, rows, allowProposedApi: true });
  return new Promise<"empty" | "draft" | "unknown">((resolve) =>
    term.write(lines.join("\r\n"), () =>
      resolve(promptView(term.buffer.active, term.rows, term.cols).state),
    ),
  );
}

test("the input box is empty with a dim placeholder, a draft with typed text, unknown without a box", async () => {
  const rule = "─".repeat(60);
  // Codex: a dim placeholder in the composer.
  assert.equal(await screen(["", "", "", "", rule, "› \x1b[2mAsk Codex to do anything\x1b[0m", rule, "  gpt-5 default"]), "empty");
  assert.equal(await screen(["", "", "", "", rule, "› hello draft", rule, "  gpt-5 default"]), "draft");
  // Claude Code: "❯" and a no-break space, empty or a Korean draft.
  assert.equal(await screen(["", "", "", "", rule, "❯\u00a0", rule, "  ? for shortcuts"]), "empty");
  assert.equal(await screen(["", "", "", "", rule, "❯\u00a0보내지 않은 글", rule, "  ? for shortcuts"]), "draft");
  // Claude Code's own hint while messages wait: the glyph's grey, not dim,
  // with the cursor drawn on its first letter, or without it.
  const grey = "\x1b[38;2;95;95;95m";
  for (const first of ["\x1b[39m\x1b[7mP\x1b[27m" + grey, "P"])
    assert.equal(await screen(["", "", "", "", rule, `${grey}❯\u00a0${first}ress up to edit queued messages\x1b[39m`, rule, ""]), "empty");
  // Typed text next to the same grey glyph, with the cursor back at its start.
  for (const typed of ["보내지 않은 글", "\x1b[7m보\x1b[27m내지 않은 글", "\x1b[7mx\x1b[27m", "\x1b[38;2;80;90;200m/status\x1b[39m"])
    assert.equal(await screen(["", "", "", "", rule, `${grey}❯\u00a0\x1b[39m${typed}`, rule, ""]), "draft");
  // agy's box.
  assert.equal(await screen(["", "", "", "", rule, "> ", rule, "? for shortcuts"]), "empty");
  // A new conversation of agy 1.6.7 names its mode there; what is typed has
  // the default colour, a command of its own another one.
  const agy = (text: string) => screen(["", "", "", "", rule, `\x1b[94m>\x1b[39m ${text}`, rule, "? for shortcuts"]);
  assert.equal(await agy("\x1b[90mAuto mode: edits & safe commands (shift+tab)\x1b[39m"), "empty");
  for (const typed of ["보내지 않은 글", "Auto mode: edits", "\x1b[94m/usage\x1b[39m"])
    assert.equal(await agy(typed), "draft");
  // A CLI without a full-screen view begins at the top of a tall window.
  assert.equal(await screen(["● 합성", "", rule, "❯\u00a0", rule, "  ? for shortcuts"], 50), "empty");
  assert.equal(await screen(["● 합성", "", rule, "❯\u00a0보내지 않은 글", rule, "  ? for shortcuts"], 50), "draft");
  // A transcript line or a dialog without the box is not an input box.
  assert.equal(await screen(["", "› an earlier prompt", "", "Allow command?", "  1. Yes", "  2. No", "", ""]), "unknown");
});

const plan = (id: string): LocalSessionRecord => ({
  id,
  hostId: "local",
  title: id,
  cwd: "C:\\work",
  program: "resume",
  resumeThreadId: "thread-" + id,
});

function harness(options: {
  installs: Partial<Record<"codex" | "claude" | "antigravity", CliInstall>>;
  release?: string;
  sessions: AgentSession[];
  rows: ProcessRow[];
  prompts?: Record<string, "empty" | "draft" | "unknown">;
  busy?: string[];
  installFails?: boolean;
  hour?: number;
  teamTurns?: () => number[];
}) {
  const dir = mkdtempSync(join(tmpdir(), "harbor-cli-updates-"));
  const installs = { ...options.installs };
  const log: string[] = [];
  const suspended = new Set<string>();
  const notified: string[] = [];
  const host: CliUpdateHost = {
    sessions: () => options.sessions.filter((s) => !suspended.has(s.id)),
    promptInput: async (id) => options.prompts?.[id] ?? "empty",
    suspend: async (id, note) => {
      log.push(`suspend ${id}: ${note}`);
      suspended.add(id);
      return plan(id);
    },
    resume: async (id, saved, note) => {
      log.push(`resume ${id} ${saved.resumeThreadId}${note ? ": " + note : ""}`);
      suspended.delete(id);
      // The reopened CLI starts now, on the installed version.
      for (const row of options.rows)
        if (row.ppid === options.sessions.find((s) => s.id === id)?.pid)
          row.started = Date.now();
      return true;
    },
    busy: (id) => !!options.busy?.includes(id),
    notify: (report) => notified.push(reportSummary(report)),
    ...(options.teamTurns ? { teamTurns: options.teamTurns } : {}),
  };
  const system: CliSystem = {
    inspect: async (kind) => installs[kind],
    release: async () => options.release,
    install: async (install, version) => {
      log.push(`install ${install.kind} ${version}`);
      if (options.installFails) throw new Error("network unreachable");
      installs[install.kind] = { ...install, version, installedAt: Date.now() };
    },
    // A suspended terminal's processes are gone.
    processes: async () =>
      options.rows.filter(
        (row) =>
          !options.sessions.some((s) => suspended.has(s.id) && s.pid === row.ppid),
      ),
    quickMethod: (kind) => installs[kind]?.method,
  };
  const clock = () => new Date(2026, 11, 20, options.hour ?? 3, 0);
  const updates = new CliUpdates(join(dir, "cli-updates.json"), host, system, clock);
  return {
    updates,
    log,
    notified,
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const session = (id: string, pid: number, extra: Partial<AgentSession> = {}): AgentSession => ({
  id,
  title: id,
  kind: "codex",
  sessionId: "thread-" + id,
  pid,
  state: "idle",
  working: false,
  lastInput: 0,
  lastOutput: 0,
  ...extra,
});

test("at night a pinned release is installed and idle conversations on the old version reopen in place", async (t) => {
  const codex: CliInstall = {
    kind: "codex",
    method: "standalone",
    paths: ["c:\\codex\\codex.exe"],
    version: "0.179.0",
    installedAt: Date.now() - 48 * HOUR,
  };
  const old = Date.now() - 72 * HOUR;
  const h = harness({
    installs: { codex },
    release: "0.180.0",
    sessions: [
      session("idle", 10),
      session("working", 20, { state: "working" }),
      session("draft", 30),
      session("lab", 40),
      session("fresh", 50, { lastInput: Date.now() }),
      session("jobs", 60, { jobs: true }),
    ],
    rows: [10, 20, 30, 40, 50, 60].map((pid) => ({
      pid: pid + 1,
      ppid: pid,
      path: "C:\\Codex\\codex.exe",
      started: old,
    })),
    prompts: { draft: "draft" },
    busy: ["lab"],
  });
  t.after(h.cleanup);
  await h.updates.tick();
  assert.equal(h.log[0], "install codex 0.180.0");
  assert.deepEqual(
    h.log.filter((line) => line.startsWith("resume")),
    ["resume idle thread-idle"],
  );
  const view = h.updates.view();
  assert.equal(view.installs.find((i) => i.kind === "codex")?.previousVersion, "0.179.0");
  const types = view.report!.events.map((e) => `${e.type}:${e.terminalId ?? ""}`);
  assert.deepEqual(types, [
    "updated:",
    "restarted:idle",
    "deferred:working",
    "deferred:draft",
    "deferred:lab",
    "deferred:fresh",
    "deferred:jobs",
  ]);
  assert.equal(view.report!.events.at(-1)!.detail, "백그라운드 작업 중이라 다음 확인 때 다시 엽니다.");
  assert.equal(h.notified.at(-1), "Codex 0.179.0 → 0.180.0. 대화 1개를 다시 열었습니다.");
  // The next pass the same night: nothing installed again, deferrals not repeated.
  h.log.length = 0;
  await h.updates.tick();
  assert.deepEqual(h.log, []);
  assert.equal(h.updates.view().report!.events.length, 7);
});

test("outside the window, or switched off, nothing runs", async (t) => {
  const h = harness({
    installs: {
      codex: { kind: "codex", method: "standalone", paths: [], version: "0.1.0", installedAt: 0 },
    },
    release: "0.2.0",
    sessions: [],
    rows: [],
    hour: 12,
  });
  t.after(h.cleanup);
  await h.updates.tick();
  assert.deepEqual(h.log, []);
  const off = harness({
    installs: {
      codex: { kind: "codex", method: "standalone", paths: [], version: "0.1.0", installedAt: 0 },
    },
    release: "0.2.0",
    sessions: [],
    rows: [],
  });
  t.after(off.cleanup);
  off.updates.update({ ...off.updates.settings, enabled: false });
  await off.updates.tick();
  assert.deepEqual(off.log, []);
});

test("npm replaces files in place: Claude installs only when every running Claude is an idle Harbor tab", async (t) => {
  const claude = (): CliInstall => ({
    kind: "claude",
    method: "npm",
    paths: ["c:\\npm\\claude.exe"],
    version: "2.1.352",
    installedAt: Date.now() - 48 * HOUR,
    npm: { prefix: "C:\\npm", name: "@anthropic-ai/claude-code" },
  });
  // Started after the installed version: only the new release matters.
  const rows = (): ProcessRow[] => [
    { pid: 11, ppid: 10, path: "C:\\npm\\claude.exe", started: Date.now() - HOUR },
    { pid: 21, ppid: 20, path: "C:\\npm\\claude.exe", started: Date.now() - HOUR },
  ];
  // An editor's Claude outside Harbor: wait.
  const outside = harness({
    installs: { claude: claude() },
    release: "2.1.353",
    sessions: [session("a", 10, { kind: "claude" })],
    rows: rows(),
  });
  t.after(outside.cleanup);
  await outside.updates.tick();
  assert.deepEqual(outside.log, []);
  assert.match(outside.updates.view().report!.events[0].detail!, /Harbor 밖에서 실행 중인 Claude Code/);

  // Both are idle Harbor tabs: close both, install, reopen both on it.
  const both = harness({
    installs: { claude: claude() },
    release: "2.1.353",
    sessions: [session("a", 10, { kind: "claude" }), session("b", 20, { kind: "claude" })],
    rows: rows(),
  });
  t.after(both.cleanup);
  await both.updates.tick();
  assert.deepEqual(
    both.log.map((line) => line.replace(/:.*/, "")),
    ["suspend a", "suspend b", "install claude 2.1.353", "resume a thread-a", "resume b thread-b"],
  );
  assert.match(both.log[3], /2\.1\.353 버전으로 이 대화를 다시 엽니다/);

  // A failed install reopens the conversations on the old version.
  const failing = harness({
    installs: { claude: claude() },
    release: "2.1.353",
    sessions: [session("a", 10, { kind: "claude" })],
    rows: rows().slice(0, 1),
    installFails: true,
  });
  t.after(failing.cleanup);
  await failing.updates.tick();
  assert.match(failing.log.at(-1)!, /resume a thread-a: .*2\.1\.352 그대로/);
  const failed = failing.updates.view().report!.events;
  assert.equal(failed[0].type, "update-failed");
  assert.equal(failed[0].detail, "network unreachable");
  assert.equal(failed[1].type, "restarted");
});

/** A member of a team works: the program that carries its turn, and its Claude
 * below. Time passes only while `over` looks whether something has ended. */
function teamAtWork(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const started = Date.now() - HOUR;
  const turns: number[] = [];
  const rows: ProcessRow[] = [];
  const work = () => {
    turns.push(30);
    rows.push(
      { pid: 30, ppid: 1, path: "C:\\harbor\\node.exe", started },
      { pid: 31, ppid: 30, path: "C:\\npm\\claude.exe", started },
    );
  };
  work();
  const made = harness({
    installs: {
      claude: {
        kind: "claude",
        method: "npm",
        paths: ["c:\\npm\\claude.exe"],
        version: "2.1.352",
        installedAt: Date.now() - 48 * HOUR,
        npm: { prefix: "C:\\npm", name: "@anthropic-ai/claude-code" },
      },
    },
    release: "2.1.353",
    sessions: [],
    rows,
    teamTurns: () => turns,
  });
  t.after(made.cleanup);
  made.updates.activate();
  return {
    ...made,
    rows,
    /** An editor's Claude, outside of Harbor. */
    outside: { pid: 90, ppid: 1, path: "C:\\npm\\claude.exe", started },
    work,
    rest: () => {
      turns.length = 0;
      rows.splice(rows.findIndex((row) => row.pid === 30), 2);
    },
    over: async (done: Promise<void>, ms: number) => {
      let over = false;
      void done.then(() => (over = true));
      for (let gone = 0; gone < ms && !over; gone += 1000) {
        for (let i = 0; i < 20; i++) await Promise.resolve();
        t.mock.timers.tick(1000);
      }
      for (let i = 0; i < 50; i++) await Promise.resolve();
      return over;
    },
  };
}

test("an install waits for the running turns of teams, once a night, and never replaces files under them", async (t) => {
  const { updates, log, rest, over } = teamAtWork(t);
  const first = updates.tick();
  assert.equal(await over(first, 10 * 60_000), false, "it still waits after ten minutes");
  assert.equal(updates.replacing, "claude", "no new turn starts now");
  assert.deepEqual(log, []);
  assert.equal(await over(first, 6 * 60_000), true);
  assert.equal(updates.replacing, undefined);
  assert.equal(updates.view().report!.events[0].detail, "팀이 일하고 있어 2.1.353 설치를 미뤘습니다.");
  // Later in the same night the teams are not held up again.
  assert.equal(await over(updates.tick(), 3000), true);
  assert.deepEqual(log, []);
  // The turn is over: now it is installed.
  rest();
  assert.equal(await over(updates.tick(), 3000), true);
  assert.deepEqual(log, ["install claude 2.1.353"]);
});

test("teams stand still only for an install that nothing else refuses, and it is asked again after the wait", async (t) => {
  const { updates, log, rows, outside, rest, over } = teamAtWork(t);
  rows.push(outside);
  assert.equal(await over(updates.tick(), 3000), true, "an editor's Claude refuses at once");
  assert.match(updates.view().report!.events[0].detail!, /^Harbor 밖에서 실행 중인 Claude Code/);
  // The editor is closed: only now the teams have to stand still.
  rows.pop();
  const second = updates.tick();
  assert.equal(await over(second, 60_000), false);
  assert.equal(updates.replacing, "claude");
  // Its turn ends, but the editor is open again.
  rest();
  rows.push(outside);
  assert.equal(await over(second, 5000), true);
  assert.equal(updates.replacing, undefined);
  assert.deepEqual(log, []);
});

test("a rollback waits for nothing: a running update or a team at work refuses it at once", async (t) => {
  const { updates, log, rows, outside, rest, work, over } = teamAtWork(t);
  const pass = updates.tick();
  assert.equal(await over(pass, 5000), false);
  await assert.rejects(updates.rollback("claude"), /^Error: 업데이트 중입니다\. 끝난 뒤 다시 누르세요\.$/);
  rest();
  assert.equal(await over(pass, 5000), true);
  work();
  await assert.rejects(
    updates.rollback("claude"),
    /^Error: 팀이 일하고 있어, 팀 화면에서 멈춤을 누르고 하던 차례가 끝나야 되돌릴 수 있습니다\.$/,
  );
  rest();
  rows.push(outside);
  await assert.rejects(
    updates.rollback("claude"),
    /^Error: Harbor 밖에서 실행 중인 Claude Code가 있어, 그 프로그램을 끝내야 되돌릴 수 있습니다\.$/,
  );
  rows.pop();
  assert.deepEqual([updates.view().running, updates.replacing], [false, undefined]);
  assert.deepEqual(log, ["install claude 2.1.353"]);
  assert.equal((await updates.rollback("claude")).version, "2.1.352");
  assert.deepEqual(log, ["install claude 2.1.353", "install claude 2.1.352"]);
});

test("a rollback installs the version before, and that release is not installed again", async (t) => {
  const codex: CliInstall = {
    kind: "codex",
    method: "standalone",
    paths: ["c:\\codex\\codex.exe"],
    version: "0.179.0",
    installedAt: Date.now() - 48 * HOUR,
  };
  const h = harness({ installs: { codex }, release: "0.180.0", sessions: [], rows: [] });
  t.after(h.cleanup);
  await h.updates.tick();
  assert.deepEqual(h.log, ["install codex 0.180.0"]);
  await assert.rejects(h.updates.rollback("claude"), /되돌릴 이전 버전이 없습니다/);
  const result = await h.updates.rollback("codex");
  assert.equal(result.version, "0.179.0");
  assert.equal(result.view.installs.find((i) => i.kind === "codex")?.previousVersion, undefined);
  assert.equal(h.updates.view().report!.events.at(-1)!.type, "rolled-back");
  // A new night: 0.180.0 stays held back.
  h.log.length = 0;
  (h.updates as any).nightly.night = "";
  await h.updates.tick();
  assert.deepEqual(h.log, []);
});

test("an update from a preview leaves a state that can be read again", async (t) => {
  const codex: CliInstall = {
    kind: "codex",
    method: "standalone",
    paths: ["c:\\codex\\codex.exe"],
    version: "0.179.0-alpha.3",
    installedAt: Date.now() - 48 * HOUR,
  };
  const h = harness({ installs: { codex }, release: "0.180.0", sessions: [], rows: [] });
  t.after(h.cleanup);
  await h.updates.tick();
  const saved = JSON.parse(readFileSync(join(h.dir, "cli-updates.json"), "utf8"));
  assert.deepEqual([h.log, saved.previous, saved.installed.codex?.version], [["install codex 0.180.0"], {}, "0.180.0"]);
});

test("Claude's own updater is turned off only while Harbor runs and installs Claude", (t) => {
  const npm: CliInstall = {
    kind: "claude",
    method: "npm",
    paths: [],
    version: "2.1.352",
    installedAt: 0,
    npm: { prefix: "C:\\npm", name: "@anthropic-ai/claude-code" },
  };
  const h = harness({ installs: { claude: npm }, sessions: [], rows: [] });
  t.after(() => {
    h.updates.stop();
    h.cleanup();
  });
  // A development or test backend never starts the schedule.
  assert.deepEqual(h.updates.environment(), {});
  // Terminals reopened at startup open before the schedule starts.
  h.updates.activate();
  assert.deepEqual(h.updates.environment(), { DISABLE_AUTOUPDATER: "1" });
  h.updates.stop();
  assert.deepEqual(h.updates.environment(), {});
  h.updates.start(60 * 60 * 1000);
  assert.deepEqual(h.updates.environment(), { DISABLE_AUTOUPDATER: "1" });
  h.updates.update({ ...h.updates.settings, kinds: { ...h.updates.settings.kinds, claude: false } });
  assert.deepEqual(h.updates.environment(), {});
  const native = harness({
    installs: { claude: { ...npm, method: "self", npm: undefined } },
    sessions: [],
    rows: [],
  });
  t.after(() => {
    native.updates.stop();
    native.cleanup();
  });
  native.updates.start(60 * 60 * 1000);
  assert.deepEqual(native.updates.environment(), {});
});

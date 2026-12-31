import assert from "node:assert/strict";
import fs, { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { defaultTeamLimits, type Team, type TeamEvent, type TeamMember, type TeamTurn } from "../shared/team.js";
import { TeamLock, TeamStore, freshMember, freshOwn, type SavedTeam } from "./team-store.js";

const folder = (t: TestContext) => {
  const path = mkdtempSync(join(tmpdir(), "harbor-team-store-"));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
  return join(path, "teams");
};
const member = (id: string, name: string): TeamMember => ({
  id,
  name,
  role: id === "m1" ? "leader" : "maker",
  job: "만들기",
  duty: "",
  provider: "claude",
  animal: "cat",
  outfit: 0,
  place: "own",
  cwd: "",
  state: "asleep",
  turns: 0,
  workedMs: 0,
  tokens: { input: 0, cached: 0, output: 0 },
  joinedAt: 1,
  addedBy: "user",
});
const saved = (id: string, more: Partial<Team> = {}): SavedTeam => ({
  team: {
    id,
    title: "작은 팀",
    goal: "해 보자",
    hostId: "local",
    cwd: "/work/project",
    access: "full",
    copies: true,
    status: "working",
    phase: "work",
    limits: defaultTeamLimits(),
    createdAt: 1,
    updatedAt: 1,
    members: [member("m1", "가온"), member("m2", "나래")],
    tasks: [],
    opinions: [],
    gatherings: [],
    questions: [],
    checks: [],
    usage: [],
    seq: 0,
    rev: 0,
    seen: 0,
    ...more,
  },
  own: { ...freshOwn(), members: { m1: { ...freshMember(), begun: true, session: "s1" }, m2: freshMember() } },
});
const entry = (seq: number, more: Partial<TeamEvent> = {}): TeamEvent => ({ seq, at: seq * 10, kind: "say", who: seq % 3 ? "m1" : "m2", text: `말 ${seq}`, ...more });
const lines = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const [one, two, three] = ["team-one-1", "team-two-2", "team-three"];

test("a team comes back as it was written", (t) => {
  const directory = folder(t);
  const store = new TeamStore(directory);
  assert.deepEqual(store.load(), []);
  const files = store.files(one);
  files.create();
  const first = saved(one);
  first.own.rests.codex = { until: 5, exact: true };
  files.write(first, 1);
  // A folder that is made just now, and what is none of ours.
  store.files(two).create();
  mkdirSync(join(directory, "x"));
  writeFileSync(join(directory, "lock.json"), "{}");
  assert.deepEqual(store.load(), [first]);
  assert.deepEqual(store.problems, []);
  if (process.platform !== "win32") assert.equal(statSync(join(files.folder, "team.json")).mode & 0o777, 0o600);
  assert.throws(() => store.files("../etc"), /팀을 찾을 수 없습니다/);
});

test("a team of an earlier version gets what is new", (t) => {
  const store = new TeamStore(folder(t));
  const files = store.files(one);
  files.create();
  const { team } = saved(one);
  writeFileSync(join(files.folder, "team.json"), JSON.stringify({ version: 1, team: { ...team, later: 1 }, own: { members: { m1: { session: "s1" } }, idle: 1 } }));
  const [{ team: read, own }] = store.load();
  assert.deepEqual(own, { ...freshOwn(), idle: 1, members: { m1: { ...freshMember(), session: "s1" }, m2: freshMember() } });
  assert.deepEqual(read, { ...team, later: 1 }, "what this version does not know stays");
});

test("what cannot be read is named and leaves the others alone", (t) => {
  const directory = folder(t);
  const store = new TeamStore(directory);
  for (const id of [one, two, three, "team-four-4", "team-five-5"]) store.files(id).create();
  store.files(one).write(saved(one), 1);
  writeFileSync(join(directory, two, "team.json"), '{"version":1,"team":{"id"');
  writeFileSync(join(directory, three, "team.json"), JSON.stringify({ version: 2, team: "new" }));
  store.files("team-four-4").write(saved("another-id"), 1);
  mkdirSync(join(directory, "team-five-5", "team.json"));
  const names = () => store.load().map((x) => x.team.id);
  assert.deepEqual(names(), [one]);
  const problems = new Map(store.problems.map((p) => [p.id, p.error]));
  assert.deepEqual([...problems.keys()].sort(), [two, three, "team-five-5", "team-four-4"].sort());
  assert.match(problems.get(two)!, /읽을 수 없어 .*team\.json\.unreadable-\d+ 이름으로 옮겨 두었습니다/);
  assert.match(problems.get(three)!, /더 새로운 Harbor/);
  // Set aside, not deleted; the one of a newer Harbor stays where it is.
  assert.match(readdirSync(join(directory, two)).join(), /team\.json\.unreadable-/);
  assert.equal(existsSync(join(directory, two, "team.json")), false);
  assert.ok(existsSync(join(directory, three, "team.json")));
  assert.deepEqual(names(), [one]);
  assert.equal(store.problems.length, 4, "the next look still names them all");
});

test("the log is read from its end, with a filter, in any size", (t) => {
  const store = new TeamStore(folder(t));
  const files = store.files(one);
  assert.deepEqual(files.entries(Infinity, 5), { log: [], more: false }, "none yet");
  files.create();
  // Long and short ones, so that letters lie across the borders of the pieces.
  const all = Array.from({ length: 6000 }, (_, i) =>
    entry(i + 1, { text: "가나다 abc ".repeat((i * 7) % 40) + i, ...(i % 500 === 7 ? { kind: "task", ref: "T1", task: "T1" } : {}) }),
  );
  for (let at = 0; at < all.length; at += 700) files.addLog(all.slice(at, at + 700));
  assert.ok(statSync(join(files.folder, "log.jsonl")).size > 1_000_000);
  const pick = (before: number, limit: number, match = (_: TeamEvent) => true) => {
    const found = all.filter((e) => e.seq < before && match(e));
    return { log: found.slice(-limit), more: found.length > limit };
  };
  for (const [before, limit] of [[Infinity, 200], [6001, 1], [6000, 3], [3000, 50], [3001, 2999], [3001, 3000], [51, 200], [1, 5], [2, 5]])
    assert.deepEqual(files.entries(before, limit), pick(before, limit), `${limit} before ${before}`);
  const isTask = (e: TeamEvent) => e.task === "T1";
  assert.deepEqual(files.entries(Infinity, 4, { word: '"T1"', match: isTask }), pick(Infinity, 4, isTask));
  assert.deepEqual(files.entries(2600, 40, { word: '"T1"', match: isTask }), pick(2600, 40, isTask));
  assert.deepEqual(files.entries(Infinity, 40, { match: (e) => e.who === "nobody" }), { log: [], more: false });
});

test("lines that the saved state does not know are cut off", (t) => {
  const store = new TeamStore(folder(t));
  const files = store.files(one);
  files.create();
  const log = join(files.folder, "log.jsonl");
  files.trim(0, [{ turnId: "turn-1", steps: 3 }]);
  assert.equal(existsSync(log), false, "nothing there, nothing made");

  files.addLog([1, 2, 3].map((seq) => entry(seq)));
  const whole = readFileSync(log, "utf8");
  files.trim(3, []);
  assert.equal(readFileSync(log, "utf8"), whole);
  files.addLog([4, 5].map((seq) => entry(seq)));
  appendFileSync(log, '{"seq":6,"at":1,"te');
  files.trim(3, []);
  assert.equal(readFileSync(log, "utf8"), whole);
  // The power went between the last line and its line break.
  writeFileSync(log, whole.trimEnd());
  files.trim(3, []);
  assert.equal(readFileSync(log, "utf8"), whole);
  files.addLog([entry(4)]);
  assert.deepEqual(lines(log).map((e) => e.seq), [1, 2, 3, 4]);
  files.trim(0, []);
  assert.equal(readFileSync(log, "utf8"), "");

  const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ n: i + 1, at: 1, kind: "text" as const, text: `걸음 ${i + 1}` }));
  files.addSteps("turn-1", steps(5));
  files.addSteps("turn-2", steps(5));
  const turn = (id: string, more: Partial<TeamTurn> = {}): TeamTurn => ({ id, member: "m1", why: "", startedAt: 1, ...more });
  files.addTurns([turn("turn-1"), turn("turn-2")]);
  appendFileSync(join(files.folder, "turns.jsonl"), '{"id":"turn-1","mem');
  files.trim(0, [{ turnId: "turn-1", steps: 3 }]);
  assert.equal(files.steps("turn-1", 0, 100).length, 3);
  assert.equal(files.steps("turn-2", 0, 100).length, 5, "a turn that is over is not looked at");
  files.addTurns([turn("turn-1", { endedAt: 9, how: "done" })]);
  assert.deepEqual([...files.turns().values()], [turn("turn-1", { endedAt: 9, how: "done" }), turn("turn-2")], "the last line of a turn counts");
});

test("the steps of a turn", (t) => {
  const store = new TeamStore(folder(t));
  const files = store.files(one);
  files.create();
  assert.deepEqual(files.steps("turn-1", 0, 10), []);
  const all = Array.from({ length: 900 }, (_, i) => ({ n: i + 1, at: 1, kind: "command" as const, text: "npm test", detail: "나".repeat(i) }));
  files.addSteps("turn-1", all);
  assert.deepEqual(files.steps("turn-1", 0, 600), all.slice(300), "the newest when there are too many");
  assert.deepEqual(files.steps("turn-1", 895, 600), all.slice(895));
  assert.deepEqual(files.steps("turn-1", 900, 600), []);
});

test("a deleted team is gone, its conversations stay known", (t) => {
  const directory = folder(t);
  const store = new TeamStore(directory);
  const files = store.files(one);
  files.create();
  files.write(saved(one), 1);
  files.addLog([entry(1)]);
  store.remove(one);
  assert.equal(existsSync(files.folder), false);
  store.remove(one);

  assert.deepEqual(store.forgotten(), []);
  store.forget([]);
  assert.equal(existsSync(join(directory, "forgotten.json")), false);
  store.forget(["a", "b"]);
  store.forget(["b", "c"]);
  assert.deepEqual(new TeamStore(directory).forgotten(), ["a", "b", "c"]);
  store.forget(Array.from({ length: 20_000 }, (_, i) => `n${i}`));
  assert.equal(store.forgotten().length, 20_000);
  writeFileSync(join(directory, "forgotten.json"), "[1,");
  assert.deepEqual(store.forgotten(), []);
});

test("one Harbor conducts, and another one takes over when it is gone", (t) => {
  const directory = folder(t);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "lock.json");
  let time = 1_000_000;
  const clock = () => time;
  const [first, second] = [new TeamLock(directory, clock), new TeamLock(directory, clock)];
  assert.deepEqual([first.hold(), second.hold(), first.hold()], [true, false, true]);
  second.release();
  assert.ok(existsSync(file), "only its own");
  // It still runs, but was not heard of for long: stuck, or the pid is another program's now.
  time += 60_000;
  assert.deepEqual([second.hold(), first.hold()], [true, false]);
  second.release();
  assert.equal(existsSync(file), false);
  assert.equal(first.hold(), true);
  writeFileSync(file, JSON.stringify({ id: "other", pid: 2 ** 30, at: time }));
  assert.equal(first.hold(), true, "that program is gone");
  writeFileSync(file, "{ half");
  assert.equal(second.hold(), true, "nobody can read who has it");
  writeFileSync(file, "");
  assert.equal(first.hold(), true, "what a power cut can leave");
});

test("only what must outlast a power cut waits for the disk: the lock, renewed every ten seconds, does not", (t) => {
  const directory = folder(t);
  mkdirSync(directory, { recursive: true });
  const flushes = t.mock.method(fs, "fsyncSync");
  syncBuiltinESMExports();
  t.after(() => {
    flushes.mock.restore();
    syncBuiltinESMExports();
  });
  const lock = new TeamLock(directory);
  assert.deepEqual([lock.hold(), lock.hold()], [true, true]);
  assert.equal(flushes.mock.callCount(), 0);
  new TeamStore(directory).forget(["a"]);
  assert.equal(flushes.mock.callCount(), 1);
});

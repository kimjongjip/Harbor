import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentProvider } from "../shared/agent-provider.js";
import {
  teamGatherRoundNames,
  teamPermissionAnswers,
  type Team,
  type TeamEvent,
  type TeamInput,
  type TeamMemberInput,
  type TeamStep,
  type TeamTaken,
  type TeamTurn,
} from "../shared/team.js";
import type {
  Delivery,
  LimitReading,
  TeamRecord,
  TeamsDependencies,
  TurnEnd,
  TurnEvent,
  TurnHandle,
  TurnInput,
} from "./team-ports.js";
import { CONVERSATION_GONE } from "./team-stream.js";
import { Teams } from "./teams.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = new Date(2026, 11, 1, 9).getTime();
const never = new Promise<never>(() => {});
const breathe = () => new Promise<void>((done) => setImmediate(done));

/* ---- the world around Harbor ------------------------------------------------- */

type Reply = { text: string; failed?: boolean };
type Follower = { harbor: number; on: (event: TurnEvent, position: number) => void; position: number; settle: (end: TurnEnd) => void };

/** A CLI at work. It keeps its own record and goes on when Harbor is closed. */
class FakeTurn {
  readonly record: TurnEvent[] = [];
  readonly inbox: { id: string; text: string }[] = [];
  /** What it was told while it ran. */
  readonly heard: { id: string; text: string }[] = [];
  readonly replies = new Map<string, Reply>();
  readonly allowed: string[] = [];
  over?: TurnEnd;
  /** Harbor asked it to end. */
  stopping = false;
  cleaned = false;
  /** A test has it in its hands. */
  taken = false;
  private readonly waiting = new Map<string, { tool: string; answer: (reply: Reply) => void }>();
  private follower?: Follower;
  private calls = 0;

  constructor(
    private readonly world: World,
    readonly input: TurnInput,
  ) {}
  get prompt() {
    return this.input.prompt;
  }
  get member() {
    return this.world.team(this.input.teamId).members.find((m) => m.id === this.input.memberId)!;
  }

  follow(harbor: number, on: Follower["on"], position: number): TurnHandle {
    // While Harbor was away, whoever wanted to see something was sent on.
    for (const [id, { tool, answer }] of this.waiting)
      if ((tool === "board" || tool === "read") && !this.replies.has(id)) answer({ text: "Harbor is closed right now.", failed: true });
    const ended = new Promise<TurnEnd>((settle) => (this.follower = { harbor, on, position, settle }));
    const out = async (name: string, work: () => void) => this.world.pass(harbor, name, () => (this.cleaned || work(), Promise.resolve()), never);
    setImmediate(() => this.pump());
    return {
      ended,
      give: (id, text) => out("give", () => void (this.inbox.some((m) => m.id === id) || this.inbox.push({ id, text }))),
      reply: (id, text, failed) =>
        out("reply", () => {
          if (this.replies.has(id)) return;
          const reply = { text, ...(failed ? { failed } : {}) };
          this.replies.set(id, reply);
          this.waiting.get(id)?.answer(reply);
        }),
      allow: (command) => out("allow", () => void this.allowed.push(command)),
      stop: () =>
        out("stop", () => {
          this.stopping = true;
          if (!this.world.stubborn) setImmediate(() => this.close({ how: "stopped", text: "" }));
        }),
      cleanup: () => out("cleanup", () => void (this.cleaned = true)),
    };
  }
  private pump() {
    for (let f = this.follower; f && f.harbor === this.world.harbor && f === this.follower; ) {
      const event = this.record[f.position];
      if (event) this.world.pass(f.harbor, event.kind, () => f.on(event, ++f.position), undefined);
      else {
        if (this.over) this.world.pass(f.harbor, "ended", () => f.settle(this.over!), undefined);
        return;
      }
    }
  }

  emit(...events: TurnEvent[]) {
    assert.equal(this.over, undefined, "this turn is over");
    this.record.push(...events);
    this.pump();
  }
  /** Calls a team tool and waits for the answer, like the CLI does. */
  async call(tool: string, args: unknown = {}): Promise<Reply> {
    const { away } = this.world;
    const reads = tool === "board" || tool === "read";
    if (away && reads) return { text: "Harbor is closed right now.", failed: true };
    const id = `c${++this.calls}`;
    if (away) return this.emit({ kind: "call", id, tool, args }), { text: "Saved. Harbor is closed right now." };
    const answered = new Promise<Reply>((answer) => this.waiting.set(id, { tool, answer }));
    this.emit({ kind: "call", id, tool, args });
    void this.world.settle();
    const reply = await answered;
    this.waiting.delete(id);
    this.look();
    return reply;
  }
  /** A call that has to work. */
  async do(tool: string, args: unknown = {}): Promise<string> {
    const { text, failed } = await this.call(tool, args);
    assert.equal(failed, undefined, `${tool} was refused: ${text}`);
    return text;
  }
  /** A call that has to be refused. */
  async not(tool: string, args: unknown = {}): Promise<string> {
    const { text, failed } = await this.call(tool, args);
    assert.equal(failed, true, `${tool} was not refused: ${text}`);
    return text;
  }
  /** Takes what was handed over, as after every tool call. */
  look() {
    const news = this.inbox.filter((m) => !this.heard.includes(m));
    if (this.over || !news.length) return;
    this.heard.push(...news);
    this.emit({ kind: "given", ids: news.map((m) => m.id) });
  }
  step(kind: TeamStep["kind"], text: string, more: Partial<TeamStep> = {}) {
    this.emit({ kind: "step", step: { at: this.world.time, kind, text, ...more } });
    this.look();
  }
  edit(...files: string[]) {
    for (const file of files) {
      this.step("edit", `${file} +1`);
      const copy = this.world.copies.get(this.input.memberId);
      if (copy) copy.add(file);
    }
  }
  close(end: TurnEnd) {
    if (this.over) return;
    this.over = end;
    this.pump();
  }
  async end(text = "다 했다.") {
    this.close({ how: "done", text });
    await this.world.settle();
  }
  async fail(end: Partial<TurnEnd> & Pick<TurnEnd, "how">) {
    this.close({ text: "", ...end });
    await this.world.settle();
  }
}

type Notice = { kind: string; id: string };
type Check = { cwd: string; command: string; signal: AbortSignal; end(code: number | null, tail?: string): void };
type Brain = (turn: FakeTurn) => Promise<void>;

class World {
  time = START;
  /** The Harbor that is open. Earlier ones reach nothing any more. */
  harbor = 0;
  teams!: Teams;
  directory: string;
  readonly turns: FakeTurn[] = [];
  readonly faults: string[] = [];
  /** Conversations the CLIs know. */
  readonly sessions = new Set<string>();
  readonly copies = new Map<string, Set<string>>();
  readonly merged: { member: string; message: string; files: string[] }[] = [];
  /** Members whose next delivery does not fit. */
  readonly conflicts = new Set<string>();
  readonly gitCalls: string[] = [];
  readonly checks: Check[] = [];
  readonly notices: Notice[] = [];
  readonly records: TeamRecord[] = [];
  readonly concluded: string[] = [];
  readonly notes: unknown[] = [];
  readonly readings = new Map<AgentProvider, LimitReading>();
  /** What the limits say while a test sets nothing: plenty is left. */
  left = 90;
  providers: AgentProvider[] = ["claude", "codex"];
  isGit = true;
  ssh = false;
  updating?: AgentProvider;
  /** Files the user had not committed. */
  uncommitted?: string[];
  /** What does not go along with the next delivery. */
  leftOut?: Delivery["left"];
  /** What taking the code over answers. */
  applied?: TeamTaken;
  /** Turns do not end when they are asked to. */
  stubborn = false;
  changes = 0;
  brain?: Brain;
  /** What a check gives without the test's help. */
  checkGives?: number;
  /** Calls that fail: how, and how often still. */
  readonly breaks = new Map<string, { error: Error; times: number }>();
  /** Holds back the answers of these calls until the test lets them go. */
  readonly slow = new Map<string, Promise<void>>();

  /** Counts what passes between Harbor and the world, so that a test can let
   * Harbor die just before or just after any of it. */
  passed = 0;
  death?: (passed: number, name: string) => "before" | "after" | undefined;
  deaths = 0;
  died = false;
  /** Closed for so long that the CLIs do not wait for Harbor. */
  away = false;

  constructor(private readonly t: TestContext) {
    this.directory = this.folder();
    t.after(() => {
      this.teams?.close();
      this.harbor = -1;
    });
  }
  private folder() {
    const path = mkdtempSync(join(tmpdir(), "harbor-teams-"));
    this.t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
    return join(path, "teams");
  }

  /** Everything between Harbor and the world passes here. `dead` is what a
   * dead Harbor gets. */
  pass<T>(harbor: number, name: string, work: () => T, dead: T): T {
    if (harbor !== this.harbor) return dead;
    const death = this.death?.(this.passed++, name);
    if (death === "before") return this.die(), dead;
    const value = work();
    if (death === "after") return this.die(), dead;
    return value;
  }
  /** The power goes: what was not saved is lost, and the last lines are torn. */
  die() {
    const old = this.teams;
    const next = this.folder();
    cpSync(this.directory, next, { recursive: true });
    this.directory = next;
    this.harbor++;
    this.deaths++;
    this.died = true;
    for (const { name } of readdirSync(next, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      const { team } = JSON.parse(readFileSync(join(next, name, "team.json"), "utf8")) as { team: Team };
      const more = [1, 2].map((n) => JSON.stringify({ seq: team.seq + n, at: 1, kind: "say", who: "user", text: "lost" }));
      appendFileSync(join(next, name, "log.jsonl"), `${more.join("\n")}\n{"seq":${team.seq + 3},"at":1,"ki`);
      for (const m of team.members)
        if (m.turn) appendFileSync(join(next, name, "turns", `${m.turn}.jsonl`), `{"n":9000,"at":1,"kind":"text","text":"lost"}\n{"n":90`);
      appendFileSync(join(next, name, "turns.jsonl"), `{"id":"lost-lost","member":"m1","why":"lost","startedAt":1}\n{"id":"lo`);
    }
    writeFileSync(join(next, "lock.json"), JSON.stringify({ id: "gone", pid: 2 ** 30, at: Date.now() }));
    setImmediate(() => old.close());
  }
  open() {
    this.died = this.away = false;
    this.teams = new Teams(this.directory, this.deps(this.harbor));
    this.teams.start();
    return this.teams;
  }
  /** Harbor is closed in good order. The CLIs work on. */
  close() {
    this.teams.close();
    this.harbor++;
    this.away = true;
  }
  reopen() {
    this.close();
    return this.open();
  }

  private deps(harbor: number): TeamsDependencies {
    const pass = <T>(name: string, work: () => T | Promise<T>): Promise<T> =>
      this.pass<Promise<T>>(
        harbor,
        name,
        async () => {
          const broken = this.breaks.get(name);
          if (broken && broken.times-- > 0) throw broken.error;
          const value = work();
          await this.slow.get(name);
          return value;
        },
        never,
      );
    const say = (work: () => void) => this.pass(harbor, "say", work, undefined);
    const git = <T>(name: string, work: () => T | Promise<T>) => {
      this.gitCalls.push(name);
      return pass(name, work);
    };
    return {
      now: () => this.time,
      turns: {
        start: (input, on) =>
          pass("start", () => {
            const turn = new FakeTurn(this, input);
            this.begins(turn);
            return turn.follow(harbor, on, 0);
          }),
        attach: (ref, position, on) =>
          pass("attach", () => {
            const turn = this.turns.find((one) => one.input.turnId === ref.turnId && !one.cleaned);
            return ref.provider === "antigravity" ? undefined : turn?.follow(harbor, on, position);
          }),
      },
      git: {
        look: () => git("look", () => (this.isGit ? { repository: "/work/project", inside: "", head: "abc", changed: 0 } : undefined)),
        prepare: () => git("prepare", () => ({ repository: "/work/project", base: "abc", branch: "harbor/team", shared: "/copies/shared", missing: [], uncommitted: this.uncommitted })),
        copy: (_team, { id }) =>
          git("copy", () => {
            if (!this.copies.has(id)) this.copies.set(id, new Set());
            return { cwd: `/copies/${id}`, branch: `harbor/${id}` };
          }),
        refresh: (_team, { id }, marked, aside) =>
          git(marked ? "refresh marked" : "refresh", () => {
            const copy = this.copies.get(id)!;
            if (!aside || !copy.size) return { state: "current" };
            const files = [...copy];
            copy.clear();
            return { state: "updated", aside: { branch: `harbor/${aside}`, files } };
          }),
        deliver: (_team, { id }, message) =>
          git("deliver", () => {
            const copy = this.copies.get(id)!;
            const files = [...copy].map((path) => ({ path, added: 1, removed: 0, state: "new" as const }));
            if (this.conflicts.delete(id)) return { state: "conflict", files: [], conflicts: files.map((f) => f.path) };
            if (!files.length) return { state: "nothing", files };
            copy.clear();
            this.merged.push({ member: id, message, files: files.map((f) => f.path) });
            return { state: "merged", files, left: this.leftOut };
          }),
        inHand: (_team, { id }) => git("inHand", () => [...(this.copies.get(id) || [])].map((path) => ({ path, added: 1, removed: 0, state: "new" as const }))),
        changes: () => git("changes", () => this.merged.flatMap((m) => m.files).map((path) => ({ path, added: 1, removed: 0, state: "new" as const }))),
        difference: (_team, path) => git("difference", () => `+++ ${path}`),
        apply: () => git("apply", () => this.applied || { ok: true, files: this.merged.length }),
        remove: () => git("remove", () => []),
      },
      shell: {
        name: async () => "bash",
        run: ({ cwd, command }, signal) =>
          pass(
            "run",
            () =>
              new Promise<{ code: number | null; tail: string; ms: number }>((resolve) => {
                const end = (code: number | null, tail = "") => resolve({ code, tail, ms: 1200 });
                signal.addEventListener("abort", () => end(null));
                this.checks.push({ cwd, command, signal, end });
                if (this.checkGives !== undefined) end(this.checkGives, "42 tests");
              }),
          ),
        folder: () => pass("folder", () => "/data/team"),
        files: async () => [{ path: "report.md", size: 3, at: START }],
        remove: () => pass("removeFolder", () => void this.gitCalls.push("removeFolder")),
      },
      usage: {
        known: (hostId, provider) => this.reading(hostId, provider),
        read: async (hostId, provider) => this.reading(hostId, provider) || { provider, hostId, state: "unknown", windows: [], at: this.time },
        observe: (reading) => void this.readings.set(reading.provider, reading),
      },
      notes: {
        digest: () => "The project uses tabs.",
        save: (_team, _member, note) => (say(() => void this.notes.push(note)), "Saved."),
        conclude: (_team, text) => (say(() => void this.concluded.push(text)), true),
      },
      resolve: async (_hostId, cwd) => (cwd === "~" ? "/work/project" : cwd),
      host: (id) => (id === "gone" ? undefined : { kind: this.ssh ? "ssh" : "local", name: "작업용" }),
      providers: async () => this.providers,
      updating: (_host, provider) => this.updating === provider,
      changed: () => void this.changes++,
      notify: (_team, kind, id) => say(() => void this.notices.push({ kind, id })),
      record: (entry) => say(() => void this.records.push(entry)),
    };
  }
  private reading(hostId: string, provider: AgentProvider): LimitReading | undefined {
    const windows: LimitReading["windows"] = [{ kind: "week", left: this.left, resetsAt: START + 72 * HOUR }];
    return this.readings.get(provider) || (this.left ? { provider, hostId, state: "open", windows, at: this.time } : undefined);
  }
  /** A CLI starts. It takes only what a real one would take. */
  private begins(turn: FakeTurn) {
    const { turnId, memberId, teamId, provider, session, prompt, card } = turn.input;
    const before = this.turns.filter((one) => one.input.memberId === memberId && one.input.teamId === teamId);
    if (before.some((one) => !one.over)) this.faults.push(`${memberId} runs twice`);
    if (this.turns.some((one) => one.input.turnId === turnId)) this.faults.push(`turn ${turnId} was started twice`);
    if (!prompt.trim() || !card.trim()) this.faults.push(`${memberId} was told nothing`);
    const known = session && this.sessions.has(session.id);
    if (session && !session.resume && known) this.faults.push(`${memberId} begins a conversation that exists`);
    if (provider === "claude" && !session) this.faults.push(`${memberId} has no conversation`);
    this.turns.push(turn);
    const id = provider !== "antigravity" && session ? session.id : randomUUID();
    setImmediate(() => {
      if (turn.over) return;
      if (session?.resume && !known) return turn.close({ how: "failed", text: "", error: CONVERSATION_GONE });
      this.sessions.add(id);
      turn.emit({ kind: "session", id });
      if (this.brain && !turn.over) void this.brain(turn);
    });
  }

  /* -- time -- */

  private sign() {
    return `${this.passed} ${this.turns.length} ${this.teams.list().teams.map(({ id }) => this.teams.get(id).rev)}`;
  }
  /** Lets happen what can happen at this moment. */
  async settle() {
    for (let quiet = 0; quiet < 4 && !this.died; ) {
      const before = this.sign();
      this.teams.power("suspend");
      await breathe();
      quiet = before === this.sign() ? quiet + 1 : 0;
    }
  }
  /** Time goes by, in steps so small that nobody takes them for sleep. */
  async wait(ms: number) {
    await this.settle();
    const step = Math.min(59 * SECOND, Math.max(SECOND, Math.ceil(ms / 60)));
    for (const end = this.time + ms; this.time < end; ) {
      this.time = Math.min(end, this.time + step);
      this.teams.tick();
      await this.settle();
    }
  }
  /** The computer sleeps. */
  async sleep(ms: number) {
    this.teams.power("suspend");
    this.time += ms;
    this.teams.power("resume");
    await this.settle();
  }
  /** Goes on until something is so. */
  async until(so: () => boolean, what: string, ms = 5 * MINUTE) {
    const step = Math.min(59 * SECOND, Math.max(SECOND, ms / 300));
    for (const end = this.time + ms; ; this.time += step, this.teams.tick()) {
      await this.settle();
      if (this.died) this.open();
      else if (so()) return;
      if (this.time >= end) assert.fail(`${what}: did not come.\n${this.look()}`);
    }
  }

  /* -- looking -- */

  team(id = this.teams.list().teams[0].id): Team {
    return this.teams.get(id);
  }
  log(id = this.team().id): TeamEvent[] {
    return this.teams.log(id, { limit: 10_000 }).log;
  }
  /** "task/done T1" and so on, for comparing. */
  story(...kinds: TeamEvent["kind"][]) {
    return this.log()
      .filter((e) => !kinds.length || kinds.includes(e.kind))
      .map((e) => [`${e.kind}${e.what ? `/${e.what}` : ""}`, e.ref].filter(Boolean).join(" "));
  }
  private look() {
    return this.teams
      .list()
      .teams.map(({ id }) => {
        const { status, why, members, tasks } = this.team(id);
        return [
          `${status} ${why || ""}`,
          ...members.map((m) => `${m.id} ${m.name} ${m.role} ${m.state} ${m.task || ""} ${m.error || ""}`),
          ...tasks.map((task) => `${task.id} ${task.state} ${task.owner || ""} ${task.why || ""}`),
          ...this.log(id)
            .slice(-15)
            .map((e) => JSON.stringify(e)),
        ].join("\n");
      })
      .join("\n\n");
  }
  private isOf(turn: FakeTurn, who: string) {
    const { member } = turn;
    return member.name === who || member.role === who || member.id === who;
  }
  /** The next turn of a member: its name, role or id. */
  async turn(who: string, ms = 2 * MINUTE): Promise<FakeTurn> {
    const next = () => this.turns.find((one) => !one.taken && !one.over && this.isOf(one, who));
    await this.until(() => !!next()?.record.length, `a turn of ${who}`, ms);
    const turn = next()!;
    turn.taken = true;
    return turn;
  }
  /** Nobody of these is called for so long. */
  async quiet(ms: number, who?: string) {
    const before = this.turns.length;
    await this.wait(ms);
    const more = this.turns.slice(before).filter((one) => !who || this.isOf(one, who));
    assert.deepEqual(more.map((one) => one.member.name), [], `nobody was to be called\n${this.look()}`);
  }

  /** What must be true of every team at any time, and of the CLIs. */
  sound() {
    assert.deepEqual(this.faults, []);
    this.teams.power("suspend");
    for (const { id } of this.teams.list().teams) {
      const team = this.team(id);
      const lines = <T>(...names: string[]) => {
        try {
          return readFileSync(join(this.directory, id, ...names), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as T);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
          throw error;
        }
      };
      const saved = JSON.parse(readFileSync(join(this.directory, id, "team.json"), "utf8")) as { team: Team };
      assert.deepEqual(saved.team, JSON.parse(JSON.stringify(team)), "what is shown is saved");
      const log = lines<TeamEvent>("log.jsonl");
      assert.deepEqual(
        log.map((e) => e.seq),
        log.map((_, i) => i + 1),
        "each entry of the log once",
      );
      assert.equal(log.length, team.seq);
      const finished = log.filter((e) => e.kind === "task" && e.what === "done").map((e) => e.ref);
      const reopened = log.some((e) => e.kind === "task" && e.what === "reopened");
      if (!reopened) assert.equal(new Set(finished).size, finished.length, "each task is finished once");
      const turns = new Map(lines<TeamTurn>("turns.jsonl").map((turn) => [turn.id, turn]));
      for (const turn of this.teams.turns(id)) {
        assert.equal(!turn.endedAt, team.members.some((m) => m.turn === turn.id), "a turn without an end runs");
        const steps = lines<TeamStep>("turns", `${turn.id}.jsonl`);
        assert.deepEqual(
          steps.map((step) => step.n),
          steps.map((_, i) => i + 1),
          "each step once",
        );
        assert.ok(turns.has(turn.id));
      }
      const running = this.turns.filter((one) => one.input.teamId === id && !one.over);
      assert.deepEqual(running.map((one) => one.input.turnId).sort(), team.members.flatMap((m) => m.turn || []).sort(), "Harbor knows every CLI that runs");
    }
  }
}

const maker = (name: string, provider: AgentProvider = "claude"): TeamMemberInput => ({ name, role: "maker", job: "만들기", duty: "코드를 쓴다", provider });

/** A world with one team that has just been asked for. */
async function begin(t: TestContext, input: Partial<TeamInput> = {}, set: Partial<World> = {}) {
  const w = Object.assign(new World(t), set);
  w.open();
  const { id } = await w.teams.create({ goal: "작은 도구를 만든다", hostId: "local", cwd: "~", ...input });
  await w.settle();
  return { w, id };
}
/** The same after the leader's first turn: it gave these tasks and sleeps. */
async function atWork(t: TestContext, tasks: object[], input: Partial<TeamInput> = {}, set: Partial<World> = {}) {
  const { w, id } = await begin(t, input, set);
  const lead = await w.turn("leader");
  await lead.do("add_tasks", { tasks: tasks.map((task) => ({ detail: "그대로", ...task })) });
  await lead.end("일을 나눴다.");
  return { w, id };
}

/* ---- a whole team ------------------------------------------------------------- */

/** A small team that works by itself: it looks at the board and does what its
 * part asks. It gathers, objects, asks, runs into a conflict and is judged. */
const smallTeam: Brain = async (t) => {
  const { must, session } = t.input;
  const [, name, role] = /^You are (\S+), (\w+) in a team/.exec(t.input.card)!;
  const asked = (text: string) => /#(\d+)[^\n]*\(asks you\)|\[팀 메시지\] #(\d+)[^\n]*어디에/.exec(text)?.slice(1).find(Boolean);
  const look = async () => {
    for (;;) {
      const { text, failed } = await t.call("board");
      if (!failed) return text;
    }
  };
  const answer = async () => {
    for (const text of [t.prompt, ...t.heard.map((m) => m.text)]) {
      const number = asked(text);
      if (number) await t.call("reply", { to: `#${number}`, text: "src 폴더에 넣어." });
    }
  };
  if (role === "leader") {
    if (!session?.resume) {
      await t.do("plan", { title: "작은 도구", text: "두 부분으로 나눠 만들고 합친다." });
      await t.do("set_check", { command: "npm test", why: "시험이 있다" });
      await t.do("hire", {
        members: [
          { role: "maker", job: "앞부분", duty: "입력을 받는다" },
          { role: "maker", job: "뒷부분", duty: "결과를 낸다" },
          { role: "critic", job: "반박", duty: "틀린 곳을 찾는다" },
        ],
      });
      await t.do("gather", { topic: "어떻게 나누면 좋을까?" });
      return t.end("계획을 세우고 의견을 묻는다.");
    }
    const board = await look();
    if (board.includes(teamGatherRoundNames.decide)) {
      for (const [, id] of board.matchAll(/^- (O\d+) \(/gm)) await t.do("decide", { id, keep: id === "O1", why: "더 단순하다" });
      await t.do("conclude", { id: "G1", text: "입력과 출력을 나눈다." });
      await t.do("add_tasks", {
        tasks: [
          { title: "입력 받기", detail: "in.ts를 쓴다", role: "maker" },
          { title: "결과 내기", detail: "out.ts를 쓴다", role: "maker" },
          { title: "둘을 잇기", detail: "main.ts를 쓴다", role: "maker", after: ["T1", "T2"] },
        ],
      });
      return t.end("일을 나눴다.");
    }
    if (/^- T3 .* · 끝남/m.test(board)) await t.do("finish", { result: "도구가 돌아간다. main.ts를 보면 된다.", files: ["main.ts"] });
    return t.end("살펴봤다.");
  }
  if (must?.tools[0] === "verdict") {
    await t.do("verdict", { pass: true, text: "직접 돌려 봤고 맞다." });
    return t.end("맞다.");
  }
  if (must?.tools[0] === "view") {
    const board = await look();
    if (board.includes(teamGatherRoundNames.first)) await t.do("view", { id: "G1", text: `${role}의 생각`, ideas: [{ title: `방법 ${t.input.memberId}`, text: `${t.input.memberId}의 방법`, reason: "짧다" }] });
    else {
      const others = [...board.matchAll(/^- (O\d+) \([^,]+, (\S+)\)/gm)].filter(([, , by]) => by !== name);
      if (role === "critic") await t.do("stance", { id: others.at(-1)![1], stance: "against", text: "두 번 읽게 된다" });
      await t.do("view", { id: "G1", text: "첫 방법이 낫다." });
    }
    return t.end("생각을 말했다.");
  }
  const task = /^(T\d): /m.exec(t.prompt)?.[1];
  await answer();
  if (task && must?.tools.includes("done")) {
    const file = { T1: "in.ts", T2: "out.ts", T3: "main.ts" }[task]!;
    if (task === "T1" && !t.prompt.includes("does not fit")) {
      const other = /^- (\S+) · maker · /m.exec(await look())![1];
      await t.do("ask", { to: other, text: "어디에 둘까?" });
    }
    t.edit(file);
    t.step("command", "npm test", { ok: true });
    await t.do("done", { result: `${file}을 썼고 시험을 돌렸다.`, files: [file] });
    await answer();
  }
  return t.end("내 몫을 했다.");
};
function wellDone(w: World) {
  const team = w.team();
  assert.equal(team.status, "done");
  assert.equal(team.title, "작은 도구");
  assert.deepEqual(team.result, { text: "도구가 돌아간다. main.ts를 보면 된다.", files: ["main.ts"], at: team.result!.at, checked: true, reviewed: true });
  assert.deepEqual(team.tasks.map((task) => [task.id, task.state]), [["T1", "done"], ["T2", "done"], ["T3", "done"]]);
  assert.deepEqual(team.opinions.map((o) => [o.id, o.state]), [["O1", "kept"], ["O2", "dropped"], ["O3", "dropped"]]);
  assert.equal(team.members.length, 4);
  assert.deepEqual(w.merged.map((m) => m.files[0]).sort(), ["in.ts", "main.ts", "out.ts"]);
  assert.deepEqual(new Set(w.concluded), new Set([team.result!.text]));
  assert.deepEqual([...new Set(w.records.map((r) => `${r.taskId} ${r.outcome}`))].sort(), ["T1 done", "T2 done", "T3 done", "team done"]);
  assert.deepEqual([...new Set(w.notices.map((n) => n.kind))], ["done"]);
  const said = w.log().filter((e) => e.kind === "ask" || e.kind === "reply" || (e.kind === "say" && e.ref === "G1"));
  assert.equal(said.filter((e) => e.kind === "ask").length, 1);
  assert.equal(said.filter((e) => e.kind === "reply").length, 1);
  assert.equal(said.filter((e) => e.kind === "say").length, 6);
  assert.ok(w.turns.every((turn) => turn.cleaned), "nothing is left of the turns");
  w.sound();
}

/** Runs the small team while Harbor dies wherever `death` says. */
async function smallTeamWith(t: TestContext, death?: World["death"]) {
  const w = Object.assign(new World(t), { brain: smallTeam, checkGives: 0, death });
  w.open();
  await w.teams.create({ goal: "작은 도구를 만든다", hostId: "local", cwd: "~" });
  w.conflicts.add("m2");
  await w.until(() => w.team().status === "done" && w.turns.every((turn) => turn.cleaned), "the result", 3 * HOUR);
  wellDone(w);
  return w;
}

test("a small team works from the goal to the result", async (t) => {
  const w = await smallTeamWith(t);
  assert.equal(w.deaths, 0);
});

test("a small team gets there although Harbor dies again and again", async (t) => {
  for (const every of [11, 13, 17])
    for (const when of ["before", "after"] as const) {
      const w = await smallTeamWith(t, (passed) => (passed % every === every - 1 ? when : undefined));
      assert.ok(w.deaths >= 8, `${w.deaths} deaths`);
    }
});

/* ---- messages ------------------------------------------------------------------ */

test("who is called for a message, and who sees it while working", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔"), maker("라온")] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  const newest = (turn: FakeTurn) => (turn.look(), turn.heard.at(-1)?.text || "");

  assert.match(await one.do("say", { to: "다솔", text: "이름을 바꿨다" }), /sees it at its next step/);
  assert.match(newest(two), /^\[팀 메시지\] #\d+ 나래: 이름을 바꿨다$/);
  // The user reads it in the words of the log, not in those for the AI.
  const heard = w.teams.turn(id, two.input.turnId, 0).steps.find((step) => step.kind === "message");
  assert.deepEqual([heard?.entry?.kind, heard?.entry?.who, heard?.entry?.text], ["say", "m2", "이름을 바꿨다"]);
  assert.match(await one.do("say", { to: "라온", text: "급하지 않다" }), /at its next turn/);
  assert.match(await one.do("say", { to: "T2", text: "이것도 봐" }), /다솔, who has T2/);
  assert.match(newest(two), /이것도 봐/);
  await one.do("say", { to: "all", text: "모두에게" });
  assert.doesNotMatch(newest(two), /모두에게/);
  assert.match(await one.do("say", { to: "all", text: "모두에게" }), /already/);
  await one.not("say", { to: "나래", text: "나에게" });
  assert.match(await one.not("say", { to: "없는이", text: "?" }), /Members: .*라온/);
  assert.match(await one.not("say", { to: "사용자", text: "?" }), /ask_user/);
  await w.quiet(3 * MINUTE);

  w.teams.say(id, { to: "all", text: "나는 이렇게 하고 싶다", key: "phone-1" });
  w.teams.say(id, { to: "all", text: "나는 이렇게 하고 싶다", key: "phone-1" });
  await w.settle();
  assert.match(newest(two), /사용자 → 모두: 나는 이렇게 하고 싶다\n\(The user speaks to everybody.*The leader answers/);
  assert.equal(two.heard.filter((m) => /하고 싶다/.test(m.text)).length, 1, "the same key counts once");
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /사용자 → 모두: 나는 이렇게 하고 싶다/);
  await lead.do("reply", { to: "#" + w.log().find((e) => e.kind === "user")!.seq, text: "그렇게 하겠다" });
  assert.deepEqual([w.log().at(-1)!.to, w.log().at(-1)!.kind], ["user", "reply"]);
  await lead.do("say", { to: "all", text: "방향을 바꾼다" });
  assert.match(newest(two), /방향을 바꾼다/);
  await lead.end();
  await w.quiet(3 * MINUTE, "라온");

  await one.do("ask", { to: "라온", text: "어떻게 할까?" });
  const three = await w.turn("라온");
  for (const text of [/급하지 않다/, /모두에게/, /하고 싶다/, /방향을 바꾼다/, /\(asks you\): 어떻게 할까\?/]) assert.match(three.prompt, text);
  assert.doesNotMatch(three.prompt, /이름을 바꿨다/);
  w.sound();
});

test("a member the user stopped does not keep the team waiting for its hour", async (t) => {
  const { w, id } = await atWork(t, [{ title: "학습", owner: "나래" }], { members: [maker("나래")] });
  let one = await w.turn("나래");
  await one.do("wake_me", { minutes: 60, why: "학습" });
  await one.end("한 시간 뒤에 본다.");
  w.teams.say(id, { to: one.member.id, text: "어디까지 됐어?" });
  one = await w.turn("나래");
  w.teams.memberControl(id, one.member.id, "stop");
  assert.match((await w.turn("leader")).prompt, /The user stopped the turn of 나래 on T1/);
  assert.equal(w.team().members[1].wakeAt, undefined);
  for (const turn of w.turns) if (!turn.over) await turn.end();
  assert.match((await w.turn("leader")).prompt, /Nobody is working and no task can start/);
  w.sound();
});

test("a question waits for its answer, and not forever", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  let one = await w.turn("나래");
  assert.match(await one.not("ask", { to: "all", text: "누구든?" }), /gather/);
  await one.do("ask", { to: "다솔", text: "어디에 둘까?" });
  assert.match(await one.do("ask", { to: "다솔", text: "어디에 둘까?" }), /asked this already/);
  await one.end("답을 기다린다.");
  assert.equal(w.team().members[1].waitsFor, "m3");
  let two = await w.turn("다솔");
  await two.end("딴 생각을 했다.");
  two = await w.turn("다솔");
  assert.match(two.prompt, /You have not answered this yet/);
  const number = /#(\d+) 나래/.exec(two.prompt)![1];
  await two.do("reply", { to: `#${number}`, text: "src에" });
  assert.match(await two.not("reply", { to: "#9999", text: "?" }), /no message/);
  await two.end();
  one = await w.turn("나래");
  assert.match(one.prompt, /다솔 \(to #\d+\): src에/);
  assert.match(one.prompt, /go on with T1/);

  await one.do("ask", { to: "다솔", text: "정말?" });
  await one.end();
  await (await w.turn("다솔")).end();
  await (await w.turn("다솔")).end();
  one = await w.turn("나래");
  assert.match(one.prompt, /다솔 did not answer your question #\d+/);
  await one.end();
  w.sound();
});

test("two that only ask each other are heard by the leader", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  for (let i = 1; i <= 6; i++) await one.do("ask", { to: "다솔", text: `물음 ${i}` });
  const two = await w.turn("다솔");
  assert.match(await one.do("ask", { to: "다솔", text: "물음 7" }), /not called for it/);
  await two.end();
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /나래 and 다솔 have asked each other 7 times/);
  await lead.end();
  // Something came of it: the count begins anew.
  one.edit("a.ts");
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.until(() => w.team().tasks[0].state === "done", "the task");
  await (await w.turn("다솔")).end();
  const again = await w.turn("leader");
  await again.do("add_tasks", { tasks: [{ title: "나", detail: "그대로", owner: "나래" }] });
  await again.end();
  assert.match(await (await w.turn("나래")).do("ask", { to: "다솔", text: "물음 8" }), /^Asked 다솔/);
});

test("an answer to an answer calls nobody", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const last = () => w.log().at(-1)!.seq;
  const one = await w.turn("나래");
  await one.do("ask", { to: "다솔", text: "어디에 둘까?" });
  await one.end("기다린다.");
  const two = await w.turn("다솔");
  assert.equal(await two.do("reply", { to: `#${w.log().find((e) => e.kind === "ask")!.seq}`, text: "src에" }), "Sent to 나래.");
  const answer = last();
  await two.end();
  const back = await w.turn("나래");
  assert.match(await back.do("reply", { to: `#${answer}`, text: "고마워" }), /^다솔 reads it when it works next/);
  await w.quiet(5 * MINUTE, "다솔");
  await back.do("ask", { to: "다솔", text: "언제까지?" });
  assert.match((await w.turn("다솔")).prompt, /고마워/);
  w.sound();
});

test("the user's words come whole, a flood of news comes short", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  for (let i = 1; i <= 50; i++) await one.do("say", { to: "다솔", text: `소식 ${i} ${"긴 이야기 ".repeat(100)}` });
  const long = `시작 ${"가나다라마 ".repeat(1300)}끝`;
  w.teams.say(id, { to: "m3", text: long });
  const two = await w.turn("다솔");
  const words = [...two.prompt.matchAll(/사용자: ([^\n]*)/g)].map((m) => m[1]).join("");
  assert.equal(words.replace(/\s/g, ""), long.replace(/\s/g, ""));
  assert.match(two.prompt, /… and 21 more/);
  assert.match(two.prompt, /소식 50 /);
  assert.ok(two.prompt.length < 25_000, String(two.prompt.length));
  w.sound();
});

/* ---- tasks ----------------------------------------------------------------------- */

test("tasks go to who is free and wait for each other", async (t) => {
  const researcher: TeamMemberInput = { name: "마루", role: "researcher", provider: "codex" };
  const { w, id } = await begin(t, { members: [maker("나래"), maker("다솔"), researcher], limits: { atOnce: 5 } });
  const lead = await w.turn("leader");
  const task = (title: string, more: object = {}) => ({ title, detail: "그대로", ...more });
  assert.match(await lead.not("add_tasks", { tasks: [task("가", { after: ["T2"] }), task("나", { after: ["T1"] })] }), /wait for each other forever: T1 → T2 → T1/);
  assert.match(await lead.not("add_tasks", { tasks: [task("가", { after: ["T9"] })] }), /T9, which does not exist/);
  assert.match(await lead.not("add_tasks", { tasks: [task("가", { owner: "없는이" })] }), /no "없는이"/);
  const made = await lead.do("add_tasks", {
    tasks: [
      task("하나", { role: "maker" }),
      task("둘", { role: "maker", after: ["T1"] }),
      task("셋", { owner: "마루" }),
      task("넷", { role: "researcher", after: ["1"] }),
      task("다섯", { role: "writer" }),
    ],
  });
  assert.match(made, /T1 하나; T2 둘.*Nobody has the role for T5/);
  await lead.end();
  const owners = () => w.team().tasks.map((x) => `${x.id} ${x.state} ${x.owner ? w.team().members.find((m) => m.id === x.owner)!.name : ""}`.trim());
  assert.deepEqual(owners(), ["T1 doing 나래", "T2 open", "T3 doing 마루", "T4 open", "T5 doing 다솔"]);

  const one = await w.turn("나래");
  assert.match(one.prompt, /T1: 하나\n그대로/);
  await (await w.turn("마루")).end();
  one.edit("one.ts");
  await one.do("done", { result: "하나를 만들었다", files: ["one.ts"] });
  assert.match(await one.do("done", { result: "하나를 만들었다" }), /already/);
  assert.equal(w.team().tasks[0].state, "merging", "nothing is merged while the turn runs");
  await one.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  assert.deepEqual(w.merged.map((m) => [m.member, m.message, m.files]), [["m2", "T1 하나", ["one.ts"]]]);
  assert.equal(owners()[1], "T2 doing 나래", "who did the work before it goes on");
  const next = await w.turn("나래");
  assert.match(next.prompt, /Before it, T1 \(하나\) was finished by 나래: 하나를 만들었다 Files: one\.ts/);
  assert.ok(w.gitCalls.includes("refresh"));

  // The researcher's turn ended, but its task did not.
  const again = await w.turn("마루");
  assert.match(again.prompt, /T3 \(셋\) is not over/);
  await again.do("done", { result: "알아냈다" });
  await again.end();
  assert.equal(owners()[3], "T4 doing 마루", "without a copy a task is over at once");
  assert.deepEqual([...new Set(w.records.map((r) => r.taskId))], ["T1", "T3"]);
  assert.equal(w.teams.turns(id)[0].member, "m4");
  w.sound();
});

test("what a member waited for goes with its task", async (t) => {
  const { w, id } = await atWork(t, [{ title: "학습", owner: "나래" }, { title: "나", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("wake_me", { minutes: 1200, why: "학습" });
  await one.end();
  w.teams.changeTask(id, "T1", { state: "dropped" });
  const two = await w.turn("나래");
  assert.match(two.prompt, /T2: 나/);
  assert.equal(w.team().members[1].wakeAt, undefined);
  await two.end("절반 했다.");
  assert.match((await w.turn("나래")).prompt, /T2 \(나\) is not over/, "not twenty hours later");
  w.sound();
});

test("a blocked task goes on with whom it is given to", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔"), maker("라온")] });
  const one = await w.turn("나래");
  await one.do("blocked", { why: "모르겠다" });
  await one.end();
  let lead = await w.turn("leader");
  await lead.do("change_task", { id: "T1", owner: "다솔", why: "해 봐" });
  await lead.end();
  const two = await w.turn("다솔");
  await two.do("blocked", { why: "나도 모르겠다" });
  await two.end();
  lead = await w.turn("leader");
  // Who had it last has left: anybody may take it.
  w.teams.memberControl(id, "m3", "dismiss");
  await lead.do("change_task", { id: "T1", reopen: true, why: "다시" });
  await lead.end();
  await w.until(() => w.team().tasks[0].state === "doing", "somebody who takes it");
  assert.ok(["m2", "m4"].includes(w.team().tasks[0].owner!));
  w.sound();
});

test("a turn that always runs until it is cut off", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const hang = async (who: string) => {
    const turn = await w.turn(who);
    turn.step("command", "npm install", {});
    await w.wait(3 * HOUR);
    await turn.fail({ how: "stopped", error: "정해 둔 시간이 지나 멈췄습니다." });
  };
  for (let i = 0; i < 3; i++) await hang("나래");
  assert.deepEqual([w.team().tasks[0].state, w.team().tasks[0].why], ["blocked", "차례가 3번 연달아 3시간을 넘겨 끊었습니다."]);
  assert.match((await w.turn("leader")).prompt, /is blocked on "가": 차례가 3번 연달아/);
  // The leader itself: nobody but the user can help.
  await w.turns.at(-1)!.fail({ how: "stopped" });
  for (let i = 0; i < 2; i++) await hang("leader");
  await w.settle();
  assert.match(w.team().questions[0].text, /^리더\(\S+\)를 부를 수 없습니다: 차례가 3번 연달아 3시간을 넘겨 끊었습니다\. 어떻게 할까요\?$/);
  w.teams.answer(id, "Q1", "다시 부르기");
  await w.turn("leader");
  w.sound();
});

test("who waits is asked something, and who answered is not asked again", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  const two = await w.turn("다솔");
  await one.do("ask_user", { text: "어느 색이 좋아요?" });
  await one.end("답을 기다린다.");
  await two.do("ask", { to: "나래", text: "파일은 어디?" });
  await two.end("답을 기다린다.");
  let back = await w.turn("나래");
  assert.equal(back.input.must, undefined, "it need not end its task: it waits for the user");
  await back.do("reply", { to: `#${w.log().find((e) => e.kind === "ask")!.seq}`, text: "src에" });
  await back.fail({ how: "failed", error: "네트워크가 끊겼습니다." });
  back = await w.turn("나래", 5 * MINUTE);
  assert.doesNotMatch(back.prompt, /파일은 어디/);
  await back.end();
  assert.match((await w.turn("다솔")).prompt, /src에/);
  w.sound();
});

test("the leader reads what else came with a question", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  await one.do("blocked", { why: "비밀번호가 없다" });
  await one.end();
  await two.do("ask", { to: "leader", text: "영어로 할까?" });
  const { prompt } = await w.turn("leader");
  assert.match(prompt, /is blocked on "가": 비밀번호가 없다[\s\S]*영어로 할까\?/);
  assert.match(prompt, /Answer what was asked of you with `reply`\.\nThen look at the rest\. See what this means for the goal/);
  w.sound();
});

test("a task that is not finished after three calls goes to the leader", async (t) => {
  const { w } = await atWork(t, [{ title: "가" }], { members: [maker("나래")] });
  for (let i = 0; i < 3; i++) {
    const turn = await w.turn("나래");
    assert.deepEqual(turn.input.must?.tools.slice(0, 2), ["done", "blocked"]);
    await turn.end("아직이다.");
  }
  const [task] = w.team().tasks;
  assert.equal(task.state, "blocked");
  assert.match(task.why!, /3번 불렀지만.*아직이다/);
  // Nobody else works: the leader is called at once.
  const at = w.time;
  const lead = await w.turn("leader");
  assert.ok(w.time - at <= 2 * SECOND);
  assert.match(lead.prompt, /나래 \[T1\]: is blocked on "가"/);
  assert.match(await lead.not("change_task", { id: "T7" }), /no T7/);
  await lead.do("change_task", { id: "T1", detail: "더 작게", reopen: true });
  await lead.end();
  const turn = await w.turn("나래");
  assert.match(turn.prompt, /더 작게/);
  await turn.do("blocked", { why: "권한이 없다", needs: "열쇠" });
  await turn.end();
  const once = await w.turn("leader");
  assert.match(once.prompt, /권한이 없다\s+Needed: 열쇠/);
  await once.do("drop_task", { id: "T1", why: "필요 없다" });
  assert.match(await once.do("drop_task", { id: "T1", why: "필요 없다" }), /already/);
  assert.equal(w.team().tasks[0].state, "dropped");
  w.sound();
});

test("work that does not fit goes back to who made it", async (t) => {
  const { w } = await atWork(t, [{ title: "가" }, { title: "나", after: ["T1"] }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  w.conflicts.add("m2");
  one.edit("a.ts");
  await one.do("done", { result: "만들었다" });
  await one.end();
  const again = await w.turn("나래");
  assert.equal(w.team().tasks[0].state, "doing");
  assert.match(again.prompt, /does not fit with what the others finished meanwhile\. In conflict: a\.ts\. In your copy run `git merge harbor\/team`/);
  await again.do("done", { result: "맞췄다" });
  await again.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  assert.equal(w.team().tasks[0].result, "맞췄다");
  assert.deepEqual(w.story("merge"), ["merge/conflict T1", "merge/merged T1"]);

  // A merge that breaks is tried again, and at last the leader hears of it.
  const two = await w.turn("나래");
  two.edit("b.ts");
  await two.do("done", { result: "또" });
  w.breaks.set("deliver", { error: new Error("index.lock exists"), times: 4 });
  await two.end();
  await w.until(() => w.team().tasks[1].state === "blocked", "giving up", 20 * MINUTE);
  assert.match(w.team().tasks[1].why!, /합치지 못했습니다: index\.lock exists/);
  assert.equal(w.gitCalls.filter((c) => c === "deliver").length, 2 + 4);
  w.sound();
});

test("work that never fits becomes the leader's matter", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  for (let i = 0; i < 5; i++) {
    const one = await w.turn("나래");
    w.conflicts.add("m2");
    one.edit("a.ts");
    await one.do("done", { result: "맞췄다" });
    await one.end();
  }
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /is blocked on "가": 5번 합치려 했지만 다른 일과 계속 부딪혔습니다: a\.ts/);
  assert.equal(w.team().tasks[0].state, "blocked");
  await w.quiet(10 * MINUTE, "나래");
  // Handed out anew it may try again.
  await lead.do("change_task", { id: "T1", reopen: true, why: "이제 맞을 것이다" });
  await lead.end();
  const again = await w.turn("나래");
  again.edit("a.ts");
  await again.do("done", { result: "맞췄다" });
  await again.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  w.sound();
});

test("a member that cannot run Git gets both versions into its files", async (t) => {
  const { w } = await atWork(t, [{ title: "가" }], { access: "edit", members: [maker("나래")] });
  const one = await w.turn("나래");
  w.conflicts.add("m2");
  one.edit("a.ts");
  await one.do("done", { result: "만들었다" });
  assert.equal(w.gitCalls.filter((c) => c === "refresh marked").length, 1);
  await one.end();
  const again = await w.turn("나래");
  assert.equal(w.gitCalls.filter((c) => c === "refresh marked").length, 2);
  assert.match(again.prompt, /does not fit with what the others finished meanwhile\. Harbor has put both versions into these files, .* >>>>>>>: a\.ts\. Write each of them/);
  assert.doesNotMatch(again.prompt, /git merge/);
  await again.do("done", { result: "맞췄다" });
  await again.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  assert.ok(!w.gitCalls.includes("refresh"));
  w.sound();
});

test("the largest team: everybody finishes at once", async (t) => {
  const members = Array.from({ length: 23 }, (_, i) => maker(`손${i + 1}`, i % 2 ? "codex" : "claude"));
  const { w } = await begin(t, { members, limits: { atOnce: 10 } });
  const lead = await w.turn("leader");
  const tasks = members.map((m) => ({ title: `${m.name}의 일`, detail: "그대로", owner: m.name }));
  await lead.do("add_tasks", { tasks: tasks.slice(0, 12) });
  await lead.do("add_tasks", { tasks: tasks.slice(12) });
  await lead.end();
  await w.until(() => w.turns.filter((one) => !one.over).length === 10, "ten at work");
  const starts = w.teams.turns(w.team().id).map((turn) => turn.startedAt);
  assert.ok(starts.slice(0, -1).every((at, i) => at - starts[i + 1] >= SECOND), "one new turn a second");
  await w.wait(MINUTE);
  assert.equal(w.turns.filter((one) => !one.over).length, 10, "never more than allowed");
  assert.equal(w.team().members.filter((m) => m.state === "queued").length, 13);
  const finish = async () => {
    const running = w.turns.filter((one) => !one.over);
    for (const turn of running) turn.edit(`${turn.input.memberId}.ts`);
    await Promise.all(running.map((turn) => turn.do("done", { result: "됐다" })));
    for (const turn of running) turn.close({ how: "done", text: "됐다." });
  };
  const working = () => w.turns.filter((one) => !one.over && one.member.role === "maker").length;
  await finish();
  await w.until(() => working() === 10, "the next ten");
  await finish();
  await w.until(() => working() === 3, "the last three");
  await finish();
  await w.until(() => w.team().tasks.every((task) => task.state === "done"), "all merged");
  assert.equal(new Set(w.merged.map((m) => m.member)).size, 23);
  assert.equal(w.merged.length, 23);
  await w.turn("leader");
  const calls = w.turns.filter((one) => one.member.role === "leader").length;
  assert.ok(calls <= 3, `the leader hears of them together, not one by one (${calls})`);
  w.sound();
});

/* ---- turns that go wrong ------------------------------------------------------------ */

test("what the CLIs do while Harbor is closed is taken over later", async (t) => {
  const members = [maker("나래"), maker("다솔", "codex"), maker("라온")];
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  one.edit("a.ts");
  await one.do("say", { to: "all", text: "시작했다" });
  w.close();
  one.edit("b.ts");
  assert.match(await one.do("done", { result: "둘 다 썼다", files: ["a.ts", "b.ts"] }), /Saved/);
  one.close({ how: "done", text: "끝냈다." });
  await two.do("ask", { to: "라온", text: "이게 맞나?" });
  two.step("command", "npm test", { ok: false });
  w.time += 2 * HOUR;
  w.open();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  assert.deepEqual(w.merged.map((m) => m.files), [["a.ts", "b.ts"]]);
  assert.match((await w.turn("라온")).prompt, /이게 맞나\?/);
  const { steps } = w.teams.turn(id, one.input.turnId, 0);
  assert.deepEqual(steps.map((step) => step.text), ["a.ts +1", "b.ts +1"]);
  assert.deepEqual(w.teams.turn(id, two.input.turnId, 0).steps.map((step) => [step.text, step.ok]), [["npm test", false]]);
  assert.equal(two.replies.size, 1, "the answer comes when Harbor is back");
  await two.end();
  w.sound();
});

test("after a restart of the computer the work goes on in the same conversations", async (t) => {
  const members = [maker("나래"), maker("다솔", "codex"), maker("라온", "antigravity")];
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }, { title: "다", owner: "라온" }], { members }, {
    providers: ["claude", "codex", "antigravity"],
  });
  const before = [await w.turn("나래"), await w.turn("다솔"), await w.turn("라온")];
  for (const turn of before) turn.edit("half.ts");
  w.teams.say(id, { to: "m2", text: "이것도 부탁해" });
  await w.settle();
  before[0].look();
  w.close();
  for (const turn of before) turn.over = { how: "lost", text: "" };
  // The folder of one turn is gone altogether.
  before[1].cleaned = true;
  w.time += 9 * HOUR;
  w.open();
  const after = [await w.turn("나래"), await w.turn("다솔"), await w.turn("라온")];
  assert.deepEqual(w.log().filter((e) => e.kind === "turn" && e.what === "cut").map((e) => e.why), Array(3).fill("돌던 프로그램이 없어짐"));
  assert.match(after[0].prompt, /cut off in the middle.*\n?.*go on with T1/s);
  assert.match(after[0].prompt, /이것도 부탁해/, "what was heard in a lost turn is said again");
  assert.deepEqual(after[0].input.session, { id: before[0].input.session!.id, resume: true });
  assert.equal(after[1].input.session!.resume, true);
  assert.equal(after[2].input.session, undefined, "Antigravity begins anew");
  assert.match(after[2].prompt, /## Goal, in the user's words[\s\S]*cut off/);
  assert.equal(w.team().members.every((m) => !m.error && !m.warning), true);
  for (const turn of after) {
    await turn.do("done", { result: "됐다" });
    await turn.end();
  }
  await w.until(() => w.team().tasks.every((task) => task.state === "done"), "the tasks");
  await w.until(() => w.turns.filter((one) => one.over && one.input.provider !== "antigravity").every((one) => one.cleaned), "nothing left behind");
  w.sound();
});

test("a turn that was written down but never began is as if it had not been", async (t) => {
  const { w } = await begin(t);
  const lead = await w.turn("leader");
  await lead.do("add_tasks", { tasks: [{ title: "가", detail: "그대로", owner: lead.member.name }] });
  w.death = (_, name) => (name === "start" && !w.deaths ? "before" : undefined);
  await lead.end();
  await w.until(() => w.turns.length === 2, "the turn");
  assert.equal(w.deaths, 1);
  const again = await w.turn("leader");
  assert.match(again.prompt, /T1: 가/);
  assert.doesNotMatch(again.prompt, /cut off/);
  assert.equal(w.teams.turns(w.team().id).length, 2);
  assert.deepEqual(w.story("turn"), ["turn/over"]);
  w.sound();
});

test("a call that comes twice counts once", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  const say = { kind: "call", id: "c77", tool: "say", args: { to: "다솔", text: "한 번" } } as const;
  const task = { kind: "call", id: "c78", tool: "add_tasks", args: { tasks: [{ title: "나", detail: "더" }] } } as const;
  one.emit(say, task, say, task);
  await w.settle();
  assert.deepEqual(w.story("say", "task").filter((line) => line === "say" || line === "task/added T2"), ["say", "task/added T2"]);
  // The CLI repeats itself with a new call.
  assert.match(await one.do("say", { to: "다솔", text: "한 번" }), /already/);
  assert.match(await one.do("add_tasks", { tasks: [{ title: "나", detail: "더" }] }), /on the list already: T2/);
  assert.equal(w.team().tasks.length, 2);
  await one.do("offer", { title: "이렇게", text: "이렇게 하자" });
  assert.match(await one.do("offer", { title: "이렇게", text: "이렇게 하자" }), /O1/);
  assert.equal(w.team().opinions.length, 1);
  assert.match(await one.not("offer", { title: "가", text: "" }), /text/);
  assert.match(await one.not("finish", { result: "내가 끝낸다" }), /not yours/);
  await one.end();
  w.sound();
});

test("a turn that fails is tried again after a pause, then the member is given up", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const waits: number[] = [];
  let at = w.time;
  for (let i = 0; i < 4; i++) {
    const turn = await w.turn("나래", 15 * MINUTE);
    waits.push(w.time - at);
    at = w.time;
    await turn.fail({ how: "failed", error: "overloaded" });
  }
  assert.ok(Math.abs(waits[1] - 30 * SECOND) <= 2 * SECOND && Math.abs(waits[2] - 2 * MINUTE) <= 2 * SECOND && Math.abs(waits[3] - 10 * MINUTE) <= 2 * SECOND, String(waits));
  const [, member] = w.team().members;
  assert.deepEqual([member.state, member.error, member.task], ["failed", "overloaded", undefined]);
  assert.ok(w.story().includes("task/reopened T1"));
  assert.match(w.team().tasks[0].detail, /나래 worked on this before.*\/copies\/m2/);
  const other = await w.turn("다솔");
  assert.match(other.prompt, /T1: 가/);
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /나래: cannot work any more: overloaded/);
  assert.match(await lead.not("ask", { to: "나래", text: "?" }), /cannot work/);
  await lead.end();
  await w.quiet(5 * MINUTE, "나래");
  // The user wakes it.
  w.teams.memberControl(id, "m2", "wake");
  const back = await w.turn("나래");
  assert.match(back.prompt, /사용자: The user calls you/);
  assert.equal(w.team().members[1].error, undefined);
  await back.end();
  assert.throws(() => w.teams.memberControl(id, "m9", "wake"), { status: 404 });
  w.sound();
});

test("a conversation that is gone is told again", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  await one.do("say", { to: "다솔", text: "색인은 끝났다" });
  await one.end("색인을 만들었다.");
  w.sessions.clear();
  const again = await w.turn("나래");
  const { session } = again.input;
  assert.equal(session!.resume, false);
  assert.notEqual(session!.id, one.input.session!.id);
  assert.match(again.prompt, /## Goal, in the user's words/);
  assert.match(again.prompt, /## What you did so far[\s\S]*색인을 만들었다\.[\s\S]*색인은 끝났다/);
  assert.match(again.prompt, /T1/);
  assert.equal(w.teams.ownsSession("local", "claude", one.input.session!.id), true);
  assert.equal(w.teams.ownsSession("local", "claude", session!.id), true);
  assert.equal(w.teams.ownsSession("other", "claude", session!.id), false);
  await again.end();
  w.sound();
});

test("a missing login is asked for once", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래", "codex"), maker("다솔", "codex"), maker("라온")] });
  await (await w.turn("나래")).fail({ how: "login", error: "401" });
  await (await w.turn("다솔")).fail({ how: "login", error: "401" });
  const asked = w.team().questions;
  assert.equal(asked.length, 1);
  assert.match(asked[0].text, /Codex 로그인이 필요합니다/);
  assert.deepEqual(w.team().members.slice(1, 3).map((m) => m.state), ["failed", "failed"]);
  // Meanwhile the others take over what was left.
  const three = await w.turn("라온");
  assert.match(three.prompt, /T1/);
  w.teams.answer(id, "Q1", asked[0].options![0]);
  assert.match((await w.turn("나래")).prompt, /T2/, "it can be called again");
  assert.notEqual(w.team().members[2].state, "failed");
  assert.throws(() => w.teams.answer(id, "Q1", "또"), { status: 409, message: "이미 답했습니다." });
  assert.throws(() => w.teams.answer(id, "Q9", "또"), { status: 404 });
  w.sound();
});

test("a leader that cannot be reached: the user decides", async (t) => {
  const { w, id } = await begin(t, { members: [maker("나래")] });
  const fail = async () => {
    for (let i = 0; i < 4; i++) await (await w.turn("leader", 15 * MINUTE)).fail({ how: "failed", error: "no answer" });
  };
  await fail();
  const [question] = w.team().questions;
  assert.match(question.text, /^리더\(\S+\)를 부를 수 없습니다: no answer/);
  assert.deepEqual(question.options, ["다시 부르기", "다른 AI로 바꾸기", "그만두기"]);
  await w.quiet(5 * MINUTE);
  assert.equal(w.team().status, "waiting");
  w.teams.answer(id, "Q1", "다시 부르기");
  await fail();
  w.teams.answer(id, "Q2", "다른 AI로 바꾸기");
  const lead = await w.turn("leader");
  assert.equal(lead.input.provider, "codex");
  assert.equal(lead.input.session, undefined);
  assert.match(lead.prompt, /## Goal, in the user's words\n작은 도구를 만든다/);
  await lead.end();
  await w.quiet(10 * SECOND, "나래");
  w.sound();
});

test("a turn that cannot be started, and a server that does not answer", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] }, { ssh: true });
  await (await w.turn("나래")).end();
  // The answer got lost: whether it began is only known when the server is back.
  w.breaks.set("start", { error: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }), times: 1 });
  w.breaks.set("attach", { error: new Error("서버가 제때 답하지 않았습니다."), times: 2 });
  await w.until(() => !!w.team().members[1].warning, "a warning");
  assert.match(w.team().members[1].warning!, /다시 잇는 중/);
  const turn = await w.turn("나래");
  assert.equal(w.team().members[1].warning, undefined);
  assert.equal(w.breaks.get("attach")!.times <= 0, true);
  await turn.end();
  // It is refused: that is a failure like any other.
  w.breaks.set("start", { error: new Error("작업 폴더가 없습니다: /copies/m2"), times: 1 });
  await w.until(() => w.team().members[1].error === "작업 폴더가 없습니다: /copies/m2", "the failure");
  assert.match((await w.turn("나래")).prompt, /T1/);
  // Nobody can log in there to make a copy: the user is asked, and it goes on with the answer.
  w.breaks.set("copy", { error: Object.assign(new Error("All configured authentication methods failed"), { level: "client-authentication" }), times: 1 });
  w.teams.addMember(id, maker("미리"));
  w.teams.addTask(id, { title: "나", owner: "m3" });
  await w.until(() => w.team().questions.length === 1, "the question");
  assert.match(w.team().questions[0].text, /서버에 로그인할 수 없습니다/);
  w.teams.answer(id, "Q1", "다시 해 보기");
  assert.match((await w.turn("미리", 10 * SECOND)).prompt, /T2/);
  w.sound();
});

/* ---- limits and time ----------------------------------------------------------------------- */

const reading = (provider: AgentProvider, left: number, resetsAt: number | undefined, at: number, more: Partial<LimitReading> = {}): LimitReading => ({
  provider,
  hostId: "local",
  state: "open",
  windows: [{ kind: "week", left, ...(resetsAt ? { resetsAt } : {}) }],
  at,
  ...more,
});

test("one AI near its limit rests, the other goes on", async (t) => {
  const members = [maker("나래"), maker("다솔", "codex")];
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members, limits: { keep: { claude: 30 } } });
  const claude = await w.turn("나래");
  const codex = await w.turn("다솔");
  const reset = w.time + 3 * HOUR;
  claude.emit({ kind: "limits", reading: reading("claude", 25, reset, w.time) });
  codex.emit({ kind: "limits", reading: reading("codex", 60, reset, w.time) });
  await claude.end("아직이다.");
  await w.quiet(5 * MINUTE, "나래");
  assert.equal(w.team().status, "working", "the other one still works");
  assert.deepEqual(w.team().usage.map((u) => [u.provider, u.atStart, u.left]), [["claude", 90, 25], ["codex", 90, 60]]);
  await codex.do("done", { result: "됐다" });
  await codex.end();
  // Keep the readings fresh, as the account would.
  w.readings.set("codex", reading("codex", 60, reset, reset));
  await w.until(() => w.team().status === "resting", "the rest");
  const { why, restUntil } = w.team();
  assert.equal(restUntil, reset);
  assert.match(why!, /^Claude 7일 한도가 25% 남아 쉽니다\(남길 사용량 30%\)\. 12:0\d에 이어서 합니다\. 리더의 AI를 Codex로 바꾸면 지금 이어서 합니다\.$/);
  assert.deepEqual(w.teams.background(), { teams: 1, working: 0, waiting: 0, titles: ["작은 도구를 만든다"], keepAwake: true });
  await w.quiet(2 * HOUR);
  const back = await w.turn("나래", 90 * MINUTE);
  // The leader had something to read too, and what is left after the reset is
  // not known yet: one after the other.
  assert.ok(w.time >= reset && w.time < reset + 3 * MINUTE);
  assert.equal(w.team().status, "working");
  assert.deepEqual(w.story("state"), ["state/started", "state/resting", "state/awake"]);
  // The user allows more: that counts at once.
  w.readings.set("claude", reading("claude", 25, reset + 9 * HOUR, w.time));
  await back.end();
  await w.quiet(MINUTE, "나래");
  w.teams.change(id, { limits: { keep: { claude: 10 } } });
  await (await w.turn("나래")).end();
  assert.deepEqual(w.team().limits, { members: 6, atOnce: 4, keep: { claude: 10, codex: 20 } });
  w.sound();
});

test("an AI that rests for days: the leader hears of it, and another one judges", async (t) => {
  const { w } = await atWork(
    t,
    [{ title: "가", owner: "나래" }, { title: "나" }, { title: "다" }],
    { members: [maker("나래", "codex"), maker("다솔"), { ...maker("라온", "codex"), role: "critic" }], check: "npm test" },
    { checkGives: 0 },
  );
  const one = await w.turn("나래");
  one.emit({ kind: "limits", reading: reading("codex", 12, w.time + 72 * HOUR, w.time) });
  await one.end("절반 했다.");
  const two = await w.turn("다솔");
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /Codex is at its limit until 12월 4일 09:0\d\. Until then these cannot work: 나래 \(T1\), 라온\./);
  await lead.do("change_task", { id: "T1", owner: "다솔", why: "나래는 사흘 쉰다" });
  await lead.end();
  await two.do("done", { result: "됐다" });
  await two.end();
  for (let i = 0; i < 2; i++) {
    const next = await w.turn("다솔");
    await next.do("done", { result: "됐다" });
    await next.end();
  }
  await w.until(() => w.team().tasks.every((task) => task.state === "done"), "all three tasks");
  assert.deepEqual(w.team().tasks.map((task) => task.owner), ["m3", "m3", "m3"], "nothing was given to who rests");
  const last = await w.turn("leader");
  await last.do("finish", { result: "다 됐다" });
  await last.end();
  const critic = await w.turn("critic");
  assert.deepEqual([critic.input.provider, critic.member.addedBy], ["claude", "harbor"]);
  await critic.do("verdict", { pass: true, text: "맞다" });
  await critic.end();
  await w.settle();
  assert.equal(w.team().status, "done");
  w.sound();
});

test("a refused turn waits for the limit and goes on where it was", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  one.edit("a.ts");
  const reset = w.time + 40 * MINUTE;
  await one.fail({ how: "limit", resetsAt: reset, error: "You've hit your limit" });
  await w.wait(2 * SECOND);
  assert.equal(w.team().members[1].state, "queued");
  assert.equal(w.team().restUntil, reset);
  const two = await w.turn("나래", HOUR);
  assert.ok(w.time >= reset);
  assert.match(two.prompt, /cut off/);
  // Nobody knows for how long: it is looked at again after a quarter of an hour.
  const at = w.time;
  await two.fail({ how: "limit" });
  await w.wait(2 * SECOND);
  assert.equal(w.team().restUntil, undefined);
  assert.match(w.team().why!, /풀리면 이어서 합니다/);
  await w.turn("나래", HOUR);
  assert.ok(w.time - at >= 15 * MINUTE && w.time - at < 17 * MINUTE);
  w.sound();
});

test("without knowing the limits one goes ahead and the others follow", async (t) => {
  const { w } = await atWork(t, [{ title: "가" }, { title: "나" }], { members: [maker("나래"), maker("다솔")] }, { left: 0 });
  await w.turn("나래");
  const at = w.time;
  await w.quiet(MINUTE);
  await w.turn("다솔");
  assert.ok(w.time - at >= 85 * SECOND, "it had time to say something about them");
  w.sound();
});

test("time asleep is nobody's time", async (t) => {
  const { w } = await begin(t, { members: [maker("나래"), maker("다솔")] });
  const lead = await w.turn("leader");
  await lead.do("gather", { topic: "어떻게 할까?" });
  await lead.end();
  const one = await w.turn("나래");
  await w.turn("다솔");
  await w.wait(5 * MINUTE);
  await w.sleep(9 * HOUR);
  assert.equal(w.team().gatherings[0].stage, "first", "nobody's patience ran out");
  await one.do("view", { id: "G1", text: "이렇게" });
  await one.end();
  assert.ok(w.team().members[1].workedMs < 6 * MINUTE);
  await w.until(() => w.team().gatherings[0].stage !== "first", "going on without the other", 20 * MINUTE);
  assert.ok(w.time - START - 9 * HOUR >= 20 * MINUTE);
  w.sound();
});

test("at the end time everybody hands in what there is", async (t) => {
  const until = START + 30 * MINUTE;
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", after: ["T1"] }], { members: [maker("나래")], limits: { until }, check: "npm test" });
  const one = await w.turn("나래");
  assert.equal(one.input.deadlineAt, until + 10 * MINUTE);
  one.edit("a.ts");
  await w.wait(31 * MINUTE);
  assert.equal(w.team().phase, "wrap");
  one.look();
  assert.match(one.heard.at(-1)!.text, /The time is over/);
  await one.do("done", { result: "절반", files: ["a.ts"] });
  await one.end();
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /the user asked for it, or the end time they set has come/);
  assert.match(await lead.not("add_tasks", { tasks: [{ title: "더", detail: "더" }] }), /time is over/);
  await lead.do("finish", { result: "절반까지 됐다." });
  await lead.end();
  await w.until(() => w.checks.length === 1, "the check");
  w.checks[0].end(1, "1 failed");
  await w.settle();
  const { status, result, tasks, why } = w.team();
  assert.deepEqual([status, why, result!.checked, result!.reviewed], ["done", undefined, false, false]);
  assert.deepEqual(tasks.map((task) => task.state), ["done", "dropped"]);
  assert.equal(w.turns.filter((turn) => turn.member.role === "critic").length, 0);
  w.sound();
});

test("nobody goes on after the leader's last word", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")], limits: { until: START + 10 * MINUTE }, check: "npm test" });
  const one = await w.turn("나래");
  one.edit("a.ts");
  const lead = await w.turn("leader", 20 * MINUTE);
  await lead.do("finish", { result: "여기까지 됐다." });
  await lead.end();
  await w.settle();
  assert.equal(one.stopping, true, "it did not hand in anything in time");
  one.close({ how: "stopped", text: "" });
  await w.quiet(5 * MINUTE);
  assert.equal(w.team().phase, "check");
  // Only the user can still call somebody.
  w.teams.say(id, { to: "m2", text: "어디까지 했어?" });
  await (await w.turn("나래")).end("절반쯤 했다.");
  w.checks[0].end(0, "42 tests");
  await w.settle();
  assert.deepEqual([w.team().status, w.team().result!.checked], ["done", true]);
  w.sound();
});

test("a leader that does not finish in time is not waited for", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")], limits: { until: START + 10 * MINUTE } });
  const one = await w.turn("나래");
  await w.wait(16 * MINUTE);
  await (await w.turn("leader")).end("정리하는 중이다.");
  await (await w.turn("leader")).end("거의 다 됐다.");
  await w.wait(10 * MINUTE);
  const { status, why, result, tasks } = w.team();
  assert.deepEqual([status, why], ["stopped", "정한 시각이 되어 멈췄습니다."]);
  assert.deepEqual([result!.text, result!.reviewed], ["거의 다 됐다.", false]);
  assert.equal(tasks[0].state, "open");
  assert.equal(one.stopping, true);
  assert.deepEqual(w.notices.map((n) => n.kind), ["stopped"]);
  w.sound();
});

/* ---- opinions and gatherings ------------------------------------------------------------------ */

test("an opinion is disputed, defended, decided", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔"), maker("라온")] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  await one.do("offer", { title: "표를 쓰자", text: "목록 대신 표를 쓰자", reason: "더 빠르다" });
  assert.match(await one.not("stance", { id: "O1", stance: "for", text: "내 것" }), /your own/);
  assert.match(await two.do("stance", { id: "o1", stance: "against", text: "메모리가 두 배다" }), /disputed/);
  one.look();
  assert.match(one.heard.at(-1)!.text, /다솔 \[O1\]: objects: 메모리가 두 배다 \(O1: 표를 쓰자\)/);
  await two.do("stance", { id: "O1", stance: "for", text: "그래도 괜찮다" });
  assert.equal(w.team().opinions[0].state, "open", "the one who objected thinks otherwise now");
  await two.do("stance", { id: "O1", stance: "against", text: "아니, 역시 크다" });
  assert.match(await two.not("decide", { id: "O1", keep: false, why: "크다" }), /leader decides/);
  assert.match(await one.not("decide", { id: "O1", keep: true, why: "빠르다" }), /that is for the leader/);
  assert.equal(await two.not("stance", { id: "O9", stance: "for", text: "?" }), "There is no O9.");
  // Ten minutes later the leader is asked to end it.
  const lead = await w.turn("leader", 12 * MINUTE);
  assert.match(lead.prompt, /O1 is still disputed after 3 statements: 표를 쓰자 Decide/);
  await lead.do("decide", { id: "O1", keep: true, why: "잰 값이 낫다" });
  one.look();
  two.look();
  for (const turn of [one, two]) assert.match(turn.heard.at(-1)!.text, /It is decided: 표를 쓰자 Reason: 잰 값이 낫다/);
  assert.match(await two.not("stance", { id: "O1", stance: "against", text: "그래도" }), /decided already/);
  // The user has the last word.
  w.teams.decide(id, "O1", { keep: false, why: "나는 싫다" });
  assert.match(await lead.not("decide", { id: "O1", keep: true, why: "그래도" }), /The user has decided O1: dropped/);
  await lead.end();
  await one.do("offer", { title: "내 것", text: "내 의견" });
  await one.do("decide", { id: "O2", keep: false, why: "틀렸다" });
  const [first, second] = w.team().opinions;
  assert.deepEqual([first.state, first.decidedBy, first.decision, second.state, second.decidedBy], ["dropped", "user", "나는 싫다", "dropped", "m2"]);
  assert.throws(() => w.teams.decide(id, "O9", { keep: true }), { status: 404 });
  w.sound();
});

test("in a gathering everybody thinks alone first", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔"), maker("라온")] });
  const one = await w.turn("나래");
  assert.match(await one.do("gather", { topic: "왜 느릴까?", members: ["다솔", "라온"] }), /^G1 has begun with 다솔, 라온\. You are called/);
  assert.match(await one.do("gather", { topic: "왜 느릴까?", members: ["다솔"] }), /G1 is about this already/);
  assert.match(await one.do("gather", { topic: "다음 물음", members: ["나래", "다솔"] }), /begins right after it/);
  assert.match(await one.not("gather", { topic: "또", members: ["없는이"] }), /no "없는이"/);
  assert.match(await one.not("view", { id: "G1", text: "나도" }), /not called to G1/);
  await one.end();
  assert.equal(w.team().members[1].waitsFor, undefined);

  const [two, three] = [await w.turn("다솔"), await w.turn("라온")];
  assert.deepEqual(two.input.must!.tools, ["view"]);
  assert.match(two.prompt, /왜 느릴까\?/);
  await two.do("view", { id: "G1", text: "읽기가 느리다", ideas: [{ title: "한 번에", text: "한 번에 읽자" }] });
  const seen = w.log().find((e) => e.kind === "say" && e.ref === "G1")!.seq;
  assert.match(await three.not("read", { ref: `#${seen}` }), /when everybody in the gathering has answered/);
  assert.doesNotMatch(await three.do("read", { ref: "G1" }), /읽기가 느리다|한 번에/);
  assert.doesNotMatch(await three.do("board"), /한 번에/);
  assert.equal(await three.not("read", { ref: "O1" }), "There is no O1.");
  assert.match(await two.do("read", { ref: "O1" }), /한 번에 읽자/);
  await two.end();
  await three.do("offer", { title: "줄이기", text: "줄여서 읽자" });
  assert.equal(w.team().opinions[1].gathering, "G1", "an opinion given in this time belongs to the gathering");
  await three.do("view", { id: "G1", text: "너무 많이 읽는다" });
  await three.end();

  const answer = await w.turn("다솔");
  assert.match(answer.prompt, /### 다솔 \(you\)\n읽기가 느리다[\s\S]*### 라온\n너무 많이 읽는다[\s\S]*줄여서 읽자/);
  await answer.do("view", { id: "G1", text: "라온이 맞다" });
  await answer.end();
  // One that says nothing in two turns is not waited for.
  await (await w.turn("라온")).end("할 말이 없다.");
  await (await w.turn("라온")).end("할 말이 없다.");
  const back = await w.turn("나래");
  assert.match(back.prompt, /The gathering you called is complete[\s\S]*In the second round: 라온이 맞다/);
  await back.do("decide", { id: "O2", keep: true, why: "둘 다 풀린다" });
  assert.match(await back.do("conclude", { id: "G1", text: "줄여서 읽는다" }), /Still not decided: O1/);
  assert.match(await back.do("conclude", { id: "G1", text: "줄여서 읽는다" }), /over already/);
  assert.match(await back.do("read", { ref: "G1" }), /왜 느릴까\?[\s\S]*### 다솔, in the second round\n라온이 맞다[\s\S]*### Conclusion\n줄여서 읽는다/);
  await w.settle();
  assert.deepEqual(w.team().gatherings.map((g) => [g.id, g.topic, g.stage]), [["G1", "왜 느릴까?", "over"], ["G2", "다음 물음", "first"]]);
  // Its own part in the next one comes while it works.
  back.look();
  assert.match(back.heard.at(-1)!.text, /calls you to G2: 다음 물음/);
  w.sound();
});

test("a gathering goes on without who does not answer, and without who called it", async (t) => {
  const { w, id } = await begin(t, { members: [maker("나래"), maker("다솔")] });
  const lead = await w.turn("leader");
  await lead.end();
  w.teams.memberControl(id, "m2", "wake");
  const one = await w.turn("나래");
  await one.do("gather", { topic: "무엇부터?", members: ["다솔"] });
  await one.end();
  const two = await w.turn("다솔");
  w.teams.memberControl(id, "m2", "dismiss");
  await two.do("view", { id: "G1", text: "앞부터" });
  await two.end();
  const over = await w.turn("leader");
  assert.match(over.prompt, /The gathering you called is complete/, "the leader decides instead");
  await over.end();
  await (await w.turn("leader")).end();
  await w.until(() => w.team().gatherings[0].stage === "over", "the end without a word");
  w.sound();
});

test("a gathering whose caller the user stopped is decided by the leader", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  await one.do("gather", { topic: "무엇부터?", members: ["다솔"] });
  await one.do("done", { result: "됐다" });
  await one.end();
  await (await w.turn("leader")).end("읽었다.");
  const two = await w.turn("다솔");
  await two.do("view", { id: "G1", text: "앞부터" });
  await two.end();
  const deciding = await w.turn("나래");
  w.teams.memberControl(id, deciding.member.id, "stop");
  await w.settle();
  let lead = await w.turn("leader");
  assert.match(lead.prompt, /The gathering you called is complete/);
  // The user stops the leader too: nobody is left to go on.
  w.teams.memberControl(id, "m1", "stop");
  await lead.end();
  await w.quiet(30 * MINUTE);
  assert.deepEqual([w.team().status, w.team().why], ["waiting", "리더가 멈춰 있습니다. 말을 걸거나 깨우면 이어서 합니다."]);
  w.teams.memberControl(id, "m1", "wake");
  lead = await w.turn("leader");
  await lead.do("conclude", { id: "G1", text: "앞부터 한다" });
  assert.equal(w.team().gatherings[0].stage, "over");
  w.sound();
});

/* ---- finishing -------------------------------------------------------------------------------------- */

test("the way to the end: open work, no check, a failed check, a critic, the user", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")], limits: { members: 2 } });
  const one = await w.turn("나래");
  one.edit("a.ts");
  w.teams.say(id, { to: "m1", text: "어때?" });
  let lead = await w.turn("leader");
  assert.match(await lead.not("finish", { result: "끝" }), /T1 still being worked on/);
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.until(() => w.team().tasks[0].state === "done", "the task");
  assert.match(await lead.not("finish", { result: "끝" }), /no check is agreed/);
  assert.match(await lead.not("set_check", { command: "npm test\nnpm run build", why: "시험" }), /one line/);
  await lead.do("set_check", { command: "npm test", why: "시험" });
  assert.match(await lead.do("finish", { result: "도구가 된다", files: ["a.ts"] }), /runs the check now \(C1\)/);
  assert.match(await lead.do("finish", { result: "도구가 된다" }), /being checked already/);
  assert.match(await lead.not("set_check", { command: "true", why: "쉽게" }), /being checked/);
  await lead.end();
  assert.deepEqual([w.checks[0].cwd, w.checks[0].command, w.team().phase], ["/copies/shared", "npm test", "check"]);
  w.checks[0].end(1, "1 failed\nin a.ts");
  lead = await w.turn("leader");
  assert.match(lead.prompt, /The check failed with code 1: `npm test`\s+Last output:\s+1 failed\s+in a\.ts\s+So the team is not finished/);
  assert.deepEqual([w.team().phase, w.team().result, w.team().checks[0].tail], ["work", undefined, "1 failed\nin a.ts"]);

  const judge = async (args: object) => {
    await lead.do("finish", { result: "도구가 된다", files: ["a.ts"] });
    await lead.end();
    await w.until(() => w.checks.some((c) => !c.signal.aborted && w.team().checks.at(-1)!.endedAt === undefined), "the check");
    w.checks.at(-1)!.end(0);
    const critic = await w.turn("critic");
    assert.deepEqual(critic.input.must!.tools, ["verdict"]);
    assert.match(critic.prompt, /도구가 된다/);
    await critic.do("verdict", args);
    await critic.end("봤다.");
  };
  await judge({ pass: false, text: "빈 줄에서 멈춘다", objections: ["빈 줄", "긴 줄"] });
  const critic = w.team().members[2];
  assert.deepEqual([critic.role, critic.provider, critic.addedBy, w.team().members.length], ["critic", "codex", "harbor", 3]);
  lead = await w.turn("leader");
  assert.match(lead.prompt, /does not hold yet\. 빈 줄에서 멈춘다\s+- 빈 줄\s+- 긴 줄/);
  await judge({ pass: false, text: "아직" });
  lead = await w.turn("leader");
  await judge({ pass: false, text: "아직", objections: ["긴 줄"] });
  await w.settle();
  const [question] = w.team().questions;
  assert.match(question.text, /3번 되돌아왔습니다\. 남은 지적: 긴 줄/);
  assert.deepEqual(question.options, ["이대로 끝내기", "계속 고치기"]);
  await w.quiet(5 * MINUTE);
  assert.equal(w.team().status, "waiting");

  w.teams.answer(id, "Q1", "계속 고치기");
  lead = await w.turn("leader");
  assert.match(lead.prompt, /wants the result put right[\s\S]*- 긴 줄/);
  for (let i = 0; i < 3; i++) {
    await judge({ pass: false, text: "아직", objections: ["긴 줄"] });
    if (i < 2) lead = await w.turn("leader");
  }
  await w.settle();
  w.teams.answer(id, "Q2", "이대로 끝내기");
  await w.settle();
  const { status, result, members } = w.team();
  assert.equal(status, "done");
  assert.deepEqual([result!.text, result!.checked, result!.reviewed, result!.objections], ["도구가 된다", true, false, ["긴 줄"]]);
  assert.equal(members.length, 3, "the same critic judged every time");
  assert.deepEqual(w.notices.map((n) => n.kind), ["question", "question", "done"]);
  w.sound();
});

test("what the user writes while the result is judged comes before the end", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("done", { result: "알아봤다" });
  await one.end();
  /** The critic is at it when the user writes, and passes the result. */
  const judged = async (lead: FakeTurn, text: string, to = "all") => {
    await lead.do("finish", { result: "답은 이것이다", unchecked: "글이라서" });
    await lead.end();
    const critic = await w.turn("critic");
    w.teams.say(id, { to, text });
    const heard = await w.turn(to === "all" ? "leader" : "나래");
    assert.ok(heard.prompt.includes(text));
    await critic.do("verdict", { pass: true, text: "맞다" });
    await critic.end();
    await w.wait(MINUTE);
    return heard;
  };
  // A wish becomes work: the result is taken back.
  let lead = await judged(await w.turn("leader"), "표도 넣어 줘");
  assert.equal(w.team().status, "working");
  await lead.do("add_tasks", { tasks: [{ title: "표", detail: "그대로", owner: "나래" }] });
  await lead.end();
  const two = await w.turn("나래");
  await two.do("done", { result: "표를 넣었다" });
  await two.end();
  // A question to one member is answered first.
  const asked = await judged(await w.turn("leader"), "이 숫자는 어디서 왔어?", "m2");
  assert.equal(w.team().status, "working");
  w.reopen();
  await w.settle();
  assert.equal(w.team().status, "working");
  await asked.do("reply", { to: `#${w.log().filter((e) => e.kind === "user").at(-1)!.seq}`, text: "표에서" });
  await asked.end();
  await w.settle();
  assert.deepEqual([w.team().status, w.team().result!.reviewed, w.team().tasks.map((task) => task.state)], ["done", true, ["done", "done"]]);
  w.sound();
});

test("the end time comes before the leader could read the user", async (t) => {
  const { w, id, critic } = await atReview(t, { limits: { atOnce: 1 } });
  w.teams.change(id, { limits: { until: w.time + 10 * MINUTE } });
  w.teams.say(id, { to: "all", text: "로그인도 고쳐 줘" });
  await w.quiet(9 * MINUTE);
  const lead = await w.turn("leader");
  assert.equal(critic.over?.how, "stopped");
  assert.match(lead.prompt, /로그인도 고쳐 줘/);
  await lead.do("reply", { to: `#${w.log().find((e) => e.kind === "user")!.seq}`, text: "시간이 끝나 못 했습니다." });
  await lead.end();
  await w.settle();
  assert.equal(w.team().status, "done");
  w.sound();
});

test("a critic that gives no verdict is replaced, then the user is asked", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("done", { result: "알아봤다" });
  await one.end();
  const lead = await w.turn("leader");
  await lead.do("finish", { result: "답은 이것이다", unchecked: "글이라서" });
  await lead.end();
  assert.equal(w.team().phase, "review");
  for (let i = 0; i < 4; i++) await (await w.turn("critic")).end("잘 모르겠다.");
  assert.equal(w.team().members.filter((m) => m.role === "critic").length, 2);
  await w.until(() => w.team().questions.length === 1, "the question");
  w.teams.answer(id, "Q1", "다시 살펴보게 하기");
  const critic = await w.turn("critic");
  await critic.do("verdict", { pass: true, text: "맞다" });
  await critic.end();
  await w.settle();
  assert.deepEqual([w.team().status, w.team().result!.checked, w.team().result!.reviewed], ["done", undefined, true]);
  w.sound();
});

/** A team whose critic has just been called. */
async function atReview(t: TestContext, input: Partial<TeamInput> = {}) {
  const alone = input.members?.length === 0;
  const { w, id } = await atWork(t, [{ title: "가", ...(alone ? {} : { owner: "나래" }) }], { members: [maker("나래")], check: "npm test", ...input }, { checkGives: 0 });
  const one = await w.turn(alone ? "leader" : "나래");
  one.edit("a.ts");
  await one.do("done", { result: "됐다" });
  await one.end();
  const lead = await w.turn("leader");
  await lead.do("finish", { result: "도구가 된다" });
  await lead.end();
  return { w, id, critic: await w.turn("critic") };
}

test("a critic that asks somebody waits for the answer", async (t) => {
  const { w } = await atReview(t);
  w.checkGives = undefined;
  let critic = w.turns.at(-1)!;
  await critic.do("ask", { to: "나래", text: "빈 줄은?" });
  await critic.end("답을 기다린다.");
  const one = await w.turn("나래");
  await w.quiet(20 * MINUTE, "critic");
  await one.do("reply", { to: `#${w.log().find((e) => e.kind === "ask")!.seq}`, text: "건너뛴다" });
  await one.end();
  critic = await w.turn("critic");
  assert.match(critic.prompt, /건너뛴다/);
  assert.deepEqual(critic.input.must!.tools, ["verdict"]);
  await critic.do("run_check", {});
  await critic.end("검사를 기다린다.");
  await w.quiet(20 * MINUTE);
  w.checks.at(-1)!.end(0);
  critic = await w.turn("critic");
  // The user is asked: the page says that the team waits for the answer.
  await critic.do("ask_user", { text: "빈 줄도 세나요?" });
  await critic.end("답을 기다린다.");
  await w.quiet(5 * MINUTE);
  assert.equal(w.team().status, "waiting");
  w.teams.answer(w.team().id, "Q1", "세지 않습니다");
  critic = await w.turn("critic");
  assert.equal(w.team().members.filter((m) => m.role === "critic").length, 1, "nobody took its place");
  await critic.do("verdict", { pass: true, text: "맞다" });
  await critic.end();
  await w.settle();
  assert.equal(w.team().status, "done");
  w.sound();
});

test("the user stops the critic: it is asked what becomes of the result", async (t) => {
  const { w, id, critic } = await atReview(t);
  const { name } = critic.member;
  const stop = async (late = false) => {
    w.teams.memberControl(id, critic.member.id, "stop");
    // Its turn is over by itself before the word reaches it.
    if (late) await w.turns.at(-1)!.end();
    await w.settle();
    await w.quiet(5 * MINUTE);
    assert.equal(w.team().status, "waiting");
    const question = w.team().questions.find((q) => q.state === "open")!;
    assert.equal(question.text, `결과를 살펴보던 ${name}의 차례를 멈췄습니다. 어떻게 할까요?`);
    return question.id;
  };
  w.teams.answer(id, await stop(), "다시 살펴보게 하기");
  assert.equal((await w.turn("critic")).member.id, critic.member.id, "it knows the result already");
  // A word to it, or calling it, answers the question as well.
  await stop(true);
  w.teams.say(id, { to: critic.member.id, text: "속도는 보지 마" });
  let again = await w.turn("critic");
  assert.match(again.prompt, /속도는 보지 마/);
  assert.deepEqual([again.input.must!.tools, w.team().questions.filter((q) => q.state === "open")], [["verdict"], []]);
  await stop();
  w.teams.memberControl(id, critic.member.id, "wake");
  again = await w.turn("critic");
  await again.do("verdict", { pass: true, text: "맞다" });
  await again.end();
  await w.settle();
  assert.deepEqual([w.team().status, w.team().result!.reviewed], ["done", true]);
  w.sound();
});

test("what the user changes while the result is judged is what it is judged by", async (t) => {
  const { w, id, critic } = await atReview(t);
  w.checkGives = undefined;
  w.teams.change(id, { rules: "모든 파일에 주석" });
  assert.match(await critic.not("verdict", { pass: true, text: "맞다" }), /no result to judge/);
  await critic.end();
  let lead = await w.turn("leader");
  assert.match(lead.prompt, /conditions nobody may change are now: 모든 파일에 주석\s+So the result was not accepted yet/);
  await lead.do("finish", { result: "도구가 된다" });
  await lead.end();
  await w.settle();
  // The old check is still running: it does not count any more.
  w.teams.change(id, { check: "npm run all" });
  await w.settle();
  assert.equal(w.checks.at(-1)!.signal.aborted, true);
  lead = await w.turn("leader");
  assert.match(lead.prompt, /The check is now `npm run all`/);
  await lead.do("finish", { result: "도구가 된다" });
  await lead.end();
  await w.settle();
  assert.equal(w.checks.at(-1)!.command, "npm run all");
  w.checks.at(-1)!.end(0);
  const last = await w.turn("critic");
  await last.do("verdict", { pass: true, text: "맞다" });
  await last.end();
  await w.settle();
  assert.deepEqual([w.team().status, w.team().result!.checked, w.team().checks.at(-1)!.command], ["done", true, "npm run all"]);
  w.sound();
});

test("a check that never passes: the user decides", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")], check: "npm test" }, { checkGives: 1 });
  const one = await w.turn("나래");
  await one.do("done", { result: "됐다" });
  await one.end();
  const finish = async () => {
    const lead = await w.turn("leader");
    lead.edit("a.ts");
    await lead.do("finish", { result: "도구가 된다" });
    await lead.end();
    await w.settle();
  };
  for (let i = 0; i < 5; i++) await finish();
  assert.deepEqual([w.team().status, w.team().why], ["paused", "검사를 계속 통과하지 못해 멈추고 물어봅니다."]);
  const [question] = w.team().questions;
  assert.equal(question.text, "마무리하는 검사(npm test)가 5번 연달아 통과하지 못했습니다. 계속할까요?");
  await w.quiet(10 * MINUTE);
  w.teams.answer(id, "Q1", "계속하기");
  for (let i = 0; i < 5; i++) await finish();
  assert.equal(w.team().status, "paused", "it counts from the user's last word");
  w.teams.answer(id, "Q2", "이대로 끝내기");
  await finish();
  assert.deepEqual([w.team().status, w.team().result!.checked], ["done", false]);
  w.sound();
});

test("a team of one that gets a critic goes on doing the work itself", async (t) => {
  const { w, critic } = await atReview(t, { members: [], limits: { members: 1 } });
  await critic.do("verdict", { pass: false, text: "빈 줄에서 멈춘다" });
  await critic.end();
  const lead = await w.turn("leader");
  await lead.do("add_tasks", { tasks: [{ title: "빈 줄", detail: "그대로" }] });
  await lead.end();
  await w.turn("leader");
  assert.deepEqual(w.team().tasks.map((task) => [task.id, task.state, task.owner]), [["T1", "done", "m1"], ["T2", "doing", "m1"]]);
  w.sound();
});

test("a leader that does nothing", async (t) => {
  const { w, id } = await begin(t);
  await (await w.turn("leader")).end("생각했다.");
  for (let i = 0; i < 2; i++) {
    const lead = await w.turn("leader");
    assert.match(lead.prompt, /Nobody is working and no task can start/);
    await lead.end("더 할 일이 없다.");
  }
  await w.quiet(10 * MINUTE);
  const [question] = w.team().questions;
  assert.match(question.text, /할 일을 찾지 못하고 있습니다\. 리더의 마지막 말: 더 할 일이 없다\./);
  assert.equal(w.team().status, "waiting");
  assert.equal(w.teams.background().waiting, 1);
  w.teams.answer(id, "Q1", "계속 찾아보게 하기");
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /think again about what the goal still needs/);
  await lead.end();
  await (await w.turn("leader")).end();
  await (await w.turn("leader")).end();
  await w.until(() => w.team().questions.length === 2, "the question again");
  w.teams.answer(id, "Q2", "이대로 끝내기");
  const last = await w.turn("leader");
  assert.match(last.prompt, /The user wants the team to end now with what it has/);
  await last.do("finish", { result: "여기까지다" });
  await w.settle();
  assert.equal(w.team().status, "done");
  await last.end();
  w.sound();
});

test("forty turns without anything coming out of them", async (t) => {
  const others = ["다솔", "라온", "마루", "바다"];
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: ["나래", ...others].map((name) => maker(name)) });
  // The leader's first turn is the first of the forty.
  for (let i = 0; i < 20; i++) {
    const one = await w.turn("나래");
    await one.do("ask", { to: others[i % 4], text: `물음 ${i}` });
    await one.end();
    if (i === 19) break;
    const two = await w.turn(others[i % 4]);
    await two.do("reply", { to: "#" + /#(\d+) 나래[^\n]*asks you/.exec(two.prompt)![1], text: "글쎄" });
    await two.end();
  }
  assert.deepEqual([w.team().status, w.team().why], ["paused", "진전이 없어 멈추고 물어봅니다."]);
  const [question] = w.team().questions;
  assert.match(question.text, /40번 지나는 동안 끝난 일도/);
  await w.quiet(5 * MINUTE);
  w.teams.answer(id, "Q1", "계속하기");
  await w.turn("바다");
  assert.equal(w.team().status, "working");
  w.sound();
});

/* ---- the user steps in ---------------------------------------------------------------------------------- */

test("a member is sent away in the middle of its turn", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  one.edit("a.ts");
  await two.do("ask", { to: "나래", text: "어디까지 됐어?" });
  w.stubborn = true;
  w.teams.memberControl(id, "m2", "dismiss");
  // What it still does reaches nobody.
  one.emit({ kind: "call", id: "c99", tool: "say", args: { to: "all", text: "아직 있다" } });
  await w.settle();
  assert.equal(one.stopping, true);
  assert.equal(one.replies.has("c99"), false);
  two.look();
  assert.match(two.heard.at(-1)!.text, /나래 cannot answer your question/);
  assert.deepEqual([w.team().members[1].state, w.team().members[1].turn, w.team().tasks[0].state], ["left", undefined, "open"]);
  assert.match(w.team().tasks[0].detail, /나래 worked on this before/);
  one.close({ how: "stopped", text: "" });
  await w.until(() => one.cleaned, "its files are gone");
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /나래: was taken out of the team by the user/);
  assert.match(await lead.not("say", { to: "나래", text: "?" }), /no "나래"/);
  assert.match(await lead.not("dismiss", { name: "다솔", why: "그만" }), /Only the user can let it go/);
  assert.throws(() => w.teams.memberControl(id, "m1", "dismiss"), /리더는 내보낼 수 없습니다/);
  assert.throws(() => w.teams.memberControl(id, "m2", "dismiss"), { status: 409 });
  // A new one takes over. The name stays with the one that is gone.
  assert.throws(() => w.teams.addMember(id, maker("나래")), /이미 있는 이름입니다: 나래/);
  w.teams.addMember(id, maker("보름", "codex"));
  await lead.do("change_task", { id: "T1", owner: "보름" });
  await lead.end();
  const next = await w.turn("보름");
  assert.deepEqual([next.input.memberId, next.input.provider], ["m4", "codex"]);
  assert.deepEqual(w.story("say"), []);
  assert.equal(new Set(w.team().members.map((m) => m.animal)).size, 4);
  w.sound();
});

test("the user stops one turn: the member sleeps until somebody speaks to it", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  one.step("command", "sleep 100");
  w.teams.say(id, { to: "m2", text: "이건 먼저" });
  await w.settle();
  one.look();
  w.teams.memberControl(id, "m2", "stop");
  await w.settle();
  assert.deepEqual(w.log().filter((e) => e.what === "cut").map((e) => e.why), ["내가 멈춤"]);
  assert.throws(() => w.teams.memberControl(id, "m2", "stop"), { status: 409 });
  const lead = await w.turn("leader");
  assert.match(lead.prompt, /The user stopped the turn of 나래 on T1/);
  await lead.end();
  await w.quiet(10 * MINUTE, "나래");
  w.teams.say(id, { to: "m2", text: "이어서 해" });
  const two = await w.turn("나래");
  assert.match(two.prompt, /이건 먼저[\s\S]*이어서 해[\s\S]*cut off/);
  assert.equal(two.input.session!.resume, true);
  w.sound();
});

test("stopping while something is put together", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  one.edit("a.ts");
  await one.do("done", { result: "됐다" });
  let go!: () => void;
  w.slow.set("deliver", new Promise((done) => (go = done)));
  await one.end();
  await w.until(() => w.gitCalls.includes("deliver"), "the merge");
  const team = w.teams.control(id, "stop");
  assert.equal(team.status, "stopped");
  await w.settle();
  assert.equal(two.over!.how, "stopped");
  assert.equal(w.team().tasks[0].state, "merging");
  await assert.rejects(w.teams.remove(id), { status: 409, message: /아직 멈추는 중/ });
  go();
  await w.until(() => w.team().tasks[0].state === "done", "the merge is still written down");
  assert.deepEqual([w.team().status, w.team().tasks[1].state, w.team().why], ["stopped", "open", undefined]);
  assert.deepEqual(w.notices, [], "the user knows what they did");
  assert.deepEqual(w.records.map((r) => [r.taskId, r.outcome]), [["team", "failed"], ["T1", "done"]]);
  await w.quiet(5 * MINUTE);
  assert.throws(() => w.teams.addTask(id, { title: "더" }), { status: 409 });
  w.sound();
});

test("stopping while the check runs", async (t) => {
  const { w, id } = await begin(t, { check: "npm test" });
  const lead = await w.turn("leader");
  assert.match(await lead.not("set_check", { command: "true", why: "쉽다" }), /The user set the check/);
  await lead.do("finish", { result: "다 됐다" });
  await lead.end();
  await w.until(() => w.checks.length === 1, "the check");
  w.teams.control(id, "stop");
  await w.settle();
  assert.equal(w.checks[0].signal.aborted, true);
  assert.deepEqual([w.team().status, w.team().checks[0].code, w.team().checks[0].endedAt], ["stopped", null, w.time]);
  assert.deepEqual(w.story("check"), []);
  // The team goes on with a word of the user.
  w.teams.say(id, { to: "all", text: "이어서 해 줘" });
  assert.equal(w.team().status, "working");
  const again = await w.turn("leader");
  assert.match(again.prompt, /이어서 해 줘/);
  w.sound();
});

test("a check that runs when Harbor is closed runs again", async (t) => {
  const { w } = await begin(t, { check: "npm test" });
  const lead = await w.turn("leader");
  await lead.do("run_check");
  assert.match(await lead.do("run_check"), /^C1 runs now/);
  await w.until(() => w.checks.length === 1, "the check");
  w.reopen();
  await w.until(() => w.checks.length === 2, "the check again");
  assert.equal(w.checks[0].signal.aborted, true);
  w.checks[1].end(0, "ok");
  await w.settle();
  lead.look();
  assert.match(lead.heard.at(-1)!.text, /The check passed: `npm test`/);
  assert.match(await lead.do("read", { ref: "C1" }), /Passed\.\s+Last output:\s+ok/);
  assert.deepEqual(w.story("check"), ["check/passed C1"]);
  w.sound();
});

test("pause: what runs ends, nothing new begins", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", after: ["T1"] }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  one.edit("a.ts");
  assert.equal(w.teams.control(id, "pause").status, "paused");
  assert.equal(w.teams.control(id, "pause").status, "paused");
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.quiet(10 * MINUTE);
  assert.deepEqual(w.team().tasks.map((task) => task.state), ["done", "open"], "finished work is still put together");
  w.reopen();
  await w.quiet(5 * MINUTE);
  assert.equal(w.team().status, "paused");
  w.teams.control(id, "resume");
  assert.match((await w.turn("나래")).prompt, /T2: 나/);
  assert.deepEqual(w.story("state"), ["state/started", "state/paused", "state/resumed"]);
  assert.equal(w.teams.background().keepAwake, true);
  w.sound();
});

test("a held command: once, always, no", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const [once, always, no] = teamPermissionAnswers;
  let one = await w.turn("나래");
  const held = (command: string, rule = "push") => one.emit({ kind: "held", id: "h1", command, rule, why: "" });
  held("git push origin main");
  held("git push origin main");
  await w.settle();
  const [question] = w.team().questions;
  assert.equal(w.team().questions.length, 1, "the same command is one question");
  assert.deepEqual([question.kind, question.detail, question.options], ["permission", "git push origin main", [once, always, no]]);
  assert.match(question.text, /GitHub에 올리기/);
  assert.deepEqual(w.teams.list().teams[0].asking.map((q) => [q.who, q.detail]), [["나래", "git push origin main"]]);
  w.teams.answer(id, "Q1", once);
  await w.settle();
  assert.deepEqual(one.allowed, ["git push origin main"]);

  // The turn ends before the member hears of it: it is allowed in the next one.
  await one.end();
  one = await w.turn("나래");
  assert.match(one.prompt, /The user allowed the command that was held back/);
  assert.deepEqual(one.input.allowed, ["git push origin main"]);
  await one.end();
  one = await w.turn("나래");
  assert.deepEqual(one.input.allowed, [], "once is once");
  held("git push origin main");
  await w.settle();
  w.teams.answer(id, "Q2", no);
  await w.settle();
  one.look();
  assert.match(one.heard.at(-1)!.text, /The user refused the command/);
  held("git push origin main");
  await w.settle();
  assert.equal(w.team().questions.length, 2, "a refused command is not asked for again");
  held("npm publish", "publish");
  await w.settle();
  assert.ok(one.input.guard.some((rule) => rule.id === "publish"));
  w.teams.answer(id, "Q3", always);
  held("npm publish", "publish");
  await w.settle();
  assert.deepEqual(one.allowed, ["npm publish", "npm publish"], "it is not asked for again");
  assert.ok(w.log().some((e) => e.who === "user" && e.kind === "note" && /묻지 않고 허용: npm publish$/.test(e.text!)));
  await one.end();
  one = await w.turn("나래");
  assert.ok(one.input.allowed.includes("npm publish"));
  assert.ok(one.input.guard.some((rule) => rule.id === "publish"), "every other command of the kind still waits");
  held("npm publish --tag next", "publish");
  await w.settle();
  w.teams.answer(id, "Q4", "내가 직접 할게");
  await w.settle();
  one.look();
  assert.match(one.heard.at(-1)!.text, /The user says: 내가 직접 할게/);
  // Of a long command the user sees first what was stopped.
  const long = `cat > a.md <<'EOF'\n${"글 한 줄\n".repeat(400)}EOF\ngit add -A && git push origin main`;
  held(long);
  await w.settle();
  assert.deepEqual([w.team().questions.at(-1)!.part, w.team().questions.at(-1)!.detail], ["git push origin main", long]);
  assert.equal(w.log().at(-1)!.why, "git push origin main");
  const { part, detail } = w.teams.list().teams[0].asking.at(-1)!;
  assert.deepEqual([part, detail!.length < 2100, /\d+자 줄임/.test(detail!), detail!.endsWith("git push origin main")], ["git push origin main", true, true, true]);
  // Nobody has to answer for one that is gone.
  w.teams.memberControl(id, "m2", "dismiss");
  assert.deepEqual([w.team().questions.at(-1)!.state, w.team().questions.at(-1)!.unanswered], ["gone", undefined]);
  assert.throws(() => w.teams.answer(id, "Q5", once), { status: 409 });
  await w.settle();
  w.sound();
});

test("an answer for good counts for everybody who waits for the same", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] });
  const both = [await w.turn("나래"), await w.turn("다솔")];
  for (const one of both) one.emit({ kind: "held", id: "h1", command: "npm publish", rule: "publish", why: "" });
  await w.settle();
  assert.deepEqual(w.team().questions.map((q) => q.state), ["open", "open"]);
  w.teams.answer(id, "Q1", teamPermissionAnswers[1]);
  await w.settle();
  assert.deepEqual(w.team().questions.map((q) => q.state), ["answered", "gone"]);
  assert.deepEqual(both.map((one) => one.allowed), [["npm publish"], ["npm publish"]]);
  w.sound();
});

test("a question that needs no answer any more is taken back", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }, { title: "다", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  let one = await w.turn("나래");
  const two = await w.turn("다솔");
  one.emit({ kind: "held", id: "h1", command: "rm -rf /srv/old", rule: "outside", why: "" });
  assert.match(await two.do("ask_user", { text: "파란색이 좋아요?" }), /\(Q2\)/);
  assert.match(await two.not("take_back", { id: "Q1" }), /나래 asked Q1\. Only the leader/);
  assert.match(await two.not("take_back", { id: "Q7" }), /There is no Q7/);
  // Whoever hands in its work is reminded of what the user still sees.
  assert.match(await one.do("done", { result: "다른 방법으로 끝냄" }), /still asked about Q1: call `take_back`/);
  await one.end();
  // It gets the next task, and the open question does not keep it from that.
  one = await w.turn("나래");
  const now = (name: string) => w.team().members.find((m) => m.name === name)!;
  assert.equal(now("나래").task, "T3");
  await one.end();
  one = await w.turn("나래");
  assert.match(await one.do("take_back", { id: "q1" }), /Q1 is taken back/);
  assert.match(await one.do("take_back", { id: "Q1" }), /taken back already/);
  assert.deepEqual(w.teams.list().teams[0].asking.map((q) => q.id), ["Q2"]);
  assert.ok(w.log().some((e) => e.kind === "question" && e.what === "gone" && e.ref === "Q1" && e.who === "m2"));
  assert.throws(() => w.teams.answer(id, "Q1", "거절"), { status: 409 });
  // The leader does it for others, who then no longer wait.
  await two.end();
  assert.equal(now("다솔").waitsFor, "user");
  w.teams.say(id, { to: "m1", text: "색은 알아서 정해" });
  const lead = await w.turn("leader");
  assert.match(await lead.do("take_back", { id: "Q2" }), /Q2 is taken back/);
  assert.match((await w.turn("다솔")).prompt, /took back your question Q2 to the user \(파란색이 좋아요\?\)\. Do not wait/);
  assert.ok(w.team().questions.every((q) => q.state === "gone"));
  w.sound();
});

test("before a push the user learns which files were never committed", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] }, { uncommitted: [".env", "a.csv"] });
  const one = await w.turn("나래");
  one.emit({ kind: "held", id: "h1", command: "git push origin HEAD", rule: "push", why: "" });
  one.emit({ kind: "held", id: "h2", command: "rm -rf /srv", rule: "delete", why: "" });
  await w.settle();
  const [push, other] = w.team().questions;
  assert.match(push.text, /\n시작할 때 커밋하지 않았던 내 파일도 함께 올라갑니다: \.env, a\.csv$/);
  assert.doesNotMatch(other.text, /\n/);
  w.sound();
});

test("a check that the guard would hold waits for the user", async (t) => {
  const { w, id } = await begin(t);
  const lead = await w.turn("leader");
  const danger = "docker compose down -v && npm test";
  assert.match(await lead.do("set_check", { command: danger, why: "깨끗하게 시작" }), /has been asked/);
  await lead.do("set_check", { command: danger, why: "깨끗하게 시작" });
  const [question] = w.team().questions;
  assert.deepEqual([w.team().questions.length, question.kind, question.detail, question.options, w.team().check], [1, "permission", danger, ["허용", "거절"], undefined]);
  w.teams.answer(id, question.id, "거절");
  await w.settle();
  assert.match(await lead.not("set_check", { command: danger, why: "그래도" }), /refused this command before/);
  // What was allowed once for a member is not allowed for every end.
  const wipe = "docker compose down -v";
  lead.emit({ kind: "held", id: "h1", command: wipe, rule: "database", why: "" });
  await w.settle();
  w.teams.answer(id, "Q2", teamPermissionAnswers[0]);
  await lead.do("set_check", { command: "npm test", why: "시험" });
  assert.equal(w.team().check, "npm test", "an ordinary one needs nobody");
  await lead.do("set_check", { command: wipe, why: "치우기" });
  assert.equal(w.team().check, "npm test");
  w.teams.answer(id, "Q3", "허용");
  await w.settle();
  assert.deepEqual([w.team().check, w.team().checkBy], [wipe, "m1"]);
  lead.look();
  assert.match(lead.heard.at(-1)!.text, /The user allowed the check/);

  // Where members may not run commands, a check of theirs is a command as well.
  const { id: careful } = await w.teams.create({ goal: "읽기만", hostId: "local", cwd: "~", access: "read" });
  await (await w.turn("leader")).do("set_check", { command: "npm test", why: "시험" });
  assert.equal(w.team(careful).check, undefined);
  assert.equal(w.team(careful).questions.length, 1);
});

test("a team that ends names what was never answered", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  one.emit({ kind: "held", id: "h1", command: "git push origin main", rule: "push", why: "" });
  one.emit({ kind: "call", id: "c1", tool: "ask_user", args: { text: "몇 개까지 보여 줄까요?" } });
  await w.settle();
  assert.equal(w.team().questions.length, 2);
  w.teams.control(id, "stop");
  await w.settle();
  assert.deepEqual(w.team().questions.map((q) => [q.state, q.unanswered]), [["gone", true], ["gone", true]]);
  const left = w.log().filter((e) => e.kind === "question" && e.what === "unanswered");
  assert.deepEqual(left.map((e) => [e.who, e.why]), [["m2", "git push origin main"], ["m2", undefined]]);
  assert.match(left[1].text!, /몇 개까지/);
  // What was asked before is over once the team goes on.
  w.teams.say(id, { to: "all", text: "이어서 해 줘" });
  assert.deepEqual(w.team().questions.map((q) => q.unanswered), [undefined, undefined]);
  w.sound();
});

test("a question for the user", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("ask_user", { text: "파란색이 좋아요?", options: ["네", "아니요"] });
  assert.match(await one.do("ask_user", { text: "파란색이 좋아요?" }), /already \(Q1\)/);
  await one.end("답을 기다린다.");
  await w.quiet(20 * MINUTE);
  const { status, why, members } = w.team();
  assert.deepEqual([status, why, members[1].waitsFor], ["waiting", "나래의 질문에 답하면 이어서 합니다.", "user"]);
  assert.deepEqual(w.notices, [{ kind: "question", id: "Q1" }]);
  w.teams.answer(id, "Q1", "초록색이 좋아요");
  const two = await w.turn("나래");
  assert.match(two.prompt, /사용자 \[Q1\]: answers Q1 \(파란색이 좋아요\?\): 초록색이 좋아요/);
  assert.equal(w.team().status, "working");
  assert.equal(w.team().members[1].waitsFor, undefined);
  for (let i = 1; i <= 8; i++) await two.do("ask_user", { text: `물음 ${i}` });
  assert.match(await two.not("ask_user", { text: "물음 9" }), /8 questions wait/);
  w.sound();
});

test("waiting for something that runs without the member", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("wake_me", { minutes: 45, why: "학습이 돈다" });
  await one.end("기다린다.");
  assert.deepEqual([w.team().members[1].waitsFor, w.team().members[1].wakeAt], ["time", w.time + 45 * MINUTE]);
  await w.quiet(44 * MINUTE);
  assert.equal(w.team().status, "working");
  w.reopen();
  // It dies before the turn begins: the member is called for the same reason.
  w.death = (_, name) => (name === "start" && !w.deaths ? "before" : undefined);
  const two = await w.turn("나래", 3 * MINUTE);
  assert.equal(w.deaths, 1);
  assert.match(two.prompt, /The time you wanted to wait is over\. You waited for: 학습이 돈다\nLook at what/);
  assert.equal(w.team().members[1].wakeAt, undefined);
  await two.end();
  assert.match((await w.turn("나래")).prompt, /T1 \(가\) is not over/);
  w.sound();
});

test("the user changes what holds for the team", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  let one = await w.turn("나래");
  const team = w.teams.change(id, { title: "내 도구", rules: "Python만 쓴다", check: "pytest", access: "edit", limits: { members: 9, atOnce: 2, until: START + 5 * HOUR } });
  assert.deepEqual([team.title, team.rules, team.check, team.checkBy, team.access], ["내 도구", "Python만 쓴다", "pytest", "user", "edit"]);
  assert.deepEqual(team.limits, { members: 9, atOnce: 2, keep: { claude: 20, codex: 20 }, until: START + 5 * HOUR });
  await w.settle();
  assert.equal(one.stopping, true, "a turn keeps the rights it was started with");
  one = await w.turn("나래");
  assert.equal(one.input.access, "edit");
  assert.match(one.prompt, /The conditions nobody may change are now: Python만 쓴다[\s\S]*you may read and change files, but not run commands/);
  assert.match(w.log().find((e) => e.kind === "turn" && e.what === "cut")!.why!, /할 수 있는 일이 바뀌어/);
  assert.equal(w.log().find((e) => e.what === "access")!.text, "할 수 있는 일: 파일 읽고 고치기");
  assert.deepEqual(w.teams.change(id, { limits: { until: undefined } }).limits, { members: 9, atOnce: 2, keep: { claude: 20, codex: 20 } });
  const lead = (w.teams.say(id, { to: "m1", text: "봐 줘" }), await w.turn("leader"));
  assert.equal(await lead.do("read", { ref: "plan" }), "There is no plan yet.");
  await lead.do("plan", { title: "다른 이름", text: "옛 계획" });
  await lead.do("plan", { title: "다른 이름", text: "새 계획" });
  assert.equal(w.team().title, "내 도구", "the user's title stays");
  assert.equal(await lead.do("read", { ref: "plan" }), "새 계획");
  const written = w.log().filter((e) => e.what === "plan").at(-1)!;
  assert.deepEqual(w.team().plan, { seq: written.seq, at: written.at, text: "새 계획" });
  await lead.end();

  w.teams.changeMember(id, "m3", { name: "미리", job: "살피기", duty: "살펴본다", provider: "codex", model: "big" });
  const { name, job, duty, provider, model } = w.team().members[2];
  assert.deepEqual([name, job, duty, provider, model], ["미리", "살피기", "살펴본다", "codex", "big"]);
  assert.throws(() => w.teams.changeMember(id, "m3", { provider: "antigravity" }), /Antigravity가 없습니다/);
  assert.throws(() => w.teams.changeMember(id, "m3", { name: "나래" }), /이미 있는 이름/);
  assert.throws(() => w.teams.addMember(id, { role: "leader", provider: "claude" }), /리더는 한 명/);

  w.teams.addTask(id, { title: "나", owner: "m3" });
  const two = await w.turn("미리");
  assert.deepEqual([two.input.provider, two.input.model, two.input.access], ["codex", "big", "edit"]);
  assert.match(two.prompt, /The user changed your part: you are 미리, 살피기\. 살펴본다/);
  w.teams.changeMember(id, "m3", { job: "" });
  assert.equal(w.team().members[2].job, "", "nobody says what it does, and nobody makes something up");
  await w.settle();
  two.look();
  assert.match(two.heard.at(-1)!.text, /you are 미리\. 살펴본다/);
  w.teams.addTask(id, { title: "다" });
  w.teams.changeTask(id, "T3", { state: "dropped" });
  w.teams.changeTask(id, "T3", { state: "open", owner: "m2" });
  w.teams.changeTask(id, "T2", { state: "dropped" });
  await w.settle();
  two.look();
  assert.match(two.heard.at(-1)!.text, /took T2 \(나\) off the list\. Stop working on it/);
  assert.deepEqual(w.team().tasks.map((x) => [x.id, x.state, x.owner]), [["T1", "doing", "m2"], ["T2", "dropped", "m3"], ["T3", "open", "m2"]]);
  w.teams.say(id, { to: "m1", text: "그대로 가자" });
  await one.end();
  const after = await w.turn("leader");
  assert.match(await after.not("change_task", { id: "T2", reopen: true, why: "필요하다" }), /The user took T2 off the list/);
  assert.throws(() => w.teams.changeTask(id, "T9", {}), { status: 404 });
  assert.throws(() => w.teams.addTask(id, { title: "라", owner: "m9" }), { status: 404 });
  assert.throws(() => w.teams.say(id, { to: "all", text: "  " }), /내용을 입력/);
  w.sound();
});

test("only the user takes off what the user added", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  w.teams.addTask(id, { title: "앱도 만들기" });
  w.teams.addTask(id, { title: "글도 쓰기" });
  const lead = await w.turn("leader");
  assert.match(await lead.do("drop_task", { id: "T2", why: "시간이 모자란다." }), /Harbor has asked them whether it may go/);
  await lead.do("drop_task", { id: "T2", why: "시간이 모자란다." });
  await lead.do("drop_task", { id: "T3", why: "나중에 한다." });
  await lead.end();
  const [first, second, ...more] = w.team().questions;
  assert.equal(more.length, 0, "asked once each");
  assert.deepEqual([first.text, first.options], ["T2 앱도 만들기: 내가 넣은 이 일을 빼도 될까요? 시간이 모자란다.", ["뺀다", "그대로 둔다"]]);
  await one.do("done", { result: "됐다" });
  await one.end();
  await (await w.turn("leader")).end();
  await w.quiet(5 * MINUTE);
  assert.deepEqual(w.team().tasks.map((x) => x.state), ["done", "open", "open"], "nobody begins what may go");
  w.teams.answer(id, first.id, "뺀다");
  const next = await w.turn("leader");
  assert.match(next.prompt, /사용자.*: agrees: T2 is off the list\./);
  await next.end();
  assert.deepEqual(w.team().tasks.map((x) => [x.state, x.unwanted]), [["done", undefined], ["dropped", true], ["open", undefined]]);
  w.teams.answer(id, second.id, "짧게라도 써 줘");
  assert.match((await w.turn("나래")).prompt, /T3: 글도 쓰기/);
  assert.match((await w.turn("leader")).prompt, /wants T3 to stay on the list\. 짧게라도 써 줘/);
  w.sound();
});

test("a question whether a task may go settles itself when the user takes it off", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  w.teams.addTask(id, { title: "앱도 만들기" });
  const lead = await w.turn("leader");
  await lead.do("drop_task", { id: "T2", why: "시간이 모자란다." });
  w.teams.changeTask(id, "T2", { state: "dropped" });
  assert.deepEqual(w.team().questions.map((q) => q.state), ["gone"]);
  w.sound();
});

test("what was begun for another task stays out of the next one", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  let one = await w.turn("나래");
  one.edit("app.js");
  await one.end("반쯤 했다.");
  one = await w.turn("나래");
  w.teams.changeTask(id, "T1", { owner: "m3" });
  await one.end("그만둔다.");
  one = await w.turn("나래");
  assert.match(one.prompt, /T2: 나/);
  assert.match(one.prompt, /Your copy still held changes that are not part of T2: app\.js\. Harbor has moved them to the branch harbor\/left-T1 \(T1\)/);
  assert.match(w.team().tasks[0].detail, /\(What was begun for this is on the branch harbor\/left-T1: app\.js\.\)$/);
  one.edit("readme.txt");
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.until(() => w.team().tasks[1].state === "done", "the merge");
  assert.deepEqual(w.merged.map((m) => m.files), [["readme.txt"]]);
  w.sound();
});

test("who gets its own task back finds what it had begun", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  let one = await w.turn("나래");
  one.edit("app.js");
  await one.do("blocked", { why: "무엇이 맞는지 모르겠다" });
  await one.end();
  w.teams.changeTask(id, "T1", { state: "open" });
  one = await w.turn("나래");
  assert.doesNotMatch(one.prompt, /Harbor has moved them/);
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  assert.deepEqual(w.merged.map((m) => m.files), [["app.js"]]);
  w.sound();
});

test("after the end time nobody begins a task", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")], limits: { atOnce: 1 } });
  const one = await w.turn("나래");
  w.teams.control(id, "finish");
  await one.do("done", { result: "됐다" });
  await one.end();
  const lead = await w.turn("leader", MINUTE);
  assert.ok(!w.turns.some((turn) => turn.member.name === "다솔"));
  await lead.do("finish", { result: "하나만 됐다." });
  await lead.end();
  await w.settle();
  assert.deepEqual(w.team().tasks.map((x) => x.state), ["done", "dropped"]);
  w.sound();
});

test("a task that changes its part changes its owner", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), { ...maker("마루"), role: "researcher" }] });
  const one = await w.turn("나래");
  await one.do("blocked", { why: "먼저 알아봐야 한다" });
  await one.end();
  const lead = await w.turn("leader");
  await lead.do("change_task", { id: "T1", role: "researcher", reopen: true });
  await lead.end();
  assert.match((await w.turn("마루")).prompt, /T1: 가/);
  w.sound();
});

test("a task that comes with a gathering is told afterwards", async (t) => {
  const { w } = await begin(t, { members: [maker("나래"), maker("다솔")] });
  const lead = await w.turn("leader");
  await lead.do("gather", { topic: "무엇부터 할까?" });
  await lead.do("add_tasks", { tasks: [{ title: "가", detail: "그대로", owner: "나래" }] });
  await lead.end();
  const one = await w.turn("나래");
  assert.match(one.prompt, /무엇부터 할까\?/);
  await one.do("view", { id: "G1", text: "가부터" });
  await one.end();
  const next = await w.turn("나래");
  assert.match(next.prompt, /T1: 가\n그대로/);
  assert.match(next.prompt, /Do your task now\. Harbor has brought/);
  w.sound();
});

test("the user's own words to a question of Harbor can be answered", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("done", { result: "됐다" });
  await one.end();
  while (!w.team().questions.length) await (await w.turn("leader")).end("할 일이 없다.");
  w.teams.answer(id, w.team().questions[0].id, "로그인 기능부터 넣어 줘");
  const lead = await w.turn("leader");
  const [, number] = /- (#\d+) 사용자.*: 로그인 기능부터 넣어 줘/.exec(lead.prompt)!;
  await lead.do("reply", { to: number, text: "그렇게 하겠습니다." });
  const { kind, to, ref } = w.log().at(-1)!;
  assert.deepEqual([kind, to, ref], ["reply", "user", number]);
  w.sound();
});

test("the user ends it early with what there is", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  assert.equal(w.teams.control(id, "finish").phase, "wrap");
  await w.settle();
  one.look();
  assert.match(one.heard.at(-1)!.text, /The time is over/);
  await one.do("blocked", { why: "못 했다" });
  await one.end();
  const lead = await w.turn("leader");
  await lead.do("finish", { result: "계획까지만 했다." });
  await lead.end();
  assert.equal(w.team().status, "done");
  assert.deepEqual(w.team().tasks.map((task) => [task.state, task.why]), [["dropped", "못 했다"]]);
  w.sound();
});

test("an end does not wait for a limit", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("done", { result: "빨라졌다" });
  one.emit({ kind: "limits", reading: { ...reading("claude", 0, w.time + 40 * HOUR, w.time), state: "reached" } });
  await one.end();
  await w.quiet(HOUR);
  assert.equal(w.team().status, "resting");
  w.teams.say(id, { to: one.member.id, text: "숫자도 적어 줘" });
  w.teams.control(id, "finish");
  await w.wait(2 * SECOND);
  const { status, why, result } = w.team();
  assert.deepEqual([status, why], ["stopped", "Claude 사용 한도에 닿아 리더가 마무리하지 못하고 여기서 멈췄습니다. 내가 한 말 1개는 아무도 읽지 못했습니다."]);
  assert.equal(result!.text, "일을 나눴다.\n\n끝난 일:\n- 가: 빨라졌다");
  w.sound();
});

test("nobody waits for the answer of an AI that rests for long", async (t) => {
  const members = [maker("나래"), maker("다솔", "codex"), maker("마루", "codex")];
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members });
  let one = await w.turn("나래");
  await one.do("ask", { to: "다솔", text: "형식은?" });
  one.emit({ kind: "limits", reading: reading("codex", 5, w.time + 72 * HOUR, w.time) });
  assert.match(await one.not("ask", { to: "마루", text: "형식은?" }), /마루 was not asked: its AI is at its limit until .+ Decide with what you know/);
  await one.end("답을 기다린다.");
  one = await w.turn("나래", 5 * MINUTE);
  assert.match(one.prompt, /다솔 cannot answer your question #\d+ now: its AI is at its limit until/);
  await one.do("done", { result: "표로 했다" });
  await one.end();
  const lead = await w.turn("leader");
  await lead.do("gather", { topic: "이대로 끝낼까?" });
  await lead.end();
  one = await w.turn("나래");
  await one.do("view", { id: "G1", text: "그래" });
  await one.end();
  assert.match((await w.turn("leader", 5 * MINUTE)).prompt, /The gathering you called is complete/, "not three days later");
  w.sound();
});

test("a team that rests for long says that another AI could lead it on", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  one.emit({ kind: "limits", reading: reading("claude", 5, w.time + 40 * HOUR, w.time) });
  await one.end("반쯤 했습니다.");
  await w.quiet(HOUR);
  assert.match(w.team().why!, /에 이어서 합니다\. 리더의 AI를 Codex로 바꾸면 지금 이어서 합니다\.$/);
  w.teams.changeMember(id, "m1", { provider: "codex" });
  const lead = await w.turn("leader");
  assert.equal(lead.member.provider, "codex");
  assert.match(lead.prompt, /Claude is at its limit until .+ Until then these cannot work: 나래 \(T1\)\./);
  await lead.do("hire", { members: [{ role: "maker", job: "대신 만들기", duty: "만든다", provider: "codex" }] });
  const { name } = w.team().members.at(-1)!;
  await lead.do("change_task", { id: "T1", owner: name });
  await lead.end();
  assert.equal((await w.turn(name)).input.provider, "codex");
  w.sound();
});

test("the leader's last word may use what the user keeps", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await one.do("done", { result: "빨라졌다" });
  one.emit({ kind: "limits", reading: reading("claude", 5, w.time + 40 * HOUR, w.time) });
  await one.end();
  await w.quiet(HOUR);
  assert.match(w.team().why!, /^Claude 7일 한도가 5% 남아 쉽니다\(남길 사용량 20%\)/);
  w.teams.control(id, "finish");
  const lead = await w.turn("leader");
  await lead.do("finish", { result: "빨라졌다." });
  await lead.end();
  await w.settle();
  assert.equal(w.team().status, "done");
  w.sound();
});

test("the leader's last word does not wait for a place", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")], limits: { atOnce: 2 } });
  const both = [await w.turn("나래"), await w.turn("다솔")];
  w.teams.control(id, "finish");
  // Both are in a long command and hear nothing.
  const lead = await w.turn("leader", 10 * MINUTE);
  await lead.do("finish", { result: "둘 다 하다 말았다." });
  await lead.end();
  await w.settle();
  assert.ok(both.every((turn) => turn.over));
  assert.deepEqual([w.team().status, w.team().result!.text], ["done", "둘 다 하다 말았다."]);
  w.sound();
});

test("a check that is exchanged after it failed is told to the critic", async (t) => {
  const { w } = await begin(t, { limits: { members: 3 } });
  const lead = await w.turn("leader");
  await lead.do("set_check", { command: "npm test", why: "다 본다" });
  await lead.do("finish", { result: "다 됐다" });
  await lead.end();
  await w.until(() => w.checks.length === 1, "the check");
  w.checks[0].end(1, "1 failed");
  const again = await w.turn("leader");
  await again.do("set_check", { command: "node -v", why: "시험이 느리다" });
  await again.do("finish", { result: "다 됐다" });
  await again.end();
  await w.until(() => w.checks.length === 2, "the second check");
  w.checks[1].end(0, "v24");
  const critic = await w.turn("critic");
  assert.match(critic.prompt, /node -v → passed/);
  assert.match(critic.prompt, /agreed on another check, npm test\. It failed the last time it ran \(C1\)/);
  w.sound();
});

test("nobody's time runs out while the team is paused", async (t) => {
  const { w, id } = await begin(t, { members: [maker("나래"), maker("다솔")], limits: { atOnce: 1 } });
  let lead = await w.turn("leader");
  await lead.do("gather", { topic: "어떻게 할까" });
  await lead.end();
  const one = await w.turn("나래");
  w.teams.control(id, "pause");
  await one.do("view", { id: "G1", text: "이렇게" });
  await one.end();
  await w.quiet(2 * HOUR);
  w.teams.control(id, "resume");
  await (await w.turn("다솔")).do("view", { id: "G1", text: "저렇게" });
  assert.equal(w.team().gatherings[0].stage, "first", "the leader has not said anything yet");

  // The same after the user wanted an end: the leader still gets to it.
  w.teams.control(id, "finish");
  w.teams.control(id, "pause");
  for (const turn of w.turns) if (!turn.over) await turn.end();
  await w.quiet(2 * HOUR);
  w.teams.control(id, "resume");
  lead = await w.turn("leader");
  assert.match(lead.prompt, /It is time to finish/);
  assert.ok(lead.input.deadlineAt! - w.time > 9 * MINUTE);
  await lead.do("finish", { result: "여기까지 했다." });
  await lead.end();
  await w.settle();
  assert.deepEqual([w.team().status, w.team().result!.text], ["done", "여기까지 했다."]);
  w.sound();
});

test("a team that is done goes on when the user wants more", async (t) => {
  const { w, id } = await begin(t, { limits: { until: START + HOUR } });
  let lead = await w.turn("leader");
  await lead.do("finish", { result: "첫 결과" });
  await lead.end();
  await (await w.turn("critic")).do("verdict", { pass: true, text: "맞다" });
  await w.settle();
  assert.equal(w.team().status, "done");
  assert.match(await w.turns[1].not("say", { to: "all", text: "하나 더" }), /The team is finished/);
  await w.turns[1].end();
  await w.quiet(2 * HOUR);
  assert.throws(() => w.teams.addTask(id, { title: "더" }), { status: 409, message: /이어서 하려면 팀에 말을/ });
  assert.throws(() => w.teams.control(id, "pause"), { status: 409 });
  w.teams.say(id, { to: "all", text: "표도 넣어 줘" });
  lead = await w.turn("leader");
  assert.match(lead.prompt, /표도 넣어 줘/);
  const { status, limits, endedAt, result } = w.team();
  assert.deepEqual([status, limits.until, endedAt, result!.text], ["working", undefined, undefined, "첫 결과"], "the end time was for the first time");
  await lead.do("finish", { result: "표도 있다" });
  await lead.end();
  const critic = await w.turn("critic");
  assert.equal(critic.input.session!.resume, true, "the same critic");
  await critic.do("verdict", { pass: false, text: "표가 비었다" });
  await critic.end();
  await w.settle();
  assert.equal(w.team().result!.text, "첫 결과", "what was accepted before still counts");
  w.teams.control(id, "stop");
  await w.settle();
  w.teams.control(id, "resume");
  assert.match((await w.turn("leader")).prompt, /The user opened the team again/);
  assert.deepEqual(w.story("state").slice(-3), ["state/resumed", "state/stopped", "state/resumed"]);
  w.sound();
});

test("a word to a finished team is answered, and nothing begins anew", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  await one.do("done", { result: "했다" });
  await one.end();
  let lead = await w.turn("leader");
  await lead.do("finish", { result: "다 됐다", unchecked: "작다" });
  await lead.end();
  await (await w.turn("critic")).do("verdict", { pass: true, text: "맞다" });
  await w.settle();
  for (const turn of w.turns) if (!turn.over) await turn.end();
  await w.quiet(HOUR);
  const { endedAt, phase, result } = w.team();
  const [turns, notices] = [w.turns.length, w.notices.length];

  w.teams.say(id, { to: "all", text: "고마워" });
  lead = await w.turn("leader");
  assert.match(lead.prompt, /The team is finished and its result stands/);
  assert.equal(w.team().status, "working");
  await lead.do("reply", { to: lead.prompt.match(/- (#\d+) 사용자/)![1], text: "천만에요." });
  await lead.end("인사를 받았다.");
  await w.quiet(HOUR);
  const same = () => assert.deepEqual([w.team().status, w.team().endedAt, w.team().phase, w.team().result], ["done", endedAt, phase, result]);
  same();
  assert.equal(w.turns.length, turns + 1, "nobody else comes, and nothing is judged again");
  assert.equal(w.notices.length, notices, "the user knows of the end");

  const other = w.team().members.find((m) => m.name === "다솔")!.id;
  w.teams.say(id, { to: other, text: "왜 그렇게 했어?" });
  const two = await w.turn("다솔");
  w.reopen();
  await two.do("reply", { to: two.prompt.match(/- (#\d+) 사용자/)![1], text: "빠르기 때문입니다." });
  await two.end();
  await w.quiet(HOUR);
  same();
  assert.equal(w.turns.length, turns + 2);

  // The user goes away in the middle of it.
  w.teams.say(id, { to: other, text: "더 자세히" });
  const three = await w.turn("다솔");
  w.teams.control(id, "stop");
  same();
  await w.until(() => !!three.over, "the end of the turn");
  assert.deepEqual(w.story("state").slice(-1), ["state/done"]);

  // Now there is something to do.
  w.teams.say(id, { to: "all", text: "표도 넣어 줘" });
  lead = await w.turn("leader");
  assert.match(lead.prompt, /사용자 → 다솔.*더 자세히/, "the leader knows what others were asked");
  await lead.do("add_tasks", { tasks: [{ title: "표", detail: "표를 넣는다", owner: "나래" }] });
  await lead.end();
  assert.deepEqual(w.story("state").slice(-1), ["state/resumed"]);
  assert.match((await w.turn("나래")).prompt, /표를 넣는다/);
  w.sound();
});

test("what a member changes at the user's word reaches the others", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  one.edit("a.ts");
  await one.do("done", { result: "했다" });
  await one.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  // It asks something first: no work comes of that.
  w.teams.say(id, { to: one.member.id, text: "어디까지 했어?" });
  let asked = await w.turn("나래");
  await asked.end("끝까지 했다.");
  await w.settle();
  assert.equal(w.team().tasks.length, 2);

  w.teams.say(id, { to: one.member.id, text: "버튼 색을 파란색으로 바꿔 줘" });
  asked = await w.turn("나래");
  assert.match(asked.prompt, /If you change files for it, call `done` as well/);
  asked.edit("button.ts");
  await asked.end("파란색으로 바꿨다.");
  await w.until(() => w.team().tasks[2]?.state === "done", "the merge");
  const { title, by, owner, result, files } = w.team().tasks[2];
  assert.deepEqual([title, by, owner, result, files], ["버튼 색을 파란색으로 바꿔 줘", "user", asked.member.id, "파란색으로 바꿨다.", ["button.ts"]]);
  assert.equal(w.story("merge").filter((line) => line.startsWith("merge/merged")).length, 2);

  // It says so itself, for what it changed with commands.
  w.teams.say(id, { to: one.member.id, text: "글자도 크게" });
  asked = await w.turn("나래");
  asked.step("command", "sed -i s/12/14/ button.css");
  assert.match(await asked.do("done", { result: "크게 했다" }), /T4 is noted as finished/);
  await asked.end();
  await w.until(() => w.team().tasks[3]?.state === "done", "the merge");
  assert.match((await w.turn("leader")).prompt, /finished "글자도 크게": 크게 했다/);
  assert.equal(two.over, undefined, "nobody else was disturbed");
  w.sound();
});

test("more time after the time was over", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")], limits: { until: START + 10 * MINUTE } });
  const one = await w.turn("나래");
  await w.wait(10 * MINUTE);
  assert.equal(w.team().phase, "wrap");
  assert.match(await one.not("add_tasks", { tasks: [{ title: "나", detail: "그대로" }] }), /The time is over/);
  w.teams.change(id, { limits: { until: START + 2 * HOUR } });
  await w.settle();
  one.look();
  assert.match(one.heard.at(-1)!.text, /There is more time after all/);
  assert.equal(w.team().phase, "work");
  await one.end("아직이다.");
  assert.match((await w.turn("나래")).prompt, /T1 \(가\) is not over/);
  await w.wait(30 * MINUTE);
  assert.equal(w.team().status, "working");
  w.sound();
});

/* ---- members and providers -------------------------------------------------------------------------------- */

test("Antigravity is told its past with every turn", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래", "antigravity"), maker("다솔")] }, { providers: ["claude", "antigravity"] });
  const one = await w.turn("나래");
  assert.match(one.prompt, /## Goal, in the user's words/);
  assert.doesNotMatch(one.prompt, /What you did so far/);
  await one.do("say", { to: "다솔", text: "색인은 끝났다" });
  await one.end("색인을 만들었다.");
  const two = await w.turn("나래");
  assert.equal(two.input.session, undefined);
  assert.match(two.prompt, /## Goal, in the user's words[\s\S]*## What you did so far[\s\S]*색인을 만들었다[\s\S]*색인은 끝났다[\s\S]*T1/);
  await two.end();
  // Another AI takes over: it is told the same.
  w.teams.changeMember(id, "m2", { provider: "claude" });
  const three = await w.turn("나래");
  assert.equal(three.input.session!.resume, false);
  assert.match(three.prompt, /## What you did so far[\s\S]*색인을 만들었다/);
  await three.end();
  w.teams.say(id, { to: "m2", text: "하나 더" });
  const four = await w.turn("나래");
  assert.deepEqual(four.input.session, { id: three.input.session!.id, resume: true });
  assert.doesNotMatch(four.prompt, /What you did so far/);
  w.sound();
});

test("a conversation that has grown large is left behind where new work begins", async (t) => {
  const { w } = await begin(t, { members: [maker("나래")] });
  const holds = (turn: FakeTurn, size: number) => turn.emit({ kind: "tokens", tokens: { input: size, cached: 0, output: 1 }, size });
  const lead = await w.turn("leader");
  await lead.do("plan", { title: "도구", text: "먼저 가, 다음에 나." });
  await lead.do("add_tasks", { tasks: ["가", "나"].map((title) => ({ title, detail: "그대로" })) });
  holds(lead, 200_000);
  await lead.end("일을 나눴다.");

  const one = await w.turn("나래");
  holds(one, 200_000);
  await one.end("아직이다.");
  const again = await w.turn("나래");
  assert.deepEqual(again.input.session, { id: one.input.session!.id, resume: true }, "not in the middle of a task");
  await again.do("done", { result: "가를 했다." });
  holds(again, 210_000);
  await again.end("가를 끝냈다.");

  const two = await w.turn("나래");
  assert.equal(two.input.session!.resume, false);
  assert.match(two.prompt, /## Goal, in the user's words[\s\S]*## What you did so far[\s\S]*T1 가: 가를 했다\.[\s\S]*## Your task\nT2: 나/);
  holds(two, 30_000);
  await two.do("done", { result: "나를 했다." });
  await two.end("나를 끝냈다.");

  const next = await w.turn("leader");
  assert.equal(next.input.session!.resume, false);
  assert.match(next.prompt, /The plan you wrote \(#\d+\):\n먼저 가, 다음에 나\.[\s\S]*나를 했다/);
  holds(next, 30_000);
  await next.do("add_tasks", { tasks: [{ title: "다", detail: "그대로" }] });
  await next.end();
  assert.deepEqual((await w.turn("나래")).input.session, { id: two.input.session!.id, resume: true }, "a small one goes on");
  assert.ok(w.teams.ownsSession("local", "claude", one.input.session!.id), "the old one stays the team's");
  w.sound();
});

test("another AI takes over in the middle of a turn", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  w.teams.changeMember(id, "m2", { provider: "codex", model: "big" });
  one.edit("a.ts");
  await one.end("반쯤 했다.");
  const two = await w.turn("나래");
  assert.deepEqual([two.input.provider, two.input.model, two.input.session], ["codex", "big", undefined]);
  assert.match(two.prompt, /## Goal, in the user's words[\s\S]*## What you did so far[\s\S]*반쯤 했다/);
  await two.end();
  assert.equal((await w.turn("나래")).input.session!.resume, true);
  assert.ok(w.teams.ownsSession("local", "claude", one.input.session!.id));
  assert.equal(w.teams.ownsSession("local", "codex", one.input.session!.id), false);
  w.sound();
});

test("notes for the project, and checks in between", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), { name: "다솔", role: "critic", provider: "codex" }] });
  const one = await w.turn("나래");
  assert.equal(await one.do("note", { kind: "trial", outcome: "dropped", text: "시험을 한꺼번에 돌려 보았다", reason: "두 시간 걸린다" }), "Saved.");
  assert.equal(w.notes.length, 1);
  await one.do("ask", { to: "다솔", text: "돌려 볼래?" });
  const critic = await w.turn("다솔");
  assert.match(await critic.not("run_check"), /No check is agreed yet/);
  assert.match(await critic.not("verdict", { pass: true, text: "맞다" }), /There is no result to judge right now/);
  w.teams.say(w.team().id, { to: "m1", text: "검사를 정해" });
  const lead = await w.turn("leader");
  await lead.do("set_check", { command: "npm test", why: "시험" });
  await lead.end();
  await critic.do("run_check");
  await w.until(() => w.checks.length === 1, "the check");
  w.checks[0].end(2, "빨강");
  await w.settle();
  critic.look();
  assert.match(critic.heard.at(-1)!.text, /The check failed with code 2: `npm test`\nLast output:\n빨강/);
  assert.match((await w.turn("leader")).prompt, /The check failed with code 2/, "the leader hears of a failure too");
  w.sound();
});

test("the leader hires, within what the user allows", async (t) => {
  const { w } = await begin(t, { limits: { members: 4 } });
  const lead = await w.turn("leader");
  const hire = (job: string, more: object = {}) => ({ role: "maker", job, duty: `${job}를 맡는다`, ...more });
  const said = await lead.do("hire", { members: [hire("하나", { strength: "light" }), hire("둘", { strength: "normal" }), { ...hire("셋"), role: "critic" }, hire("넷")] });
  assert.match(said, /1 more did not fit: the user allows 4 members/);
  assert.match(await lead.do("hire", { members: [hire("하나")] }), /does "하나" already/);
  assert.match(await lead.not("hire", { members: [hire("넷")] }), /did not fit/);
  assert.match(await lead.not("hire", { members: [{ ...hire("다섯"), role: "leader" }] }), /not carried out/);
  const members = w.team().members;
  assert.deepEqual(members.map((m) => [m.role, m.provider, m.model, m.effort, m.place, m.addedBy]), [
    ["leader", "claude", undefined, undefined, "shared", "user"],
    ["maker", "codex", undefined, "low", "own", "m1"],
    ["maker", "claude", "sonnet", undefined, "own", "m1"],
    ["critic", "codex", undefined, undefined, "shared", "m1"],
  ]);
  assert.equal(new Set(members.map((m) => m.name)).size, 4);
  const name = members[1].name;
  assert.match(await lead.do("dismiss", { name, why: "필요 없다" }), /has left/);
  assert.match(await lead.not("dismiss", { name, why: "필요 없다" }), /There is no/);
  assert.equal(w.team().members[1].state, "left");
  await lead.do("hire", { members: [hire("넷", { provider: "antigravity" })] });
  assert.equal(w.team().members[4].provider, "codex", "only what the server has");
  w.sound();
});

test("a team of one does the work itself", async (t) => {
  const { w } = await begin(t, { limits: { members: 1 } });
  const lead = await w.turn("leader");
  assert.equal(lead.input.cwd, "/copies/m1");
  await lead.do("add_tasks", { tasks: [{ title: "혼자", detail: "한다" }] });
  await lead.end();
  const own = await w.turn("leader");
  assert.match(own.prompt, /T1: 혼자/);
  own.edit("a.ts");
  await own.do("done", { result: "했다" });
  await own.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  w.sound();
});

test("where the members work", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), { name: "다솔", role: "researcher", provider: "codex" }] });
  const [one, two] = [await w.turn("나래"), await w.turn("다솔")];
  assert.equal(one.input.cwd, "/copies/m2");
  assert.deepEqual(one.input.closed.map((c) => c.path), ["/work/project", "/copies/shared"]);
  assert.equal(two.input.cwd, "/copies/shared");
  assert.deepEqual([one.input.extraFolders, two.input.access], [["/data/team"], "full"]);
  assert.match(one.input.card, /You are 나래, maker[\s\S]*\/copies\/m2/);
  assert.match(one.prompt, /The project uses tabs\./);
  w.sound();

  const plain = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] }, { isGit: false });
  const three = await plain.w.turn("나래");
  assert.deepEqual([three.input.cwd, three.input.closed, plain.w.team().copies, plain.w.team().code], ["/work/project", [], false, undefined]);
  three.step("edit", "/data/team/notes.md +3");
  await three.do("done", { result: "적었다" });
  await three.end();
  const lead = await plain.w.turn("leader");
  await lead.do("finish", { result: "적었다" });
  assert.equal(plain.w.team().phase, "review", "a file in the team's folder needs no check");
  plain.w.sound();
});

test("a team that may only read gets copies before it may write", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")], access: "read" });
  const one = await w.turn("나래");
  assert.deepEqual([one.input.cwd, one.input.access, w.team().copies, w.gitCalls], ["/work/project", "read", false, []]);
  w.slow.set("prepare", new Promise((done) => setTimeout(done, 20)));
  w.teams.change(id, { access: "full" });
  w.teams.memberControl(id, "m3", "wake");
  await one.end("읽어 보았다.");
  // The user's own folder stays the user's.
  const two = await w.turn("나래");
  assert.deepEqual([two.input.cwd, two.input.access, w.team().copies], ["/copies/m2", "full", true]);
  assert.equal(two.input.session!.resume, false, "the old conversation belongs to the other folder");
  assert.match(two.prompt, /## What you did so far[\s\S]*읽어 보았다/);
  assert.equal((await w.turn("다솔")).input.cwd, "/copies/m3");
  assert.equal(w.team().status, "working");
  assert.deepEqual(w.gitCalls.slice(0, 2), ["look", "prepare"]);
  w.sound();
});

test("the copies cannot be made: the user decides", async (t) => {
  const w = new World(t);
  w.breaks.set("prepare", { error: new Error("디스크가 가득 찼습니다"), times: 1 });
  w.open();
  const { id } = await w.teams.create({ goal: "해 보자", hostId: "local", cwd: "~" });
  await w.until(() => w.team().questions.length === 1, "the question");
  assert.deepEqual([w.team().status, w.turns.length], ["waiting", 0]);
  assert.match(w.team().questions[0].text, /사본을 만들지 못했습니다: 디스크가 가득 찼습니다/);
  assert.deepEqual(w.team().questions[0].options, ["다시 해 보기", "사본 없이 폴더에서 바로 일하기", "그만두기"]);
  w.reopen();
  await w.wait(MINUTE);
  assert.equal(w.turns.length, 0);
  w.teams.answer(id, "Q1", "사본 없이 폴더에서 바로 일하기");
  assert.equal((await w.turn("leader")).input.cwd, "/work/project");
  w.sound();
});

test("a server that nobody can log in to is asked about once", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래"), maker("다솔")] }, { ssh: true });
  const locked = Object.assign(new Error("All configured authentication methods failed"), { level: "client-authentication" });
  await (await w.turn("나래")).end();
  const two = await w.turn("다솔");
  // The password is gone in the middle of a turn, and for the next one.
  w.breaks.set("start", { error: locked, times: 1 });
  w.breaks.set("attach", { error: locked, times: Infinity });
  w.reopen();
  await w.wait(5 * MINUTE);
  assert.deepEqual(w.team().questions.map((q) => q.state), ["open"]);
  assert.match(w.team().questions[0].text, /서버에 로그인할 수 없습니다/);
  assert.equal(w.team().members[2].warning, "서버와 연결이 끊겨 다시 잇는 중");
  // It settles itself as soon as the server lets Harbor in again.
  w.breaks.delete("attach");
  await w.until(() => w.team().questions[0].state === "gone", "the end of the question");
  await two.do("done", { result: "됐다" });
  await two.end();
  await w.turn("나래");
  assert.deepEqual([w.team().questions.length, w.team().id], [1, id]);
  w.sound();
});

/* ---- all teams ------------------------------------------------------------------------------------------------ */

test("what a new team needs", async (t) => {
  const w = new World(t);
  w.open();
  const ask = (input: Partial<TeamInput>) => w.teams.create({ goal: "해 보자", hostId: "local", cwd: "~", ...input });
  await assert.rejects(ask({ goal: "  " }), { status: 400, message: /무엇을 함께/ });
  await assert.rejects(ask({ hostId: "gone" }), { status: 404, message: "서버를 고르세요." });
  await assert.rejects(ask({ members: [{ role: "leader", provider: "claude" }] }), /리더는 한 명/);
  await assert.rejects(ask({ members: [maker("나래", "antigravity")] }), /Antigravity가 없습니다/);
  await assert.rejects(ask({ members: Array.from({ length: 24 }, (_, i) => maker(`손${i}`)) }), /24명/);
  w.providers = [];
  await assert.rejects(ask({}), /Claude Code도 Codex도 없습니다/);
  w.providers = ["codex"];
  const team = await ask({ title: " 이름 ", goal: "# 큰 목표\n여러 줄", rules: "규칙", members: [maker("나래", "codex"), maker("나래", "codex")], limits: { members: 2, atOnce: 99 } });
  assert.deepEqual([team.title, team.goal, team.cwd, team.rules, team.members[0].provider], ["이름", "# 큰 목표\n여러 줄", "/work/project", "규칙", "codex"]);
  assert.deepEqual([team.limits.members, team.limits.atOnce, team.members.length], [3, 10, 3]);
  assert.equal(new Set(team.members.map((m) => m.name)).size, 3, "no name twice");
  assert.equal((await ask({ goal: "\n- 첫 줄이 이름이 된다\n둘째" })).title, "첫 줄이 이름이 된다");
  assert.throws(() => w.teams.get("nobody-here"), { status: 404, message: "팀을 찾을 수 없습니다." });
  await w.settle();
  w.sound();
});

test("the page gets what is new", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  const all = w.teams.changes(id, -1, 0);
  assert.equal(all.team, w.team());
  assert.deepEqual([all.seq, all.log.length, all.more], [w.team().seq, w.team().seq, undefined]);
  const none = w.teams.changes(id, all.seq, all.rev);
  assert.deepEqual([none.team, none.log], [undefined, []]);
  one.emit({ kind: "doing", text: "시험을 돌리는 중" });
  assert.equal(w.teams.changes(id, all.seq, all.rev).live.m2.doing, "시험을 돌리는 중");
  // What is not on the disk yet is not shown: it may come again as another entry.
  one.emit({ kind: "call", id: "c1", tool: "say", args: { to: "all", text: "하나" } });
  assert.deepEqual(w.teams.changes(id, all.seq, all.rev).log, []);
  await w.settle();
  assert.deepEqual(w.teams.changes(id, all.seq, all.rev).log.map((e) => e.text), ["하나"]);

  for (let i = 0; i < 2600; i++) one.emit({ kind: "call", id: `x${i}`, tool: "say", args: { to: "all", text: `소식 ${i}` } });
  await w.settle();
  const { log, more, seq } = w.teams.changes(id, -1, 0);
  assert.deepEqual([log.length, more, log.at(-1)!.text], [200, true, "소식 2599"]);
  const older = w.teams.log(id, { before: seq - 2590, limit: 5 });
  assert.deepEqual([older.log.length, older.more, older.log.at(-1)!.seq], [5, true, seq - 2591]);
  const joined = w.teams.log(id, { kinds: ["member"], limit: 10 });
  assert.deepEqual([joined.log.map((e) => e.who), joined.more], [["m1", "m2"], false], "old ones come from the disk");
  assert.deepEqual(w.teams.log(id, { task: "T1", limit: 1 }).log.map((e) => e.what), ["started"]);
  assert.equal(w.teams.log(id, { member: "m2", limit: 3 }).more, true);

  assert.equal(w.teams.away(id).said, 2601);
  w.teams.seen(id, seq + 100);
  assert.deepEqual([w.team().seen, w.teams.list().teams[0].unseen], [seq, 0]);
  assert.equal(w.teams.away(id).said, 0);
  assert.deepEqual(w.teams.turns(id, "m1").map((turn) => [turn.why, turn.how]), [["첫 차례", "done"]]);
  assert.throws(() => w.teams.turn(id, "nothing-1", 0), { status: 404 });
  assert.deepEqual(await w.teams.code(id), { changes: [], members: [] });
  one.edit("a.ts");
  assert.deepEqual((await w.teams.code(id)).members.map((m) => [m.id, m.changes[0].path]), [["m2", "a.ts"]]);
  assert.equal(await w.teams.difference(id, "a.ts"), "+++ a.ts");
  assert.deepEqual(await w.teams.apply(id), { ok: true, files: 0 });
  assert.equal(w.team().code!.appliedAt, w.time);
  // The lists say when there is code that the user's folder does not have.
  assert.equal(w.teams.list().teams[0].codeWaits, undefined);
  w.time += SECOND;
  one.emit({ kind: "call", id: "done", tool: "done", args: { result: "고쳤습니다" } });
  await one.end();
  await w.until(() => !!w.team().code!.mergedAt, "the merge");
  assert.equal(w.teams.list().teams[0].codeWaits, true);
  await w.teams.apply(id);
  assert.equal(w.teams.list().teams[0].codeWaits, undefined);
  assert.equal((await w.teams.files(id))[0].path, "report.md");
  w.sound();
});

test("long texts are whole where they are asked for", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  const one = await w.turn("나래");
  const long = `${"가나다라마바사 ".repeat(370)}끝`;
  await one.do("say", { to: "다솔", text: long });
  const { seq } = w.log().at(-1)!;
  assert.ok((await one.do("read", { ref: `#${seq}` })).includes(long));
  assert.match(await one.not("say", { to: "다솔", text: long + long }), /not carried out/);
  one.step("command", "cat", { detail: "x".repeat(200_000) });
  await one.end("말".repeat(5000));
  assert.ok(w.team().members[1].last!.length <= 400);
  w.sound();
});

test("a second Harbor only looks on", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const other = new World(t);
  other.directory = w.directory;
  const teams = other.open();
  assert.equal(teams.list().teams[0].title, "작은 도구를 만든다");
  const message = { status: 409, message: /다른 Harbor/ };
  assert.throws(() => teams.say(id, { to: "all", text: "여기" }), message);
  await assert.rejects(teams.create({ goal: "하나 더", hostId: "local", cwd: "~" }), message);
  other.time += 11 * SECOND;
  teams.tick();
  await other.settle();
  assert.equal(other.turns.length, 0);
  await w.turn("나래");
  w.teams.say(id, { to: "all", text: "저장된다" });
  w.close();
  // Now it conducts them, with everything that happened meanwhile.
  other.turns.push(...w.turns);
  for (let i = 0; i < 2; i++) {
    other.time += 11 * SECOND;
    teams.tick();
    await other.settle();
  }
  assert.ok(teams.log(id, {}).log.some((e) => e.text === "저장된다"));
  assert.equal(teams.say(id, { to: "all", text: "여기" }).id, id);
  teams.close();
  assert.throws(() => teams.say(id, { to: "all", text: "여기" }), { status: 503 });
});

test("files that another program holds at the start hide nothing for long", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const { id: other } = await w.teams.create({ goal: "다른 것", hostId: "local", cwd: "~" });
  const { id: odd } = await w.teams.create({ goal: "셋째", hostId: "local", cwd: "~" });
  await w.settle();
  w.close();
  writeFileSync(join(w.directory, "forgotten.json"), '["local claude old"]');
  const damaged = JSON.parse(readFileSync(join(w.directory, odd, "team.json"), "utf8"));
  writeFileSync(join(w.directory, odd, "team.json"), JSON.stringify({ ...damaged, own: { ...damaged.own, sessions: null } }));
  // A folder cannot be opened as a file, like one that is held.
  const held = [join(w.directory, "forgotten.json"), join(w.directory, other, "team.json")];
  for (const file of held) {
    renameSync(file, `${file}.away`);
    mkdirSync(file);
  }
  t.mock.method(console, "warn", () => {});
  w.open();
  assert.deepEqual(w.teams.list().teams.map((team) => team.id), [id]);
  assert.deepEqual(w.teams.list().lost?.map((one) => one.id).sort(), [other, odd].sort());
  assert.match(w.teams.list().lost!.find((one) => one.id === other)!.error, /잠시 뒤 저절로 다시 읽습니다/);
  const { id: added } = await w.teams.create({ goal: "넷째", hostId: "local", cwd: "~" });
  for (const file of held) {
    rmdirSync(file);
    renameSync(`${file}.away`, file);
  }
  await w.wait(12 * SECOND);
  assert.deepEqual(w.teams.list().teams.map((team) => team.id).sort(), [id, other, added].sort());
  assert.deepEqual(w.teams.list().lost?.map((one) => one.id), [odd]);
  // It goes on by itself, and nothing that was started is lost.
  await w.until(() => w.turns.some((turn) => turn.input.teamId === other && !turn.over), "the team that was held");
});

test("teams whose folder cannot be used come back with it", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  w.close();
  renameSync(w.directory, `${w.directory}.away`);
  writeFileSync(w.directory, "");
  t.mock.method(console, "warn", () => {});
  w.open();
  assert.deepEqual(w.teams.list().teams, []);
  await assert.rejects(w.teams.create({ goal: "다른 것", hostId: "local", cwd: "~" }), { status: 503, message: /저장하는 폴더를 쓸 수 없습니다/ });
  await w.wait(12 * SECOND);
  assert.deepEqual(w.teams.list().teams, []);
  rmSync(w.directory);
  renameSync(`${w.directory}.away`, w.directory);
  await w.wait(12 * SECOND);
  assert.deepEqual(w.teams.list().teams.map((team) => team.id), [id]);
  assert.equal((await w.turn("나래")).over, undefined);
});

test("closing does not break off when the lock cannot be taken away", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const lock = join(w.directory, "lock.json");
  rmSync(lock);
  mkdirSync(lock);
  const warn = t.mock.method(console, "warn", () => {});
  w.teams.close();
  assert.match(String(warn.mock.calls.at(-1)?.arguments[0]), /lock/);
  rmdirSync(lock);
});

test("a broken team is set aside and leaves the others alone", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const { id: broken } = await w.teams.create({ goal: "다른 것", hostId: "local", cwd: "~" });
  const { id: newer } = await w.teams.create({ goal: "셋째", hostId: "local", cwd: "~" });
  await w.settle();
  w.close();
  writeFileSync(join(w.directory, broken, "team.json"), "{ half");
  writeFileSync(join(w.directory, newer, "team.json"), JSON.stringify({ version: 2, team: {} }));
  const warn = t.mock.method(console, "warn", () => {});
  w.open();
  assert.deepEqual(w.teams.list().teams.map((team) => team.id), [id]);
  assert.deepEqual(w.teams.problems.map((p) => p.id).sort(), [broken, newer].sort());
  assert.deepEqual(w.teams.list().lost?.map((p) => p.id).sort(), [broken, newer].sort(), "the page names them");
  assert.ok(readdirSync(join(w.directory, broken)).some((name) => name.startsWith("team.json.unreadable-")));
  assert.match(readFileSync(join(w.directory, newer, "team.json"), "utf8"), /"version":2/, "a newer Harbor still finds its team");
  assert.ok(warn.mock.callCount() >= 2);
  w.turns.splice(0, Infinity, ...w.turns.filter((turn) => turn.input.teamId === id));
  assert.equal((await w.turn("나래")).over, undefined);
});

test("a team is deleted with everything Harbor made for it", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await assert.rejects(w.teams.remove(id), { status: 409, message: /먼저 팀을 끝내거나/ });
  w.teams.control(id, "stop");
  await w.until(() => one.cleaned, "the end of the turn");
  const removing = w.teams.remove(id);
  assert.throws(() => w.teams.say(id, { to: "all", text: "잠깐" }), { status: 409, message: /지우는 중/ });
  await removing;
  assert.deepEqual(w.gitCalls.slice(-2), ["remove", "removeFolder"]);
  assert.deepEqual([w.teams.list().teams.length, readdirSync(w.directory).includes(id)], [0, false]);
  await assert.rejects(w.teams.remove(id), { status: 404 });
  const { id: session } = one.input.session!;
  assert.equal(w.teams.ownsSession("local", "claude", session), true, "its conversations stay out of the user's lists");
  w.reopen();
  assert.equal(w.teams.ownsSession("local", "claude", session), true);
  // Nothing can be cleaned on a server that is gone from the list.
});

test("nothing starts while a CLI is updated or Harbor holds", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래"), maker("다솔")] });
  w.updating = "claude";
  await w.quiet(MINUTE);
  assert.equal(w.team().status, "working");
  assert.match(w.team().why!, /업데이트하는 동안/);
  w.updating = undefined;
  const one = await w.turn("나래");
  assert.equal(w.team().why, undefined);
  one.step("command", "make");
  await w.teams.stopAll();
  assert.deepEqual([one.over!.how, w.team().members[1].turn], ["stopped", undefined]);
  await w.quiet(MINUTE);
  assert.deepEqual(w.log().filter((e) => e.what === "cut").map((e) => e.why), ["Harbor를 닫으면서 멈춤"]);
  w.reopen();
  assert.match((await w.turn("나래")).prompt, /cut off/);
  w.sound();
});

test("only the CLI that is replaced has to wait", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }, { title: "나", owner: "다솔" }], { members: [maker("나래", "codex"), maker("다솔")] });
  w.updating = "codex";
  await w.turn("다솔");
  await w.quiet(MINUTE, "나래");
  w.updating = undefined;
  await w.turn("나래");
  w.sound();
});

test("what was cut off on its way into the user's folder gets there", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  one.edit("a.ts");
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.until(() => !!w.team().code!.mergedAt, "the merge");
  w.teams.control(id, "stop");
  // Harbor ends in the middle of it.
  const lock = join(w.directory, "lock.json");
  const cutOff = async () => {
    let gone!: (error: Error) => void;
    w.slow.set("apply", new Promise((_, no) => (gone = no)));
    void w.teams.apply(id).catch(() => {});
    await w.settle();
    assert.equal(w.team().code!.applying, w.time);
    await assert.rejects(w.teams.remove(id), { status: 409, message: /내 폴더에 넣는 중/ });
    w.close();
    await w.settle();
    assert.ok(existsSync(lock), "it can still be writing");
    gone(new Error("gone"));
    await w.settle();
    assert.ok(!existsSync(lock));
    w.slow.clear();
  };
  await cutOff();
  w.time += HOUR;
  w.open();
  await w.wait(2 * SECOND);
  const { code, why } = w.team();
  assert.deepEqual([code!.applying, code!.appliedAt! > code!.mergedAt!, why], [undefined, true, undefined]);
  assert.match(w.log().at(-1)!.text!, /마저 넣음/);
  assert.equal(w.teams.list().teams[0].codeWaits, undefined);
  // The user has changed the rest meanwhile: only the user can go on.
  await cutOff();
  w.applied = { ok: false, files: 0, conflicts: ["a.ts"] };
  w.open();
  await w.wait(2 * SECOND);
  assert.deepEqual([w.team().code!.applying, /다 넣지 못했습니다/.test(w.team().why!)], [undefined, true]);
  assert.match(w.log().at(-1)!.text!, /다 넣지 못했습니다/);
  w.applied = undefined;
  await w.teams.apply(id);
  assert.equal(w.team().why, undefined);
  w.sound();
});

test("what does not go along with a task is named", async (t) => {
  const { w } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  w.leftOut = [{ path: "model.bin", why: "big" }, { path: "lib", why: "repository" }];
  const one = await w.turn("나래");
  one.edit("a.ts");
  await one.do("done", { result: "됐다" });
  await one.end();
  await w.until(() => w.team().tasks[0].state === "done", "the merge");
  assert.deepEqual(w.log().filter((e) => e.what === "left").map((e) => [e.kind, e.task, e.files]), [["merge", "T1", ["model.bin", "lib"]]]);
  assert.match((await w.turn("나래")).prompt, /Too big to go along with T1, so nobody but you has it: model\.bin/);
  w.sound();
});

test("while nothing can be saved nothing goes out", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  t.mock.method(console, "warn", () => {});
  const file = join(w.directory, id, "team.json");
  const whole = readFileSync(file, "utf8");
  rmSync(file);
  mkdirSync(file);
  one.emit({ kind: "call", id: "c1", tool: "say", args: { to: "all", text: "들려?" } });
  await w.wait(2 * SECOND);
  assert.equal(w.team().why, undefined, "another program may hold the file for a moment");
  await w.wait(10 * SECOND);
  assert.equal(one.replies.size, 0);
  assert.match(w.team().why!, /^저장할 수 없어 멈춰 있습니다: /);
  rmSync(file, { recursive: true });
  writeFileSync(file, whole);
  await w.until(() => one.replies.size === 1, "the answer");
  await w.settle();
  assert.equal(w.team().why, undefined);
  w.sound();
});

test("a stop reaches the CLIs also while nothing can be saved", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  t.mock.method(console, "warn", () => {});
  const file = join(w.directory, id, "team.json");
  const whole = readFileSync(file, "utf8");
  rmSync(file);
  mkdirSync(file);
  w.teams.control(id, "stop");
  await w.wait(SECOND);
  assert.ok(one.stopping);
  rmSync(file, { recursive: true });
  writeFileSync(file, whole);
  await w.until(() => !w.team().members[1].turn, "the end of the turn");
  assert.equal(w.team().status, "stopped");
});

test("the window is told of changes, but not of each one", async (t) => {
  const { w, id } = await atWork(t, [{ title: "가", owner: "나래" }], { members: [maker("나래")] });
  const one = await w.turn("나래");
  await new Promise((done) => setTimeout(done, 1100));
  const before = w.changes;
  const { revision } = w.teams.list();
  assert.equal(w.teams.list().revision, revision, "the same list as long as nothing changed");
  for (let i = 0; i < 20; i++) await one.do("say", { to: "all", text: `소식 ${i}` });
  await new Promise((done) => setTimeout(done, 1200));
  assert.ok(w.changes - before <= 2, `${w.changes - before} times`);
  w.teams.control(id, "pause");
  await new Promise((done) => setTimeout(done, 1200));
  assert.ok(w.changes > before);
  assert.ok(w.teams.list().revision > revision);
  assert.equal(w.teams.list().teams[0].status, "paused");
});

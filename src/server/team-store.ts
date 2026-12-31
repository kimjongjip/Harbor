import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  truncateSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AgentProvider } from "../shared/agent-provider.js";
import {
  teamStatuses,
  type Team,
  type TeamEvent,
  type TeamEventKind,
  type TeamResult,
  type TeamStep,
  type TeamTokens,
  type TeamTurn,
} from "../shared/team.js";
import { readIfAny, replaceFile } from "./replace-file.js";
import type { TurnReason } from "./team-cards.js";
import type { TeamRecord } from "./team-ports.js";

/**
 * What the conductor keeps on the disk, one folder for each team:
 *
 *   team.json         the team and what only the conductor needs, written whole
 *   log.jsonl         the log, one entry a line, only added to
 *   turns.jsonl       the turns; the last line of a turn counts
 *   turns/<id>.jsonl  what was done in one turn
 *
 * Lines are written before team.json. After a crash the ones team.json does
 * not know yet are cut off: the events that made them come again.
 */

/** A message or a piece of news a member has not read yet. */
export type Mail = {
  id: string;
  /** Its entry in the log. A word of Harbor to one member alone has none. */
  seq?: number;
  /** As in the log: a member's id, "user" or "harbor", and whom it was for. */
  from: string;
  to?: string;
  kind: TeamEventKind;
  what?: string;
  ref?: string;
  text: string;
  at: number;
  /** now: starts a turn of a sleeping member. soon: waits a little for what
   * else comes in, so that the leader is not called for each single thing. */
  wake?: "now" | "soon";
  /** Goes into a running turn. */
  push?: boolean;
  /** Somebody waits for the answer. */
  question?: boolean;
  /** Tells that the user allows this command, letter for letter. It is allowed
   * in the turn that hears of it. */
  allows?: string;
  /** The turn that has it, in its prompt or handed over while it ran. It is
   * read when that turn ends well. */
  turn?: string;
};

/** What a call of a tool was answered. `sent`: the CLI has it. */
export type OwnAnswer = { id: string; text: string; failed?: boolean; sent?: boolean };

/** A turn that runs. */
export type OwnTurn = {
  /** As it was started; the member may have been changed since. */
  provider: AgentProvider;
  reason: TurnReason;
  /** The task the member knew of before. */
  told?: string;
  /** How far its record is taken over into the team. */
  position: number;
  steps: number;
  files: string[];
  commands: number;
  reads: number;
  searches: number;
  tokens?: TeamTokens;
  /** How large its conversation is by now, in tokens. */
  size?: number;
  /** Answers to its last calls, in case one comes twice or an answer did not
   * leave before Harbor was closed. */
  answers: OwnAnswer[];
  /** Why it was ended before its time: the user stopped this one, the team is
   * over, Harbor is being closed, or the team may do less from now on. */
  ended?: "user" | "team" | "quit" | "rights";
  /** Time this computer slept while it ran. */
  slept: number;
};

export type OwnMember = {
  /** The CLI's conversation, and whether a turn did anything in it yet. */
  session?: string;
  begun: boolean;
  /** Something was done in an earlier conversation that this one does not
   * know: another AI took over, or the old one is gone. */
  retell?: boolean;
  /** Tokens the conversation held at the end of the last turn. */
  size?: number;
  mail: Mail[];
  /** News left out because too much had come together. */
  missed: number;
  /** The task it was told about. */
  told?: string;
  /** The task that what lies in its copy was begun for, once that is not its
   * own any more. */
  left?: string;
  /** What it waits for until `wakeAt`. */
  wakeWhy?: string;
  /** Turns in a row that ended although its task did not. */
  again: number;
  /** How often its task did not fit with the others' work. */
  clashes?: number;
  /** The last turn was cut off. */
  cut?: boolean;
  /** The user ended its turn: only a message starts the next one. */
  halted?: boolean;
  failures: number;
  /** Turns in a row that ran until they were cut off. */
  overtime?: number;
  /** Is not called before this time. */
  retryAt?: number;
  /** Failed because its CLI needs a login. */
  locked?: boolean;
  turn?: OwnTurn;
};

/** A question between members that nobody answered yet. `told`: the one asked
 * has read it. `tries`: its turns that ended without an answer since. */
export type OpenAsk = { seq: number; from: string; to: string; told?: boolean; tries: number };

/** The gathering that runs. Times are awake time, see `Own.awake`. */
export type OwnGathering = {
  id: string;
  since: number;
  /** When a member was told of the present round. */
  told: Record<string, number>;
  /** Turns that ended without what this round wants. */
  turns: Record<string, number>;
  views: { member: string; text: string }[];
  answers: { member: string; text: string }[];
};

/** The leader says it is finished: what comes of it. */
export type Finish = {
  /** ask: the user decides. accepted: the team ends as soon as it has heard
   * what the user wrote meanwhile. */
  step: "check" | "review" | "ask" | "accepted";
  text: string;
  files: string[];
  at: number;
  /** The check that decides, and whether it passed. undefined: none could. */
  check?: string;
  checked?: boolean;
  critic?: string;
  /** Turns of the critic that ended without a verdict. One after which it
   * waits for somebody counts little. */
  tries: number;
  /** Critics that gave none. */
  silent: string[];
  objections?: string[];
  /** A critic found nothing. */
  reviewed?: boolean;
};

/** What the answer to a question decides, when it is not only for the member
 * that asked. */
export type QuestionAbout =
  | { about: "held"; rule: string }
  /** The leader wants this command as the check. */
  | { about: "check"; why?: string }
  /** Whether a task that the user added may go. */
  | { about: "drop"; task: string; why?: string }
  | { about: "prepare" }
  | { about: "server" }
  | { about: "login"; provider: AgentProvider }
  | { about: "leader" }
  | { about: "rounds" }
  | { about: "review" }
  | { about: "idle" }
  | { about: "barren" };

/** A turn that is over, or that nobody waits for any more (`stop`): its files
 * are still to be removed. */
export type Loose = { turnId: string; member: string; provider: AgentProvider; position: number; stop?: boolean };

/** Something to tell the rest of Harbor once this state is saved. */
export type Announcement =
  | { kind: "notify"; what: "question" | "done" | "stopped"; ref: string }
  | { kind: "record"; entry: TeamRecord }
  | { kind: "conclude"; text: string; file?: string };

export type Own = {
  /** The last number given out, by letter: T, O, G, Q, C, and m for members. */
  numbers: Record<string, number>;
  members: Record<string, OwnMember>;
  /** What the user talked about before asking for the team. */
  context?: string;
  /** The user gave the title, so the leader's does not count. */
  named?: boolean;
  /** Milliseconds in which members could be called. Stands still while the
   * team is paused or rests, the computer sleeps or Harbor is closed, so that
   * nobody's time runs out then. */
  awake: number;
  asks: OpenAsk[];
  /** Waking questions between two members since something came out. */
  pairs: Record<string, number>;
  gathering?: OwnGathering;
  /** Gatherings that wait for the present one. */
  gatherings: { topic: string; by: string; members: string[] }[];
  /** Since when (awake time) an opinion is disputed; whether the leader knows. */
  disputes: Record<string, { since: number; told?: boolean }>;
  finish?: Finish;
  /** How often a critic sent the result back since the user last had a say. */
  rounds: number;
  /** The result that was accepted last, when a finished team goes on. */
  result?: TeamResult;
  /** The team is over and only open because the user said something: how it
   * was. It is so again when nobody has anything left to do. */
  visit?: Pick<Team, "phase" | "why"> & { status: "done" | "stopped"; endedAt: number };
  /** The leader was told that there is no check. */
  hinted?: boolean;
  /** Something in the project was changed. */
  changed?: boolean;
  /** The team may write now and could only read before: before the next turn
   * its members get copies. */
  unready?: boolean;
  /** Who judged the result last and so knows it already. */
  critic?: string;
  /** Nothing new is started any more. `spent`: milliseconds since then, without
   * pauses. `calls`: how often the leader was called to finish. */
  late?: { spent: number; by: "clock" | "user"; calls: number };
  /** Calls of the leader in a row because nobody had work. */
  idle: number;
  /** Turns since something came out. */
  barren: number;
  /** Final checks that failed in a row since the user last had a say. */
  fails?: number;
  /** Until when no turn of this AI starts, after its service refused one. */
  rests: Partial<Record<AgentProvider, { until: number; exact: boolean }>>;
  /** The rest of an AI the leader was told of, by its end. */
  toldOfRest?: Partial<Record<AgentProvider, number>>;
  /** Open questions whose answer Harbor acts on, by number. */
  asked: Record<string, QuestionAbout>;
  /** Commands the user allowed for good, letter for letter. */
  allowed: string[];
  /** Ids of the user's messages that were taken. */
  keys: string[];
  loose: Loose[];
  announcements: Announcement[];
  /** Every conversation the team ever had. */
  sessions: { provider: AgentProvider; id: string }[];
};
export type SavedTeam = { team: Team; own: Own };

export const freshMember = (): OwnMember => ({
  begun: false,
  mail: [],
  missed: 0,
  again: 0,
  failures: 0,
});
export const freshOwn = (): Own => ({
  numbers: {},
  members: {},
  awake: 0,
  asks: [],
  pairs: {},
  gatherings: [],
  disputes: {},
  rounds: 0,
  idle: 0,
  barren: 0,
  rests: {},
  asked: {},
  allowed: [],
  keys: [],
  loose: [],
  announcements: [],
  sessions: [],
});

/* ---- lines --------------------------------------------------------------- */

const CHUNK = 128 * 1024;
/** Looking for rare entries in a long log stops here for one answer. */
const SCAN_BYTES = 16 * 1024 * 1024;

type Line = { text: string; start: number; end: number };
/** The lines of a file from `end` back to its beginning. */
function* linesBack(handle: number, end: number): Generator<Line> {
  let from = end;
  let rest = Buffer.alloc(0);
  while (from > 0) {
    const size = Math.min(CHUNK, from);
    from -= size;
    const chunk = Buffer.allocUnsafe(size + rest.length);
    readSync(handle, chunk, 0, size, from);
    rest.copy(chunk, size);
    let stop = chunk.length;
    for (;;) {
      const at = stop > 0 ? chunk.lastIndexOf(10, stop - 1) : -1;
      if (at < 0) break;
      if (stop > at + 1) yield { text: chunk.toString("utf8", at + 1, stop), start: from + at + 1, end: from + stop };
      stop = at;
    }
    rest = Buffer.from(chunk.subarray(0, stop));
  }
  if (rest.length) yield { text: rest.toString("utf8"), start: 0, end: rest.length };
}
const parsed = <T>(text: string): T | undefined => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
};
/** Opens a file to read. A missing one is an empty one. */
function reading<T>(file: string, empty: T, work: (handle: number, size: number) => T): T {
  let handle: number;
  try {
    handle = openSync(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
  try {
    return work(handle, fstatSync(handle).size);
  } finally {
    closeSync(handle);
  }
}
/** Cuts off what comes after the last line that `belongs`. */
function cutTail(file: string, belongs: (value: Record<string, unknown>) => boolean) {
  const found = reading(file, undefined as { end: number; size: number } | undefined, (handle, size) => {
    for (const line of linesBack(handle, size)) {
      const value = parsed<Record<string, unknown>>(line.text);
      if (value && belongs(value)) return { end: line.end, size };
    }
    return { end: 0, size };
  });
  if (!found) return;
  const { end, size } = found;
  // The line itself ends with a line break, unless the power went just there.
  if (end === size && size > 0) appendFileSync(file, "\n");
  else if (end + 1 < size) truncateSync(file, end ? end + 1 : 0);
}
const jsonLines = (values: unknown[]) => values.map((value) => `${JSON.stringify(value)}\n`).join("");

/** The files of one team. */
export class TeamFiles {
  constructor(readonly folder: string) {}
  private path(...names: string[]) {
    return join(this.folder, ...names);
  }
  private stepsFile(turnId: string) {
    return this.path("turns", `${turnId}.jsonl`);
  }
  create() {
    mkdirSync(this.path("turns"), { recursive: true, mode: 0o700 });
  }
  write(saved: SavedTeam, attempts: number) {
    replaceFile(this.path("team.json"), JSON.stringify({ version: 1, ...saved }), attempts);
  }

  addLog(events: TeamEvent[]) {
    if (events.length) appendFileSync(this.path("log.jsonl"), jsonLines(events), { mode: 0o600 });
  }
  addSteps(turnId: string, steps: TeamStep[]) {
    if (steps.length) appendFileSync(this.stepsFile(turnId), jsonLines(steps), { mode: 0o600 });
  }
  addTurns(turns: TeamTurn[]) {
    if (turns.length) appendFileSync(this.path("turns.jsonl"), jsonLines(turns), { mode: 0o600 });
  }
  /** After a crash: forgets lines the saved state does not know, and half
   * lines, so that the next one does not go on in the middle of them. */
  trim(seq: number, running: { turnId: string; steps: number }[]) {
    cutTail(this.path("log.jsonl"), (entry) => Number(entry.seq) <= seq);
    cutTail(this.path("turns.jsonl"), () => true);
    for (const { turnId, steps } of running)
      cutTail(this.stepsFile(turnId), (step) => Number(step.n) <= steps);
  }

  /** The newest `limit` entries before `before` that `match`, oldest first.
   * `word` is a piece of text every match contains: it saves reading the rest. */
  entries(
    before: number,
    limit: number,
    { word, match }: { word?: string; match?: (event: TeamEvent) => boolean } = {},
  ): { log: TeamEvent[]; more: boolean } {
    return reading(this.path("log.jsonl"), { log: [] as TeamEvent[], more: false }, (handle, size) => {
      const log: TeamEvent[] = [];
      const end = this.placeOf(handle, size, before);
      let last = before;
      for (const line of linesBack(handle, end)) {
        if (end - line.start > SCAN_BYTES && log.length) return { log: log.reverse(), more: true };
        if (word && !line.text.includes(word)) continue;
        const event = parsed<TeamEvent>(line.text);
        if (!event || !(event.seq < last)) continue;
        last = event.seq;
        if (match && !match(event)) continue;
        if (log.length === limit) return { log: log.reverse(), more: true };
        log.push(event);
      }
      return { log: log.reverse(), more: false };
    });
  }
  /** A place in the log behind which nothing older than `seq` stands. The
   * numbers only grow, so half of the file is left out with every look. */
  private placeOf(handle: number, size: number, seq: number): number {
    let low = 0,
      high = size;
    const buffer = Buffer.allocUnsafe(CHUNK);
    while (high - low > CHUNK) {
      const middle = low + Math.floor((high - low) / 2);
      const length = readSync(handle, buffer, 0, CHUNK, middle);
      const first = buffer.indexOf(10);
      const next = first < 0 ? -1 : buffer.indexOf(10, first + 1);
      const entry = next < 0 || next >= length ? undefined : parsed<TeamEvent>(buffer.toString("utf8", first + 1, next));
      const place = middle + first + 1;
      if (typeof entry?.seq !== "number" || place >= high) return high;
      if (entry.seq >= seq) high = place;
      else low = middle;
    }
    return high;
  }

  /** The newest `limit` steps of a turn after step `after`, oldest first. */
  steps(turnId: string, after: number, limit: number): TeamStep[] {
    return reading(this.stepsFile(turnId), [] as TeamStep[], (handle, size) => {
      const steps: TeamStep[] = [];
      for (const line of linesBack(handle, size)) {
        const step = parsed<TeamStep>(line.text);
        if (!step || typeof step.n !== "number") continue;
        if (step.n <= after || steps.length === limit) break;
        steps.push(step);
      }
      return steps.reverse();
    });
  }
  /** All turns in the order they began. */
  turns(): Map<string, TeamTurn> {
    const turns = new Map<string, TeamTurn>();
    for (const line of (readIfAny(this.path("turns.jsonl"), 2) || "").split("\n")) {
      const turn = line && parsed<TeamTurn>(line);
      if (turn && typeof turn.id === "string") turns.set(turn.id, turn);
    }
    return turns;
  }
}

/* ---- all teams ------------------------------------------------------------ */

const ID = /^[a-zA-Z0-9-]{8,64}$/;
const things = z.array(z.looseObject({ id: z.string() }));
/** What the conductor relies on. The rest is taken as it is. */
const savedSchema = z.looseObject({
  team: z.looseObject({
    id: z.string().regex(ID),
    title: z.string(),
    goal: z.string(),
    hostId: z.string(),
    cwd: z.string(),
    status: z.enum(teamStatuses),
    limits: z.looseObject({
      members: z.number(),
      atOnce: z.number(),
      keep: z.looseObject({ claude: z.number(), codex: z.number() }),
    }),
    members: z.array(z.looseObject({ id: z.string(), name: z.string(), role: z.string(), state: z.string() })).min(1),
    tasks: z.array(z.looseObject({ id: z.string(), state: z.string(), after: z.array(z.string()) })),
    opinions: z.array(z.looseObject({ id: z.string(), stances: z.array(z.looseObject({})) })),
    gatherings: z.array(z.looseObject({ id: z.string(), members: z.array(z.string()), ready: z.array(z.string()) })),
    questions: things,
    checks: things,
    usage: z.array(z.looseObject({})),
    seq: z.number(),
    rev: z.number(),
    seen: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
  own: z.looseObject({ members: z.record(z.string(), z.looseObject({})) }),
});

/** `held`: the file is there and may be fine, it only could not be opened. */
export type TeamProblem = { id: string; error: string; held?: boolean };
/** Refused by the system, as when a virus scanner or a backup has the file. */
const refused = (error: unknown) => /^E(?!RR_)[A-Z]+$/.test((error as NodeJS.ErrnoException)?.code || "");
const FORGOTTEN_MAX = 20_000;

/** The folder with all teams. */
export class TeamStore {
  /** Teams that could not be read. */
  problems: TeamProblem[] = [];
  private forgottenHeld = false;

  constructor(readonly directory: string) {}
  files(id: string) {
    if (!ID.test(id)) throw new Error("팀을 찾을 수 없습니다.");
    return new TeamFiles(join(this.directory, id));
  }

  /** Reads every team. One that cannot be read is set aside and named; the
   * others are not touched by it. */
  load(): SavedTeam[] {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    // What was set aside is not found again, but stays named.
    this.problems = this.problems.filter(({ id }) => !existsSync(join(this.directory, id, "team.json")));
    return readdirSync(this.directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() && ID.test(entry.name) ? this.read(entry.name) || [] : [],
    );
  }
  /** Something could not be opened that may be free by now. */
  get waits() {
    return this.forgottenHeld || this.problems.some((one) => one.held);
  }
  /** Reads once more what could not be opened. */
  loadHeld(): SavedTeam[] {
    const held = this.problems.filter((one) => one.held);
    this.problems = this.problems.filter((one) => !one.held);
    return held.flatMap(({ id }) => this.read(id) || []);
  }
  /** Names a team that cannot be shown. */
  failed(id: string, error: unknown) {
    const held = refused(error);
    this.problems.push({
      id,
      error: held
        ? `파일을 열 수 없습니다. 다른 프로그램이 쓰고 있으면 잠시 뒤 저절로 다시 읽습니다. (${(error as NodeJS.ErrnoException).code})`
        : error instanceof Error
          ? error.message
          : String(error),
      ...(held ? { held } : {}),
    });
  }
  private read(id: string): SavedTeam | undefined {
    const file = join(this.directory, id, "team.json");
    try {
      const text = readIfAny(file);
      return text === undefined ? undefined : this.understand(id, file, text);
    } catch (error) {
      this.failed(id, error);
    }
  }
  private understand(id: string, file: string, text: string): SavedTeam | undefined {
    const value = parsed<{ version?: unknown }>(text);
    if (typeof value?.version === "number" && value.version > 1) {
      this.problems.push({ id, error: "더 새로운 Harbor가 만든 팀입니다." });
      return;
    }
    const saved = savedSchema.safeParse(value);
    if (saved.success && saved.data.team.id === id) {
      const { team, own } = saved.data as unknown as SavedTeam;
      return {
        team,
        own: {
          ...freshOwn(),
          ...own,
          members: Object.fromEntries(
            team.members.map((member) => [member.id, { ...freshMember(), ...own.members[member.id] }]),
          ),
        },
      };
    }
    const aside = `${file}.unreadable-${Date.now()}`;
    renameSync(file, aside);
    const issue = saved.error?.issues[0];
    this.problems.push({
      id,
      error: `읽을 수 없어 ${aside} 이름으로 옮겨 두었습니다. ${issue ? `${issue.path.join(".")}: ${issue.message}` : ""}`.trim(),
    });
  }
  remove(id: string) {
    const { folder } = this.files(id);
    // First what makes it a team: half a folder must not come back as one.
    rmSync(join(folder, "team.json"), { force: true });
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }

  /** Conversations of teams that were deleted. The CLIs still list them, and
   * they are none of the user's own. */
  forgotten(): string[] {
    this.forgottenHeld = false;
    try {
      return this.readForgotten(2);
    } catch (error) {
      this.forgottenHeld = true;
      console.warn("The conversations of deleted teams could not be read:", error);
      return [];
    }
  }
  private readForgotten(attempts?: number): string[] {
    const list = parsed<unknown>(readIfAny(join(this.directory, "forgotten.json"), attempts) || "[]");
    return Array.isArray(list) ? list.filter((key): key is string => typeof key === "string") : [];
  }
  forget(keys: string[]) {
    if (!keys.length) return;
    const all = [...new Set([...this.readForgotten(), ...keys])].slice(-FORGOTTEN_MAX);
    replaceFile(join(this.directory, "forgotten.json"), JSON.stringify(all));
  }
}

/* ---- one conductor -------------------------------------------------------- */

/** Older than this, the one that wrote the lock is gone or stuck. */
const LOCK_STALE_MS = 60_000;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Keeps a second Harbor from conducting the same teams. */
export class TeamLock {
  private readonly id = randomUUID();
  private readonly file: string;
  constructor(
    directory: string,
    /** The real time: other programs read it. */
    private readonly clock: () => number = Date.now,
  ) {
    this.file = join(directory, "lock.json");
  }
  private holder() {
    return parsed<{ id: string; pid: number; at: number }>(readIfAny(this.file, 2) || "");
  }
  /** Takes or renews the lock. False: somebody else has it. */
  hold(): boolean {
    const holder = this.holder();
    if (
      holder &&
      holder.id !== this.id &&
      Math.abs(this.clock() - Number(holder.at)) < LOCK_STALE_MS &&
      alive(Number(holder.pid))
    )
      return false;
    replaceFile(this.file, JSON.stringify({ id: this.id, pid: process.pid, at: this.clock() }), 2, false);
    return true;
  }
  release() {
    if (this.holder()?.id === this.id) rmSync(this.file, { force: true });
  }
}

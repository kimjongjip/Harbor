import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { providerName, type AgentProvider } from "../shared/agent-provider.js";
import {
  TEAM_AT_ONCE_MAX,
  TEAM_DUTY_SIZE,
  TEAM_GOAL_SIZE,
  TEAM_JOB_SIZE,
  TEAM_MEMBERS_MAX,
  TEAM_TEXT_SIZE,
  TEAM_TITLE_SIZE,
  TEAMS_TOTAL,
  defaultTeamLimits,
  teamAway,
  teamIsLive,
  teamAccessNames,
  teamPermissionAnswers,
  teamTitle,
  type Team,
  type TeamAccess,
  type TeamAway,
  type TeamChanges,
  type TeamCheck,
  type TeamCode,
  type TeamCodeChange,
  type TeamEvent,
  type TeamEventKind,
  type TeamGathering,
  type TeamInput,
  type TeamMember,
  type TeamMemberInput,
  type TeamMemberState,
  type TeamOpinion,
  type TeamQuestion,
  type TeamStatus,
  type TeamStep,
  type TeamStrength,
  type TeamSummary,
  type TeamTaken,
  type TeamTask,
  type TeamsState,
  type TeamTurn,
} from "../shared/team.js";
import { wellFormed } from "./note-store.js";
import { board, mustText, pushed, roleCard, turnPrompt, whyLabel, type Place } from "./team-cards.js";
import { guardNames, guardRules, heldPart } from "./team-guard.js";
import type { Delivery, LimitReading, TeamsDependencies, TurnEnd, TurnEvent, TurnHandle, TurnInput } from "./team-ports.js";
import {
  AGAIN_MAX,
  BARREN_TURNS,
  CHECK_FAILS,
  CLASHES_MAX,
  DISPUTE_MS,
  DISPUTE_STANCES,
  IDLE_CALLS,
  LATE_CALL_MS,
  LATE_END_MS,
  LATE_TURN_MS,
  LONG_REST_MS,
  LEARN_MS,
  OVERTIME_MAX,
  PING_PONG,
  RETRY_MS,
  REVIEW_ROUNDS,
  START_GAP_MS,
  TURN_MS,
  UNKNOWN_REST_MS,
  VIEW_TURNS,
  against,
  assignments,
  callFor,
  checkDetail,
  circleIn,
  clock,
  criticFor,
  cut,
  editedFile,
  entryText,
  flat,
  gate,
  hears,
  inOrder,
  isGone,
  isInside,
  isOffline,
  isOver,
  isPresent,
  isUnauthorized,
  lateIsOver,
  leaderOf,
  leaderProvider,
  memberNamed,
  modelFor,
  newFigure,
  newName,
  newProvider,
  newsOf,
  notFinished,
  oneLine,
  opinionDetail,
  opinionState,
  outgrown,
  packNews,
  pastOf,
  placeFor,
  restWhy,
  roundFor,
  roundIsOver,
  shownName,
  standstill,
  summarize,
  taskDetail,
  taskId,
  taskOf,
  tightest,
  waitsFor,
  type Call,
  type Gate,
  type Hearing,
} from "./team-rules.js";
import {
  TeamLock,
  TeamStore,
  freshMember,
  freshOwn,
  type Announcement,
  type Finish,
  type Loose,
  type Mail,
  type Own,
  type OwnAnswer,
  type OwnMember,
  type OwnTurn,
  type QuestionAbout,
  type SavedTeam,
  type TeamFiles,
} from "./team-store.js";
import { readCall, taskEnds, toolSpecs, type TeamCall, type TeamCallInput } from "./team-tools.js";

/**
 * The conductor of the teams. It is no AI: it calls the members one turn at a
 * time, delivers what they say, gives every task to one of them, puts their
 * work together, runs the check and watches the limits.
 *
 * How a team survives a crash at any moment: its whole state is one file. What
 * comes in (an event of a turn, a word of the user, the end of a merge)
 * changes the state in memory, together with how far the turn's record was
 * read. What goes out (an answer to a tool, a message, a new turn, a merge)
 * waits until that state is on the disk. So nobody outside ever knows more
 * than the file, and what the file does not know yet comes again. `advance`
 * looks at the state alone and starts whatever should be running and is not.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const TICK_MS = SECOND;
/** Longer without a tick: the computer slept. */
const SLEPT_MS = MINUTE;
/** State that nobody waits for is saved after this long. */
const SAVE_MS = SECOND;
/** What somebody waits for goes out this soon, together with everything else
 * of the same moment. */
const SOON_MS = 20;
const SAVE_GAP_MS = 100;
const LOG_KEPT = 2000;
const LOG_ANSWER = 200;
/** So far back goes the summary for a user who was away. */
const AWAY_KEPT = 20_000;
const STEPS_KEPT = 600;
const TURNS_ANSWER = 200;
/** What an ended team keeps in memory without anybody looking. */
const FORGET_MS = 10 * MINUTE;
const LOCK_MS = 10 * SECOND;
/** After so long without being able to save the user is told. */
const TROUBLE_MS = 10 * SECOND;
/** How often the account is asked what is left, and how long to wait for it. */
const LOOK_MS = 2 * MINUTE;
const LOOK_PATIENCE_MS = 30 * SECOND;
/** After the end of a team its turns may still say their last sentence. */
const LAST_WORDS_MS = 2 * MINUTE;
/** A turn that is followed again first tells what it was handed before. */
const HAND_AGAIN_MS = 3 * SECOND;
const CHECK_MS = HOUR;
const MERGE_RETRY_MS = [10 * SECOND, MINUTE, 5 * MINUTE];
/** A summary travels to every open window: at once when something happened,
 * seldom when only the times and the last sentence moved. */
const TELL_MS = SECOND;
const TELL_QUIET_MS = 10 * SECOND;
const QUIT_MS = 10 * SECOND;
const AWAKE_REST_MS = 6 * HOUR;
const QUIET_MAIL = 60;
const ANSWERS_KEPT = 20;
const KEYS_KEPT = 300;
const TASKS_MAX = 500;
const OPINIONS_MAX = 400;
const CHECKS_MAX = 40;
const QUESTIONS_OPEN = 8;
const SHOWN_SIZE = 45_000;
/** The port Harbor listens on, as index.ts reads it: members leave it alone. */
const PORT = Number(process.env.HARBOR_PORT || process.env.PORT || 4317);

export type TeamAction = "pause" | "resume" | "stop" | "finish";
export type TeamMemberAction = "stop" | "wake" | "dismiss";
export type TeamChange = Pick<TeamInput, "title" | "rules" | "limits" | "check" | "access">;
export type TeamMemberChange = Partial<Pick<TeamMember, "name" | "job" | "duty" | "provider" | "model" | "effort">>;
export type TeamLogQuery = { before?: number; limit?: number; member?: string; task?: string; kinds?: TeamEventKind[] };
export type TeamsBackground = { teams: number; working: number; waiting: number; titles: string[]; keepAwake: boolean };

/** What the user can answer when Harbor itself asks. */
const choices = {
  again: "다시 해 보기",
  direct: "사본 없이 폴더에서 바로 일하기",
  recall: "다시 부르기",
  other: "다른 AI로 바꾸기",
  end: "그만두기",
  accept: "이대로 끝내기",
  repair: "계속 고치기",
  review: "다시 살펴보게 하기",
  search: "계속 찾아보게 하기",
  goOn: "계속하기",
  drop: "뺀다",
  keep: "그대로 둔다",
} as const;
const checkAnswers = { yes: "허용", no: "거절" } as const;
/** What the page says when Harbor could not finish it by itself. */
const CUT_OFF = "내 폴더에 넣다가 Harbor가 꺼져 다 넣지 못했습니다. 결과물에서 다시 넣어 주세요.";
/** The first names, and how many more there are. */
const someNames = (all: string[], shown = 6) => `${all.slice(0, shown).join(", ")}${all.length > shown ? ` 외 ${all.length - shown}개` : ""}`;
const accessWords: Record<TeamAccess, string> = {
  full: "From your next turn on you may run commands.",
  edit: "From your next turn on you may read and change files, but not run commands.",
  read: "You may only read from now on. Results go into messages.",
};
const accessOrder: TeamAccess[] = ["read", "edit", "full"];

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const clean = (text: string | undefined, size: number) => cut(wellFormed(text || ""), size);
const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(value)));

type Answer = string | { text: string; failed: true };
/** For a member that cannot run Git: Harbor left the merge open in its copy. */
const bothVersions = (files: string[]) =>
  `Harbor has put both versions into these files, where they differ between lines with <<<<<<< and >>>>>>>: ${cut(files.join(", "), 1500)}. Write each of them so that both sides keep what they meant, and leave none of these lines.`;
const refuse = (text: string): Answer => ({ text, failed: true });

/** What a team needs from the ones that hold them all. */
type Home = {
  deps: TeamsDependencies;
  now(): number;
  /** Harbor's data folder: members leave it alone. */
  data: string;
  /** Why no turn of this AI may start there right now. */
  held(hostId: string, provider: AgentProvider): "closing" | "updating" | undefined;
  /** Whether a turn of this AI, of any team, runs on a server and began after
   * `since`. */
  runs(hostId: string, provider: AgentProvider, since: number): boolean;
  /** This conversation belongs to a team. */
  owns(hostId: string, provider: AgentProvider, id: string): void;
  changed(): void;
};

/** A turn this Harbor follows. */
type Run = {
  id: string;
  member: string;
  provider: AgentProvider;
  startedAt: number;
  /** Settles when the turn was started or found again. undefined: there is none. */
  opened: Promise<TurnHandle | undefined>;
  open(handle?: TurnHandle): void;
  /** The newest steps, for the page. */
  steps: TeamStep[];
  /** Found again: when to hand over what may not have arrived. */
  handAgainAt?: number;
  /** The server did not answer: when to look again, and how often it was. */
  lookAt?: number;
  misses: number;
};
function newRun(turn: Pick<Run, "id" | "member" | "provider" | "startedAt">, steps: TeamStep[] = []): Run {
  let open!: Run["open"];
  const opened = new Promise<TurnHandle | undefined>((resolve) => (open = resolve));
  return { ...turn, opened, open, steps, misses: 0 };
}

/* ---- one team ---------------------------------------------------------------- */

class Room {
  /** Turns that run, by member. */
  readonly runs = new Map<string, Run>();
  /** Turns that are over, until their files are removed. */
  private readonly past = new Map<string, Run>();
  /** Members whose place is made ready for a turn right now. */
  readonly launching = new Map<string, AgentProvider>();
  /** Harbor conducts this team. Before and after, nothing is changed. */
  private acting = false;
  private pending = false;
  private preparing = false;
  private startedAt = -Infinity;
  private providers: AgentProvider[] = [];
  private shell?: string;
  private readonly merging = new Set<string>();
  private readonly mergeMisses = new Map<string, { count: number; at: number }>();
  /** The code is on its way into the user's folder. */
  taking?: Promise<TeamTaken>;
  private takeAt = 0;
  private checking?: AbortController;
  private checkAt = 0;
  private readonly cleaning = new Map<string, number>();
  private readonly looks = new Map<AgentProvider, { at: number; asking: boolean }>();

  private summary?: { rev: number; value: TeamSummary };
  private recent?: TeamEvent[];
  private known?: Map<string, TeamTurn>;
  private readAt = 0;
  private readonly unsaved = { log: [] as TeamEvent[], steps: new Map<string, TeamStep[]>(), turns: [] as TeamTurn[] };
  private effects: (() => void)[] = [];
  private dirty = false;
  private timer?: ReturnType<typeof setTimeout>;
  private timerAt = 0;
  private savedAt = -Infinity;
  private gap = SAVE_GAP_MS;
  private failingSince?: number;
  /** What the page says while nothing can be saved, and what it said before. */
  private trouble?: { why: string; before?: string };
  /** The last entry that is on the disk. A page sees no more: after a crash
   * the later ones may come back as others. */
  private shown: number;

  constructor(
    private readonly home: Home,
    private readonly files: TeamFiles,
    readonly team: Team,
    readonly own: Own,
  ) {
    this.shown = team.seq;
  }

  private get now() {
    return this.home.now();
  }
  get ref() {
    return { teamId: this.team.id, hostId: this.team.hostId, cwd: this.team.cwd };
  }
  get isEnded() {
    return this.team.status === "done" || this.team.status === "stopped";
  }
  /** Something still goes on, although the team may have ended. */
  get isBusy() {
    return this.runs.size > 0 || this.merging.size > 0 || this.preparing || this.own.loose.some((l) => l.stop);
  }
  private member(id: string | undefined) {
    return this.team.members.find((m) => m.id === id);
  }
  private get leader() {
    return leaderOf(this.team);
  }
  private name(id: string) {
    return shownName(this.team, id);
  }
  private number(letter: string) {
    const next = (this.own.numbers[letter] || 0) + 1;
    this.own.numbers[letter] = next;
    return `${letter}${next}`;
  }

  // -- Saving -----------------------------------------------------------------

  /** Something the page shows has changed. */
  private touch() {
    this.team.rev++;
    this.keep();
    this.home.changed();
  }
  private keep() {
    this.dirty = true;
    this.plan(SAVE_MS);
  }
  /** Does something outside of the team, once the present state is saved. */
  private after(work: () => void) {
    this.effects.push(work);
    this.dirty = true;
    this.plan(SOON_MS);
  }
  private plan(ms: number) {
    const time = performance.now();
    const at = Math.max(time + ms, this.savedAt + this.gap);
    if (!this.acting || (this.timer && at >= this.timerAt)) return;
    clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => this.save(), at - time);
    this.timer.unref?.();
  }
  /** Lines first, then the state that knows them, then what goes out. */
  save(attempts = 1) {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty || !this.acting) return;
    const { files, team, own, unsaved } = this;
    const began = performance.now();
    try {
      files.addLog(unsaved.log);
      unsaved.log = [];
      for (const [turnId, steps] of unsaved.steps) {
        files.addSteps(turnId, steps);
        unsaved.steps.delete(turnId);
      }
      files.addTurns(unsaved.turns);
      unsaved.turns = [];
      files.write({ team, own }, attempts);
    } catch (error) {
      this.failingSince ??= this.now;
      // Another program holds the file for a moment, or the disk is full.
      if (!this.trouble && this.now - this.failingSince > TROUBLE_MS) {
        this.trouble = { why: `저장할 수 없어 멈춰 있습니다: ${messageOf(error)}`, before: team.why };
        team.why = this.trouble.why;
        team.rev++;
        this.home.changed();
        console.warn(`The team ${team.id} cannot be saved:`, error);
      }
      return this.plan(SECOND);
    }
    this.failingSince = undefined;
    this.dirty = false;
    this.shown = team.seq;
    this.savedAt = performance.now();
    // A big team takes longer to write; it must not keep Harbor busy with it.
    this.gap = Math.max(SAVE_GAP_MS, 10 * (this.savedAt - began));
    if (this.trouble) {
      if (team.why === this.trouble.why) team.why = this.trouble.before;
      this.trouble = undefined;
      this.touch();
    }
    for (const work of this.effects.splice(0)) this.guarded(work);
  }
  /** A mistake in one team must not stop Harbor or the other teams. */
  guarded(work: () => void) {
    try {
      work();
    } catch (error) {
      console.warn(`The team ${this.team.id}:`, error);
    }
  }
  /** Looks soon at what is to be done, once for all that happens at a time. */
  private later() {
    if (this.pending) return;
    this.pending = true;
    setImmediate(() => {
      this.pending = false;
      this.guarded(() => this.advance());
    });
  }

  /** Takes the team over as it was saved. Turns may have gone on meanwhile. */
  open() {
    const { team, own } = this;
    this.acting = true;
    const running = team.members.filter((m) => m.turn && own.members[m.id].turn);
    this.files.trim(team.seq, running.map((m) => ({ turnId: m.turn!, steps: own.members[m.id].turn!.steps })));
    this.recent = this.known = undefined;
    // Above every number a page may have seen before a crash.
    team.rev = Math.max(team.rev + 1, this.now);
    for (const m of team.members) {
      const turn = running.includes(m) ? own.members[m.id].turn! : undefined;
      if (!turn && (m.state === "queued" || m.state === "working")) m.state = "asleep";
      if (!turn) continue;
      const run = newRun({ id: m.turn!, member: m.id, provider: turn.provider, startedAt: m.turnStartedAt! }, this.files.steps(m.turn!, 0, STEPS_KEPT));
      run.lookAt = 0;
      this.runs.set(m.id, run);
      if (turn.ended) this.withHandle(run, (handle) => handle.stop());
    }
    if (own.announcements.length) this.after(() => this.announceAll());
    if (!this.isEnded)
      this.home.deps.providers(team.hostId).then(
        (found) => (this.providers = found),
        () => {},
      );
    if (!this.isEnded || running.length) this.keep();
    this.later();
  }
  /** Lets go of the team. Its turns go on without Harbor. */
  close(saving = true) {
    if (saving) this.save(7);
    this.acting = false;
    clearTimeout(this.timer);
    this.checking?.abort();
  }

  // -- The log ----------------------------------------------------------------

  private get log(): TeamEvent[] {
    this.readAt = this.now;
    return (this.recent ??= this.files.entries(Infinity, LOG_KEPT).log);
  }
  private get turnList(): Map<string, TeamTurn> {
    this.readAt = this.now;
    if (!this.known) {
      this.known = this.files.turns();
      // After a crash: one that was written down but never began, and one
      // whose end was not taken over yet and comes again.
      for (const turn of this.known.values()) {
        if (this.member(turn.member)?.turn === turn.id) turn.endedAt = turn.how = undefined;
        else if (!turn.endedAt) this.known.delete(turn.id);
      }
    }
    return this.known;
  }
  private note(entry: Omit<TeamEvent, "seq" | "at">): TeamEvent {
    const { log, team } = this;
    const event: TeamEvent = { seq: ++team.seq, at: this.now, ...entry };
    team.updatedAt = event.at;
    log.push(event);
    if (log.length > LOG_KEPT * 1.2) log.splice(0, log.length - LOG_KEPT);
    this.unsaved.log.push(event);
    this.touch();
    return event;
  }
  private entry(seq: number): TeamEvent | undefined {
    const first = this.log[0]?.seq ?? Infinity;
    return seq >= first ? this.log.find((e) => e.seq === seq) : this.files.entries(seq + 1, 1).log.find((e) => e.seq === seq);
  }
  /** The newest entries that match, oldest first: from memory, then from the
   * disk. `word` stands in every line that can match. */
  private search(before: number, limit: number, match: (e: TeamEvent) => boolean, word?: string) {
    const all = this.log;
    const found: TeamEvent[] = [];
    for (let i = all.length - 1; i >= 0 && found.length <= limit; i--)
      if (all[i].seq < before && match(all[i])) found.push(all[i]);
    if (found.length > limit) return { log: found.slice(0, limit).reverse(), more: true };
    found.reverse();
    const first = Math.min(all[0]?.seq ?? Infinity, before);
    if (first <= 1) return { log: found, more: false };
    const room = limit - found.length;
    const older = this.files.entries(first, room || 1, { word, match });
    return room ? { log: [...older.log, ...found], more: older.more } : { log: found, more: older.log.length > 0 };
  }
  private record(turn: TeamTurn) {
    this.turnList.set(turn.id, turn);
    this.unsaved.turns.push(turn);
    this.keep();
  }
  private step(run: Run, turn: OwnTurn, step: Omit<TeamStep, "n">) {
    const whole: TeamStep = { n: ++turn.steps, ...step };
    run.steps.push(whole);
    if (run.steps.length > STEPS_KEPT * 1.2) run.steps.splice(0, run.steps.length - STEPS_KEPT);
    const waiting = this.unsaved.steps.get(run.id);
    if (waiting) waiting.push(whole);
    else this.unsaved.steps.set(run.id, [whole]);
  }

  // -- Mail -------------------------------------------------------------------

  /** Mail that tells of an entry in the log. */
  private about(event: TeamEvent, text = event.text || ""): Omit<Mail, "id" | "at"> {
    const { seq, who, to, kind, what, ref } = event;
    return { seq, from: who, to, kind, what, ref, text };
  }
  private post(to: TeamMember | undefined, hearing: Hearing, mail: Omit<Mail, "id" | "at">) {
    if (!to || to.state === "left") return;
    const mine = this.own.members[to.id];
    const item: Mail = { id: randomUUID(), at: this.now, ...hears[hearing], ...mail };
    mine.mail.push(item);
    const quiet = mine.mail.filter((m) => !m.wake && !m.push && !m.turn);
    if (quiet.length > QUIET_MAIL) {
      mine.mail.splice(mine.mail.indexOf(quiet[0]), 1);
      mine.missed++;
    }
    if (item.push && to.turn) this.hand(to, item);
    if (item.wake) this.later();
    this.keep();
  }
  private tell(hearing: Hearing, mail: Omit<Mail, "id" | "at">, except: (string | undefined)[] = [mail.from]) {
    for (const m of this.team.members) if (!except.includes(m.id)) this.post(m, hearing, mail);
  }
  /** A word of Harbor to one member, not in the log. */
  private whisper(to: TeamMember | undefined, hearing: Hearing, text: string, more: Partial<Mail> = {}) {
    this.post(to, hearing, { from: "harbor", kind: "note", text, ...more });
  }
  private hand(to: TeamMember, mail: Mail) {
    const { id, allows } = mail;
    const text = pushed(newsOf(this.team, to, mail), to === this.leader);
    if (allows) this.inTurn(to, (handle) => handle.allow(allows));
    this.inTurn(to, (handle) => handle.give(id, text));
  }
  /** Does something with a member's running turn, once the state is saved. */
  private inTurn(m: TeamMember, work: (handle: TurnHandle) => Promise<unknown>) {
    const run = this.runs.get(m.id);
    if (run) this.withHandle(run, work);
  }
  private withHandle(run: Run, work: (handle: TurnHandle) => Promise<unknown>) {
    this.after(() => this.reach(run, work));
  }
  private reach(run: Run, work: (handle: TurnHandle) => Promise<unknown>) {
    void run.opened
      .then((handle) => handle && work(handle))
      .catch((error) => console.warn(`The team ${this.team.id}, turn ${run.id}:`, messageOf(error)));
  }

  // -- Time -------------------------------------------------------------------

  tick(passed: number) {
    const { team, own } = this;
    if (passed > SLEPT_MS) {
      for (const run of this.runs.values()) {
        const { turn } = own.members[run.member];
        if (turn) turn.slept += passed;
      }
    } else if (!this.isEnded) {
      if (team.status === "working") own.awake += passed;
      if (own.late && team.status !== "paused") own.late.spent += passed;
    }
    if (!this.isEnded || this.isBusy || own.loose.length) this.advance();
    else if (!this.dirty && this.now - this.readAt > FORGET_MS) this.recent = this.known = undefined;
  }

  /** Looks at the state and starts whatever should be running and is not. */
  private advance() {
    if (!this.acting) return;
    const { team, own } = this;
    const now = this.now;
    this.followAgain(now);
    this.cleanUp(now);
    this.continueMerges(now);
    this.continueCheck(now);
    this.continueTaking(now);
    if (this.isEnded) return this.lastWords(now);
    if (team.status === "paused" || this.askedAbout("prepare")) return;
    if (team.status === "starting" || own.unready) return this.prepare();

    if (team.limits.until && now >= team.limits.until && !own.late && !own.visit) this.startLate("clock");
    if (lateIsOver(team, own)) return this.endLate();
    if (own.finish?.step === "accepted") this.accept();
    if (this.isEnded) return;
    if (own.barren >= BARREN_TURNS && !own.late && !own.finish) return this.askAboutProgress();
    this.watchGathering();
    this.watchDisputes();
    for (const { task, member } of assignments(team, own, now, (provider) => this.restsLong(provider))) this.give(task, member);

    const sleeping = team.members.filter((m) => !m.turn && !this.launching.has(m.id));
    let calls = inOrder(sleeping.flatMap((m) => callFor(team, own, m, now) || []));
    if (!calls.length && !this.launching.size && standstill(team, own, now) === "idle") {
      if (own.visit) return this.closeAgain();
      const { leader } = this;
      if (!isPresent(leader) || own.members[leader.id].halted) return this.rest("waiting", "리더가 멈춰 있습니다. 말을 걸거나 깨우면 이어서 합니다.");
      if (own.idle >= IDLE_CALLS) return this.askWhatNow();
      calls = [{ member: leader.id, reason: "idle", since: now, rank: 1 }];
    }
    this.startCalls(calls, now);
  }

  private startCalls(calls: Call[], now: number) {
    const { team, own } = this;
    const blocked: { provider: AgentProvider; gate: Gate }[] = [];
    // The turn of a member that was sent away still takes a moment to end.
    const ending = own.loose.filter((loose) => loose.stop).length;
    let free = team.limits.atOnce - this.runs.size - this.launching.size - ending;
    // The leader's last word does not wait for a place.
    if (own.late && calls[0]?.reason === "late") free = Math.max(free, 1);
    let waits = false;
    let updating = false;
    if (now - this.startedAt < START_GAP_MS && now >= this.startedAt) free = 0;
    for (const call of calls) {
      const m = this.member(call.member)!;
      this.setState(m, "queued");
      const held = this.home.held(team.hostId, m.provider);
      if (held) {
        waits = true;
        updating ||= held === "updating";
        continue;
      }
      const may = free > 0 ? this.allowance(m.provider) : undefined;
      if (may && !may.go) {
        blocked.push({ provider: m.provider, gate: may });
        if (this.restsLong(m.provider)) this.workAround(call, m, may);
      } else if (!may || ((may.single || may.blind) && this.home.runs(team.hostId, m.provider, may.single ? 0 : now - LEARN_MS))) waits = true;
      else {
        free = 0;
        this.startedAt = now;
        this.launch(call);
      }
    }
    for (const m of team.members)
      if (m.state === "queued" && !this.launching.has(m.id) && !calls.some((c) => c.member === m.id)) this.setState(m, "asleep");

    if (this.runs.size || this.launching.size || waits)
      return this.rest("working", updating ? "CLI를 업데이트하는 동안 다음 차례를 시작하지 않습니다." : undefined);
    if (blocked.length) {
      const [{ provider, gate }] = blocked.sort((a, b) => a.gate.until! - b.gate.until!);
      // The last word is not worth hours of waiting.
      if (own.late && gate.until! - now > LATE_END_MS) return this.endLate(`${providerName(provider)} 사용 한도에 닿아 리더가 마무리하지 못하고 여기서 멈췄습니다.`);
      // The others can only take over what a leader at work hands them.
      const other = provider === this.leader.provider && this.restsLong(provider) && this.providers.find((p) => this.gateOf(p).go);
      const hint = other ? ` 리더의 AI를 ${providerName(other)}로 바꾸면 지금 이어서 합니다.` : "";
      return this.rest("resting", restWhy(provider, gate, now) + hint, gate.exact ? gate.until : undefined);
    }
    if (standstill(team, own, now) !== "waiting") return this.rest("working");
    const question = team.questions.find((q) => q.state === "open")!;
    this.rest("waiting", `${this.name(question.member)}의 질문에 답하면 이어서 합니다.`);
  }

  /** Whether a turn of this AI may start. undefined: the account is asked first. */
  private allowance(provider: AgentProvider): Gate | undefined {
    const { team, own } = this;
    const { usage } = this.home.deps;
    const now = this.now;
    let look = this.looks.get(provider);
    if (!look || (!look.asking && now - look.at >= LOOK_MS)) {
      const asked = { at: now, asking: true };
      this.looks.set(provider, (look = asked));
      void usage.read(team.hostId, provider).then((reading) => {
        asked.asking = false;
        this.meter(reading);
        this.later();
      });
    }
    const reading = usage.known(team.hostId, provider);
    if (look.asking && now - look.at < LOOK_PATIENCE_MS && (!reading || reading.state === "unknown")) return;
    return this.gateOf(provider);
  }
  /** The same by what is known already. */
  private gateOf(provider: AgentProvider): Gate {
    const { team, own } = this;
    // The leader's last word may come out of what the user keeps.
    const keep = provider === "antigravity" || own.late ? 0 : team.limits.keep[provider];
    return gate(this.home.deps.usage.known(team.hostId, provider), keep, own.rests[provider], this.now);
  }
  /** Whether this AI rests for long while another one could do its work. */
  private restsLong(provider: AgentProvider): boolean {
    const rests = (p: AgentProvider) => {
      const { go, until } = this.gateOf(p);
      return !go && until! - this.now > LONG_REST_MS;
    };
    return this.providers.length > 1 && rests(provider) && this.providers.some((p) => !rests(p));
  }
  /** Somebody is needed whose AI rests for long. */
  private workAround({ reason }: Call, m: TeamMember, { until }: Gate) {
    const { team, own, leader } = this;
    // Whoever waits for its answer goes on without it.
    for (const ask of own.asks.filter((a) => a.to === m.id && !this.restsLong(this.member(a.from)!.provider))) {
      own.asks.splice(own.asks.indexOf(ask), 1);
      const mail = own.members[m.id].mail.find((x) => x.seq === ask.seq && x.question);
      if (mail) mail.question = mail.wake = undefined;
      this.whisper(this.member(ask.from), "answer", `${m.name} cannot answer your question #${ask.seq} now: its AI is at its limit until ${clock(until!, this.now)}. Decide with what you know, or ask somebody else.`);
    }
    // Another critic can judge the result now.
    if (reason === "review") return this.review();
    if (m === leader || own.finish || own.late || leader.provider === m.provider || own.toldOfRest?.[m.provider] === until) return;
    own.toldOfRest = { ...own.toldOfRest, [m.provider]: until };
    const same = team.members.filter((x) => isPresent(x) && x.provider === m.provider);
    const names = same.map((x) => `${x.name}${x.task ? ` (${x.task})` : ""}`).join(", ");
    this.whisper(
      leader,
      "outcome",
      `${providerName(m.provider)} is at its limit until ${clock(until!, this.now)}. Until then these cannot work: ${names}. Work that should not wait so long needs somebody with another AI: \`change_task\` with a new owner, or \`hire\` one. What can wait stays as it is.`,
    );
  }
  private meter(reading: LimitReading) {
    const { provider } = reading;
    const window = tightest(reading, this.now);
    if (provider === "antigravity" || !window || !this.acting) return;
    const left = Math.max(0, Math.round(window.left));
    let usage = this.team.usage.find((u) => u.provider === provider);
    if (!usage) this.team.usage.push((usage = { provider, atStart: left }));
    usage.at = reading.at;
    if (usage.left === left && usage.resetsAt === window.resetsAt) return;
    usage.left = left;
    usage.resetsAt = window.resetsAt;
    this.touch();
  }

  private setState(m: TeamMember, state: TeamMemberState) {
    if (m.state === state) return;
    m.state = state;
    this.touch();
  }
  /** The team works, waits for the user, or rests until a limit is over. */
  private rest(status: "working" | "waiting" | "resting", why?: string, until?: number) {
    const { team } = this;
    if (this.trouble || (team.status === status && team.why === why && team.restUntil === until)) return;
    const before = team.status;
    team.status = status;
    team.why = why;
    team.restUntil = until;
    if (before === status) this.touch();
    else this.note({ kind: "state", who: "harbor", what: status === "working" ? "awake" : status, why });
  }

  // -- The beginning ------------------------------------------------------------

  /** The user's wishes, before anything was done. */
  begin(input: TeamInput, leader: NonNullable<TeamInput["leader"]>, providers: AgentProvider[]) {
    this.providers = providers;
    this.note({ kind: "state", who: "user", what: "started" });
    // The leader does not take a name that the user gave to somebody else.
    const given = (input.members || []).map(({ name = "" }) => ({ name: clean(name, 24) }));
    this.join({ role: "leader", name: newName(given, this.team.id), ...leader }, "user");
    for (const { name, ...member } of input.members || [])
      this.join({ ...member, name: memberNamed(this.team, name || "") ? undefined : name }, "user");
    this.save(7);
  }
  /** Makes the shared copy and the folder for files. Runs again after a crash. */
  private prepare() {
    if (this.preparing) return;
    this.preparing = true;
    const { team, own } = this;
    const { git, shell, usage } = this.home.deps;
    let wanted = false;
    let copying = false;
    const work = async () => {
      team.files = await shell.folder(this.ref);
      wanted = team.copies;
      if (!wanted || !(await git.look(team.hostId, team.cwd))) return;
      copying = true;
      const { missing, ...code } = await git.prepare(this.ref);
      team.code = { ...code, ...(missing.length ? { missing } : {}) };
    };
    void work()
      .then(
        () => {
          // Asked for copies only just now: once more.
          if (!this.acting || this.isEnded || (team.copies && !wanted)) return;
          team.copies = !!team.code;
          for (const m of team.members) {
            const { cwd } = m;
            this.settleIn(m);
            // A conversation belongs to the folder it began in.
            if (own.unready && m.cwd !== cwd) this.beginAnew(own.members[m.id]);
          }
          own.unready = undefined;
          if (team.status === "starting") {
            team.startedAt ??= this.now;
            team.status = "working";
          }
          this.touch();
          for (const provider of ["claude", "codex"] as const)
            if (this.providers.includes(provider)) void usage.read(team.hostId, provider).then((r) => this.meter(r), () => {});
        },
        (error) => {
          if (!this.acting || this.isEnded) return;
          const what = copying ? "팀원이 쓸 사본을 만들지 못했습니다" : "팀을 준비하지 못했습니다";
          this.ask(
            "harbor",
            {
              kind: "question",
              text: `${what}: ${cut(messageOf(error), 600)}`,
              options: [choices.again, ...(copying ? [choices.direct] : []), choices.end],
            },
            { about: "prepare" },
          );
          this.rest("waiting", "준비하지 못해 답을 기다립니다.");
        },
      )
      .finally(() => {
        this.preparing = false;
        this.later();
      });
  }
  /** Where a member works, known once the project was looked at. */
  private settleIn(m: TeamMember) {
    const { team } = this;
    m.place = placeFor(m.role, !!team.code, m.role === "leader" && team.limits.members <= 1);
    m.cwd = m.place === "own" ? "" : m.place === "shared" ? team.code!.shared : team.cwd;
  }
  private join(input: TeamMemberInput & { strength?: TeamStrength }, by: string, text?: string): TeamMember {
    const { team, own } = this;
    const { role, provider, model, effort, strength } = input;
    const m: TeamMember = {
      id: this.number("m"),
      name: clean(input.name, 24) || newName(team.members, team.id),
      role,
      job: clean(input.job, TEAM_JOB_SIZE),
      duty: clean(input.duty, TEAM_DUTY_SIZE),
      provider,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(strength ? { strength } : {}),
      ...newFigure(team.members, team.id),
      state: "asleep",
      place: "project",
      cwd: "",
      turns: 0,
      workedMs: 0,
      tokens: { input: 0, cached: 0, output: 0 },
      joinedAt: this.now,
      addedBy: by,
    };
    team.members.push(m);
    own.members[m.id] = freshMember();
    this.settleIn(m);
    this.note({ kind: "member", who: m.id, what: "joined", text: text || m.duty || m.job || undefined });
    return m;
  }

  // -- A turn begins --------------------------------------------------------------

  private launch(call: Call) {
    const m = this.member(call.member)!;
    this.launching.set(m.id, m.provider);
    void this.placeOf(m)
      .then((ready) => {
        this.launching.delete(m.id);
        if (this.acting) this.beginTurn(call, ready);
      })
      .catch((error) => {
        this.launching.delete(m.id);
        if (this.acting) this.guarded(() => this.placeFailed(m, error));
      })
      .finally(() => this.later());
  }
  /** The place of a member's next turn. When it begins a new task, the others'
   * finished work is brought there first. */
  private async placeOf(m: TeamMember): Promise<{ place: Place; task?: string; note?: string }> {
    const { team, own } = this;
    const { host, git, shell, providers } = this.home.deps;
    const server = host(team.hostId)?.name;
    if (server === undefined) throw new Error("이 팀의 서버가 목록에 없습니다.");
    this.shell ??= await shell.name(team.hostId);
    if (!this.providers.length) this.providers = await providers(team.hostId);
    const mine = own.members[m.id];
    const task = m.task && mine.told !== m.task ? m.task : undefined;
    let note: string | undefined;
    if (m.place === "own") {
      if (!m.cwd || mine.failures) Object.assign(m, await git.copy(this.ref, { id: m.id, name: m.name }));
      if (task) {
        const marked = team.access !== "full";
        // What it began for another task must not get into the result with this one.
        const { state, conflicts = [], aside } = await git.refresh(this.ref, { id: m.id }, marked, mine.left === task ? undefined : `left-${mine.left || m.id}`);
        if (aside) note = this.setAside(mine, task, aside);
        if (state === "conflict")
          note = marked
            ? `The others' finished work changes the same places as yours. ${bothVersions(conflicts)} Do that before anything else.`
            : `Harbor could not bring the others' finished work into your copy. In conflict: ${cut(conflicts.join(", "), 1000)}. Merge ${team.code!.branch} into your copy yourself before you build on it.`;
      }
    }
    return {
      place: {
        cwd: m.cwd,
        shared: team.code?.shared,
        branch: m.branch,
        sharedBranch: team.code?.branch,
        userFolder: team.cwd,
        files: team.files,
        shell: this.shell,
        missing: team.code?.missing,
        server,
        providers: this.providers,
      },
      task,
      note,
    };
  }
  /** What a member had begun is on a branch now; whoever goes on with it is told where. */
  private setAside(mine: OwnMember, next: string, { branch, files }: { branch: string; files: string[] }) {
    const old = taskOf(this.team, mine.left);
    if (old && !isOver(old)) old.detail += `\n\n(What was begun for this is on the branch ${branch}: ${someNames(files)}.)`;
    mine.left = undefined;
    return `Your copy still held changes that are not part of ${next}: ${someNames(files)}. Harbor has moved them to the branch ${branch}${old ? ` (${old.id})` : ""}, so that they do not get into the result with this task. Your copy is now like the shared one.`;
  }
  private placeFailed(m: TeamMember, error: unknown) {
    if (m.turn || !isPresent(m)) return;
    if (isUnauthorized(error)) this.askForServer();
    else if (!isOffline(error)) return this.failedOnce(m, messageOf(error));
    m.warning = "서버에 연결할 수 없어 다시 해 보는 중";
    this.own.members[m.id].retryAt = this.now + MINUTE;
    this.touch();
  }

  /** Writes down that the turn begins, then starts it. */
  private beginTurn(asked: Call, { place, task: brought, note }: { place: Place; task?: string; note?: string }) {
    const { team, own } = this;
    const { deps } = this.home;
    const now = this.now;
    const m = this.member(asked.member)!;
    if (!teamIsLive(team.status) || this.home.held(team.hostId, m.provider)) return;
    const waited = m.wakeAt !== undefined && m.wakeAt <= now ? own.members[m.id].wakeWhy : undefined;
    // While the place was made ready the reason may have changed or gone.
    const call = callFor(team, own, m, now) || (asked.reason === "idle" && standstill(team, own, now) === "idle" ? asked : undefined);
    if (!call) return;
    const mine = own.members[m.id];
    const task = taskOf(team, m.task);
    if (task && mine.told !== task.id && brought !== task.id) return;

    const id = randomUUID();
    const { reason } = call;
    if (outgrown(m, mine, reason)) this.beginAnew(mine);
    // Antigravity has no conversation that lasts longer than a turn.
    const lasts = m.provider !== "antigravity";
    const forgets = !lasts && mine.begun;
    const intro = !mine.begun || forgets;
    if (!mine.begun) mine.session = m.provider === "claude" ? randomUUID() : undefined;
    if (mine.session) this.remember(m.provider, mine.session);
    const round = reason === "gather" ? roundFor(team, own, m) : undefined;
    // The prompt itself holds what the mail of this round says.
    const { news, more } = packNews(team, m, mine.mail.filter((x) => !round || x.kind !== "gather" || x.ref !== round.id));
    const missed = more + mine.missed;
    const work = task?.state === "doing" ? task : undefined;
    const past = mine.retell || forgets ? pastOf(team, m, [...this.turnList.values()], this.log) : "";
    const prompt = turnPrompt({
      team,
      member: m,
      place,
      reason,
      now,
      task: work,
      news,
      ...(missed ? { more: missed } : {}),
      ...(intro ? { digest: this.digest() } : {}),
      ...(intro && (m.role === "leader" || m.role === "critic") ? { context: own.context } : {}),
      ...(round ? { gathering: round, views: this.views(m) } : {}),
      ...(own.visit ? { over: true } : {}),
      ...(waited ? { waited } : {}),
      // With any text here the prompt tells the goal and the team in full.
      ...(intro && reason !== "first" ? { past: past || (mine.retell || forgets ? "You left no words about it. Look at the files." : "Nothing yet: this is your first turn.") } : {}),
      note: flat(
        [
          note,
          mine.cut && reason !== "cut" && "Your last turn was cut off in the middle: look first at what of it is already there.",
          waited && reason !== "time" && `The time you wanted to wait is over too. You waited for: ${waited}`,
          reason === "late" && own.late?.by === "user" && "The user wants the team to end now with what it has.",
        ],
        "\n",
      ),
    });
    // Who waits for somebody and is only asked something may leave its task open.
    const waits =
      waitsFor(team, own, m.wakeAt !== undefined && m.wakeAt <= now ? { ...m, wakeAt: undefined } : m) !== undefined &&
      mine.mail.every((x) => x.wake !== "now" || x.question);
    const must: TurnInput["must"] =
      reason === "review"
        ? { tools: ["verdict"], text: mustText("verdict") }
        : round && round.stage !== "decide"
          ? { tools: ["view"], text: mustText("view", round.id) }
          : work && reason !== "gather" && !waits
            ? { tools: taskEnds, text: mustText("task", work.id) }
            : undefined;

    // All that could go wrong comes before the member counts as being at work.
    const fixed = { card: roleCard(team, m, place), prompt, tools: toolSpecs(team, m), guard: this.guard(m), closed: this.closedTo(m) };

    this.setState(m, "working");
    m.turn = id;
    m.turnStartedAt = m.doingAt = now;
    m.doing = m.warning = m.error = m.waitsFor = undefined;
    if (m.wakeAt !== undefined && m.wakeAt <= now) m.wakeAt = undefined;
    mine.turn = { provider: m.provider, reason, told: mine.told, position: 0, steps: 0, files: [], commands: 0, reads: 0, searches: 0, answers: [], slept: 0 };
    for (const mail of mine.mail) mail.turn = id;
    // The prompt of a gathering or a review leaves the task out.
    if (reason !== "gather" && reason !== "review") mine.told = work?.id;
    else if (mine.told !== work?.id) mine.told = undefined;
    if (work && work.id === mine.told && work.id === mine.left) mine.left = undefined;
    mine.missed = 0;
    mine.halted = mine.retryAt = undefined;
    if (round) own.gathering!.told[m.id] ??= own.awake;
    if (reason === "idle") own.idle++;
    if (reason === "late") own.late!.calls++;
    this.record({ id, member: m.id, why: whyLabel(reason, news, work), ...(work ? { task: work.id } : {}), startedAt: now });

    const run = newRun({ id, member: m.id, provider: m.provider, startedAt: now });
    this.runs.set(m.id, run);
    const until = (own.late ? now : (team.limits.until ?? Infinity)) + LATE_TURN_MS;
    const input: TurnInput = {
      ...this.turnRef(run),
      memberId: m.id,
      cwd: m.cwd,
      ...(m.place === "own" ? { ownCopy: true } : {}),
      ...(m.model ? { model: m.model } : {}),
      ...(m.effort ? { effort: m.effort } : {}),
      access: team.access,
      extraFolders: team.files ? [team.files] : [],
      ...fixed,
      ...(mine.session && lasts ? { session: { id: mine.session, resume: mine.begun } } : {}),
      allowed: [...own.allowed, ...mine.mail.flatMap((mail) => mail.allows ?? [])],
      ...(must ? { must } : {}),
      deadlineAt: Math.max(Math.min(now + TURN_MS, until), now + MINUTE),
    };
    const start = async () => this.follow(run, await deps.turns.start(input, (event, position) => this.hear(run, event, position)));
    this.after(() => void start().catch((error) => this.guarded(() => this.notStarted(run, error))));
    this.touch();
    this.save();
  }
  private turnRef({ id, provider }: { id: string; provider: AgentProvider }) {
    return { teamId: this.team.id, turnId: id, hostId: this.team.hostId, provider };
  }
  private digest() {
    try {
      return this.home.deps.notes?.digest(this.team.hostId, this.team.cwd);
    } catch (error) {
      console.warn("The project's notes could not be read:", messageOf(error));
    }
  }
  private closedTo(m: TeamMember): TurnInput["closed"] {
    const { code } = this.team;
    if (!code || m.place === "project") return [];
    const instead = m.place === "own" ? "Work in your own copy." : "Changes to the project are tasks for members with a copy of their own.";
    return [
      { path: code.repository, why: `This is the user's own folder and the team does not write there. ${instead}` },
      { path: code.shared, why: `This is the shared copy and only Harbor puts work there. ${instead}` },
    ];
  }
  private guard(m: TeamMember) {
    const { code, files, hostId } = this.team;
    const place = {
      cwd: m.cwd,
      copies: m.place !== "project",
      ...(files ? { files } : {}),
      ...(code ? { user: code.repository, branches: code.branch.replace(/[^/]+$/, "") } : {}),
    };
    return this.home.deps.host(hostId)?.kind === "ssh"
      ? guardRules("posix", { ...place, port: 0 })
      : guardRules(process.platform === "win32" ? "windows" : "posix", { ...place, port: PORT, data: this.home.data });
  }
  private remember(provider: AgentProvider, id: string) {
    if (this.own.sessions.some((s) => s.id === id && s.provider === provider)) return;
    this.own.sessions.push({ provider, id });
    this.home.owns(this.team.hostId, provider, id);
  }

  private follow(run: Run, handle: TurnHandle) {
    run.open(handle);
    run.misses = 0;
    if (!this.acting) return;
    this.withdraw("server");
    void handle.ended.then((end) => this.guarded(() => this.ended(run, end)));
  }
  private notStarted(run: Run, error: unknown) {
    // Without an answer it may have begun all the same.
    if (isOffline(error) || isUnauthorized(error)) return this.lookAgain(run, error);
    run.open();
    this.ended(run, { how: "failed", text: "", error: messageOf(error) });
  }
  private lookAgain(run: Run, error: unknown) {
    const m = this.member(run.member);
    if (!this.acting || !m || m.turn !== run.id) return run.open();
    run.lookAt = this.now + Math.min(MINUTE, 5 * SECOND * 2 ** run.misses++);
    m.warning = "서버와 연결이 끊겨 다시 잇는 중";
    if (isUnauthorized(error)) this.askForServer();
  }
  /** Turns that an earlier Harbor began, or whose server did not answer. */
  private followAgain(now: number) {
    const { own } = this;
    for (const run of [...this.runs.values()]) {
      const m = this.member(run.member)!;
      const mine = own.members[run.member];
      if (run.handAgainAt !== undefined && now >= run.handAgainAt) {
        run.handAgainAt = undefined;
        for (const mail of mine.mail) if (mail.push && !mail.turn) this.hand(m, mail);
      }
      if (run.lookAt === undefined || now < run.lookAt) continue;
      run.lookAt = undefined;
      const { position } = mine.turn!;
      const look = async () => {
        const handle = await this.home.deps.turns.attach(this.turnRef(run), position, (event, at) => this.hear(run, event, at));
        if (!this.acting || m.turn !== run.id) return run.open(handle);
        if (handle) {
          m.warning = undefined;
          run.handAgainAt = this.now + HAND_AGAIN_MS;
          this.follow(run, handle);
          for (const answer of mine.turn!.answers) if (!answer.sent) this.sendAnswer(run, answer);
          return;
        }
        run.open();
        // Nothing was ever heard of it: Harbor was closed before it began.
        if (!position) this.undo(run, m, mine);
        else this.ended(run, { how: "lost", text: "" });
      };
      void look().catch((error) => this.guarded(() => this.lookAgain(run, error)));
    }
  }
  /** As if the turn had not been tried. */
  private undo(run: Run, m: TeamMember, mine: OwnMember) {
    this.runs.delete(m.id);
    this.turnList.delete(run.id);
    for (const mail of mine.mail) if (mail.turn === run.id) mail.turn = undefined;
    this.uncount(m, mine, mine.turn!);
    mine.turn = m.turn = m.turnStartedAt = m.warning = undefined;
    this.setState(m, "asleep");
    this.later();
  }
  /** Nothing happened in this turn: what called for it calls again. */
  private uncount(m: TeamMember, mine: OwnMember, { reason, told }: OwnTurn) {
    const { own } = this;
    mine.told = told;
    if (reason === "time") m.wakeAt = this.now;
    if (reason === "idle") own.idle--;
    if (reason === "late" && own.late) own.late.calls--;
  }

  // -- A turn goes on ----------------------------------------------------------------

  /** Everything a turn reports comes through here. The position is taken over
   * together with what the event changed, so an event counts exactly once. */
  private hear(run: Run, event: TurnEvent, position: number) {
    const m = this.member(run.member);
    const mine = this.own.members[run.member];
    if (!this.acting || !m || m.turn !== run.id || !mine.turn) return;
    this.guarded(() => this.take(run, m, mine, mine.turn!, event));
    if (mine.turn) mine.turn.position = position;
    this.keep();
  }
  private take(run: Run, m: TeamMember, mine: OwnMember, turn: OwnTurn, event: TurnEvent) {
    m.doingAt = this.now;
    m.warning = event.kind === "warning" ? cut(event.text, 300) : undefined;
    switch (event.kind) {
      case "session":
        // Another AI may have taken over while this turn ran.
        if (turn.provider === m.provider) mine.session = event.id;
        return this.remember(turn.provider, event.id);
      case "doing":
        m.doing = cut(event.text, 160);
        return;
      case "step": {
        const { step } = event;
        this.step(run, turn, step);
        if (step.kind === "command") turn.commands++;
        else if (step.kind === "read") turn.reads++;
        else if (step.kind === "search" || step.kind === "web") turn.searches++;
        else if (step.kind === "edit" && step.ok !== false && !turn.files.includes(editedFile(step.text)))
          turn.files.push(editedFile(step.text));
        return;
      }
      case "tokens":
        turn.tokens = event.tokens;
        turn.size = event.size ?? turn.size;
        return;
      case "limits": {
        const { usage } = this.home.deps;
        usage.observe(event.reading);
        return this.meter(usage.known(this.team.hostId, turn.provider) || event.reading);
      }
      case "given":
        for (const mail of mine.mail) if (event.ids.includes(mail.id) && !mail.turn) this.given(run, m, turn, mail);
        return;
      case "held":
        return this.held(m, mine, event);
      case "call":
        return this.called(run, m, mine, turn, event);
    }
  }
  /** A message reached the member in the middle of its turn. */
  private given(run: Run, m: TeamMember, turn: OwnTurn, mail: Mail) {
    const { gathering, awake } = this.own;
    mail.turn = run.id;
    if (mail.kind === "gather" && mail.ref === gathering?.id) gathering!.told[m.id] ??= awake;
    const text = oneLine(mail.text, 300);
    const entry = mail.seq === undefined ? undefined : this.entry(mail.seq);
    this.step(run, turn, { at: this.now, kind: "message", text: `${this.name(mail.from)}: ${text}`, ...(entry ? { entry } : text.endsWith("…") ? { detail: mail.text } : {}) });
  }
  private called(run: Run, m: TeamMember, mine: OwnMember, turn: OwnTurn, { id, tool, args }: Extract<TurnEvent, { kind: "call" }>) {
    let answer: OwnAnswer | undefined = turn.answers.find((a) => a.id === id);
    if (!answer) {
      const read = readCall(this.team, m, tool, args);
      let said: Answer;
      try {
        said = "problem" in read ? refuse(read.problem) : this.carry(m, mine, read.call);
      } catch (error) {
        console.warn(`The team ${this.team.id}, ${tool}:`, error);
        said = refuse(`Harbor could not carry this out: ${messageOf(error)}`);
      }
      answer = { id, ...(typeof said === "string" ? { text: said } : said) };
      // What only shows something can be asked for again.
      if (tool !== "board" && tool !== "read") {
        turn.answers.push(answer);
        if (turn.answers.length > ANSWERS_KEPT) turn.answers.shift();
      }
      this.later();
    }
    this.sendAnswer(run, answer);
  }
  private sendAnswer(run: Run, answer: OwnAnswer) {
    this.withHandle(run, async (handle) => {
      await handle.reply(answer.id, answer.text, answer.failed);
      answer.sent = true;
    });
  }

  /** A command was held back: the user decides about it. */
  private held(m: TeamMember, mine: OwnMember, { command, rule }: Extract<TurnEvent, { kind: "held" }>) {
    const { team, own } = this;
    if (own.allowed.includes(command) || mine.mail.some((mail) => mail.allows === command)) return this.letThrough(m, command);
    const asked = team.questions.filter((q) => q.kind === "permission" && q.member === m.id && q.detail === command).at(-1);
    if (asked?.state === "open") return;
    if (asked?.state === "answered" && asked.answer !== teamPermissionAnswers[0])
      return this.whisper(m, "outcome", `The user refused this command before: \`${cut(command, 600)}\`. Go on without it.`);
    const part = heldPart(command, this.guard(m).filter((one) => one.id === rule));
    // A copy begins with the user's folder as it was.
    const sent = m.place !== "project" && (rule === "push" || rule === "github") ? team.code?.uncommitted || [] : [];
    this.ask(
      m.id,
      {
        kind: "permission",
        text: `이 명령을 실행해도 될까요? (${guardNames[rule] || "위험할 수 있는 명령"})${sent.length ? `\n시작할 때 커밋하지 않았던 내 파일도 함께 올라갑니다: ${someNames(sent)}` : ""}`,
        detail: command,
        ...(part ? { part } : {}),
        options: [...teamPermissionAnswers],
      },
      { about: "held", rule },
    );
  }
  private letThrough(m: TeamMember, command: string) {
    const text = `The user allowed the command that was held back. Run it again exactly as before if you still need it: \`${cut(command, 2000)}\``;
    this.whisper(m, "outcome", text, { allows: command });
  }

  // -- A turn ends -----------------------------------------------------------------------

  private ended(run: Run, end: TurnEnd) {
    const m = this.member(run.member);
    const mine = this.own.members[run.member];
    if (!this.acting || !m || m.turn !== run.id || !mine.turn) return;
    this.runs.delete(m.id);
    this.past.set(run.id, run);
    this.settle(m, mine, mine.turn, end);
    this.later();
  }
  private settle(m: TeamMember, mine: OwnMember, turn: OwnTurn, end: TurnEnd) {
    const { team, own } = this;
    const now = this.now;
    const id = m.turn!;
    const task = taskOf(team, m.task);
    const ms = Math.max(0, now - m.turnStartedAt! - turn.slept);
    const did = { files: turn.files.length, commands: turn.commands, reads: turn.reads, searches: turn.searches };
    this.record({
      member: m.id,
      why: "",
      startedAt: m.turnStartedAt!,
      ...this.turnList.get(id),
      id,
      endedAt: now,
      how: end.how,
      ...(end.text ? { text: clean(end.text, 600) } : {}),
      ...(end.error ? { error: cut(end.error, 600) } : {}),
      did,
      ...(turn.tokens ? { tokens: turn.tokens } : {}),
    });
    m.turns++;
    m.workedMs += ms;
    for (const key of ["input", "cached", "output"] as const) m.tokens[key] += turn.tokens?.[key] || 0;
    m.turn = m.turnStartedAt = m.doing = m.warning = mine.turn = undefined;
    m.lastAt = now;
    m.state = "asleep";
    own.loose.push({ turnId: id, member: m.id, provider: turn.provider, position: turn.position });
    // One that only looked whether its training is over counts little, and so
    // does saying what one thinks: a large team needs many turns for that.
    own.barren += turn.reason === "time" || turn.reason === "gather" ? 0.25 : 1;
    if (did.files) this.cameOut(m.id);
    if (m.place === "project" && turn.files.some(isInside)) own.changed = true;
    const about = { turn: id, ...(task ? { task: task.id } : {}), ms, did };
    const worked = end.how === "done" || turn.steps > 0 || turn.answers.length > 0;
    if (worked && turn.provider === m.provider && (mine.session || m.provider === "antigravity")) {
      mine.begun = true;
      mine.retell = undefined;
      mine.size = turn.size ?? mine.size;
      // Another AI or another folder came in between.
    } else if (worked) mine.retell = true;

    if (end.how === "done") {
      mine.failures = 0;
      mine.cut = mine.overtime = undefined;
      m.last = clean(end.text, 400) || undefined;
      if (m.role === "leader" && m.last) team.line = m.last;
      this.note({ kind: "turn", who: m.id, what: "over", ...(m.last ? { text: m.last } : {}), ...about });
      const inside = turn.files.filter(isInside);
      if (!m.task && inside.length && this.askedByUser(m, turn, id)) this.done(m, { result: m.last || "", files: inside });
      for (const ask of own.asks) if (ask.to === m.id && mine.mail.some((x) => x.turn === id && x.seq === ask.seq)) ask.told = true;
      mine.mail = mine.mail.filter((mail) => mail.turn !== id);
      this.turnDone(m, mine, turn.reason);
    } else this.notDone(m, mine, turn, end, worked, (why) => this.note({ kind: "turn", who: m.id, what: "cut", why, ...about }));
    // However it ended meanwhile.
    if (turn.ended === "user") this.halt(m);
    this.touch();
  }
  /** The user stopped this member: it sleeps until somebody speaks to it. */
  private halt(m: TeamMember) {
    const { own, leader } = this;
    own.members[m.id].halted = true;
    m.wakeAt = undefined;
    // The user is asked who judges the result. The leader has no part in that.
    if (own.finish?.step === "review" && own.finish.critic === m.id) return this.nextCritic(m, true);
    if (m !== leader) this.whisper(leader, "report", `The user stopped the turn of ${m.name}${m.task ? ` on ${m.task}` : ""}. It sleeps until somebody asks it something.`);
  }
  /** What it was told counts as not read, and its work goes on another time. */
  private notDone(m: TeamMember, mine: OwnMember, turn: OwnTurn, end: TurnEnd, worked: boolean, cutOff: (why: string) => void) {
    const { own } = this;
    // What it answered before that is not asked again.
    mine.mail = mine.mail.filter((x) => !(x.turn && x.question && x.wake === "now" && !own.asks.some((a) => a.seq === x.seq && a.to === m.id)));
    for (const mail of mine.mail.filter((x) => x.turn)) {
      mail.turn = undefined;
      // Else the same message would start the turn that the user stopped.
      if (turn.ended === "user") mail.wake = undefined;
    }
    if (worked) mine.cut = true;
    else this.uncount(m, mine, turn);
    const name = providerName(turn.provider);
    switch (end.how) {
      case "stopped":
        if (turn.ended === "team") return;
        if (turn.ended === "quit") return cutOff("Harbor를 닫으면서 멈춤");
        if (turn.ended === "rights") return cutOff("할 수 있는 일이 바뀌어 새 차례로 이어서 함");
        if (turn.ended === "user") return cutOff("내가 멈춤");
        cutOff("너무 오래 걸려 끊고 다음 차례에 이어서 함");
        return this.ranOver(m, mine);
      case "lost":
        cutOff(end.error || "돌던 프로그램이 없어짐");
        return this.failedOnce(m, end.error || "돌던 프로그램이 자꾸 없어집니다.", true);
      case "limit": {
        const exact = !!end.resetsAt && end.resetsAt > this.now;
        own.rests[turn.provider] = { until: exact ? end.resetsAt! : this.now + UNKNOWN_REST_MS, exact };
        return cutOff(`${name} 사용 한도에 닿음`);
      }
      case "login":
        cutOff("로그인이 필요함");
        mine.locked = true;
        return this.giveUp(m, `${name} 로그인이 필요합니다.`);
      default: {
        const error = end.error || "이유를 알 수 없이 끝났습니다.";
        const gone = isGone(end.error);
        cutOff(cut(error, 400));
        // The last try is made in a new conversation: the old one may be what
        // does not work any more, for example because it is too long.
        if (gone || (!worked && mine.failures === RETRY_MS.length - 1)) this.beginAnew(mine);
        return this.failedOnce(m, error, gone);
      }
    }
  }
  /** A turn ran until it was cut off. One that hangs would do so for days. */
  private ranOver(m: TeamMember, mine: OwnMember) {
    mine.overtime = (mine.overtime || 0) + 1;
    if (mine.overtime < OVERTIME_MAX) return;
    mine.overtime = undefined;
    const why = `차례가 ${OVERTIME_MAX}번 연달아 ${TURN_MS / HOUR}시간을 넘겨 끊었습니다.`;
    const task = taskOf(this.team, m.task);
    if (task?.state === "doing" && m !== this.leader) this.block(m, task, why);
    else this.giveUp(m, why);
  }
  /** The member goes on in a new conversation and is told what it did before. */
  private beginAnew(mine: OwnMember) {
    if (mine.begun) mine.retell = true;
    mine.begun = false;
    mine.session = mine.told = mine.size = undefined;
  }

  /** After an answer: what of the member's part is still open. */
  private turnDone(m: TeamMember, mine: OwnMember, reason: Call["reason"]) {
    const { team, own } = this;
    if (roundFor(team, own, m) && own.gathering!.told[m.id] !== undefined) own.gathering!.turns[m.id] = (own.gathering!.turns[m.id] || 0) + 1;
    const { finish } = own;
    const waits = waitsFor(team, own, m);
    if (reason === "review" && finish?.step === "review" && finish.critic === m.id && (finish.tries += waits ? 0.25 : 1) >= 2) this.nextCritic(m);
    m.waitsFor = waits === "harbor" ? undefined : waits;
    const task = taskOf(team, m.task);
    if (task?.state === "doing") {
      if (waits) mine.again = 0;
      else if (reason !== "gather" && reason !== "review" && ++mine.again >= AGAIN_MAX)
        this.block(m, task, `${AGAIN_MAX}번 불렀지만 끝내지 못했습니다.${m.last ? ` 마지막 말: ${m.last}` : ""}`);
    }
    for (const ask of own.asks.filter((a) => a.to === m.id && a.told)) {
      // It may need something itself before it can answer.
      if (waits && waits !== ask.from) continue;
      const entry = this.entry(ask.seq);
      if (++ask.tries >= 2 || !entry) {
        own.asks.splice(own.asks.indexOf(ask), 1);
        this.whisper(this.member(ask.from), "answer", `${m.name} did not answer your question #${ask.seq}. Decide with what you know, or ask somebody else.`);
      } else this.post(m, "question", { ...this.about(entry, `(You have not answered this yet.) ${entry.text}`), question: true });
    }
  }

  /** A failed turn is tried again after a pause, and at last the member is
   * given up. `atOnce`: the first try needs no pause. */
  private failedOnce(m: TeamMember, error: string, atOnce = false) {
    const mine = this.own.members[m.id];
    const pauses = atOnce ? [0, ...RETRY_MS] : RETRY_MS;
    if (mine.failures >= pauses.length) return this.giveUp(m, error);
    mine.retryAt = this.now + pauses[mine.failures++];
    m.error = cut(error, 400);
    this.touch();
  }
  private giveUp(m: TeamMember, error: string) {
    const { leader } = this;
    m.state = "failed";
    m.error = cut(error, 400);
    m.waitsFor = undefined;
    const entry = this.note({ kind: "member", who: m.id, what: "failed", why: m.error });
    const { task } = m;
    this.letGo(m, "팀원이 멈춤");
    if (this.own.members[m.id].locked) this.askForLogin(m.provider);
    else if (m === leader) {
      const other = this.providers.some((p) => p !== m.provider);
      this.ask(
        "harbor",
        {
          kind: "question",
          text: `리더(${m.name})를 부를 수 없습니다: ${m.error} 어떻게 할까요?`,
          options: [choices.recall, ...(other ? [choices.other] : []), choices.end],
        },
        { about: "leader" },
      );
    }
    if (m !== leader) this.post(leader, "report", this.about(entry, `cannot work any more: ${m.error}${task ? ` ${task} is open again.` : ""}`));
  }
  /** What a member had in hand goes back when it leaves or fails. */
  private letGo(m: TeamMember, why: string) {
    const { team, own } = this;
    const task = taskOf(team, m.task);
    if (task?.state === "doing") this.handBack(m, task, why);
    for (const other of team.tasks) if (other.state === "open" && other.owner === m.id) other.owner = undefined;
    m.wakeAt = undefined;
    for (const ask of own.asks)
      if (ask.to === m.id) this.whisper(this.member(ask.from), "answer", `${m.name} cannot answer your question #${ask.seq} any more. Decide with what you know, or ask somebody else.`);
    own.asks = own.asks.filter((a) => a.to !== m.id && a.from !== m.id);
    if (own.finish?.step === "review" && own.finish.critic === m.id) this.nextCritic(m);
    this.later();
  }
  /** The member has no task any more, and nothing to wait for with it. */
  private emptyHands(m: TeamMember) {
    m.task = m.wakeAt = undefined;
    if (m.waitsFor === "time") m.waitsFor = undefined;
  }
  /** The same, but its task was not finished: what it began for it stays in
   * its copy until it gets another one. */
  private leave(m: TeamMember, task: TeamTask) {
    if (m.place === "own" && this.own.members[m.id].told === task.id) this.own.members[m.id].left = task.id;
    this.emptyHands(m);
  }
  private handBack(m: TeamMember, task: TeamTask, why: string) {
    task.state = "open";
    task.owner = task.startedAt = undefined;
    this.leave(m, task);
    // Whoever gets it next should know that part of it may be there.
    if (m.place === "own" && m.cwd && !task.detail.includes(m.cwd))
      task.detail += `\n\n(${m.name} worked on this before and did not finish. Part of it may be in its copy: ${m.cwd})`;
    this.note({ kind: "task", who: m.id, what: "reopened", ref: task.id, task: task.id, why });
  }

  /** Something came out of the work. */
  private cameOut(member?: string) {
    const { own } = this;
    own.barren = 0;
    for (const pair of Object.keys(own.pairs)) if (!member || pair.split(" ").includes(member)) delete own.pairs[pair];
  }

  // -- Tasks -----------------------------------------------------------------------------

  private give(task: TeamTask, m: TeamMember) {
    const { team, own } = this;
    const mine = own.members[m.id];
    task.state = "doing";
    task.owner = m.id;
    task.startedAt = this.now;
    task.why = undefined;
    m.task = task.id;
    mine.again = 0;
    mine.clashes = mine.told = undefined;
    own.idle = 0;
    if (team.phase === "plan") team.phase = "work";
    this.note({ kind: "task", who: m.id, what: "started", ref: task.id, task: task.id, text: task.title });
  }
  private block(m: TeamMember, task: TeamTask, why: string) {
    task.state = "blocked";
    task.why = why;
    this.leave(m, task);
    const entry = this.note({ kind: "task", who: m.id, what: "blocked", ref: task.id, task: task.id, why });
    if (m === this.leader) return;
    const others = this.team.members.some((x) => x.turn && x !== m && x !== this.leader);
    this.post(this.leader, others ? "report" : "outcome", this.about(entry, `is blocked on "${task.title}": ${why}`));
  }
  private finishTask(task: TeamTask) {
    const { team, leader } = this;
    const m = this.member(task.owner);
    const now = this.now;
    const { id, title, result = "", files = [] } = task;
    task.state = "done";
    task.endedAt = now;
    if (m?.task === id) m.task = m.wakeAt = m.waitsFor = undefined;
    const entry = this.note({ kind: "task", who: task.owner || "harbor", what: "done", ref: id, task: id, text: result, ...(files.length ? { files } : {}) });
    const text = `finished "${title}": ${result}${files.length ? ` Files: ${files.join(", ")}` : ""}`;
    this.tell("news", this.about(entry, cut(text, 1200)), [task.owner, leader.id]);
    if (m !== leader) this.post(leader, "report", this.about(entry, text));
    this.cameOut();
    this.announce({
      kind: "record",
      entry: {
        ...this.ref,
        title: team.title,
        taskId: id,
        ask: title,
        result,
        outcome: "done",
        provider: m?.provider || leader.provider,
        startedAt: task.startedAt ?? now,
        endedAt: now,
        files,
      },
    });
    this.later();
  }

  /** Finished work goes into the shared copy once the turn that made it is over. */
  private continueMerges(now: number) {
    const { team, own } = this;
    for (const task of team.tasks) {
      if (task.state !== "merging" || this.merging.has(task.id)) continue;
      const m = this.member(task.owner)!;
      const misses = this.mergeMisses.get(task.id);
      if (m.turn || own.loose.some((l) => l.stop && l.member === m.id) || (misses && misses.at > now)) continue;
      this.merging.add(task.id);
      const deliver = async () => {
        const { state, files, conflicts = [], left = [] } = await this.home.deps.git.deliver(this.ref, { id: m.id, name: m.name }, `${task.id} ${task.title}`);
        if (!this.acting) return;
        this.mergeMisses.delete(task.id);
        if (left.length) this.leftOut(m, task, left);
        if (state === "conflict") {
          // Who cannot run Git gets both versions into its files.
          if (team.access !== "full") await this.home.deps.git.refresh(this.ref, { id: m.id }, true);
          return this.acting ? this.conflict(m, task, conflicts) : undefined;
        }
        if (state === "merged") {
          own.changed = true;
          if (team.code) team.code.mergedAt = this.now;
          this.note({ kind: "merge", who: m.id, what: "merged", ref: task.id, task: task.id, files: files.slice(0, 200).map((f) => f.path) });
        }
        this.finishTask(task);
      };
      const failed = (error: unknown) => {
        if (!this.acting) return;
        const { count = 0 } = misses || {};
        if (count >= MERGE_RETRY_MS.length && !isOffline(error)) {
          this.mergeMisses.delete(task.id);
          return this.block(m, task, cut(`합치지 못했습니다: ${messageOf(error).replace(/^합치지 못했습니다\. ?/, "")}`, 600));
        }
        this.mergeMisses.set(task.id, { count: count + 1, at: this.now + (MERGE_RETRY_MS[count] ?? 5 * MINUTE) });
      };
      void deliver()
        .catch((error) => this.guarded(() => failed(error)))
        .finally(() => {
          this.merging.delete(task.id);
          this.later();
        });
    }
  }
  private conflict(m: TeamMember, task: TeamTask, files: string[]) {
    const { team } = this;
    const entry = this.note({ kind: "merge", who: m.id, what: "conflict", ref: task.id, task: task.id, files: files.slice(0, 200) });
    if (this.isEnded) {
      task.state = "blocked";
      task.why = "다른 일과 부딪혀 합치지 못했습니다.";
      m.task = undefined;
      return;
    }
    if (!isPresent(m)) return this.handBack(m, task, "다른 일과 부딪힘");
    const mine = this.own.members[m.id];
    mine.clashes = (mine.clashes ?? 0) + 1;
    if (mine.clashes >= CLASHES_MAX)
      return this.block(m, task, `${CLASHES_MAX}번 합치려 했지만 다른 일과 계속 부딪혔습니다: ${someNames(files)}`);
    task.state = "doing";
    const how =
      team.access === "full"
        ? `In conflict: ${cut(files.join(", "), 1500)}. In your copy run \`git merge ${team.code?.branch}\`, solve the conflicts so that both sides keep what they meant, test again, and call \`done\` again.`
        : `${bothVersions(files)} Then call \`done\` again.`;
    this.post(m, "outcome", {
      ...this.about(entry),
      from: "harbor",
      text: `Your work for ${task.id} does not fit with what the others finished meanwhile. ${how}`,
    });
  }

  // -- The check and the end --------------------------------------------------------------

  private startCheck(by: string, final = false) {
    const { team } = this;
    const id = this.number("C");
    team.checks.push({ id, command: team.check!, by, ...(final ? { final } : {}), startedAt: this.now });
    if (team.checks.length > CHECKS_MAX) team.checks.shift();
    this.touch();
    this.later();
    return id;
  }
  /** Checks run one after another, and again when Harbor was closed meanwhile. */
  private continueCheck(now: number) {
    const { team } = this;
    const check = team.checks.find((c) => c.endedAt === undefined);
    if (!check || this.checking || now < this.checkAt) return;
    const stop = (this.checking = new AbortController());
    check.startedAt = now;
    const run = async () => {
      const cwd = team.code?.shared || team.cwd;
      try {
        return await this.home.deps.shell.run({ hostId: team.hostId, cwd, command: check.command, timeoutMs: CHECK_MS }, stop.signal);
      } catch (error) {
        if (isOffline(error)) return;
        return { code: null, tail: messageOf(error), ms: this.now - now };
      }
    };
    this.after(() =>
      void run().then((outcome) => {
        this.checking = undefined;
        if (!this.acting || check.endedAt !== undefined) return;
        if (outcome) this.guarded(() => this.checked(check, outcome));
        else this.checkAt = this.now + MINUTE;
        this.later();
      }),
    );
  }
  private checked(check: TeamCheck, { code, tail, ms }: { code: number | null; tail: string; ms: number }) {
    const { own, leader } = this;
    const { id, command, by } = check;
    check.endedAt = this.now;
    check.code = code;
    check.tail = wellFormed(tail).slice(-4000);
    const passed = code === 0;
    const entry = this.note({ kind: "check", who: "harbor", what: passed ? "passed" : "failed", ref: id, text: command, code, ms });
    if (passed) {
      own.fails = undefined;
      this.cameOut();
    }
    const outcome = passed ? "The check passed" : code === null ? "The check did not end by itself" : `The check failed with code ${code}`;
    const text = `${outcome}: \`${command}\`${passed ? "" : `\nLast output:\n${check.tail || "(none)"}`}`;
    if (own.finish?.step === "check" && own.finish.check === id) {
      own.finish.checked = passed;
      // Without time to repair it the user gets the result as it is.
      if (passed || own.late) return this.review();
      own.fails = (own.fails || 0) + 1;
      this.sendBack("검사를 통과하지 못함");
      this.post(leader, "outcome", this.about(entry, `${text}\nSo the team is not finished: put it right, then \`finish\` again.`));
      // The check may be what is wrong, and then no repair helps.
      if (own.fails >= CHECK_FAILS) this.askAboutProgress(check);
      return;
    }
    this.post(this.member(by), "outcome", this.about(entry, text));
    if (!passed && by !== leader.id) this.post(leader, "outcome", this.about(entry, text));
  }

  private finish(m: TeamMember, { result, files = [], unchecked }: TeamCallInput<"finish">): Answer {
    const { team, own } = this;
    if (own.finish) return "The result is being checked already. End your turn; you are told how it ends.";
    const problem = own.late ? undefined : notFinished(team);
    if (problem) return refuse(problem);
    if (!team.check && own.changed && !unchecked && !own.hinted && !own.late) {
      own.hinted = true;
      return refuse(
        "Files were changed, but no check is agreed. Is there a command that shows whether the work is right (tests, a build, a script)? Then `set_check` first. If none makes sense, call `finish` again and say why in `unchecked`.",
      );
    }
    if (own.late) for (const x of team.members) if (x !== m) this.stopTurn(x, "team");
    this.workAgain();
    own.finish = { step: "check", text: result, files, at: this.now, tries: 0, silent: [] };
    own.idle = 0;
    // The critic reads it there.
    team.result = { text: result, files, at: this.now };
    this.note({ kind: "finish", who: m.id, what: "proposed", text: result, why: unchecked, ...(files.length ? { files } : {}) });
    if (!team.check) {
      this.review();
      return own.finish?.critic ? `${this.name(own.finish.critic)} looks for faults now. End your turn; you are told how it ends.` : "The team is finished. End your turn.";
    }
    team.phase = "check";
    own.finish.check = this.startCheck(m.id, true);
    return `Harbor runs the check now (${own.finish.check}).${own.late ? "" : " If it passes, a member that did none of the work looks for faults."} End your turn; you are told how it ends.`;
  }
  /** Somebody who did none of the work looks for faults in the result. */
  private review() {
    const { team, own } = this;
    const finish = own.finish!;
    if (own.late) return this.accept();
    team.phase = "review";
    finish.step = "review";
    finish.tries = 0;
    const cannot = team.members.flatMap((m) => (own.members[m.id].halted || this.restsLong(m.provider) ? [m.id] : []));
    finish.critic = criticFor(team, [...finish.silent, ...cannot], own.critic)?.id;
    if (!finish.critic) {
      const failed = finish.silent.map((id) => this.member(id)!.provider);
      const able = this.providers.filter((p) => !this.restsLong(p));
      const fresh = able.filter((p) => !failed.includes(p));
      const provider = newProvider(team, fresh.length ? fresh : able, "critic") || this.leader.provider;
      const duty = "Look for what is wrong with the finished result before the user finds it.";
      finish.critic = this.join({ role: "critic", provider, job: "결과 반박", duty }, "harbor", "Harbor가 부름").id;
    }
    own.critic = finish.critic;
    this.touch();
    this.later();
  }
  /** A critic gave no verdict: another one tries, then the user decides. At
   * once when the user `stopped` the critic. */
  private nextCritic(m: TeamMember, stopped = false) {
    const finish = this.own.finish!;
    finish.silent.push(m.id);
    if (!stopped && finish.silent.length < 2) return this.review();
    finish.step = "ask";
    const text = stopped
      ? `결과를 살펴보던 ${m.name}의 차례를 멈췄습니다. 어떻게 할까요?`
      : "결과를 살펴볼 팀원이 두 번이나 판단을 내리지 못했습니다. 어떻게 할까요?";
    this.ask("harbor", { kind: "question", text, options: [choices.accept, choices.review, choices.end] }, { about: "review" });
  }
  /** The critic goes on with the result that the user was asked about. */
  private reviewOn(m: TeamMember) {
    const finish = this.own.finish!;
    this.revive(m);
    Object.assign(finish, { step: "review", critic: m.id, tries: 0, silent: [] } satisfies Partial<Finish>);
    this.withdraw("review");
    this.touch();
    this.later();
  }
  /** Whether the user is asked because this critic gave no verdict. */
  private wasCritic(m: TeamMember | undefined): boolean {
    const { finish } = this.own;
    return !!m && isPresent(m) && finish?.step === "ask" && finish.critic === m.id && !!this.askedAbout("review");
  }
  private verdict(m: TeamMember, { pass, text, objections = [] }: TeamCallInput<"verdict">): Answer {
    const { own } = this;
    const { finish } = own;
    if (finish?.step !== "review" || finish.critic !== m.id)
      return refuse("There is no result to judge right now. Use `say` or `offer` for what you found.");
    const whole = flat([text, ...objections.map((o) => `- ${o}`)], "\n");
    const entry = this.note({ kind: "verdict", who: m.id, what: pass ? "pass" : "back", text: whole });
    if (pass) {
      finish.reviewed = true;
      this.accept();
      return "Noted: the result holds and the team is finished. End your turn.";
    }
    finish.objections = objections.length ? objections : [text];
    if (++own.rounds < REVIEW_ROUNDS) {
      this.sendBack();
      this.post(
        this.leader,
        "outcome",
        this.about(entry, `The result does not hold yet. ${whole}\nMake tasks of what is right about it, say why about the rest, then \`finish\` again.`),
      );
    } else {
      finish.step = "ask";
      this.ask(
        "harbor",
        {
          kind: "question",
          text: `${m.name}의 판단으로 결과가 ${own.rounds}번 되돌아왔습니다. 남은 지적: ${finish.objections.map((o) => cut(o, 300)).join(" / ")}`,
          options: [choices.accept, choices.repair],
        },
        { about: "rounds" },
      );
    }
    return "Noted. The leader gets your objections. End your turn.";
  }
  /** Not finished after all. */
  private sendBack(why?: string) {
    const { team, own } = this;
    own.finish = undefined;
    team.result = own.result;
    team.phase = "work";
    this.note({ kind: "finish", who: "harbor", what: "back", why });
  }
  /** The user changed what the result is judged by. */
  private judgeAnew(why: string, mail: Omit<Mail, "id" | "at">) {
    const { team, own } = this;
    const final = team.checks.find((c) => c.id === own.finish?.check);
    if (final && final.endedAt === undefined) {
      if (team.checks.find((c) => c.endedAt === undefined) === final) this.checking?.abort();
      final.endedAt = this.now;
      final.code = null;
    }
    this.withdraw("rounds", "review");
    this.sendBack(why);
    this.post(this.leader, "outcome", { ...mail, text: `${mail.text}\nSo the result was not accepted yet: see what this means for it, then \`finish\` again.` });
  }
  /** The result stands. What the user wrote meanwhile comes before the end. */
  private accept() {
    if (!this.unread()) return this.complete();
    this.own.finish!.step = "accepted";
  }
  /** How many things the user said that nobody has read. */
  private unread() {
    const { team, own } = this;
    return team.members.flatMap((m) => (isPresent(m) ? own.members[m.id].mail.filter((x) => x.from === "user" && x.wake === "now") : [])).length;
  }
  private complete() {
    const { team, own } = this;
    const { text, files, checked, reviewed = false, objections } = own.finish!;
    own.finish = undefined;
    own.result = team.result = {
      text,
      files,
      at: this.now,
      ...(checked === undefined ? {} : { checked }),
      reviewed,
      ...(objections?.length ? { objections } : {}),
    };
    this.note({ kind: "finish", who: "harbor", what: "accepted" });
    for (const task of team.tasks)
      if (!isOver(task) && task.state !== "merging") {
        task.state = "dropped";
        task.why ||= "팀이 끝날 때까지 하지 않았습니다.";
        task.endedAt = this.now;
      }
    this.end("done");
    this.announce({ kind: "conclude", text, ...(files[0] ? { file: files[0] } : {}) });
  }

  private leftOut(m: TeamMember, task: TeamTask, left: NonNullable<Delivery["left"]>) {
    this.note({ kind: "merge", who: m.id, what: "left", ref: task.id, task: task.id, files: left.slice(0, 200).map((f) => f.path) });
    const big = left.flatMap((f) => (f.why === "big" ? [f.path] : []));
    if (big.length)
      this.whisper(m, "outcome", `Too big to go along with ${task.id}, so nobody but you has ${big.length > 1 ? "them" : "it"}: ${someNames(big)}. Put what others need into the team's files folder and tell them the path.`);
  }

  /** Nothing is open any more. */
  private closeAs(status: "done" | "stopped", why: string | undefined, now: number) {
    const { team, own } = this;
    team.status = status;
    team.why = why;
    team.restUntil = undefined;
    team.endedAt = now;
    own.visit = own.late = own.finish = own.gathering = undefined;
    own.gatherings = [];
    own.asks = [];
    for (const g of team.gatherings)
      if (g.stage !== "over") {
        g.stage = "over";
        g.endedAt = now;
      }
    for (const q of team.questions) if (q.state === "open") this.drop(q, q.member !== "harbor");
    this.checking?.abort();
    for (const c of team.checks)
      if (c.endedAt === undefined) {
        c.endedAt = now;
        c.code = null;
      }
    for (const m of team.members) {
      m.wakeAt = m.waitsFor = undefined;
      if (m.state === "queued") m.state = "asleep";
      const task = taskOf(team, m.task);
      if (task?.state === "merging") continue;
      // Still its own, should the team go on some day.
      if (task?.state === "doing") task.state = "open";
      m.task = own.members[m.id].told = undefined;
    }
    this.touch();
  }
  /** The user's word to a finished team is answered, and nothing came of it. */
  private closeAgain() {
    const { status, why, endedAt, phase } = this.own.visit!;
    this.closeAs(status, why, endedAt);
    this.team.phase = phase;
  }
  /** Something came of it: the team works again. */
  private workAgain() {
    if (!this.own.visit) return;
    this.own.visit = undefined;
    this.note({ kind: "state", who: "user", what: "resumed" });
  }
  /** The team is over, with a result or without one. */
  private end(status: "done" | "stopped", why?: string) {
    const { team } = this;
    const now = this.now;
    this.closeAs(status, why, now);
    const { seq } = this.note({ kind: "state", who: status === "stopped" && !why ? "user" : "harbor", what: status, why });
    // The user knows of what they stopped themselves.
    if (status === "done" || why) this.announce({ kind: "notify", what: status, ref: String(seq) });
    this.announce({
      kind: "record",
      entry: {
        ...this.ref,
        title: team.title,
        taskId: "team",
        ask: oneLine(team.goal, 400),
        result: team.result?.text || team.line || "",
        outcome: status === "done" ? "done" : team.tasks.some((t) => t.state === "done") ? "partial" : "failed",
        provider: this.leader.provider,
        startedAt: team.startedAt ?? team.createdAt,
        endedAt: now,
        files: team.result?.files || [],
      },
    });
  }
  /** Turns that still run after the end get some time for their last sentence. */
  private lastWords(now: number) {
    if (now - (this.team.endedAt ?? now) >= LAST_WORDS_MS) for (const m of this.team.members) this.stopTurn(m, "team");
  }
  private stopTurn(m: TeamMember, by: NonNullable<OwnTurn["ended"]>) {
    const { turn } = this.own.members[m.id];
    if (!turn || turn.ended) return;
    turn.ended = by;
    this.touch();
    // At once: a disk that is full must not keep the CLIs at work.
    const run = this.runs.get(m.id);
    if (run) this.reach(run, (handle) => handle.stop());
  }
  /** Harbor is about to be closed, and nothing may go on without it. */
  interrupt() {
    for (const m of this.team.members) this.stopTurn(m, "quit");
  }

  /** Time is over, by the clock or because the user wants an end now. */
  private startLate(by: "clock" | "user") {
    const { team, own } = this;
    own.late = { spent: 0, by, calls: 0 };
    team.phase = "wrap";
    this.note({ kind: "note", who: by === "user" ? "user" : "harbor", text: by === "user" ? "지금까지 한 것으로 마무리하기로 함" : "정한 시각이 되어 지금까지 한 것으로 마무리함" });
    for (const m of team.members)
      if (m.turn)
        this.whisper(
          m,
          "said",
          m === this.leader
            ? "The time is over: nothing new is started. Bring together what there is and call `finish` in this turn: what was reached, where it is, what is missing."
            : `The time is over. Bring what you have into a state that works and hand it in with \`done\` within ${LATE_CALL_MS / MINUTE} minutes; say what is missing.`,
        );
    // What was being judged is what there is.
    if (own.finish && own.finish.step !== "check") {
      const critic = own.finish.step === "review" && this.member(own.finish.critic);
      if (critic) this.stopTurn(critic, "team");
      this.accept();
    }
    // The end needs the leader, also when the user had stopped it before.
    own.members[this.leader.id].halted = undefined;
    this.later();
  }
  private endLate(why = this.own.late!.by === "user" ? "리더가 마무리하지 못해 여기서 멈췄습니다." : "정한 시각이 되어 멈췄습니다.") {
    const { team, own } = this;
    if (own.finish) return this.complete();
    // Nobody wrote a result: what the tasks brought says the most.
    const done = team.tasks.filter((t) => t.state === "done").map((t) => `- ${t.title}${t.result ? `: ${oneLine(t.result, 300)}` : ""}`);
    const text = flat([team.line, done.length > 0 && `끝난 일:\n${done.join("\n")}`], "\n\n");
    if (text) team.result ??= { text, files: [], at: this.now, reviewed: false };
    const unread = this.unread();
    this.stop(unread ? `${why} 내가 한 말 ${unread}개는 아무도 읽지 못했습니다.` : why);
  }
  /** Ends the team without a result. `why` is missing when the user did it. */
  private stop(why?: string) {
    for (const m of this.team.members) this.stopTurn(m, "team");
    this.end("stopped", why);
  }

  /** Tells the rest of Harbor. It is written down first: said twice after a
   * crash is better than not at all. */
  private announce(what: Announcement) {
    this.own.announcements.push(what);
    if (this.own.announcements.length === 1) this.after(() => this.announceAll());
  }
  private announceAll() {
    const { team, own } = this;
    const { notify, record, notes } = this.home.deps;
    const { id, title, hostId, cwd } = team;
    for (const one of own.announcements.splice(0))
      this.guarded(() => {
        if (one.kind === "notify") notify?.({ id, title }, one.what, one.ref);
        else if (one.kind === "record") record?.(one.entry);
        else notes?.conclude({ id, title, hostId, cwd }, one.text, one.file);
      });
    this.keep();
  }

  /** Removes what turns left on the disk. One that nobody waits for any more
   * is stopped first. */
  private cleanUp(now: number) {
    for (const loose of this.own.loose) {
      if ((this.cleaning.get(loose.turnId) ?? 0) > now) continue;
      this.cleaning.set(loose.turnId, Infinity);
      this.after(() => void this.cleanUpOne(loose));
    }
  }
  private async cleanUpOne(loose: Loose) {
    const { turnId, provider, position, stop } = loose;
    try {
      const handle =
        (await this.past.get(turnId)?.opened) || (await this.home.deps.turns.attach(this.turnRef({ id: turnId, provider }), position, () => {}));
      if (handle && stop) {
        await handle.stop();
        await handle.ended;
      }
      await handle?.cleanup();
    } catch {
      // The server is away, or a program still holds a file.
      this.cleaning.set(turnId, this.now + MINUTE);
      return;
    }
    this.past.delete(turnId);
    this.cleaning.delete(turnId);
    this.own.loose = this.own.loose.filter((one) => one !== loose);
    this.keep();
    if (stop) this.later();
  }

  // -- Gatherings ----------------------------------------------------------------------------

  private callTogether({ topic, by, members }: Own["gatherings"][number]): TeamGathering | undefined {
    const { team, own } = this;
    const here = members.filter((id) => isPresent(this.member(id)!));
    if (!here.length) return;
    const g: TeamGathering = { id: this.number("G"), topic, by, members: here, stage: "first", ready: [], at: this.now };
    team.gatherings.push(g);
    own.gathering = { id: g.id, since: own.awake, told: {}, turns: {}, views: [], answers: [] };
    const entry = this.note({ kind: "gather", who: by, what: "called", ref: g.id, text: topic });
    for (const id of here)
      this.post(
        this.member(id),
        "gathering",
        this.about(
          entry,
          `calls you to ${g.id}: ${topic}\nThink about it on your own; you see the others' answers when all are in. At the next good point call \`view\` with id ${g.id}: what you think and why, and under \`ideas\` each idea worth deciding on. Then go on with your work.`,
        ),
      );
    this.later();
    return g;
  }
  /** What was said in the running gathering, short enough for a prompt. */
  private views(reader: TeamMember): { name: string; text: string }[] {
    const { views, answers } = this.own.gathering!;
    const size = Math.max(600, Math.floor(24000 / Math.max(1, views.length + answers.length)));
    const said = (list: typeof views, id: string, before = "") => list.filter((v) => v.member === id).map((v) => before + cut(v.text, size));
    return [...new Set([...views, ...answers].map((v) => v.member))].map((id) => ({
      name: this.name(id) + (id === reader.id ? " (you)" : ""),
      text: [...said(views, id), ...said(answers, id, "In the second round: ")].join("\n"),
    }));
  }
  private watchGathering() {
    const { team, own } = this;
    const round = own.gathering;
    if (!round) {
      const next = !own.late && !own.finish && own.gatherings.shift();
      if (next) this.callTogether(next);
      return;
    }
    const g = team.gatherings.find((x) => x.id === round.id)!;
    if (g.stage === "decide") {
      if (round.turns[g.by] >= VIEW_TURNS) return this.endGathering(g, "harbor");
      // The one who called it is gone, was stopped or rests: somebody has to decide.
      const able = (m: TeamMember) => isPresent(m) && !own.members[m.id].halted && (!!m.turn || !this.restsLong(m.provider));
      if (able(this.member(g.by)!) || !able(this.leader)) return;
      g.by = this.leader.id;
      return this.nextRound(g, "decide");
    }
    // Nobody waits hours or days for one voice.
    for (const m of team.members) if (g.members.includes(m.id) && !m.turn && this.restsLong(m.provider)) round.turns[m.id] = VIEW_TURNS;
    if (!roundIsOver(team, g, round, own.awake)) return;
    if (round.views.length) return this.nextRound(g, g.stage === "first" && round.views.length > 1 ? "answer" : "decide");
    this.whisper(this.member(g.by), "answer", `Nobody answered in ${g.id}. Decide without it.`);
    this.endGathering(g, "harbor");
  }
  private nextRound(g: TeamGathering, stage: "answer" | "decide") {
    const round = this.own.gathering!;
    g.stage = stage;
    g.ready = [];
    round.since = this.own.awake;
    round.told = {};
    round.turns = {};
    // Who said nothing in the first round is not waited for in the second.
    const silent = stage === "answer" ? g.members.filter((id) => !round.views.some((v) => v.member === id)) : [];
    for (const id of silent) round.turns[id] = VIEW_TURNS;
    const entry = this.note({ kind: "gather", who: "harbor", what: stage === "answer" ? "answers" : "deciding", ref: g.id });
    const text =
      stage === "answer"
        ? `Everybody has answered in ${g.id}. See with \`read\` ${g.id} what they think, then answer them: where is somebody wrong, and how can one see it? Use \`stance\` on single opinions, then call \`view\` once more with id ${g.id}.`
        : `${g.id}, which you called, is complete. See with \`read\` ${g.id} what was said, \`decide\` every open opinion of it and say why, then \`conclude\` ${g.id} with what follows from it.`;
    for (const id of stage === "answer" ? g.members : [g.by]) if (!silent.includes(id)) this.post(this.member(id), "gathering", this.about(entry, text));
    this.later();
  }
  private endGathering(g: TeamGathering, who: string, conclusion?: string) {
    g.stage = "over";
    g.ready = [];
    g.endedAt = this.now;
    g.conclusion = conclusion;
    this.own.gathering = undefined;
    const entry = this.note({ kind: "gather", who, what: "over", ref: g.id, text: conclusion || "결론 없이 끝남" });
    this.tell("news", this.about(entry, `ended ${g.id} (${oneLine(g.topic, 200)}): ${conclusion || "without a conclusion"}`));
    if (conclusion) this.cameOut();
    this.later();
  }
  private gather(m: TeamMember, { topic, members }: TeamCallInput<"gather">): Answer {
    const { team, own } = this;
    if (own.late) return refuse("The time is over: nothing new is started.");
    if (own.finish) return refuse("The result is being checked right now. Wait for the outcome.");
    const running = team.gatherings.find((g) => g.stage !== "over");
    if (running?.topic === topic) return `${running.id} is about this already.`;
    if (own.gatherings.some((g) => g.topic === topic)) return "This gathering waits for its turn already.";
    const who = members ? members.map((name) => memberNamed(team, name)) : team.members.filter((x) => x !== m && isPresent(x));
    const missing = who.findIndex((x) => !x || !isPresent(x));
    if (missing >= 0) return this.nobody(members![missing]);
    const ids = [...new Set(who.map((x) => x!.id))];
    if (!ids.length) return refuse("There is nobody else to call. `hire` members first.");
    own.idle = 0;
    if (running) {
      own.gatherings.push({ topic, by: m.id, members: ids });
      return `${running.id} is still going on. Yours begins right after it.`;
    }
    const { id } = this.callTogether({ topic, by: m.id, members: ids })!;
    return `${id} has begun with ${ids.map((x) => this.name(x)).join(", ")}. ${ids.includes(m.id) ? "You take part: give your own answer with `view` now. " : ""}You are called when everybody has answered. Go on with something else or end your turn.`;
  }
  private view(m: TeamMember, { id, text, ideas = [] }: TeamCallInput<"view">): Answer {
    const { team, own } = this;
    const g = team.gatherings.find((x) => x.id === id);
    if (!g) return refuse(`There is no ${id}.`);
    if (own.gathering?.id !== id) return refuse(`${id} is over. Use \`say\` or \`offer\`.`);
    if (g.stage === "decide") return refuse(`The answers of ${id} are complete; ${this.name(g.by)} is deciding. Use \`stance\` or \`say\`.`);
    if (!g.members.includes(m.id)) return refuse(`You were not called to ${id}. Use \`say\` or \`offer\`.`);
    const said = g.stage === "first" ? own.gathering.views : own.gathering.answers;
    if (said.some((v) => v.member === m.id && v.text === text)) return "That was said already.";
    said.push({ member: m.id, text });
    this.note({ kind: "say", who: m.id, to: "all", what: g.stage, ref: id, text });
    const made = ideas.filter((x) => !team.opinions.some((o) => o.by === m.id && o.text === x.text)).map((x) => this.offer(m, x, id).id);
    if (!g.ready.includes(m.id)) g.ready.push(m.id);
    this.later();
    return `Noted.${made.length ? ` Your ideas: ${made.join(", ")}.` : ""} ${g.stage === "first" ? "You see the others' answers when all are in." : "Thank you, that was your part."}`;
  }

  // -- Opinions ----------------------------------------------------------------------------------

  /** In the first round of a gathering nobody sees what the others think. */
  private isHidden(m: TeamMember, by: string, gathering: string | undefined) {
    return by !== m.id && this.team.gatherings.some((g) => g.id === gathering && g.stage === "first");
  }
  private opinionFor(m: TeamMember, id: string) {
    const opinion = this.team.opinions.find((o) => o.id === id);
    return opinion && !this.isHidden(m, opinion.by, opinion.gathering) ? opinion : undefined;
  }
  private offer(m: TeamMember, said: Pick<TeamOpinion, "title" | "text" | "reason" | "task">, gathering?: string): TeamOpinion {
    const { team } = this;
    const { text, reason, task } = said;
    const opinion: TeamOpinion = { id: this.number("O"), ...said, ...(gathering ? { gathering } : {}), by: m.id, at: this.now, state: "open", stances: [] };
    team.opinions.push(opinion);
    if (team.opinions.length > OPINIONS_MAX) {
      const old = team.opinions.findIndex((o) => o.state === "dropped" || o.state === "kept");
      team.opinions.splice(Math.max(0, old), 1);
    }
    const entry = this.note({ kind: "opinion", who: m.id, what: "offered", ref: opinion.id, text, why: reason, ...(task ? { task } : {}) });
    if (!gathering) this.tell("news", this.about(entry, `offers: ${text}${reason ? ` Because: ${cut(reason, 600)}` : ""}`));
    return opinion;
  }
  private stance(m: TeamMember, { id, stance, text }: TeamCallInput<"stance">): Answer {
    const { team, own } = this;
    const opinion = this.opinionFor(m, id);
    if (!opinion) return refuse(`There is no ${id}.`);
    if (opinion.state === "kept" || opinion.state === "dropped")
      return refuse(`${id} is decided already (${opinion.state}). If you know something new, \`offer\` it as an opinion of its own.`);
    if (opinion.by === m.id && stance !== "changed")
      return refuse(`${id} is your own. To answer an objection use \`say\`. If you changed your mind, use stance "changed", or \`decide\` to drop it.`);
    if (opinion.stances.some((s) => s.member === m.id && s.stance === stance && s.text === text)) return "That was said already.";
    opinion.stances.push({ member: m.id, stance, text, at: this.now });
    opinion.state = opinionState(opinion.by, opinion.stances);
    if (opinion.state === "disputed") own.disputes[id] ??= { since: own.awake };
    else delete own.disputes[id];
    const entry = this.note({ kind: "opinion", who: m.id, what: stance, ref: id, text });
    const words = { for: "is for it", against: "objects", changed: "has changed its mind" }[stance];
    const mail = this.about(entry, `${words}: ${text} (${id}: ${opinion.title || oneLine(opinion.text, 200)})`);
    for (const x of team.members) if (x !== m) this.post(x, x.id === opinion.by && stance !== "for" ? "mine" : "news", mail);
    this.later();
    return `Noted. ${id} is ${opinion.state === "disputed" ? "disputed; the leader decides" : "open"}.`;
  }
  private decideAs(m: TeamMember, { id, keep, why }: TeamCallInput<"decide">): Answer {
    const opinion = this.opinionFor(m, id);
    if (!opinion) return refuse(`There is no ${id}.`);
    const called = this.team.gatherings.some((g) => g.id === opinion.gathering && g.by === m.id);
    if (m !== this.leader && !called) {
      if (opinion.by !== m.id) return refuse("The leader decides opinions. Use `stance` to say what you think.");
      if (keep) return refuse("You may drop your own opinion, but not keep it: that is for the leader.");
    }
    const state = keep ? "kept" : "dropped";
    if (opinion.decidedBy === "user" && opinion.state !== state) return refuse(`The user has decided ${id}: ${opinion.state}.`);
    if (opinion.state === state) return `${id} is ${state} already.`;
    this.decided(opinion, m.id, keep, why);
    this.own.idle = 0;
    return `${id} is ${state}. Everybody is told.`;
  }
  private decided(opinion: TeamOpinion, by: string, keep: boolean, why: string) {
    opinion.state = keep ? "kept" : "dropped";
    opinion.decidedBy = by;
    opinion.decidedAt = this.now;
    opinion.decision = why || undefined;
    delete this.own.disputes[opinion.id];
    const entry = this.note({ kind: "opinion", who: by, what: opinion.state, ref: opinion.id, text: opinion.text, ...(why ? { why } : {}) });
    const mail = this.about(entry, `${keep ? "It is decided: " : "Dropped: "}${opinion.title || opinion.text}${why ? ` Reason: ${why}` : ""}`);
    const touched = [opinion.by, ...against(opinion.by, opinion.stances)];
    for (const m of this.team.members) if (m.id !== by) this.post(m, touched.includes(m.id) ? "mine" : "news", mail);
    this.cameOut();
  }
  private watchDisputes() {
    const { team, own } = this;
    for (const [id, dispute] of Object.entries(own.disputes)) {
      const opinion = team.opinions.find((o) => o.id === id);
      if (!opinion) delete own.disputes[id];
      // One of the running gathering is decided there.
      if (!opinion || dispute.told || opinion.gathering === (own.gathering?.id ?? "")) continue;
      if (own.awake - dispute.since < DISPUTE_MS && opinion.stances.length < DISPUTE_STANCES) continue;
      dispute.told = true;
      this.whisper(
        this.leader,
        "report",
        `${id} is still disputed after ${opinion.stances.length} statements: ${opinion.title || oneLine(opinion.text, 300)} Decide it by what was shown, or make a task that finds out.`,
        { kind: "opinion", ref: id },
      );
    }
  }

  // -- Questions to the user ------------------------------------------------------------------------

  /** `who`: a member's id, or "harbor". `about`: what Harbor does with the answer. */
  private ask(who: string, q: Pick<TeamQuestion, "kind" | "text" | "detail" | "part" | "options">, about?: QuestionAbout): TeamQuestion {
    const { team, own } = this;
    const task = this.member(who)?.task;
    const question: TeamQuestion = { id: this.number("Q"), member: who, ...q, ...(task ? { task } : {}), state: "open", at: this.now };
    team.questions.push(question);
    if (about) own.asked[question.id] = about;
    this.note({ kind: "question", who, what: q.kind === "permission" ? "held" : "asked", ref: question.id, text: q.text, ...(q.detail ? { why: q.part || cut(q.detail, 2000) } : {}) });
    this.announce({ kind: "notify", what: "question", ref: question.id });
    return question;
  }
  private askedAbout(about: QuestionAbout["about"], provider?: AgentProvider) {
    return Object.values(this.own.asked).some((q) => q.about === about && (q.about !== "login" || q.provider === provider));
  }
  private drop(question: TeamQuestion, unanswered = false) {
    const { id, member, text, detail, part } = question;
    question.state = "gone";
    if (unanswered) question.unanswered = true;
    delete this.own.asked[id];
    this.note({ kind: "question", who: member, what: unanswered ? "unanswered" : "gone", ref: id, text, ...(detail ? { why: part || cut(detail, 2000) } : {}) });
  }
  private takeBack(m: TeamMember, id: string): Answer {
    const question = this.team.questions.find((q) => q.id === id);
    if (!question) return refuse(`There is no ${id}.`);
    if (question.state !== "open") return `${id} is ${question.state === "answered" ? "answered" : "taken back"} already.`;
    if (question.member === "harbor") return refuse(`Harbor asked ${id} itself and needs the answer.`);
    if (question.member !== m.id && m !== this.leader) return refuse(`${this.name(question.member)} asked ${id}. Only the leader takes back what others asked.`);
    this.drop(question);
    if (question.member !== m.id) this.whisper(this.member(question.member)!, "outcome", `${m.name} took back your question ${id} to the user (${cut(question.part || question.detail || question.text, 300)}). Do not wait for an answer.`);
    this.later();
    return `${id} is taken back; the user is no longer asked.`;
  }
  /** What a question was about has settled itself. */
  private withdraw(...abouts: QuestionAbout["about"][]) {
    for (const q of this.team.questions) if (q.state === "open" && abouts.includes(this.own.asked[q.id]?.about)) this.drop(q);
  }
  private askForServer() {
    if (this.askedAbout("server")) return;
    const text = "서버에 로그인할 수 없습니다. 서버 목록에서 비밀번호를 넣어 다시 연결해 주세요. 연결되면 이어서 합니다.";
    this.ask("harbor", { kind: "question", text, options: [choices.again] }, { about: "server" });
  }
  private askForLogin(provider: AgentProvider) {
    if (this.askedAbout("login", provider)) return;
    const name = providerName(provider);
    const text = `${name} 로그인이 필요합니다. 이 서버의 터미널에서 로그인한 뒤 눌러 주세요.`;
    this.ask("harbor", { kind: "question", text, options: [choices.again] }, { about: "login", provider });
  }
  private askWhatNow() {
    const { line } = this.team;
    const text = `팀이 더 할 일을 찾지 못하고 있습니다.${line ? ` 리더의 마지막 말: ${oneLine(line, 300)}` : ""} 어떻게 할까요?`;
    this.ask("harbor", { kind: "question", text, options: [choices.accept, choices.search] }, { about: "idle" });
    this.later();
  }
  /** `check`: it is what keeps the team from finishing. */
  private askAboutProgress(check?: TeamCheck) {
    const { team, own } = this;
    own.barren = 0;
    own.fails = undefined;
    const last = team.tasks.filter((t) => t.state === "done").at(-1);
    const text = check
      ? `마무리하는 검사(${cut(check.command, 200)})가 ${CHECK_FAILS}번 연달아 통과하지 못했습니다. 계속할까요?`
      : `차례가 ${BARREN_TURNS}번 지나는 동안 끝난 일도, 정해진 것도, 바뀐 파일도 없습니다.${last ? ` 마지막으로 끝난 일은 ${last.id} ${last.title}입니다.` : ""} 계속할까요?`;
    this.ask("harbor", { kind: "question", text, options: [choices.goOn, choices.accept, choices.end] }, { about: "barren" });
    this.pause("harbor", check ? "검사를 계속 통과하지 못해 멈추고 물어봅니다." : "진전이 없어 멈추고 물어봅니다.");
  }
  private pause(who: string, why?: string) {
    const { team } = this;
    team.status = "paused";
    team.why = why;
    team.restUntil = undefined;
    for (const m of team.members) if (m.state === "queued") m.state = "asleep";
    this.note({ kind: "state", who, what: "paused", why });
  }

  // -- What a member does with its tools ----------------------------------------------------------------

  private carry(m: TeamMember, mine: OwnMember, call: TeamCall): Answer {
    const { team, own } = this;
    if (call.tool === "board") return board(team, m);
    if (call.tool === "read") return this.show(m, call.input.ref);
    if (this.isEnded) return refuse("The team is finished. Nothing more is carried out: end your turn.");
    switch (call.tool) {
      case "say":
        return this.say(m, call.input);
      case "ask":
        return this.askMember(m, call.input);
      case "reply":
        return this.reply(m, call.input);
      case "offer": {
        const known = team.opinions.find((o) => o.by === m.id && o.text === call.input.text);
        if (known) return `The team has this already: ${known.id}.`;
        const g = team.gatherings.find((x) => x.stage === "first" && x.members.includes(m.id));
        const { id } = this.offer(m, call.input, g?.id);
        return `This is ${id} now.${g ? ` It belongs to ${g.id}; the others see it when everybody has answered.` : ""}`;
      }
      case "stance":
        return this.stance(m, call.input);
      case "decide":
        return this.decideAs(m, call.input);
      case "add_tasks":
        return this.addTasks(m, call.input);
      case "change_task":
        return this.changeTaskAs(m, call.input);
      case "drop_task": {
        const task = taskOf(team, call.input.id);
        if (!task) return refuse(`There is no ${call.input.id}.`);
        if (task.state === "dropped") return `${task.id} is off the list already.`;
        if (task.state === "done" || task.state === "merging") return refuse(`${task.id} is finished already.`);
        if (task.by === "user" && !own.late) return this.askToDrop(m, task, call.input.why);
        this.dropTask(task, m.id, call.input.why);
        return `${task.id} is off the list. Tasks that waited for it can start now.`;
      }
      case "done":
        return this.done(m, call.input);
      case "blocked": {
        const task = taskOf(team, m.task);
        if (task?.state !== "doing") return refuse("You have no task in hand.");
        this.block(m, task, flat([call.input.why, call.input.needs && `Needed: ${call.input.needs}`], "\n"));
        own.idle = 0;
        return `${task.id} is marked as blocked and the leader decides about it. End your turn.`;
      }
      case "gather":
        return this.gather(m, call.input);
      case "view":
        return this.view(m, call.input);
      case "conclude": {
        const g = team.gatherings.find((x) => x.id === call.input.id);
        if (!g) return refuse(`There is no ${call.input.id}.`);
        if (g.stage === "over") return `${g.id} is over already.`;
        if (g.by !== m.id && m !== this.leader) return refuse(`${this.name(g.by)} called ${g.id} and ends it.`);
        this.endGathering(g, m.id, call.input.text);
        own.idle = 0;
        const left = team.opinions.filter((o) => o.gathering === g.id && (o.state === "open" || o.state === "disputed")).map((o) => o.id);
        return `${g.id} is over; everybody is told.${left.length ? ` Still not decided: ${left.join(", ")}. Use \`decide\`.` : ""}`;
      }
      case "plan": {
        const { title, text } = call.input;
        const entry = this.note({ kind: "note", who: m.id, what: "plan", text });
        team.plan = { seq: entry.seq, at: entry.at, text };
        if (!own.named) team.title = clean(title, TEAM_TITLE_SIZE);
        this.tell("memberToAll", this.about(entry, `wrote the plan: ${text}`));
        return "Saved. The user and the members can read it.";
      }
      case "hire":
        return this.hire(m, call.input);
      case "dismiss": {
        const who = memberNamed(team, call.input.name);
        if (!who || who.state === "left") return this.nobody(call.input.name);
        if (who === m) return refuse("You lead the team; you cannot leave it.");
        if (who.addedBy === "user") return refuse(`The user brought ${who.name} into the team. Only the user can let it go.`);
        if (own.finish?.critic === who.id) return refuse(`${who.name} is judging the result right now. Wait for the verdict.`);
        this.dismiss(who, m.id, call.input.why);
        return `${who.name} has left.`;
      }
      case "set_check": {
        const { command, why } = call.input;
        if (team.checkBy === "user") return refuse(`The user set the check and nobody changes it: \`${team.check}\``);
        if (own.finish) return refuse("The result is being checked right now. Wait for the outcome.");
        if (/[\r\n]/.test(command)) return refuse("The check has to be one line. Put a longer one into a script in the project and call that.");
        // Harbor runs it later without anybody looking, so it is judged here.
        const rule = this.guard(m).find((one) => new RegExp(one.pattern, "i").test(command));
        const asked = team.questions.filter((q) => q.kind === "permission" && q.detail === command);
        const said = asked.map((q) => q.answer).filter(Boolean).at(-1);
        const allowed = said === checkAnswers.yes || own.allowed.includes(command);
        if ((rule || team.access !== "full") && !allowed) {
          // "Only this time" was about a member's own try.
          if (said && said !== teamPermissionAnswers[0]) return refuse("The user refused this command before. Choose another check.");
          if (!asked.some((q) => q.state === "open" && own.asked[q.id]?.about === "check"))
            this.ask(
              m.id,
              {
                kind: "permission",
                text: `이 명령으로 결과를 검사해도 될까요? Harbor가 끝낼 때마다 직접 돌립니다.${rule ? ` (${guardNames[rule.id]})` : ""}`,
                detail: command,
                options: [checkAnswers.yes, checkAnswers.no],
              },
              { about: "check", why },
            );
          return "The user has to allow this command first and has been asked. It becomes the check with the answer; go on meanwhile.";
        }
        this.agreeCheck(m.id, command, why);
        return `Agreed: before the team can finish, Harbor runs \`${command}\` in ${team.code?.shared || team.cwd}.`;
      }
      case "run_check": {
        if (!team.check) return refuse("No check is agreed yet. The leader sets one with `set_check`.");
        const running = team.checks.find((c) => c.endedAt === undefined);
        own.idle = 0;
        const id = running?.by === m.id ? running.id : this.startCheck(m.id);
        return `${id} runs now: \`${team.check}\`. You are told how it ends. Go on with something else or end your turn.`;
      }
      case "ask_user": {
        const { text, options } = call.input;
        const open = team.questions.filter((q) => q.state === "open");
        const known = open.find((q) => q.member === m.id && q.text === text);
        if (known) return `The user has this question already (${known.id}).`;
        if (open.length >= QUESTIONS_OPEN) return refuse(`${open.length} questions wait for the user already. Decide what you can yourself.`);
        own.idle = 0;
        const { id } = this.ask(m.id, { kind: "question", text, ...(options ? { options } : {}) });
        return `The user was asked (${id}). The answer may take hours: go on with what does not depend on it, or end your turn. You are called when it comes.`;
      }
      case "take_back":
        return this.takeBack(m, call.input.id);
      case "note": {
        const { notes } = this.home.deps;
        if (!notes) return refuse("This project has no notes. Put it into a file in the team's folder.");
        const { kind, text, result, reason, files } = call.input;
        const { id, title, hostId, cwd } = team;
        const saved = notes.save({ id, title, hostId, cwd }, { id: m.id, name: m.name, provider: m.provider, cwd: m.cwd }, call.input);
        this.note({ kind: "note", who: m.id, what: kind, text, ...(result || reason ? { why: flat([result, reason], "\n") } : {}), ...(files?.length ? { files } : {}) });
        return saved;
      }
      case "wake_me": {
        const minutes = Math.round(call.input.minutes);
        m.wakeAt = this.now + minutes * MINUTE;
        own.members[m.id].wakeWhy = call.input.why;
        own.idle = 0;
        this.note({ kind: "note", who: m.id, what: "wait", text: `${minutes}분 뒤에 이어서 함: ${call.input.why}` });
        return "Noted. Make sure that what you wait for goes on without you, then end your turn. You are called when the time is over.";
      }
      case "finish":
        return this.finish(m, call.input);
      case "verdict":
        return this.verdict(m, call.input);
    }
  }

  /** The same words to the same one a moment ago: the call came twice. */
  private repeated(kind: TeamEventKind, who: string, to: string, text: string, ref?: string) {
    return this.log.slice(-30).find((e) => e.kind === kind && e.who === who && e.to === to && e.text === text && e.ref === ref);
  }
  private nobody(name: string): Answer {
    if (/^(user|the user|사용자|나)$/i.test(name.trim()))
      return refuse("The user reads along. To ask the user something use `ask_user`; to answer a message of the user use `reply` with its number.");
    const names = this.team.members.filter(isPresent).map((x) => x.name);
    return refuse(`There is no "${name}" who could hear you. Members: ${names.join(", ")}.`);
  }
  private say(m: TeamMember, { to, text }: TeamCallInput<"say">): Answer {
    const { team } = this;
    const reads = (x: TeamMember) => (x.turn ? "sees it at its next step" : "reads it at its next turn");
    if (/^(all|everybody|everyone|team|모두|전체|팀)$/i.test(to)) {
      if (this.repeated("say", m.id, "all", text)) return "That was said already.";
      const entry = this.note({ kind: "say", who: m.id, to: "all", text });
      this.tell(m === this.leader ? "leaderToAll" : "memberToAll", this.about(entry));
      return `Said to all (#${entry.seq}).`;
    }
    const number = /^[#T]?\d/i.test(to) ? taskId(to) : undefined;
    if (number) {
      const task = taskOf(team, number);
      if (!task) return refuse(`There is no ${number}.`);
      if (this.repeated("say", m.id, task.id, text)) return "That was said already.";
      const entry = this.note({ kind: "say", who: m.id, to: task.id, task: task.id, text });
      const owner = this.member(task.owner);
      if (owner && owner !== m && task.state !== "open") {
        this.post(owner, "said", this.about(entry));
        return `Sent to ${owner.name}, who has ${task.id} (#${entry.seq}). It ${reads(owner)}.`;
      }
      // Nobody works on it yet: whoever gets it reads this with the task.
      task.detail = cut(`${task.detail}\n\n(${m.name}, #${entry.seq}: ${text})`, 16000);
      return `Added to ${task.id} (#${entry.seq}).`;
    }
    const who = memberNamed(team, to);
    if (!who || who.state === "left") return this.nobody(to);
    if (who === m) return refuse("That is you.");
    if (this.repeated("say", m.id, who.id, text)) return "That was said already.";
    const entry = this.note({ kind: "say", who: m.id, to: who.id, text });
    this.post(who, "said", this.about(entry));
    return `Sent to ${who.name} (#${entry.seq}). It ${reads(who)}.`;
  }
  private askMember(m: TeamMember, { to, text }: TeamCallInput<"ask">): Answer {
    const { own, team, leader } = this;
    if (/^(all|everybody|everyone|team|모두|전체|팀)$/i.test(to)) return refuse("Ask one member. For a question to several at once use `gather`.");
    const who = memberNamed(team, to);
    if (!who || who.state === "left") return this.nobody(to);
    if (who === m) return refuse("That is you.");
    if (who.state === "failed") return refuse(`${who.name} cannot work right now. Ask somebody else.`);
    const same = this.repeated("ask", m.id, who.id, text);
    if (same && own.asks.some((a) => a.seq === same.seq)) return `You asked this already (#${same.seq}). The answer comes as a message.`;
    if (!who.turn && this.restsLong(who.provider))
      return refuse(`${who.name} was not asked: its AI is at its limit until ${clock(this.gateOf(who.provider).until!, this.now)} and answers nothing before that. Decide with what you know, or ask somebody else.`);
    const pair = [m.id, who.id].sort().join(" ");
    const times = (own.pairs[pair] = (own.pairs[pair] || 0) + 1);
    own.idle = 0;
    const entry = this.note({ kind: "ask", who: m.id, to: who.id, text });
    if (times > PING_PONG) {
      this.post(who, "said", { ...this.about(entry), question: true });
      if (m !== leader && who !== leader)
        this.whisper(leader, "outcome", `${m.name} and ${who.name} have asked each other ${times} times and nothing came out of it. The last question (#${entry.seq}): ${cut(text, 600)} Decide it for them.`);
      return `Noted (#${entry.seq}), but ${who.name} is not called for it: you two have asked each other ${times} times without a result. Go on with your own judgment.`;
    }
    own.asks.push({ seq: entry.seq, from: m.id, to: who.id, tries: 0 });
    this.post(who, "question", { ...this.about(entry), question: true });
    return `Asked ${who.name} (#${entry.seq}). The answer comes as a message. Go on with what does not depend on it, or end your turn.`;
  }
  private reply(m: TeamMember, { to, text }: TeamCallInput<"reply">): Answer {
    const { own } = this;
    const seq = Number(/\d+/.exec(to)?.[0]);
    const about = seq ? this.entry(seq) : undefined;
    if (!about) return refuse(`There is no message ${to}. Use the number as shown, such as "#41".`);
    if (about.who === m.id) return refuse(`#${seq} is your own message.`);
    const ref = `#${seq}`;
    if (about.who === "user") {
      if (!this.repeated("reply", m.id, "user", text, ref)) this.note({ kind: "reply", who: m.id, to: "user", ref, text });
      return "The user sees it.";
    }
    const who = this.member(about.who);
    if (!who || who.state === "left") return refuse(`#${seq} is not from somebody who could hear you. Use \`say\`.`);
    if (this.repeated("reply", m.id, who.id, text, ref)) return "That was sent already.";
    own.asks = own.asks.filter((a) => a.seq !== seq);
    if (who.waitsFor === m.id) who.waitsFor = undefined;
    const entry = this.note({ kind: "reply", who: m.id, to: who.id, ref, text });
    // Else two that answer each other's answers would never stop.
    const again = about.kind === "reply";
    this.post(who, again ? "said" : "answer", this.about(entry));
    return again ? `${who.name} reads it when it works next. If you need an answer, use \`ask\`.` : `Sent to ${who.name}.`;
  }

  private addTasks(m: TeamMember, { tasks }: TeamCallInput<"add_tasks">): Answer {
    const { team, own } = this;
    if (own.late) return refuse("The time is over: nothing new is started.");
    if (team.tasks.length + tasks.length > TASKS_MAX) return refuse(`The list is full (${TASKS_MAX} tasks). Finish what is there.`);
    const same = tasks.map((t) => team.tasks.find((x) => !isOver(x) && x.title === t.title && x.detail === t.detail));
    if (same.every(Boolean)) return `These are on the list already: ${same.map((t) => t!.id).join(", ")}.`;
    const first = own.numbers.T || 0;
    const ids = tasks.map((_, i) => `T${first + i + 1}`);
    const made: TeamTask[] = [];
    for (const [i, { title, detail, role, ...t }] of tasks.entries()) {
      const owner = t.owner ? memberNamed(team, t.owner) : undefined;
      if (t.owner && (!owner || !isPresent(owner))) return refuse(`Nothing was added. There is no "${t.owner}" who could do "${title}".`);
      const after = [...new Set((t.after || []).map((text) => taskId(text) || text))];
      const unknown = after.find((id) => !ids.includes(id) && !taskOf(team, id));
      if (unknown)
        return refuse(`Nothing was added. "${title}" waits for ${unknown}, which does not exist. The tasks of this call get the numbers ${ids[0]} to ${ids.at(-1)} in order.`);
      made.push({ id: ids[i], title, detail, state: "open", ...(owner ? { owner: owner.id } : {}), ...(role ? { role } : {}), after, by: m.id, createdAt: this.now });
    }
    const circle = circleIn([...team.tasks, ...made]);
    if (circle) return refuse(`Nothing was added. These tasks would wait for each other forever: ${circle.join(" → ")}.`);
    own.numbers.T = first + tasks.length;
    team.tasks.push(...made);
    this.moreToDo(m === this.leader);
    for (const task of made) this.note({ kind: "task", who: m.id, what: "added", ref: task.id, task: task.id, text: task.title });
    if (m !== this.leader)
      this.whisper(this.leader, "news", `added ${made.map((t) => `${t.id} (${t.title})`).join(", ")}.`, { from: m.id, kind: "task" });
    const workers = team.members.filter((x) => isPresent(x) && x.role !== "leader" && x.role !== "critic");
    const nobody = made.filter((t) => !t.owner && !(t.role ? team.members.some((x) => isPresent(x) && x.role === t.role) : workers.length));
    const hint = !nobody.length || team.limits.members <= 1 ? "" : workers.length ? ` Nobody has the role for ${nobody.map((t) => t.id).join(", ")}; another member gets it.` : " There is nobody yet who can take them: `hire` first, or name an owner.";
    return `Added: ${made.map((t) => `${t.id} ${t.title}`).join("; ")}.${hint}`;
  }
  /** Somebody who may say so wants more done: then the team is not finished. */
  private moreToDo(finishing: boolean) {
    const { team, own } = this;
    own.idle = 0;
    this.workAgain();
    if (finishing && own.finish) {
      this.withdraw("rounds", "review");
      this.sendBack("할 일이 더 생김");
    }
    if (team.phase === "plan") team.phase = "work";
    this.later();
  }
  private changeTaskAs(m: TeamMember, input: TeamCallInput<"change_task">): Answer {
    const { team } = this;
    const { id, title, detail, role, reopen = false, why } = input;
    const task = taskOf(team, id);
    if (!task) return refuse(`There is no ${id}.`);
    if (task.state === "merging") return refuse(`${id} is finished and is being put together right now.`);
    if (task.unwanted) return refuse(`The user took ${id} off the list. Only the user opens it again.`);
    if (isOver(task) && !reopen) return refuse(`${id} is ${task.state}. Use reopen: true to open it again.`);
    const owner = input.owner ? memberNamed(team, input.owner) : undefined;
    if (input.owner && (!owner || !isPresent(owner))) return this.nobody(input.owner);
    if (input.after) {
      const after = [...new Set(input.after.map((text) => taskId(text) || text))];
      const unknown = after.find((one) => !taskOf(team, one));
      if (unknown) return refuse(`There is no ${unknown}.`);
      const circle = circleIn(team.tasks.map((t) => (t === task ? { id, after } : t)));
      if (circle) return refuse(`These tasks would wait for each other forever: ${circle.join(" → ")}.`);
      task.after = after;
    }
    if (title) task.title = title;
    if (detail) task.detail = detail;
    if (role) {
      task.role = role;
      // Unless somebody is named, the new part decides who gets it.
      if (!owner && task.state !== "doing" && this.member(task.owner)?.role !== role) task.owner = undefined;
    }
    this.reassign(task, m.id, owner, reopen, why);
    return `${id} is changed: ${oneLine(taskDetail(team, task), 300)}`;
  }
  /** Gives a task to somebody else or opens it again, and tells whom it touches. */
  private reassign(task: TeamTask, by: string, owner: TeamMember | undefined, reopen: boolean, why?: string) {
    const { id, title } = task;
    const before = this.member(task.owner);
    const mail = { from: by, kind: "task", ref: id } as const;
    if (task.state === "doing" && before && owner && owner !== before) {
      this.whisper(before, "said", `${id} (${title}) was given to ${owner.name}. Stop working on it.${why ? ` ${why}` : ""}`, mail);
      this.handBack(before, task, `${owner.name}에게 넘김`);
    } else if (task.state !== "open" && task.state !== "doing" && (reopen || (owner && task.state === "blocked"))) {
      task.state = "open";
      if (before && !isPresent(before)) task.owner = undefined;
      task.endedAt = task.startedAt = task.why = task.unwanted = undefined;
      this.note({ kind: "task", who: by, what: "reopened", ref: id, task: id, ...(why ? { why } : {}) });
    } else {
      this.note({ kind: "task", who: by, what: "changed", ref: id, task: id, text: title, ...(why ? { why } : {}) });
      // One that works on it hears what is different now.
      if (task.state === "doing" && before && before.id !== by) this.whisper(before, "said", `changed ${id}: ${taskDetail(this.team, task)}`, mail);
    }
    if (owner) task.owner = owner.id;
    this.moreToDo(true);
  }
  private dropTask(task: TeamTask, by: string, why: string) {
    const { id, title } = task;
    const m = task.state === "doing" ? this.member(task.owner) : undefined;
    task.state = "dropped";
    task.why = why || undefined;
    if (by === "user") task.unwanted = true;
    task.endedAt = this.now;
    const entry = this.note({ kind: "task", who: by, what: "dropped", ref: id, task: id, text: title, ...(why ? { why } : {}) });
    if (m) this.leave(m, task);
    for (const q of this.team.questions) {
      const about = q.state === "open" && this.own.asked[q.id];
      if (about && about.about === "drop" && about.task === id) this.drop(q);
    }
    if (m && m.id !== by) this.post(m, "said", this.about(entry, `took ${id} (${title}) off the list${why ? `: ${why}` : ""}. Stop working on it.`));
    this.own.idle = 0;
    this.later();
  }
  /** Only the user takes off what the user added. */
  private askToDrop(m: TeamMember, { id, title }: TeamTask, why: string): Answer {
    if (!Object.values(this.own.asked).some((q) => q.about === "drop" && q.task === id))
      this.ask(m.id, { kind: "question", text: `${id} ${title}: 내가 넣은 이 일을 빼도 될까요? ${why}`, options: [choices.drop, choices.keep] }, { about: "drop", task: id, why });
    return `The user put ${id} on the list, so Harbor has asked them whether it may go. You are told the answer; nobody begins it before that.`;
  }
  /** What a member changed because the user asked it directly is a task like any
   * other: only the work of tasks reaches the others. */
  private askedByUser(m: TeamMember, turn: Pick<OwnTurn, "files" | "commands"> | undefined, turnId = m.turn): TeamTask | undefined {
    const { team, own } = this;
    const mine = own.members[m.id];
    if (!turn || m.place === "shared" || !(turn.files.some(isInside) || (m.place === "own" && turn.commands))) return;
    const said = mine.mail.flatMap((mail) => (mail.turn === turnId && mail.kind === "user" ? [mail.text] : []));
    if (!said.length) return;
    const id = this.number("T");
    const title = oneLine(said[0], 80);
    const task: TeamTask = { id, title, detail: said.join("\n\n"), state: "doing", owner: m.id, after: [], by: "user", createdAt: this.now, startedAt: this.now };
    team.tasks.push(task);
    m.task = mine.told = id;
    this.moreToDo(true);
    this.note({ kind: "task", who: "user", to: m.id, what: "added", ref: id, task: id, text: title });
    return task;
  }
  private done(m: TeamMember, { result, files }: TeamCallInput<"done">): Answer {
    const task = taskOf(this.team, m.task) || (m === this.leader ? undefined : this.askedByUser(m, this.own.members[m.id].turn));
    if (task?.state === "merging") return `${task.id} is noted as finished already. End your turn.`;
    if (task?.state !== "doing")
      return refuse(m === this.leader ? "You have no task in hand. When the goal of the team is reached, use `finish`." : "You have no task in hand. Use `say` to tell what you found.");
    task.result = result;
    task.files = files?.length ? files : undefined;
    this.own.idle = 0;
    const open = this.team.questions.flatMap((q) => (q.state === "open" && q.member === m.id ? [q.id] : []));
    const asked = open.length ? ` The user is still asked about ${open.join(" and ")}: call \`take_back\` for what needs no answer any more.` : "";
    if (m.place !== "own") {
      this.finishTask(task);
      return `${task.id} is finished.${asked} End your turn; you are called when there is something new for you.`;
    }
    task.state = "merging";
    this.touch();
    return `${task.id} is noted as finished. Harbor puts your work together with the others' as soon as this turn is over, and tells you if it does not fit.${asked} End your turn now.`;
  }

  private hire(m: TeamMember, { members }: TeamCallInput<"hire">): Answer {
    const { team, own } = this;
    if (own.late) return refuse("The time is over: nothing new is started.");
    const here = () => team.members.filter((x) => x.state !== "left");
    const available = this.providers.length ? this.providers : [...new Set(here().map((x) => x.provider))];
    const joined: TeamMember[] = [];
    const remarks: string[] = [];
    let left = 0;
    for (const { provider: wanted, strength = "strong", ...input } of members) {
      const same = here().find((x) => x.addedBy === m.id && x.role === input.role && x.job === input.job && x.duty === input.duty && !joined.includes(x));
      if (same) remarks.push(`${same.name} does "${input.job}" already.`);
      else if (here().length >= team.limits.members) left++;
      else {
        const provider = wanted && available.includes(wanted) ? wanted : newProvider(team, available, input.role) || m.provider;
        if (wanted && provider !== wanted) remarks.push(`${providerName(wanted)} cannot run here; ${providerName(provider)} does "${input.job}".`);
        joined.push(this.join({ ...input, provider, strength, ...modelFor(provider, strength) }, m.id));
      }
    }
    if (left) remarks.push(`${left} more did not fit: the user allows ${team.limits.members} members.`);
    if (!joined.length) return left ? refuse(remarks.join(" ")) : remarks.join(" ");
    own.idle = 0;
    this.later();
    return `In the team now: ${joined.map((x) => `${x.name} (${x.role}, ${x.job}, ${providerName(x.provider)})`).join("; ")}. They sleep until there is a task or a question for them. ${remarks.join(" ")}`.trim();
  }
  private dismiss(who: TeamMember, by: string, why?: string) {
    const mine = this.own.members[who.id];
    const { turn } = who;
    if (turn && mine.turn) {
      const { provider, position } = mine.turn;
      this.past.set(turn, this.runs.get(who.id)!);
      this.runs.delete(who.id);
      this.own.loose.push({ turnId: turn, member: who.id, provider, position, stop: true });
      this.record({ ...this.turnList.get(turn)!, endedAt: this.now, how: "stopped" });
    }
    who.turn = who.turnStartedAt = mine.turn = who.doing = who.warning = who.waitsFor = undefined;
    who.state = "left";
    who.leftAt = this.now;
    mine.mail = [];
    const entry = this.note({ kind: "member", who: who.id, what: "left", ...(why ? { why } : {}) });
    this.letGo(who, "팀원이 나감");
    for (const q of this.team.questions) if (q.state === "open" && q.member === who.id) this.drop(q);
    if (by === "user") this.post(this.leader, "report", this.about(entry, "was taken out of the team by the user."));
  }

  /** One thing in full, for an AI. */
  private show(m: TeamMember, ref: string): Answer {
    const { team } = this;
    if (/^(the )?plan$/i.test(ref.trim())) return team.plan?.text || "There is no plan yet.";
    const [, letter = "", digits] = /^#?\s*([a-z]?)\s*#?0*(\d{1,9})$/i.exec(ref.trim()) || [];
    if (!digits) return refuse('Use a number as shown: "#41", "T3", "O4", "G1", "Q1", "C2", or "plan".');
    const id = letter.toUpperCase() + digits;
    const none = refuse(`There is no ${letter ? id : `#${digits}`}.`);
    switch (letter.toUpperCase()) {
      case "": {
        const e = this.entry(Number(digits));
        if (!e) return none;
        const about = team.opinions.find((o) => o.id === e.ref);
        return this.isHidden(m, e.who, about ? about.gathering : e.kind === "say" ? e.ref : undefined)
          ? refuse("You see this when everybody in the gathering has answered.")
          : entryText(team, e);
      }
      case "T": {
        const task = taskOf(team, id);
        return task ? taskDetail(team, task) : none;
      }
      case "O": {
        const opinion = this.opinionFor(m, id);
        return opinion ? opinionDetail(team, opinion) : none;
      }
      case "C": {
        const check = team.checks.find((c) => c.id === id);
        return check ? checkDetail(check) : none;
      }
      case "Q": {
        const q = team.questions.find((x) => x.id === id);
        if (!q) return none;
        const outcome = q.state === "answered" ? `Answer: ${q.answer}` : q.state === "open" ? "Not answered yet." : "Not needed any more.";
        return flat([`${id} ${this.name(q.member)} asked the user: ${q.text}`, q.detail, outcome], "\n");
      }
      case "G": {
        const g = team.gatherings.find((x) => x.id === id);
        if (!g) return none;
        const said = this.search(Infinity, 60, (e) => e.kind === "say" && e.ref === id && !this.isHidden(m, e.who, id), `"${id}"`).log;
        const ideas = team.opinions.filter((o) => o.gathering === id && !this.isHidden(m, o.by, id));
        const size = Math.max(600, Math.floor(SHOWN_SIZE / (said.length + ideas.length + 1)));
        return flat(
          [
            `${id}, called by ${this.name(g.by)}: ${g.topic}`,
            ...said.map((e) => `### ${this.name(e.who)}${e.what === "answer" ? ", in the second round" : ""}\n${cut(e.text || "", size)}`),
            ideas.length > 0 && "### Ideas and opinions",
            ...ideas.map((o) => `- ${cut(opinionDetail(team, o), size)}`),
            g.conclusion && `### Conclusion\n${g.conclusion}`,
          ],
          "\n",
        );
      }
      default:
        return none;
    }
  }

  // -- What the user does --------------------------------------------------------------------------------

  /** Saves at once what the user did. */
  private byUser(): Team {
    this.touch();
    this.save(3);
    this.later();
    return this.team;
  }
  private notOver() {
    if (this.isEnded) throw fail("이미 끝난 팀입니다. 이어서 하려면 팀에 말을 거세요.", 409);
  }
  private revive(m: TeamMember) {
    const mine = this.own.members[m.id];
    mine.failures = 0;
    mine.retryAt = mine.locked = mine.halted = m.error = undefined;
    if (m.state === "failed") this.setState(m, "asleep");
  }
  private goOn(quietly = false) {
    const { team, own } = this;
    team.why = undefined;
    if (team.limits.until && team.limits.until <= this.now) delete team.limits.until;
    if (own.late?.by === "clock") own.late = undefined;
    own.idle = own.barren = 0;
    own.fails = undefined;
    if (!quietly) this.note({ kind: "state", who: "user", what: "resumed" });
  }
  /** An ended team goes on. `said`: the user only says something. Unless tasks
   * are left, that alone is no new work. */
  private reopen(said = false) {
    const { team, own } = this;
    const { status, phase, why, endedAt } = team;
    const visit = said && !!team.startedAt && !!endedAt && team.tasks.every(isOver);
    own.visit = visit ? { status: status as "done" | "stopped", phase, why, endedAt } : undefined;
    team.status = team.startedAt ? "working" : "starting";
    team.phase = team.tasks.length ? "work" : "plan";
    team.endedAt = undefined;
    own.rounds = 0;
    for (const m of team.members) if (m.state !== "left") this.revive(m);
    for (const q of team.questions) delete q.unanswered;
    this.goOn(visit);
  }
  sayAsUser({ to, text, key }: { to: string; text: string; key?: string }): Team {
    const { team, own, leader } = this;
    const said = clean(text, TEAM_TEXT_SIZE);
    if (!said) throw fail("내용을 입력하세요.");
    if (key && own.keys.includes(key)) return team;
    const who = this.member(to);
    if (to !== "all" && !who) throw fail("팀원을 찾을 수 없습니다.", 404);
    if (who?.state === "left") throw fail("이미 나간 팀원입니다.", 409);
    if (key) own.keys = [...own.keys, key].slice(-KEYS_KEPT);
    if (this.isEnded) this.reopen(true);
    // The user's own words answer what Harbor asked about going on.
    if (who && this.wasCritic(who)) this.reviewOn(who);
    else if (own.finish?.step === "ask") this.repair();
    if (this.askedAbout("barren")) this.resume();
    this.withdraw("idle", "rounds", "review");
    own.idle = own.barren = 0;
    own.fails = undefined;
    const entry = this.note({ kind: "user", who: "user", to, text: said });
    // What is said to all is the leader's to answer: else everybody would do it.
    const first = who || leader;
    this.revive(first);
    this.post(first, "userToOne", this.about(entry));
    if (!who) this.tell("userToAll", this.about(entry), [leader.id]);
    else if (who !== leader) this.post(leader, "news", this.about(entry));
    return this.byUser();
  }
  private resume() {
    this.withdraw("barren");
    this.team.status = "working";
    this.goOn();
  }
  /** The team goes on with what the critic found. */
  private repair() {
    const { objections } = this.own.finish!;
    this.own.rounds = 0;
    this.sendBack();
    this.whisper(
      this.leader,
      "outcome",
      objections
        ? `The user wants the result put right. What the critic still objects to:\n${objections.map((o) => `- ${o}`).join("\n")}`
        : "The user wants the team to go on working on the result.",
    );
  }
  answerQuestion(id: string, answer: string): Team {
    const { team, own } = this;
    const question = team.questions.find((q) => q.id === id);
    if (!question) throw fail("질문을 찾을 수 없습니다.", 404);
    if (question.state === "answered") throw fail("이미 답했습니다.", 409);
    if (question.state === "gone") throw fail("이미 지난 질문입니다.", 409);
    const said = clean(answer, TEAM_TEXT_SIZE);
    if (!said) throw fail("답을 입력하세요.");
    const about = own.asked[id];
    delete own.asked[id];
    question.state = "answered";
    question.answer = said;
    question.answeredAt = this.now;
    own.idle = own.barren = 0;
    const entry = this.note({ kind: "question", who: "user", what: "answered", ref: id, text: said });
    const asker = this.member(question.member);
    if (asker?.waitsFor === "user") asker.waitsFor = undefined;
    if (about?.about === "held") this.permit(question, said);
    else if (about?.about === "check") this.permitCheck(question, said, about.why);
    else if (about?.about === "drop") this.dropAsked(question, about, said, entry);
    else if (about) this.decideFor(about, said, entry);
    else this.post(asker && isPresent(asker) ? asker : this.leader, "outcome", this.about(entry, `answers ${id} (${oneLine(question.text, 200)}): ${said}`));
    return this.byUser();
  }
  private dropAsked({ member }: TeamQuestion, { task: id, why = "" }: { task: string; why?: string }, said: string, entry: TeamEvent) {
    const task = taskOf(this.team, id);
    const m = isPresent(this.member(member)!) ? this.member(member) : this.leader;
    const gone = said === choices.drop && task && task.state !== "merging" && !isOver(task);
    if (gone) this.dropTask(task, "user", why);
    this.post(m, "outcome", this.about(entry, gone ? `agrees: ${id} is off the list.` : `wants ${id} to stay on the list.${said === choices.keep || said === choices.drop ? "" : ` ${said}`}`));
  }
  private permitCheck({ member, detail: command = "" }: TeamQuestion, said: string, why?: string) {
    const m = this.member(member)!;
    if (said !== checkAnswers.yes)
      return this.whisper(m, "outcome", `The user refused \`${command}\` as the check.${said === checkAnswers.no ? "" : ` The user says: ${said}`} Choose another one.`);
    if (this.team.checkBy !== "user") this.agreeCheck(member, command, why);
    this.whisper(m, "outcome", `The user allowed the check: \`${command}\`.`);
  }
  private agreeCheck(by: string, command: string, why?: string) {
    this.team.check = command;
    this.team.checkBy = by;
    this.note({ kind: "note", who: by, what: "check", text: `검사 명령: ${command}`, ...(why ? { why } : {}) });
  }
  private permit({ member, detail: command = "" }: TeamQuestion, said: string) {
    const { own } = this;
    const m = this.member(member)!;
    const [once, always, no] = teamPermissionAnswers;
    if (said === always) {
      own.allowed.push(command);
      this.note({ kind: "note", who: "user", text: `이 명령은 묻지 않고 허용: ${cut(command, 600)}` });
      // Others may wait for the same.
      for (const q of this.team.questions)
        if (q.state === "open" && q.detail === command && own.asked[q.id]?.about === "held") {
          this.drop(q);
          this.letThrough(this.member(q.member)!, command);
        }
    }
    if (said === once || said === always) return this.letThrough(m, command);
    this.whisper(m, "outcome", `The user refused the command \`${cut(command, 600)}\`.${said === no ? "" : ` The user says: ${said}`} Go on without it and do not look for another way to do the same.`);
  }
  /** The user answered a question of Harbor itself, with a choice or in words. */
  private decideFor(about: QuestionAbout, said: string, entry: TeamEvent) {
    const { team, own, leader } = this;
    if (said === choices.end) return this.stop();
    const chosen = Object.values<string>(choices).includes(said);
    if (!chosen) this.post(leader, "userToOne", { ...this.about(entry), kind: "user" });
    switch (about.about) {
      case "prepare":
        if (said === choices.direct) team.copies = false;
        team.status = team.startedAt ? "working" : "starting";
        team.why = undefined;
        return;
      case "server":
        for (const run of this.runs.values()) if (run.lookAt !== undefined) run.lookAt = 0;
        for (const m of team.members) if (isPresent(m)) this.revive(m);
        return;
      case "login":
        for (const m of team.members) if (own.members[m.id].locked && m.provider === about.provider) this.revive(m);
        return;
      case "leader": {
        const other = this.providers.find((p) => p !== leader.provider);
        if (said === choices.other && other) this.become(leader, other);
        return this.revive(leader);
      }
      case "rounds":
      case "review":
        if (!own.finish) return;
        if (said === choices.accept) return this.complete();
        if (said !== choices.review) return this.repair();
        // The one that was stopped knows the result already.
        for (const m of team.members) if (own.members[m.id].halted && own.finish.critic === m.id && isPresent(m)) return this.reviewOn(m);
        own.finish.silent = [];
        return this.review();
      case "idle":
        if (said === choices.accept) return this.startLate("user");
        if (chosen) this.whisper(leader, "outcome", "The user wants the team to go on: think again about what the goal still needs, add tasks or `gather` the members.");
        return;
      case "barren":
        this.resume();
        if (said === choices.accept) this.startLate("user");
        return;
    }
  }
  /** Another AI takes over a member's part. */
  private become(m: TeamMember, provider: AgentProvider, model?: string, effort?: string) {
    m.provider = provider;
    m.model = model;
    m.effort = effort;
    m.strength = undefined;
    this.beginAnew(this.own.members[m.id]);
    this.note({ kind: "member", who: m.id, what: "changed", text: `이제 ${providerName(provider)}` });
  }

  change({ title, rules, limits, check, access }: TeamChange): Team {
    const { team, own } = this;
    if (title !== undefined) {
      team.title = clean(title, TEAM_TITLE_SIZE) || team.title;
      own.named = true;
    }
    if (limits) {
      Object.assign(team.limits, limitsOf(limits, team.limits));
      if ("until" in limits) {
        if (!limits.until) delete team.limits.until;
        // More time: the team goes on as before.
        if (own.late?.by === "clock" && (limits.until ?? Infinity) > this.now) {
          own.late = undefined;
          team.phase = "work";
          const mail = { from: "user", kind: "note", text: "There is more time after all: go on with your work as before." } as const;
          this.tell("userToAll", mail, own.finish && [this.leader.id]);
          if (own.finish) this.judgeAnew("시간이 더 생김", mail);
        }
      }
    }
    const said = (text: string, mail: string, what: string) => this.about(this.note({ kind: "note", who: "user", what, text }), mail);
    if (rules !== undefined && clean(rules, TEAM_TEXT_SIZE) !== (team.rules || "")) {
      team.rules = clean(rules, TEAM_TEXT_SIZE) || undefined;
      const words = team.rules ? `The conditions nobody may change are now: ${team.rules}` : "There are no fixed conditions any more.";
      const mail = said(team.rules ? `바꿀 수 없는 조건: ${team.rules}` : "바꿀 수 없는 조건을 없앰", words, "rules");
      this.tell("userToAll", mail, own.finish && [this.leader.id]);
      if (own.finish) this.judgeAnew("조건이 바뀜", mail);
    }
    if (check !== undefined && clean(check, 1000) !== (team.check || "")) {
      team.check = clean(check, 1000) || undefined;
      team.checkBy = team.check && "user";
      const words = team.check ? `The check is now \`${team.check}\`; nobody in the team changes it.` : "The user took the check away. Agree on another one with `set_check` if one makes sense.";
      const mail = said(team.check ? `검사 명령: ${team.check}` : "검사 명령을 없앰", words, "check");
      if (own.finish) this.judgeAnew("검사가 바뀜", mail);
      else this.post(this.leader, "userToAll", mail);
    }
    if (access && access !== team.access) {
      if (team.access === "read" && !team.copies) team.copies = own.unready = true;
      const less = accessOrder.indexOf(access) < accessOrder.indexOf(team.access);
      team.access = access;
      this.tell("userToAll", said(`할 수 있는 일: ${teamAccessNames[access]}`, accessWords[access], "access"));
      // A turn keeps the rights it was started with.
      if (less) for (const m of team.members) this.stopTurn(m, "rights");
    }
    return this.byUser();
  }
  control(action: TeamAction): Team {
    const { team, own } = this;
    if (own.visit && (action === "stop" || action === "finish")) {
      for (const m of team.members) this.stopTurn(m, "team");
      this.closeAgain();
      return this.byUser();
    }
    if (action === "stop") {
      if (!this.isEnded) this.stop();
      return this.byUser();
    }
    if (action === "resume") {
      if (this.isEnded) {
        this.reopen();
        this.whisper(this.leader, "outcome", "The user opened the team again. See where the work stands and go on with what the goal still needs.");
        return this.byUser();
      }
      this.withdraw("login", "server", "leader");
      for (const m of team.members) if (m.state === "failed" || own.members[m.id].retryAt) this.revive(m);
      own.rests = {};
      this.looks.clear();
      if (team.status === "paused") this.resume();
      return this.byUser();
    }
    this.notOver();
    if (team.status === "starting") throw fail("아직 준비하는 중입니다. 잠시 뒤에 다시 해 주세요.", 409);
    if (action === "pause") {
      if (team.status !== "paused") this.pause("user");
      return this.byUser();
    }
    if (team.status === "paused") this.resume();
    this.withdraw("idle", "rounds", "review");
    if (!own.late) this.startLate("user");
    return this.byUser();
  }

  private checkName(name: string | undefined, self?: TeamMember) {
    if (name && this.team.members.some((m) => m !== self && m.name === name)) throw fail(`이미 있는 이름입니다: ${name}`);
  }
  private checkProvider(provider: AgentProvider) {
    if (this.providers.length && !this.providers.includes(provider)) throw fail(`이 서버에는 ${providerName(provider)}가 없습니다.`);
  }
  private present(id: string | undefined, why: string) {
    const m = this.member(id);
    if (id && (!m || !isPresent(m))) throw fail(why, 404);
    return m;
  }
  addMember(input: TeamMemberInput): Team {
    const { team } = this;
    this.notOver();
    if (input.role === "leader") throw fail("리더는 한 명입니다.");
    const here = team.members.filter((m) => m.state !== "left").length;
    if (here >= TEAM_MEMBERS_MAX) throw fail(`팀원은 ${TEAM_MEMBERS_MAX}명까지 둘 수 있습니다.`);
    const name = clean(input.name, 24);
    this.checkName(name);
    this.checkProvider(input.provider);
    team.limits.members = Math.max(team.limits.members, here + 1);
    const m = this.join({ ...input, name }, "user");
    this.whisper(this.leader, "report", `brought ${m.name} into the team: ${m.role}, ${providerName(m.provider)}. ${m.duty || m.job}`.trim(), { from: "user", kind: "member" });
    return this.byUser();
  }
  changeMember(id: string, { name, job, duty, provider, model, effort }: TeamMemberChange): Team {
    const m = this.member(id);
    if (!m) throw fail("팀원을 찾을 수 없습니다.", 404);
    if (m.state === "left") throw fail("이미 나간 팀원입니다.", 409);
    const other = provider && provider !== m.provider ? provider : undefined;
    const part = () => flat([flat([m.name, m.job], ", "), m.duty], ". ");
    const before = part();
    const named = clean(name, 24);
    this.checkName(named, m);
    if (other) this.checkProvider(other);
    if (named) m.name = named;
    if (job !== undefined) m.job = clean(job, TEAM_JOB_SIZE);
    if (duty !== undefined) m.duty = clean(duty, TEAM_DUTY_SIZE);
    if (other) {
      this.become(m, other, model || undefined, effort || undefined);
      this.revive(m);
      if (m === this.leader) this.withdraw("leader");
    } else {
      if (model !== undefined) m.model = model || undefined;
      if (effort !== undefined) m.effort = effort || undefined;
    }
    // The card of a conversation is fixed with its first turn.
    if (before !== part()) this.whisper(m, "userToAll", `The user changed your part: you are ${part()}`, { from: "user", kind: "member" });
    return this.byUser();
  }
  memberControl(id: string, action: TeamMemberAction): Team {
    const m = this.member(id);
    if (!m) throw fail("팀원을 찾을 수 없습니다.", 404);
    if (m.state === "left") throw fail("이미 나간 팀원입니다.", 409);
    if (action === "stop") {
      if (!m.turn) throw fail("지금 일하고 있지 않습니다.", 409);
      this.stopTurn(m, "user");
      return this.byUser();
    }
    this.notOver();
    if (action === "dismiss") {
      if (m === this.leader) throw fail("리더는 내보낼 수 없습니다. 다른 AI로 바꿀 수는 있습니다.");
      this.dismiss(m, "user");
      return this.byUser();
    }
    if (m.turn) throw fail("이미 일하고 있습니다.", 409);
    if (this.team.status === "paused") throw fail("팀이 멈춰 있습니다. 이어서를 누른 뒤 불러 주세요.", 409);
    if (this.wasCritic(m)) this.reviewOn(m);
    this.revive(m);
    if (m === this.leader) this.withdraw("leader");
    this.whisper(m, "outcome", "The user calls you: go on where you stopped, or say what you wait for.", { from: "user" });
    return this.byUser();
  }
  addTask({ title, detail, owner }: { title: string; detail?: string; owner?: string }): Team {
    const { team } = this;
    this.notOver();
    const m = this.present(owner, "그 일을 맡을 팀원을 찾을 수 없습니다.");
    if (team.tasks.length >= TASKS_MAX) throw fail(`할 일은 ${TASKS_MAX}개까지 둘 수 있습니다.`);
    const name = clean(title, TEAM_TITLE_SIZE);
    if (!name) throw fail("할 일을 입력하세요.");
    const id = this.number("T");
    team.tasks.push({ id, title: name, detail: clean(detail, 4000), state: "open", ...(m ? { owner: m.id } : {}), after: [], by: "user", createdAt: this.now });
    const entry = this.note({ kind: "task", who: "user", what: "added", ref: id, task: id, text: name });
    this.moreToDo(true);
    this.post(this.leader, "report", this.about(entry, `added ${id}: ${name}`));
    return this.byUser();
  }
  changeTask(id: string, { state, owner }: { state?: "open" | "dropped"; owner?: string }): Team {
    this.notOver();
    const task = taskOf(this.team, id);
    if (!task) throw fail("할 일을 찾을 수 없습니다.", 404);
    const m = this.present(owner, "그 일을 맡을 팀원을 찾을 수 없습니다.");
    if (task.state === "merging") throw fail("지금 합치는 중입니다. 잠시 뒤에 다시 해 주세요.", 409);
    if (state === "dropped" ? task.state === "done" : isOver(task) && state !== "open") throw fail("이미 끝난 일입니다.", 409);
    if (state === "dropped") {
      if (task.state !== "dropped") this.dropTask(task, "user", "");
    } else this.reassign(task, "user", m, state === "open");
    this.whisper(this.leader, "news", `changed ${id}: ${oneLine(taskDetail(this.team, task), 300)}`, { from: "user", kind: "task", ref: id });
    return this.byUser();
  }
  decide(id: string, { keep, why }: { keep: boolean; why?: string }): Team {
    this.notOver();
    const opinion = this.team.opinions.find((o) => o.id === id);
    if (!opinion) throw fail("의견을 찾을 수 없습니다.", 404);
    this.decided(opinion, "user", keep, clean(why, 1500));
    return this.byUser();
  }
  seen(seq: number) {
    const { team } = this;
    team.seen = Math.max(team.seen, Math.min(seq, team.seq));
    team.seenAt = this.now;
    this.touch();
  }

  // -- What the page asks for ----------------------------------------------------------------------------

  brief(): TeamSummary {
    if (this.summary?.rev !== this.team.rev) this.summary = { rev: this.team.rev, value: summarize(this.team) };
    return this.summary!.value;
  }
  changes(after: number, rev: number): TeamChanges {
    const { team, shown } = this;
    const all = this.log;
    let from = all.length;
    while (from > 0 && all[from - 1].seq > after) from--;
    const log = all.slice(from).filter((e) => e.seq <= shown).slice(-LOG_ANSWER);
    const live = team.members.map(({ id, state, doing, doingAt, warning }) => [id, { state, doing, doingAt, warning }]);
    return {
      ...(rev === team.rev ? {} : { team }),
      log,
      ...(log.length && log[0].seq > Math.max(after, 0) + 1 ? { more: true } : {}),
      seq: shown,
      rev: team.rev,
      live: Object.fromEntries(live),
    };
  }
  entries({ before = Infinity, limit = LOG_ANSWER, member, task, kinds }: TeamLogQuery) {
    const match = (e: TeamEvent) =>
      (!member || e.who === member || e.to === member) &&
      (!task || e.task === task || e.ref === task || e.to === task) &&
      (!kinds || kinds.includes(e.kind));
    const word = member || task;
    return this.search(Math.min(before, this.shown + 1), limit, match, word && `"${word}"`);
  }
  turns(member?: string): TeamTurn[] {
    return [...this.turnList.values()].filter((turn) => !member || turn.member === member).slice(-TURNS_ANSWER).reverse();
  }
  turn(turnId: string, after: number): { turn: TeamTurn; steps: TeamStep[] } {
    const turn = this.turnList.get(turnId);
    if (!turn) throw fail("이 차례의 기록을 찾을 수 없습니다.", 404);
    const run = this.runs.get(turn.member);
    const here = run?.id === turnId && (run.steps[0]?.n ?? 1) <= Math.max(after, 0) + 1 ? run.steps : undefined;
    return { turn, steps: here ? here.filter((step) => step.n > after) : this.files.steps(turnId, after, STEPS_KEPT) };
  }
  away(): TeamAway {
    const { team, log } = this;
    const first = log[0]?.seq ?? 1;
    // Away for longer than what is in memory: the rest is on the disk.
    const older = team.seen + 1 < first ? this.files.entries(first, Math.min(first - team.seen - 1, AWAY_KEPT)).log : [];
    return teamAway(team, [...older, ...log]);
  }
  async code(): Promise<{ changes: TeamCodeChange[]; members: { id: string; changes: TeamCodeChange[] }[] }> {
    const { team } = this;
    const { git } = this.home.deps;
    if (!team.code) return { changes: [], members: [] };
    const makers = team.members.filter((m) => m.place === "own" && m.cwd && m.state !== "left");
    const members: { id: string; changes: TeamCodeChange[] }[] = [];
    // Each look runs several programs: a few at a time are enough.
    const look = async () => {
      for (let m = makers.shift(); m; m = makers.shift()) {
        const { id } = m;
        members.push({ id, changes: await git.inHand(this.ref, { id }).catch(() => []) });
      }
    };
    const [changes] = await Promise.all([git.changes(this.ref), look(), look(), look()]);
    return { changes, members: members.filter((m) => m.changes.length) };
  }
  async difference(path: string) {
    return this.team.code ? this.home.deps.git.difference(this.ref, path) : "";
  }
  /** Puts the code into the user's folder. Several presses are one. */
  apply(): Promise<TeamTaken> {
    if (!this.team.code) throw fail("이 팀은 폴더에서 바로 일해서 옮길 것이 없습니다.");
    return (this.taking ??= this.takeOver(this.team.code).finally(() => (this.taking = undefined)));
  }
  private async takeOver(code: TeamCode): Promise<TeamTaken> {
    const { team } = this;
    const again = !!code.applying;
    // Should Harbor end in the middle, the next one finds this.
    code.applying ??= this.now;
    this.touch();
    this.save();
    let outcome: TeamTaken | undefined;
    try {
      return (outcome = await this.home.deps.git.apply(this.ref));
    } catch (error) {
      if (again && isOffline(error)) this.takeAt = this.now + MINUTE;
      else if (this.acting) code.applying = undefined;
      throw error;
    } finally {
      if (this.acting) {
        if (outcome) code.applying = undefined;
        if (outcome?.ok) {
          code.appliedAt = this.now;
          const text = again
            ? "지난번에 끝까지 넣지 못한 것을 내 폴더에 마저 넣음"
            : outcome.files
              ? `파일 ${outcome.files}개를 내 폴더에 넣음`
              : "내 폴더에 이미 모두 들어 있음";
          this.note({ kind: "merge", who: "user", what: "applied", text });
          if (team.why === CUT_OFF) team.why = undefined;
          if (!again) this.byUser();
        } else if (again && !code.applying) {
          this.note({ kind: "note", who: "harbor", text: CUT_OFF });
          if (this.isEnded) team.why = CUT_OFF;
        }
        this.touch();
      }
    }
  }
  /** Harbor ended while it wrote into the user's folder: half of it is there. */
  private continueTaking(now: number) {
    if (this.team.code?.applying && !this.taking && now >= this.takeAt)
      this.apply().catch((error) => console.warn(`The team ${this.team.id} could not go on writing into the project:`, messageOf(error)));
  }
  /** Removes what Harbor made for the team. The user's folder stays. Returns
   * branches that could not be removed. */
  async clear(): Promise<string[]> {
    const { host, git, shell } = this.home.deps;
    // Nothing can be done on a server that is not in the list any more.
    if (!host(this.team.hostId)) return [];
    for (const loose of [...this.own.loose]) await this.cleanUpOne(loose);
    const left = this.team.copies ? await git.remove(this.ref) : [];
    await shell.remove(this.ref);
    return left;
  }
}

/** The limits after a change; what is not named stays. */
function limitsOf(input: TeamInput["limits"], now = defaultTeamLimits()): Team["limits"] {
  const { members = now.members, atOnce = now.atOnce, keep = {}, until = now.until } = input || {};
  return {
    members: within(members, 1, TEAM_MEMBERS_MAX),
    atOnce: within(atOnce, 1, TEAM_AT_ONCE_MAX),
    keep: { claude: within(keep.claude ?? now.keep.claude, 0, 100), codex: within(keep.codex ?? now.keep.codex, 0, 100) },
    ...(until ? { until } : {}),
  };
}

/* ---- all teams --------------------------------------------------------------- */

export class Teams {
  private readonly store: TeamStore;
  private readonly lock: TeamLock;
  private readonly home: Home;
  private rooms = new Map<string, Room>();
  /** Conversations of the teams, also of deleted ones. */
  private sessions = new Set<string>();
  /** This Harbor conducts the teams; there can be a second one on the data. */
  private acting = false;
  /** Why the folder of the teams cannot be used. */
  private blocked?: string;
  private closed = false;
  private holding = false;
  private readonly removing = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private tickedAt = 0;
  private lockedAt = 0;
  private revision = Date.now();
  private listed?: TeamsState;
  private telling?: ReturnType<typeof setTimeout>;
  private tellAt = 0;
  private comparedAt = -Infinity;
  private told = { at: -Infinity, all: "", calm: "" };

  constructor(
    directory: string,
    private readonly deps: TeamsDependencies,
  ) {
    this.store = new TeamStore(directory);
    this.lock = new TeamLock(directory);
    this.home = {
      deps,
      now: () => this.now(),
      data: dirname(directory),
      held: (hostId, provider) => (this.holding ? "closing" : deps.updating?.(hostId, provider) ? "updating" : undefined),
      runs: (hostId, provider, since) =>
        [...this.rooms.values()].some(
          ({ team, runs, launching }) =>
            team.hostId === hostId &&
            ([...launching.values()].includes(provider) || [...runs.values()].some((run) => run.provider === provider && run.startedAt >= since)),
        ),
      owns: (hostId, provider, id) => this.sessions.add(sessionKey(hostId, provider, id)),
      changed: () => this.changed(),
    };
    this.load();
  }
  /** Team files that could not be read. The other teams are not touched by them. */
  get problems() {
    return this.store.problems;
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  private load() {
    this.rooms = new Map();
    this.sessions = new Set();
    this.blocked = undefined;
    try {
      this.add(this.store.load());
    } catch (error) {
      this.blocked = messageOf(error);
      console.warn("The folder of the teams could not be opened:", this.blocked);
    }
    for (const { id, error } of this.problems) console.warn(`The team ${id} could not be read:`, error);
  }
  private add(saved: SavedTeam[]): Room[] {
    for (const key of this.store.forgotten()) this.sessions.add(key);
    this.listed = undefined;
    return saved.flatMap(({ team, own }) => {
      try {
        for (const { provider, id } of own.sessions) this.sessions.add(sessionKey(team.hostId, provider, id));
        const room = new Room(this.home, this.store.files(team.id), team, own);
        this.rooms.set(team.id, room);
        return [room];
      } catch (error) {
        this.store.failed(team.id, error);
        return [];
      }
    });
  }
  /** Begins to conduct. Until then the teams can only be looked at. */
  start() {
    if (this.timer || this.closed) return;
    this.tickedAt = this.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
    this.takeLock();
  }
  /** Takes the teams over as soon as no other Harbor conducts them. */
  private takeLock() {
    this.lockedAt = this.now();
    let mine = this.acting;
    try {
      mine = this.lock.hold();
      this.blocked = undefined;
    } catch (error) {
      if (!mine) this.blocked = messageOf(error);
      console.warn("The lock of the teams could not be written:", messageOf(error));
    }
    if (mine === this.acting) return this.loadHeld();
    // Another one may have changed everything since it was read, or does so now.
    for (const room of this.rooms.values()) room.close(false);
    this.load();
    this.acting = mine && !this.blocked;
    if (this.acting) for (const room of this.rooms.values()) room.guarded(() => room.open());
    this.changed();
  }
  private loadHeld() {
    if (!this.store.waits) return;
    const rooms = this.add(this.store.loadHeld());
    if (this.acting) for (const room of rooms) room.guarded(() => room.open());
    this.changed();
  }
  /** Looks after everything once. Runs every second. */
  tick() {
    if (this.closed) return;
    const now = this.now();
    const passed = Math.max(0, now - this.tickedAt);
    this.tickedAt = now;
    if (Math.abs(now - this.lockedAt) >= LOCK_MS) this.takeLock();
    if (this.acting) for (const room of this.rooms.values()) room.guarded(() => room.tick(passed));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.telling);
    for (const room of this.rooms.values()) room.guarded(() => room.close());
    const release = () => {
      try {
        this.lock.release();
      } catch (error) {
        // The next Harbor sees that the one that wrote it is gone.
        console.warn("The lock of the teams could not be taken away:", messageOf(error));
      }
    };
    // Another Harbor must not write into a folder that is still written to.
    if ([...this.rooms.values()].some((room) => room.taking)) void this.written().then(release);
    else release();
  }

  // -- Telling the others ---------------------------------------------------------

  private changed() {
    this.listed = undefined;
    this.plan(this.comparedAt + TELL_MS);
  }
  private plan(at: number) {
    if (!this.timer || this.closed || (this.telling && this.tellAt <= at)) return;
    clearTimeout(this.telling);
    this.tellAt = at;
    this.telling = setTimeout(() => this.tell(), Math.max(0, at - performance.now()));
    this.telling.unref();
  }
  private tell() {
    this.telling = undefined;
    this.comparedAt = performance.now();
    const { teams } = this.list();
    const all = JSON.stringify(teams);
    const calm = JSON.stringify(teams.map(({ updatedAt: _, line: __, unseen, ...rest }) => ({ ...rest, unseen: !!unseen })));
    if (all === this.told.all) return;
    // Only words and times are new: that can wait a little.
    if (calm === this.told.calm && this.comparedAt < this.told.at + TELL_QUIET_MS) return this.plan(this.told.at + TELL_QUIET_MS);
    this.told = { at: this.comparedAt, all, calm };
    this.deps.changed();
  }
  list(): TeamsState {
    return (this.listed ??= {
      revision: ++this.revision,
      teams: [...this.rooms.values()].map((room) => room.brief()).sort((a, b) => b.createdAt - a.createdAt),
      ...(this.problems.length ? { lost: this.problems.map(({ id, error }) => ({ id, error })) } : {}),
    });
  }
  /** For the desktop app: whether to stay in the background, and awake. */
  background(): TeamsBackground {
    const live = [...this.rooms.values()].map(({ team }) => team).filter(({ status }) => teamIsLive(status));
    const count = (...states: TeamStatus[]) => live.filter(({ status }) => states.includes(status)).length;
    const soon = this.now() + AWAKE_REST_MS;
    return {
      teams: live.length,
      working: count("starting", "working"),
      waiting: count("waiting"),
      titles: live.map(({ title }) => title),
      keepAwake: live.some(({ status, restUntil }) => status === "starting" || status === "working" || (status === "resting" && (restUntil ?? 0) <= soon)),
    };
  }

  // -- Around the teams --------------------------------------------------------------

  power(event: "suspend" | "resume") {
    if (event === "resume") return this.tick();
    for (const room of this.rooms.values()) room.save(3);
  }
  /** No new turn starts, for example while a CLI is updated. */
  hold() {
    this.holding = true;
  }
  release() {
    this.holding = false;
  }
  /** Settles when nothing is on its way into a folder of the user. */
  async written() {
    await Promise.allSettled([...this.rooms.values()].map((room) => room.taking));
  }
  /** Ends every running turn. The teams go on with the next start of Harbor. */
  async stopAll() {
    this.hold();
    for (const room of this.rooms.values()) room.guarded(() => room.interrupt());
    this.power("suspend");
    const end = performance.now() + QUIT_MS;
    while ([...this.rooms.values()].some((room) => room.runs.size) && performance.now() < end) await new Promise((done) => setTimeout(done, 50));
    this.power("suspend");
  }
  ownsSession(hostId: string, provider: AgentProvider, sessionId: string) {
    return this.sessions.has(sessionKey(hostId, provider, sessionId));
  }

  async create(input: TeamInput): Promise<Team> {
    const { deps } = this;
    const { members = [], hostId } = input;
    const goal = clean(input.goal, TEAM_GOAL_SIZE);
    if (!goal) throw fail("무엇을 함께 할지 적어 주세요.");
    if (!deps.host(hostId)) throw fail("서버를 고르세요.", 404);
    if (members.some((m) => m.role === "leader")) throw fail("리더는 한 명입니다.");
    if (members.length >= TEAM_MEMBERS_MAX) throw fail(`팀원은 리더까지 ${TEAM_MEMBERS_MAX}명을 둘 수 있습니다.`);
    this.mustAct();
    const [cwd, providers] = await Promise.all([deps.resolve(hostId, input.cwd), deps.providers(hostId)]);
    const provider = input.leader?.provider || leaderProvider(providers);
    if (!provider) throw fail("이 서버에는 Claude Code도 Codex도 없습니다. 하나를 설치하고 로그인한 뒤 다시 해 주세요.");
    for (const one of [provider, ...members.map((m) => m.provider)])
      if (!providers.includes(one)) throw fail(`이 서버에는 ${providerName(one)}가 없습니다.`);
    // Harbor may have been closed while the server answered.
    this.mustAct();
    if (this.rooms.size >= TEAMS_TOTAL) throw fail(`팀은 ${TEAMS_TOTAL}개까지 둘 수 있습니다. 끝난 팀을 지워 주세요.`, 409);

    const id = randomUUID();
    const now = this.now();
    const limits = limitsOf(input.limits);
    const rules = clean(input.rules, TEAM_TEXT_SIZE);
    const check = clean(input.check, 1000);
    const title = clean(input.title, TEAM_TITLE_SIZE);
    const context = clean(input.context, TEAM_GOAL_SIZE);
    const access = input.access || "full";
    const team: Team = {
      id,
      title: title || teamTitle(goal),
      goal,
      ...(rules ? { rules } : {}),
      hostId,
      cwd,
      access,
      copies: input.copies !== false && access !== "read",
      status: "starting",
      phase: "plan",
      limits: { ...limits, members: Math.max(limits.members, members.length + 1) },
      createdAt: now,
      updatedAt: now,
      members: [],
      tasks: [],
      opinions: [],
      gatherings: [],
      questions: [],
      checks: [],
      ...(check ? { check, checkBy: "user" } : {}),
      usage: [],
      seq: 0,
      rev: 0,
      seen: 0,
    };
    const files = this.store.files(id);
    files.create();
    const room = new Room(this.home, files, team, { ...freshOwn(), ...(title ? { named: true } : {}), ...(context ? { context } : {}) });
    this.rooms.set(id, room);
    room.open();
    room.begin(input, { ...input.leader, provider }, providers);
    return team;
  }
  /** Deletes a team that is over, with its copies, branches and files. */
  async remove(id: string): Promise<{ left: string[] }> {
    const room = this.act(id);
    if (!room.isEnded) throw fail("먼저 팀을 끝내거나 그만두세요.", 409);
    if (room.isBusy) throw fail("아직 멈추는 중입니다. 잠시 뒤에 다시 지워 주세요.", 409);
    if (room.taking) throw fail("결과를 내 폴더에 넣는 중입니다. 끝난 뒤에 지워 주세요.", 409);
    this.removing.add(id);
    try {
      const left = await room.clear();
      this.store.forget(room.own.sessions.map((s) => sessionKey(room.team.hostId, s.provider, s.id)));
      room.close(false);
      this.rooms.delete(id);
      this.store.remove(id);
      return { left };
    } finally {
      this.removing.delete(id);
      this.changed();
    }
  }

  // -- One team ------------------------------------------------------------------------

  private room(id: string): Room {
    const room = this.rooms.get(id);
    if (!room) throw fail("팀을 찾을 수 없습니다.", 404);
    return room;
  }
  private mustAct() {
    if (this.closed) throw fail("Harbor를 닫는 중입니다.", 503);
    if (this.acting) return;
    throw this.blocked ? fail(`팀을 저장하는 폴더를 쓸 수 없습니다: ${this.blocked}`, 503) : fail("지금은 다른 Harbor가 이 팀들을 돌리고 있습니다.", 409);
  }
  private act(id: string): Room {
    const room = this.room(id);
    this.mustAct();
    if (this.removing.has(id)) throw fail("이 팀을 지우는 중입니다.", 409);
    return room;
  }
  get = (id: string): Team => this.room(id).team;
  changes = (id: string, after: number, rev: number): TeamChanges => this.room(id).changes(after, rev);
  log = (id: string, query: TeamLogQuery): { log: TeamEvent[]; more: boolean } => this.room(id).entries(query);
  turns = (id: string, member?: string): TeamTurn[] => this.room(id).turns(member);
  turn = (id: string, turnId: string, after: number) => this.room(id).turn(turnId, after);
  away = (id: string): TeamAway => this.room(id).away();
  code = async (id: string) => this.room(id).code();
  difference = async (id: string, path: string) => this.room(id).difference(path);
  files = async (id: string) => this.deps.shell.files(this.room(id).ref);

  change = (id: string, input: TeamChange): Team => this.act(id).change(input);
  control = (id: string, action: TeamAction): Team => this.act(id).control(action);
  say = (id: string, message: { to: string; text: string; key?: string }): Team => this.act(id).sayAsUser(message);
  answer = (id: string, questionId: string, answer: string): Team => this.act(id).answerQuestion(questionId, answer);
  addMember = (id: string, input: TeamMemberInput): Team => this.act(id).addMember(input);
  changeMember = (id: string, memberId: string, input: TeamMemberChange): Team => this.act(id).changeMember(memberId, input);
  memberControl = (id: string, memberId: string, action: TeamMemberAction): Team => this.act(id).memberControl(memberId, action);
  addTask = (id: string, input: { title: string; detail?: string; owner?: string }): Team => this.act(id).addTask(input);
  changeTask = (id: string, task: string, input: { state?: "open" | "dropped"; owner?: string }): Team => this.act(id).changeTask(task, input);
  decide = (id: string, opinionId: string, decision: { keep: boolean; why?: string }): Team => this.act(id).decide(opinionId, decision);
  seen = (id: string, seq: number): void => this.act(id).seen(seq);
  apply = async (id: string) => this.act(id).apply();
}

const sessionKey = (hostId: string, provider: AgentProvider, id: string) => `${hostId}\n${provider}\n${id}`;

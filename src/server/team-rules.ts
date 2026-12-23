import { providerName, type AgentProvider } from "../shared/agent-provider.js";
import {
  teamCodeWaits,
  teamNames,
  teamOpinionStateNames,
  teamTaskStateNames,
  type Team,
  type TeamCheck,
  type TeamEvent,
  type TeamGathering,
  type TeamMember,
  type TeamOpinionState,
  type TeamPlace,
  type TeamRole,
  type TeamStance,
  type TeamStrength,
  type TeamSummary,
  type TeamTask,
  type TeamTurn,
} from "../shared/team.js";
import { wellFormed } from "./note-store.js";
import type { News, TurnReason } from "./team-cards.js";
import type { LimitReading, LimitWindow } from "./team-ports.js";
import type { Mail, Own, OwnGathering, OwnMember } from "./team-store.js";
import { CONVERSATION_GONE } from "./team-stream.js";

/**
 * The conductor's decisions, without its hands: whom to call and why, who gets
 * which task, whether a turn may start, when the team stands still. Every
 * function only looks at what it is given.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** The leader hears of finished and blocked work together: so long after the
 * last piece, but not later than this after the first. */
export const BUNDLE_MS = 20 * SECOND;
export const BUNDLE_MAX_MS = 90 * SECOND;
/** A turn that is not over by then is cut off and goes on in the next one. */
export const TURN_MS = 180 * MINUTE;
/** What happens after the end time: how long others may hand in, how often the
 * leader is called to finish, how long a turn may still take, when the team
 * ends whatever it has. */
export const LATE_CALL_MS = 5 * MINUTE;
export const LATE_CALLS = 2;
export const LATE_TURN_MS = 10 * MINUTE;
export const LATE_END_MS = 15 * MINUTE;
/** An AI that rests for longer than this is not waited for when another can do
 * the work. */
export const LONG_REST_MS = 30 * MINUTE;
/** Turns in a row that run until they are cut off, before the work stops. */
export const OVERTIME_MAX = 3;
/** The pauses before a failed turn is tried again. After the last one the
 * member is given up. */
export const RETRY_MS = [30 * SECOND, 2 * MINUTE, 10 * MINUTE];
/** A round of a gathering waits this long for one who was told of it, and for
 * one who could not be told at all. */
export const VIEW_MS = 20 * MINUTE;
export const VIEW_UNTOLD_MS = 40 * MINUTE;
export const VIEW_TURNS = 2;
/** After this a dispute is the leader's to end. */
export const DISPUTE_MS = 10 * MINUTE;
export const DISPUTE_STANCES = 6;
/** Turns that end without the task being over. */
export const AGAIN_MAX = 3;
/** Work that does not fit with the others' this often is the leader's matter. */
export const CLASHES_MAX = 5;
/** Questions between two members without anything coming out of it. */
export const PING_PONG = 6;
/** Turns of the whole team without anything coming out of it. */
export const BARREN_TURNS = 40;
/** Final checks that fail in a row, then the user is asked. */
export const CHECK_FAILS = 5;
/** The leader is called for nothing this often, then the user is asked. */
export const IDLE_CALLS = 2;
export const REVIEW_ROUNDS = 3;
/** Tokens of a conversation from which on a new one costs less. */
export const LARGE_CONVERSATION = 150_000;
/** Between two turns that start in one team. */
export const START_GAP_MS = SECOND;
/** Percent above what the user wants to keep: from here on one at a time. */
const NEAR_LIMIT = 5;
/** When nobody knows what is left, one turn goes ahead. By then it has said
 * how much, or it never will. */
export const LEARN_MS = 90 * SECOND;
/** A limit whose end nobody told us is looked at again after this. */
export const UNKNOWN_REST_MS = 15 * MINUTE;
const READING_OLD_MS = 15 * MINUTE;

export const NEWS_ENTRIES = 30;
export const NEWS_SIZE = 8000;
const NEWS_LINE = 160;
/** The prompt shows this much of one entry (see newsLine in team-cards). */
const NEWS_WHOLE = 2900;

export function cut(text: string, size: number): string {
  const whole = text.trim();
  return whole.length > size ? `${wellFormed(whole.slice(0, size - 1)).trimEnd()}…` : whole;
}
export const oneLine = (text: string, size: number) => cut(text.replace(/\s+/g, " "), size);
export const flat = (parts: (string | false | undefined)[], between = " ") => parts.filter(Boolean).join(between);

/* ---- who is who ---------------------------------------------------------- */

export const leaderOf = (team: Pick<Team, "members">) =>
  team.members.find((m) => m.role === "leader" && m.state !== "left")!;
/** Can be called. */
export const isPresent = (m: TeamMember) => m.state !== "left" && m.state !== "failed";
/** The names the members see. */
export const shownName = (team: Team, id: string) =>
  id === "user" ? "사용자" : id === "harbor" ? "Harbor" : id === "all" ? "모두" : team.members.find((m) => m.id === id)?.name || id;
/** A member by what an AI wrote: "나래", "@나래", "나래 (maker)", "m3", "leader". */
export function memberNamed(team: Team, text: string): TeamMember | undefined {
  const name = text.replace(/^@/, "").replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase();
  const here = [...team.members].reverse().sort((a, b) => Number(a.state === "left") - Number(b.state === "left"));
  return (
    here.find((m) => m.name.toLowerCase() === name || m.id === name) ||
    (name === "leader" || name === "리더" ? leaderOf(team) : undefined)
  );
}
export const taskOf = (team: Team, id: string | undefined) => team.tasks.find((t) => t.id === id);
export const isOver = (task: TeamTask | undefined) => !task || task.state === "done" || task.state === "dropped";

/* ---- mail ---------------------------------------------------------------- */

/** Who is called for a piece of news, and who sees it in the middle of a turn. */
export const hears = {
  /** Of the user to one member; to everybody. */
  userToOne: { wake: "now", push: true },
  userToAll: { push: true },
  question: { wake: "now", push: true },
  answer: { wake: "now", push: true },
  /** To one member or to those on a task. */
  said: { push: true },
  leaderToAll: { push: true },
  memberToAll: {},
  gathering: { wake: "now", push: true },
  /** Against my opinion, or a decision on it. */
  mine: { push: true },
  /** Opinions, decisions and finished tasks of others. */
  news: {},
  /** For the leader: something is finished, blocked, failed or disputed. */
  report: { wake: "soon" },
  /** What somebody waits for: a check, the user's answer, a merge. */
  outcome: { wake: "now", push: true },
} as const satisfies Record<string, { wake?: "now" | "soon"; push?: boolean }>;
export type Hearing = keyof typeof hears;

/** When this mail starts a turn: at once, a little later, or not at all. */
export function calledAt(mail: Mail[]): number | undefined {
  const now = mail.filter((m) => m.wake === "now").map((m) => m.at);
  if (now.length) return Math.min(...now);
  const soon = mail.filter((m) => m.wake === "soon").map((m) => m.at);
  if (soon.length) return Math.min(Math.max(...soon) + BUNDLE_MS, Math.min(...soon) + BUNDLE_MAX_MS);
}

export function newsOf(team: Team, member: TeamMember, mail: Mail, text = mail.text): News {
  const to = mail.to && mail.to !== member.id ? shownName(team, mail.to) : undefined;
  return {
    ...(mail.seq === undefined ? {} : { seq: mail.seq }),
    from: shownName(team, mail.from),
    ...(to ? { to } : {}),
    kind: mail.kind,
    ...(mail.what ? { what: mail.what } : {}),
    ...(mail.ref ? { ref: mail.ref } : {}),
    text,
    at: mail.at,
    ...(mail.question ? { question: true } : {}),
  };
}

/** Mail as the next prompt carries it, in order. The user's words come whole.
 * The rest shares a fixed room: what calls for something goes first, then the
 * newest; the others are shortened to a line, and what is left only counted. */
export function packNews(team: Team, member: TeamMember, mail: Mail[]): { news: News[]; more: number } {
  const weight = (m: Mail) => (m.from === "user" ? 3 : m.question || m.wake === "now" ? 2 : m.push || m.wake ? 1 : 0);
  const order = mail.map((m, i) => ({ m, i })).sort((a, b) => weight(b.m) - weight(a.m) || b.i - a.i);
  const shown = order.filter(({ m }, n) => m.from === "user" || n < NEWS_ENTRIES);
  const texts = new Map(shown.map(({ m }) => [m, m.from === "user" ? m.text : oneLine(m.text, NEWS_LINE)]));
  let room = NEWS_SIZE;
  for (const { m } of shown) if (m.from !== "user") room -= texts.get(m)!.length;
  for (const { m } of shown) {
    if (m.from === "user") continue;
    const whole = cut(m.text, NEWS_WHOLE);
    const costs = whole.length - texts.get(m)!.length;
    if (costs > room) continue;
    room -= costs;
    texts.set(m, whole);
  }
  const news = mail.flatMap((m) => {
    const text = texts.get(m);
    if (text === undefined) return [];
    const parts = [text.slice(0, NEWS_WHOLE)];
    for (let at = NEWS_WHOLE; at < text.length; at += NEWS_WHOLE) parts.push(text.slice(at, at + NEWS_WHOLE));
    return parts.map((part) => newsOf(team, member, m, part));
  });
  return { news, more: mail.length - texts.size };
}

/* ---- whom to call --------------------------------------------------------- */

/** What a member waits for before it can go on with its task: a member's id,
 * "user", "time", or "harbor" for a check or a gathering. */
export function waitsFor(team: Team, own: Own, m: TeamMember): string | undefined {
  const ask = own.asks.find((a) => a.from === m.id);
  if (ask) return ask.to;
  // One that was asked about earlier work does not hold up the new.
  if (team.questions.some((q) => q.state === "open" && q.member === m.id && (!q.task || !m.task || q.task === m.task))) return "user";
  if (m.wakeAt !== undefined) return "time";
  if (
    team.checks.some((c) => c.endedAt === undefined && c.by === m.id) ||
    team.gatherings.some((g) => g.by === m.id && (g.stage === "first" || g.stage === "answer")) ||
    // While the result is judged none begins.
    (!own.finish && own.gatherings.some((g) => g.by === m.id))
  )
    return "harbor";
}

/** The gathering that wants something from this member now. */
export function roundFor(team: Team, own: Own, m: TeamMember): TeamGathering | undefined {
  const g = team.gatherings.find((one) => one.id === own.gathering?.id);
  if (!g || !own.gathering || (own.gathering.turns[m.id] || 0) >= VIEW_TURNS) return;
  if (g.stage === "decide") return g.by === m.id ? g : undefined;
  return (g.stage === "first" || g.stage === "answer") && g.members.includes(m.id) && !g.ready.includes(m.id) ? g : undefined;
}

export type Call = {
  member: string;
  reason: TurnReason;
  since: number;
  /** Who goes first when not all can: the user's word, then the leader. */
  rank: number;
};
/** Whether a sleeping member has to be called now, and why. */
export function callFor(team: Team, own: Own, m: TeamMember, now: number): Call | undefined {
  const mine = own.members[m.id];
  if (!mine || m.turn || !isPresent(m) || (mine.retryAt ?? 0) > now) return;
  const task = taskOf(team, m.task);
  // Its copy is being put together with the others' for a moment.
  if (task?.state === "merging") return;
  const leads = m.role === "leader";
  const called = mine.mail.filter((x) => x.wake === "now");
  if (mine.halted && !called.length) return;
  const due = calledAt(mine.mail);
  const fromUser = called.some((x) => x.from === "user");
  const call = (reason: TurnReason, since: number, rank = 3): Call => ({
    member: m.id,
    reason,
    since,
    rank: fromUser ? 0 : leads ? 1 : rank,
  });

  const time = m.wakeAt !== undefined && m.wakeAt <= now;
  const heard = due !== undefined && due <= now;
  if (own.finish?.step === "review" && own.finish.critic === m.id) {
    // It may have asked somebody about the result, or have a check run.
    const waits = own.finish.tries > 0 && !time && !heard && waitsFor(team, own, m);
    return waits ? undefined : call("review", own.finish.at, 1);
  }
  if (leads && own.late && !own.finish && own.late.calls < LATE_CALLS) {
    // The others hand in what they have first, but nobody waits long for it.
    const others = team.members.some((x) => x !== m && x.turn) || team.tasks.some((t) => t.state === "merging");
    return !others || fromUser || own.late.calls > 0 || own.late.spent >= LATE_CALL_MS ? call("late", 0) : undefined;
  }
  // After the leader's last word only the user calls somebody.
  if (own.late && own.finish && !fromUser) return;
  const round = roundFor(team, own, m);
  if (round) return call("gather", round.at, 2);

  const newTask = task?.state === "doing" && mine.told !== task.id;
  // Who has begun hands in what there is, but nobody begins any more.
  if (own.late && newTask && !fromUser) return;
  // It never did anything, so it does not know its part yet.
  if (!mine.begun && !mine.retell)
    return leads || newTask || heard || time ? call("first", due ?? task?.startedAt ?? team.createdAt, 2) : undefined;
  if (mine.cut) return call("cut", m.lastAt ?? now, 2);
  if (newTask && !called.some((x) => x.question)) return call("task", task.startedAt ?? now);
  if (time) return call("time", m.wakeAt!, 2);
  if (heard) return call(leads && called.every((x) => !x.question && x.kind !== "reply") ? "lead" : "mail", due, 2);
  if (task?.state === "doing" && !waitsFor(team, own, m)) return call("again", m.lastAt ?? now);
}
/** Whether a sleeping member will be called by itself later. */
export function callsLater(own: Own, m: TeamMember, now: number): boolean {
  const mine = own.members[m.id];
  if (!mine || m.turn || !isPresent(m)) return false;
  if (mine.halted) return mine.mail.some((x) => x.wake === "now");
  return m.wakeAt !== undefined || (mine.retryAt ?? 0) > now || calledAt(mine.mail) !== undefined;
}
/** Whether a member goes on in a new conversation. Every step of a turn reads
 * the whole conversation again, so one that has grown large is left behind
 * where new work begins; the prompt then tells what came before. */
export function outgrown(m: TeamMember, mine: OwnMember, reason: TurnReason): boolean {
  const inHand = m.task !== undefined && m.task === mine.told;
  return (mine.size ?? 0) > LARGE_CONVERSATION && !inHand && (reason === "task" || reason === "lead" || reason === "idle");
}
export const inOrder = (calls: Call[]) => [...calls].sort((a, b) => a.rank - b.rank || a.since - b.since);

/* ---- tasks ---------------------------------------------------------------- */

/** Open tasks and the sleeping members that get them now. `rests`: whether an
 * AI rests for long while another one could work. */
export function assignments(team: Team, own: Own, now: number, rests: (provider: AgentProvider) => boolean = () => false): { task: TeamTask; member: TeamMember }[] {
  if (own.late || own.finish) return [];
  const present = team.members.filter(isPresent);
  const free = new Set(
    present.filter((m) => {
      const mine = own.members[m.id];
      return !m.turn && !m.task && mine && !mine.halted && !mine.locked && (mine.retryAt ?? 0) <= now;
    }),
  );
  const anybody = present.filter((m) => m.role !== "leader" && m.role !== "critic");
  // Nobody else may join, so the leader does it. A critic only judges.
  const alone = !anybody.length && team.limits.members <= 1;
  // Work without a role may change files, and only an own copy can hold that.
  const makers = anybody.some((m) => m.place === "own") ? anybody.filter((m) => m.place === "own") : anybody;
  const finished = (m: TeamMember) => team.tasks.filter((t) => t.owner === m.id && t.state === "done").length;
  const given: { task: TeamTask; member: TeamMember }[] = [];
  // The user may be about to take it off.
  const unsure = Object.values(own.asked).flatMap((q) => (q.about === "drop" ? [q.task] : []));
  for (const task of team.tasks) {
    if (task.state !== "open" || unsure.includes(task.id) || task.after.some((id) => !isOver(taskOf(team, id)))) continue;
    const role = task.role && present.filter((m) => m.role === task.role);
    const who = task.owner ? present.filter((m) => m.id === task.owner) : role?.length ? role : alone ? present.filter((m) => m.role === "leader") : makers;
    const before = new Set(task.after.map((id) => taskOf(team, id)?.owner));
    const [member] = who
      .filter((m) => free.has(m) && (task.owner || !rests(m.provider)))
      .sort((a, b) => Number(before.has(b.id)) - Number(before.has(a.id)) || finished(a) - finished(b));
    if (!member) continue;
    free.delete(member);
    given.push({ task, member });
  }
  return given;
}

/** Tasks that wait for each other in a circle, when there are any. */
export function circleIn(tasks: Pick<TeamTask, "id" | "after">[]): string[] | undefined {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const clear = new Set<string>();
  const walk = (id: string, path: string[]): string[] | undefined => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    if (clear.has(id)) return;
    for (const next of byId.get(id)?.after || []) {
      const circle = walk(next, [...path, id]);
      if (circle) return circle;
    }
    clear.add(id);
  };
  for (const { id } of tasks) {
    const circle = walk(id, []);
    if (circle) return circle;
  }
}
/** "t3", "T3 (index)" or "3" as the number of a task. */
export function taskId(text: string): string | undefined {
  const number = /^[#T]?\s*0*(\d{1,5})\b/i.exec(text.trim())?.[1];
  return number && `T${number}`;
}

/* ---- opinions -------------------------------------------------------------- */

/** Who is against an opinion now, after every change of mind. */
export function against(by: string, stances: Pick<TeamStance, "member" | "stance">[]): string[] {
  const now = new Map<string, "for" | "against">([[by, "for"]]);
  for (const { member, stance } of stances) {
    if (stance !== "changed") now.set(member, stance);
    // One who never spoke has nothing to change.
    else if (now.has(member)) now.set(member, now.get(member) === "for" ? "against" : "for");
  }
  return [...now].filter(([, stance]) => stance === "against").map(([member]) => member);
}
export const opinionState = (by: string, stances: Pick<TeamStance, "member" | "stance">[]): TeamOpinionState =>
  against(by, stances).length ? "disputed" : "open";

/* ---- gatherings ------------------------------------------------------------ */

/** Whether nobody is left to wait for in this round. */
export function roundIsOver(team: Team, g: TeamGathering, own: OwnGathering, awake: number): boolean {
  return g.members.every((id) => {
    const m = team.members.find((x) => x.id === id);
    if (!m || !isPresent(m) || g.ready.includes(id) || (own.turns[id] || 0) >= VIEW_TURNS) return true;
    const told = own.told[id];
    return told === undefined ? awake - own.since >= VIEW_UNTOLD_MS : awake - told >= VIEW_MS;
  });
}

/* ---- limits ---------------------------------------------------------------- */

export type Gate = {
  go: boolean;
  /** Only while no other turn of this AI runs. */
  single?: boolean;
  /** What is left is not known: not right after another turn of this AI. */
  blind?: boolean;
  until?: number;
  /** Whether `until` is known or only the next time to look. */
  exact?: boolean;
  window?: LimitWindow["kind"];
  /** The limit is not reached, but what is left is what the user keeps. */
  kept?: { left: number; keep: number };
};
/** Whether a turn of an AI may start, by what is left of its limits. Unknown is
 * no reason to stop: some plans have none, and a turn that runs says more. */
export function gate(
  reading: LimitReading | undefined,
  keep: number,
  rest: { until: number; exact: boolean } | undefined,
  now: number,
): Gate {
  if (rest && rest.until > now) return { go: false, until: rest.until, exact: rest.exact };
  if (!reading) return { go: true, blind: true };
  const old = reading.state === "unknown" || now - reading.at > READING_OLD_MS;
  // After its reset a window's value says nothing. Before it, what is used up
  // stays used up, however old the value is.
  const known = reading.windows.filter((w) => w.resetsAt === undefined || w.resetsAt > now);
  const short = known.filter((w) => w.left <= keep && (w.resetsAt !== undefined || !old));
  if (short.length || (reading.state === "reached" && known.length === reading.windows.length)) {
    const again = Math.max(reading.at + UNKNOWN_REST_MS, now + MINUTE);
    const [last] = [...short].sort((a, b) => (b.resetsAt ?? again) - (a.resetsAt ?? again));
    const left = reading.state === "reached" ? 0 : Math.max(0, Math.round(last.left));
    return {
      go: false,
      until: last?.resetsAt ?? again,
      exact: last?.resetsAt !== undefined,
      window: last?.kind,
      ...(left ? { kept: { left, keep } } : {}),
    };
  }
  if (known.some((w) => w.left - keep < NEAR_LIMIT)) return { go: true, single: true };
  return { go: true, blind: old || known.length < reading.windows.length };
}
const windowNames: Record<LimitWindow["kind"], string> = { session: "5시간 ", week: "7일 ", "model-week": "7일 ", other: "" };
export const clock = (at: number, now: number) => {
  const time = new Date(at);
  const hour = `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
  return time.toDateString() === new Date(now).toDateString() ? hour : `${time.getMonth() + 1}월 ${time.getDate()}일 ${hour}`;
};
export const restWhy = (provider: AgentProvider, { until, exact, window, kept }: Gate, now: number) =>
  `${providerName(provider)} ${windowNames[window || "other"]}${
    kept ? `한도가 ${kept.left}% 남아 쉽니다(남길 사용량 ${kept.keep}%).` : "한도에 닿을 만큼 썼습니다."
  } ${exact && until ? `${clock(until, now)}에 이어서 합니다.` : "풀리면 이어서 합니다."}`;
/** What is left of the tightest window that still counts. */
export function tightest(reading: LimitReading, now: number): LimitWindow | undefined {
  const [first] = reading.windows
    .filter((w) => w.resetsAt === undefined || w.resetsAt > now)
    .sort((a, b) => a.left - b.left);
  return first;
}

/* ---- new members ------------------------------------------------------------ */

const seedOf = (text: string) => [...text].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) >>> 0, 7);
/** A name nobody in the team ever had. Teams begin at different places of the
 * list, so that two teams do not look like the same people. */
export function newName(members: Pick<TeamMember, "name">[], seed: string): string {
  const used = new Set(members.map((m) => m.name));
  const start = seedOf(seed);
  for (let round = 0; ; round++)
    for (let i = 0; i < teamNames.length; i++) {
      const name = teamNames[(start + i) % teamNames.length] + (round ? round + 1 : "");
      if (!used.has(name)) return name;
    }
}
const animals = ["cat", "dog", "fox", "penguin", "frog", "robot"];
const OUTFITS = 4;
/** Every figure once before one comes again in other clothes; the human last. */
export function newFigure(members: Pick<TeamMember, "animal">[], seed: string): { animal: string; outfit: number } {
  const start = seedOf(seed) % animals.length;
  const all = [...animals.slice(start), ...animals.slice(0, start), "human"];
  const times = (animal: string) => members.filter((m) => m.animal === animal).length;
  const least = Math.min(...all.map(times));
  return { animal: all.find((animal) => times(animal) === least)!, outfit: least % OUTFITS };
}
/** Which company's AI a new member is when nobody said. */
export function newProvider(team: Pick<Team, "members">, available: AgentProvider[], role: TeamRole): AgentProvider | undefined {
  const main = (["claude", "codex"] as const).filter((p) => available.includes(p));
  const here = team.members.filter((m) => m.state !== "left");
  const leader = here.find((m) => m.role === "leader")?.provider;
  const outside = role === "critic" || role === "researcher";
  // A second company's eye where there is only one: Antigravity, but once.
  if (main.length < 2 && outside && available.includes("antigravity") && !here.some((m) => m.provider === "antigravity"))
    return "antigravity";
  if (role === "critic" && main.some((p) => p !== leader)) return main.find((p) => p !== leader);
  // Turn by turn: rather the one there are fewer of, and not twice the same.
  const count = (p: AgentProvider) => here.filter((m) => m.provider === p).length;
  const last = here.at(-1)?.provider;
  return [...main].sort((a, b) => count(a) - count(b) || Number(a === last) - Number(b === last))[0] ?? available[0];
}
export const leaderProvider = (available: AgentProvider[]) =>
  (["claude", "codex", "antigravity"] as const).find((p) => available.includes(p));
/** The CLI's own default is its strong one. */
export function modelFor(provider: AgentProvider, strength: TeamStrength): { model?: string; effort?: string } {
  if (provider === "claude") return strength === "normal" ? { model: "sonnet" } : strength === "light" ? { model: "haiku" } : {};
  if (provider === "codex") return strength === "normal" ? { effort: "medium" } : strength === "light" ? { effort: "low" } : {};
  return {};
}
/** Who changes files gets an own copy. The others look at what was put
 * together. A leader without anybody else does the work too. */
export const placeFor = (role: TeamRole, copies: boolean, alone: boolean): TeamPlace =>
  !copies ? "project" : role === "maker" || role === "experimenter" || role === "writer" || alone ? "own" : "shared";

/* ---- finishing --------------------------------------------------------------- */

const listed = (items: string[]) => (items.length > 6 ? `${items.slice(0, 6).join(", ")} and ${items.length - 6} more` : items.join(", "));
/** Why the leader cannot finish yet, for the leader. */
export function notFinished(team: Team): string | undefined {
  const of = (...states: TeamTask["state"][]) => team.tasks.filter((t) => states.includes(t.state)).map((t) => t.id);
  const doing = of("doing", "merging"),
    open = of("open"),
    disputed = team.opinions.filter((o) => o.state === "disputed").map((o) => o.id),
    gathering = team.gatherings.find((g) => g.stage !== "over");
  const reasons = flat(
    [
      doing.length > 0 && `${listed(doing)} still being worked on: wait for it, or \`drop_task\``,
      open.length > 0 && `${listed(open)} not started: \`drop_task\` what is not needed`,
      disputed.length > 0 && `${listed(disputed)} disputed: \`decide\``,
      gathering && `${gathering.id} is running`,
    ],
    "; ",
  );
  return reasons ? `Not yet. ${reasons}.` : undefined;
}
/** Who looks for faults in the result: a critic that did none of the work,
 * rather of another company than the leader's, rather the one that knows it. */
export function criticFor(team: Team, silent: string[], before?: string): TeamMember | undefined {
  const leader = leaderOf(team);
  const [critic] = team.members
    .filter(
      (m) =>
        m.role === "critic" &&
        isPresent(m) &&
        !silent.includes(m.id) &&
        !team.tasks.some((t) => t.owner === m.id && t.state === "done"),
    )
    .sort(
      (a, b) =>
        Number(b.id === before) - Number(a.id === before) ||
        Number(a.provider === leader.provider) - Number(b.provider === leader.provider),
    );
  return critic;
}

/** Time is over and there is nothing more to wait for. */
export const lateIsOver = (team: Team, own: Own) =>
  !!own.late &&
  (own.late.spent >= LATE_END_MS ||
    (own.late.calls >= LATE_CALLS &&
      !own.finish &&
      !team.members.some((m) => m.turn) &&
      !team.tasks.some((t) => t.state === "merging")));

/* ---- failures ---------------------------------------------------------------- */

/** The server did not answer. That says nothing about the member. */
export function isOffline(error: unknown): boolean {
  const { code, level, message, exitCode } = (error || {}) as Record<string, unknown>;
  // A command that ran there and failed: the server is well.
  if (typeof exitCode === "number") return false;
  return (
    /^(ECONN|EHOST|ENET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE)/.test(String(code || "")) ||
    level === "client-timeout" ||
    level === "client-socket" ||
    // The connection broke before the command could say how it ended.
    (!!error && typeof error === "object" && "exitCode" in error) ||
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|timed out while waiting for handshake|연결이 (?:끊|종료)|연결할 수 없|제때 답하지/i.test(
      String(message || ""),
    )
  );
}
export const isUnauthorized = (error: unknown) => (error as { level?: unknown } | undefined)?.level === "client-authentication";
/** The CLI does not know the conversation any more. */
export const isGone = (error: string | undefined) => error === CONVERSATION_GONE;
/** The file in the text of a step: "src/a.ts +3 −1", "src/b.ts 지움". */
export const editedFile = (text: string) => text.replace(/ (?:지움|\+\d+(?: −\d+)?|−\d+)$/, "");
/** Whether a step's file lies in the folder the member works in. */
export const isInside = (file: string) => !/^(?:…|~|[\\/]|[a-z]:)/i.test(file);

/* ---- standing still ------------------------------------------------------------ */

/** What is left when nobody works and nothing is about to start. */
export function standstill(team: Team, own: Own, now: number): "busy" | "waiting" | "idle" {
  const { finish } = own;
  if (own.late) return "busy";
  // A leader that the user stopped decides nothing before it is called again.
  if (team.gatherings.some((g) => g.stage !== "over" && !(g.stage === "decide" && own.members[g.by]?.halted))) return "busy";
  if (team.tasks.some((t) => t.state === "merging") || team.checks.some((c) => c.endedAt === undefined)) return "busy";
  if (team.members.some((m) => m.turn || callsLater(own, m, now))) return "busy";
  const critic = finish?.step === "review" && finish.tries > 0 && team.members.find((m) => m.id === finish.critic);
  if (finish && finish.step !== "ask" && !(critic && waitsFor(team, own, critic) === "user")) return "busy";
  return team.questions.some((q) => q.state === "open") ? "waiting" : "idle";
}

/* ---- short forms ----------------------------------------------------------------- */

/** A long command without its middle. */
function ends(text: string, start = 800, end = 1200): string {
  const left = text.length - start - end;
  return left < 200 ? text : wellFormed(`${text.slice(0, start)}\n… (가운데 ${left}자 줄임) …\n${text.slice(-end)}`);
}
/** How a text begins: its first paragraph, no headings, no list, whole sentences. */
export function opening(text: string, max: number): string {
  const lines = text.trim().split(/\r?\n/);
  const mark = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|`{3})/;
  const start = lines.findIndex((line) => line.trim() && !mark.test(line));
  if (start < 0) return oneLine(text, max);
  const count = lines.slice(start).findIndex((line) => !line.trim() || mark.test(line));
  const first = oneLine(lines.slice(start, count < 0 ? undefined : start + count).join(" "), 4000);
  if (first.length <= max) return first;
  const sentence = [...first.slice(0, max).matchAll(/[.!?](?=\s)/g)].at(-1);
  return sentence && sentence.index > max / 3 ? first.slice(0, sentence.index + 1) : oneLine(first, max);
}
export function summarize(team: Team): TeamSummary {
  const here = team.members.filter((m) => m.state !== "left");
  const over = team.status === "done" || team.status === "stopped";
  const counted = team.tasks.filter((t) => t.state !== "dropped");
  const { id, title, status, phase, hostId, cwd, createdAt, updatedAt } = team;
  return {
    id,
    title,
    status,
    phase,
    ...(team.why ? { why: team.why } : {}),
    ...(team.restUntil ? { restUntil: team.restUntil } : {}),
    hostId,
    cwd,
    createdAt,
    updatedAt,
    ...(team.endedAt ? { endedAt: team.endedAt } : {}),
    members: here.length,
    working: here.filter((m) => m.state === "working").length,
    tasksDone: counted.filter((t) => t.state === "done").length,
    tasks: counted.length,
    asking: team.questions
      .filter((q) => q.state === "open")
      .map((q) => ({
        id: q.id,
        who: shownName(team, q.member),
        kind: q.kind,
        text: q.text,
        ...(q.detail ? { detail: ends(q.detail) } : {}),
        ...(q.part ? { part: q.part } : {}),
        ...(q.options ? { options: q.options } : {}),
        at: q.at,
      })),
    crew: here.map((m) => ({
      id: m.id,
      name: m.name,
      animal: m.animal,
      outfit: m.outfit,
      state: m.state,
      ...(m.role === "leader" ? { leader: true } : {}),
    })),
    ...(team.line ? { line: oneLine(team.line, 200) } : {}),
    ...(over && team.result ? { result: opening(team.result.text, 240) } : {}),
    ...(teamCodeWaits(team) ? { codeWaits: true } : {}),
    unseen: Math.max(0, team.seq - team.seen),
  };
}

/* ---- what a member can read ---------------------------------------------------------- */

const lines = (...parts: (string | false | undefined)[]) => flat(parts, "\n");
/** One entry of the log for an AI. */
export function entryText(team: Team, e: TeamEvent): string {
  const to = e.to ? ` → ${shownName(team, e.to)}` : "";
  const about = flat([e.what, e.ref], " ");
  return lines(`#${e.seq} ${shownName(team, e.who)}${to} (${flat([e.kind, about], ": ")})`, e.text, e.why && `Why: ${e.why}`, e.files?.length ? `Files: ${e.files.join(", ")}` : "");
}
export const taskDetail = (team: Team, t: TeamTask) =>
  lines(
    `${t.id} ${t.title} · ${teamTaskStateNames[t.state]}${t.owner ? ` · ${shownName(team, t.owner)}` : ""}${t.role ? ` · for ${t.role}` : ""}${t.after.length ? ` · after ${t.after.join(", ")}` : ""}`,
    t.detail,
    t.result && `Result: ${t.result}`,
    t.files?.length ? `Files: ${t.files.join(", ")}` : "",
    t.why && `Why: ${t.why}`,
  );
export const opinionDetail = (team: Team, o: Team["opinions"][number]) =>
  lines(
    `${o.id} by ${shownName(team, o.by)} · ${teamOpinionStateNames[o.state]}${o.task ? ` · ${o.task}` : ""}`,
    o.text,
    o.reason && `Because: ${o.reason}`,
    ...o.stances.map((s) => `- ${shownName(team, s.member)} (${s.stance}): ${s.text}`),
    o.decision && `Decided by ${shownName(team, o.decidedBy || "")}: ${o.decision}`,
  );
export const checkDetail = (c: TeamCheck) =>
  lines(
    `${c.id} ${c.command}`,
    c.endedAt === undefined ? "Still running." : c.code === 0 ? "Passed." : c.code === null || c.code === undefined ? "Did not end by itself." : `Failed with code ${c.code}.`,
    c.tail && `Last output:\n${c.tail}`,
  );

/** What an AI has to know of its own past when its conversation does not
 * hold it. */
export function pastOf(team: Team, member: TeamMember, turns: TeamTurn[], log: TeamEvent[]): string {
  const mine = (e: TeamEvent) => e.who === member.id || e.to === member.id;
  const talk = log.filter((e) => mine(e) && (e.kind === "say" || e.kind === "ask" || e.kind === "reply" || e.kind === "user"));
  const done = team.tasks.filter((t) => t.owner === member.id && isOver(t) && t.result);
  const said = turns.filter((t) => t.member === member.id && t.text);
  return cut(
    lines(
      member.role === "leader" && team.plan && `The plan you wrote (#${team.plan.seq}):\n${cut(team.plan.text, 4000)}`,
      done.length > 0 && `Your finished tasks:\n${done.slice(-6).map((t) => `- ${t.id} ${t.title}: ${oneLine(t.result!, 500)}`).join("\n")}`,
      said.length > 0 && `How your last turns ended:\n${said.slice(-6).map((t) => `- ${oneLine(t.text!, 400)}`).join("\n")}`,
      talk.length > 0 && `What was said between you and the others:\n${talk.slice(-15).map((e) => `- #${e.seq} ${shownName(team, e.who)}${e.to ? ` → ${shownName(team, e.to)}` : ""}: ${oneLine(e.text || "", 300)}`).join("\n")}`,
    ),
    12000,
  );
}

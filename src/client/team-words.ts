import { spanLabel } from "../shared/journal";
import { trialOutcomeLabel } from "../shared/notes";
import {
  teamCodeWaits,
  teamMemberStateNames,
  teamRoleNames,
  type Team,
  type TeamAway,
  type TeamEvent,
  type TeamGathering,
  type TeamMember,
  type TeamOpinion,
  type TeamStance,
  type TeamStep,
  type TeamTask,
  type TeamTurn,
} from "../shared/team";
import type { TeamFeed } from "./team-data";

/* What an open team's page says: the log as rows and sentences, tasks and
   opinions in groups. Nothing here knows about the page itself. */

/* ---- who is who ---------------------------------------------------------- */

export type Person = Pick<
  TeamMember,
  "id" | "name" | "animal" | "outfit" | "role" | "job" | "cwd"
> & { left: boolean };
export type People = Record<string, Person>;
export const peopleOf = (team: Team): People =>
  Object.fromEntries(
    team.members.map(({ id, name, animal, outfit, role, job, cwd, state }) => [
      id,
      { id, name, animal, outfit, role, job, cwd, left: state === "left" },
    ]),
  );
export const nameOf = (people: People, id: string | undefined) =>
  !id
    ? ""
    : id === "user"
      ? "나"
      : id === "harbor"
        ? "Harbor"
        : id === "all"
          ? "모두"
          : people[id]?.name || id;

/** What a member does, or what it waits for. */
export function memberStanding(
  { state, waitsFor, wakeAt }: Pick<TeamMember, "state" | "waitsFor" | "wakeAt">,
  people: People,
): string {
  if (state !== "asleep" || !waitsFor) return teamMemberStateNames[state];
  if (waitsFor === "user") return "내 답을 기다림";
  if (waitsFor !== "time") return `${nameOf(people, waitsFor)}의 답을 기다림`;
  if (!wakeAt) return "때를 기다림";
  const at = new Date(wakeAt);
  return `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}에 다시 봄`;
}

/* ---- the log as rows ----------------------------------------------------- */

/** Something somebody said. The rest of the log is one quiet line each. */
export function isTalk({ kind, what }: TeamEvent): boolean {
  switch (kind) {
    case "say":
    case "ask":
    case "reply":
    case "user":
    case "opinion":
    case "verdict":
      return true;
    case "question":
      return what !== "gone" && what !== "unanswered";
    case "gather":
      return what !== "answers" && what !== "deciding";
    case "finish":
      return what === "proposed";
    case "note":
      return what === "plan" || what === "fact" || what === "trial";
    default:
      return false;
  }
}
/** What else belongs between the talk: something finished, failed or stopped. */
export const isMilestone = ({ kind, what }: TeamEvent) =>
  (kind === "task" && (what === "done" || what === "blocked" || what === "dropped")) ||
  kind === "check" ||
  kind === "finish" ||
  (kind === "member" && what === "failed") ||
  (kind === "question" && what === "unanswered") ||
  (kind === "merge" && what !== "merged") ||
  (kind === "state" && what !== "started" && what !== "awake");

type TalkRow = {
  key: string;
  kind: "talk";
  event: TeamEvent;
  /** Says who speaks to whom; a second text of the same one does without. */
  head: boolean;
  /** What it answers. */
  about?: TeamEvent;
  /** It stands right under what it answers. */
  under: boolean;
};
type LineRow = {
  key: string;
  kind: "line";
  event: TeamEvent;
  /** The turn that finished the task whose end this is. */
  turn?: TeamEvent;
};
export type Row =
  TalkRow | LineRow | { key: string; kind: "day"; at: number } | { key: string; kind: "new" };

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

const isEnd = ({ kind, what }: TeamEvent) =>
  (kind === "turn" && what === "over") || (kind === "task" && what === "done");
/** The end of a task and that of the turn that finished it stand close together
 * in the log, in either order, and tell the same. */
function oneEnd(a: TeamEvent, b: TeamEvent): Pick<LineRow, "event" | "turn"> | undefined {
  const [turn, event] = a.kind === "turn" ? [a, b] : [b, a];
  const { at, ms = 0, task = event.ref } = turn;
  return a.kind !== b.kind && task === event.ref && event.at >= at - ms && event.at < at + 60_000
    ? { event, turn }
    : undefined;
}

/** The log in order, with a line at each new day and after the entry `mark`. */
export function rowsOf(log: TeamEvent[], show: (event: TeamEvent) => boolean, mark = 0): Row[] {
  const rows: Row[] = [];
  const said = new Map<string, TeamEvent>();
  /** What each one ended last. */
  const ends = new Map<string, LineRow>();
  let before: TeamEvent | undefined;
  let marked = !mark;
  for (const event of log) {
    const talk = isTalk(event);
    if (talk) said.set(`#${event.seq}`, event);
    if (!show(event)) continue;
    let broken = !before;
    if (before && !sameDay(before.at, event.at)) {
      rows.push({ key: `day${event.seq}`, kind: "day", at: event.at });
      broken = true;
    }
    if (!marked && event.seq > mark) {
      marked = true;
      if (before) {
        rows.push({ key: "new", kind: "new" });
        broken = true;
      }
    }
    if (broken) ends.clear();
    if (talk) {
      const about = event.ref ? said.get(event.ref) : undefined;
      const under = !!about && about === before && !broken;
      const goesOn =
        !broken &&
        !event.ref &&
        (event.kind === "say" || event.kind === "user" || event.kind === "ask") &&
        before?.kind === event.kind &&
        before.what === event.what &&
        !before.ref &&
        before.who === event.who &&
        before.to === event.to &&
        event.at - before.at < 5 * 60_000;
      rows.push({ key: `${event.seq}`, kind: "talk", event, about, under, head: !goesOn });
    } else {
      const row: LineRow = { key: `${event.seq}`, kind: "line", event };
      if (isEnd(event)) {
        const last = ends.get(event.who);
        const both = last && oneEnd(last.event, event);
        if (both) {
          Object.assign(last, both);
          ends.delete(event.who);
          continue;
        }
        ends.set(event.who, row);
      }
      rows.push(row);
    }
    before = event;
  }
  return rows;
}

/** Answers right under what they answer. For a part that is over or short: in
 * the running log they stay where they were said. */
export function threads(rows: Row[]): Row[] {
  const answers = new Map<TeamEvent, Row[]>();
  const known = new Set(rows.map((row) => ("event" in row ? row.event : undefined)));
  const top = rows.filter((row) => {
    if (row.kind !== "talk" || row.event.kind !== "reply" || !row.about || !known.has(row.about))
      return true;
    const list = answers.get(row.about) || [];
    answers.set(row.about, [...list, { ...row, under: true, head: true }]);
    return false;
  });
  const placed = (row: Row): Row[] =>
    "event" in row ? [row, ...(answers.get(row.event) || []).flatMap(placed)] : [row];
  return top.flatMap(placed).map((row, index, all) => {
    const before = all[index - 1];
    return row.kind === "talk" &&
      !row.head &&
      !(before?.kind === "talk" && before.event.who === row.event.who && !before.about)
      ? { ...row, head: true }
      : row;
  });
}

const sameRow = (a: Row | undefined, b: Row) =>
  !!a &&
  a.key === b.key &&
  a.kind === b.kind &&
  (!("event" in a) || !("event" in b) || a.event === b.event) &&
  (a.kind !== "line" || b.kind !== "line" || a.turn === b.turn) &&
  (a.kind !== "talk" ||
    b.kind !== "talk" ||
    (a.head === b.head && a.about === b.about && a.under === b.under));
/** An answer, and what somebody goes on to say, belong to the entry before. */
const staysBelow = (row: Row) => row.kind === "talk" && (row.under || !row.head);
export type Chunk = { id: number; rows: Row[] };
/** Rows in pieces that keep their entries for good, so that a new entry
 * touches only the last piece. Pieces without news stay the same object. */
export function chunksOf(rows: Row[], size: number, before: Chunk[]): Chunk[] {
  const chunks: Chunk[] = [];
  let id = 0;
  for (const row of rows) {
    // They stay in its piece, like a day or the line above what is new.
    const at = "event" in row && !staysBelow(row) ? Math.floor(Number(row.key) / size) : id;
    if (chunks.length && at === id) chunks[chunks.length - 1].rows.push(row);
    else chunks.push({ id: at, rows: [row] });
    id = at;
  }
  const known = new Map(before.map((chunk) => [chunk.id, chunk]));
  const next = chunks.map((chunk) => {
    const old = known.get(chunk.id);
    return old?.rows.length === chunk.rows.length &&
      chunk.rows.every((row, i) => sameRow(old.rows[i], row))
      ? old
      : chunk;
  });
  return next.length === before.length && next.every((chunk, i) => chunk === before[i])
    ? before
    : next;
}

/** What stands together. */
export function blocksOf(rows: Row[]): Row[][] {
  const blocks: Row[][] = [];
  for (const row of rows) {
    const last = blocks.at(-1);
    if (last && staysBelow(row)) last.push(row);
    else blocks.push([row]);
  }
  return blocks;
}

/* ---- the words of an entry ------------------------------------------------- */

const facts = (...parts: (string | number | false | undefined)[]) =>
  parts.filter(Boolean).join(" · ");

/** What was said. Some entries only name what they are about. */
export function saidOf({ kind, what, ref, text, why }: TeamEvent, team: Team | undefined): string {
  if (kind === "opinion") {
    const opinion = team?.opinions.find((one) => one.id === ref);
    if (what === "kept" || what === "dropped") return why || opinion?.decision || "";
    return text || (what === "offered" && opinion?.text) || "";
  }
  if (text) return text;
  if (kind === "gather") {
    const gathering = team?.gatherings.find((one) => one.id === ref);
    return (what === "called" ? gathering?.topic : gathering?.conclusion) || "";
  }
  if (kind === "question") {
    const question = team?.questions.find((one) => one.id === ref);
    return (what === "answered" ? question?.answer : question?.text) || "";
  }
  return (kind === "finish" && team?.result?.text) || why || "";
}
/** The reason beside what was said, when there is one of its own. */
export const reasonOf = ({ kind, what, why, text }: TeamEvent) =>
  text &&
  why &&
  why !== text &&
  kind !== "question" &&
  !(kind === "opinion" && (what === "kept" || what === "dropped"))
    ? why
    : "";
/** The command a permission is about; of a long one what was held back. */
export function commandOf({ kind, what, ref, why }: TeamEvent, team: Team | undefined): string {
  if (kind !== "question" || what !== "held") return "";
  const question = team?.questions.find((one) => one.id === ref);
  return question?.part || question?.detail || why || "";
}
/** All of a command of which `commandOf` is a part. */
export function wholeCommandOf({ kind, what, ref }: TeamEvent, team: Team | undefined): string {
  if (kind !== "question" || what !== "held") return "";
  const question = team?.questions.find((one) => one.id === ref);
  return (question?.part && question.detail) || "";
}
/** Whom it is said to: a member, the user, everybody, or the ones at a task. */
export function hearerOf({ kind, what, ref, to }: TeamEvent, team: Team | undefined) {
  if (kind !== "question") return to;
  return what === "answered" ? team?.questions.find((one) => one.id === ref)?.member : "user";
}
/** An opinion in one line, and what it says beyond that: some write a page
 * where a sentence was asked for. Without a line of its own the first sentence
 * is it, unless that is as long as a page itself. */
export function claimOf({ title, text }: { title?: string; text: string }) {
  if (title) return { title, more: text === title ? "" : text };
  const [, first = "", rest = text] =
    /^(.{4,120}?(?:[.!?](?=\s|$)|(?=\n)|$))\s*([\s\S]*)$/.exec(text.trim()) || [];
  // Not in the middle of something bold or of code.
  return (first.split("**").length + first.split("`").length) % 2
    ? { title: "", more: text }
    : { title: first, more: rest };
}
/** The opinion or the question it is about, in its own words. */
export function topicOf({ kind, what, ref }: TeamEvent, team: Team | undefined): string {
  if (kind === "opinion" && what !== "offered") {
    const opinion = team?.opinions.find((one) => one.id === ref);
    return opinion ? claimOf(opinion).title || opinion.text : "";
  }
  if (kind === "question" && what === "answered") {
    const question = team?.questions.find((one) => one.id === ref);
    return question?.part || question?.detail || question?.text || "";
  }
  return "";
}
/** What kind of talk it is, in a word beside "가온 → 나래". */
export function talkWord({ kind, what, ref }: TeamEvent): string {
  switch (kind) {
    case "ask":
      return "질문";
    case "reply":
      return "답";
    case "opinion":
      return facts(
        what === "for"
          ? "찬성"
          : what === "against"
            ? "반대"
            : what === "changed"
              ? "생각을 바꿈"
              : what === "kept"
                ? "채택"
                : what === "dropped"
                  ? "버림"
                  : "의견",
        ref,
      );
    case "say":
      return what === "first"
        ? facts("모임에서 먼저 낸 생각", ref)
        : what === "answer"
          ? facts("모임에서 한 답", ref)
          : "";
    case "gather":
      return facts(what === "called" ? "모임을 부름" : "모임의 결론", ref);
    case "user":
      return what === "goal" ? "목표" : "";
    case "question":
      return what === "answered" ? "답" : what === "held" ? "허락을 구함" : "질문";
    case "finish":
      return "다 됐다고 봄";
    case "verdict":
      return what === "pass" ? "결과 통과" : "결과에서 틀린 곳";
    case "note":
      return what === "plan" ? "계획" : what === "trial" ? "해 본 것" : "알아낸 것";
    default:
      return "";
  }
}

/** How long something has been going on. */
export const soFar = (ms: number) => (ms < 60_000 ? "방금 시작" : `${spanLabel(ms)}째`);
/** "12분 일함 · 파일 3개 고침 · 명령 5번" */
export const didText = (did: TeamEvent["did"], ms?: number) =>
  facts(
    ms !== undefined && `${spanLabel(ms)} 일함`,
    !!did?.files && `파일 ${did.files}개 고침`,
    !!did?.commands && `명령 ${did.commands}번`,
    !!did?.searches && `검색 ${did.searches}번`,
    !!did?.reads && !did.files && !did.commands && `파일 ${did.reads}개 읽음`,
  );

/** Whether the result was looked at, by the check and by another AI, and whether
 * its code is still to be taken over. */
export function resultFacts({ result, status, phase, check, code }: Team): string[] {
  if (!result) return [];
  const { checked, reviewed } = result;
  const over = status === "done" || status === "stopped";
  // The leader has handed it in, and nobody has said yet that it holds.
  if (reviewed === undefined && !over)
    return [phase === "check" ? "검사하는 중" : "다른 AI가 확인하는 중"];
  return [
    checked === undefined
      ? check
        ? "검사하지 않음"
        : "검사 명령이 없었음"
      : checked
        ? "검사 통과"
        : "검사 실패",
    reviewed ? "다른 AI가 확인함" : "다른 AI가 확인하지 않음",
    ...(over && teamCodeWaits({ code }) ? ["아직 내 폴더에 넣지 않음"] : []),
  ];
}
/** How many files are missing: the last line can stand for the rest of them. */
export const missingCount = (missing: string[]) => {
  const rest = /^그 밖에 (\d+)개$/.exec(missing.at(-1) || "");
  return missing.length + (rest ? Number(rest[1]) - 1 : 0);
};

export type Line = {
  /** Who did it, when it is somebody in particular. */
  who?: string;
  text: string;
  /** More about it, folded when long. */
  more?: string;
  /** What the team was given, where `more` says the same for the user. */
  whole?: string;
  /** What a command printed. */
  output?: string;
  tone?: "bad" | "wait";
};
const stateWords: Record<string, string> = {
  started: "팀을 시작함",
  paused: "잠시 멈춤",
  resumed: "이어서 함",
  resting: "사용량이 풀릴 때까지 쉼",
  waiting: "내 답을 기다림",
  awake: "다시 일함",
  done: "끝남",
  stopped: "그만둠",
};
const taskWords: Record<string, string> = {
  added: "더함",
  started: "시작",
  done: "끝남",
  blocked: "막힘",
  dropped: "안 하기로 함",
  reopened: "다시 엶",
  changed: "바꿈",
};
const memberWords: Record<string, string> = {
  left: "나감",
  failed: teamMemberStateNames.failed,
  changed: "바뀜",
};

/** A step of the work as one sentence. `turn` is the one that finished it. */
export function lineOf(event: TeamEvent, team: Team | undefined, turn?: TeamEvent): Line {
  const { kind, what = "", ref, text, why, who } = event;
  const task = team?.tasks.find((one) => one.id === (ref?.startsWith("T") ? ref : event.task));
  const named = task ? `${task.id} ${task.title}` : ref?.startsWith("T") ? ref : event.task;
  switch (kind) {
    case "task": {
      const known = what === "done" ? task?.result : what === "blocked" ? task?.why : "";
      const more = why || (text !== task?.title && text) || known || "";
      const words = turn?.text || "";
      const same = flat(more).startsWith(flat(words).slice(0, 80));
      return {
        who,
        text: facts(named || text || "할 일", taskWords[what] || "바꿈"),
        more: same ? more : words,
        whole: same ? "" : more,
        tone: what === "blocked" ? "wait" : undefined,
      };
    }
    case "member": {
      const member = team?.members.find((one) => one.id === who);
      // Many come at once: what each is there for stands on its own page.
      if (what === "joined") return { who, text: facts(member?.job || text, "들어옴") };
      return {
        who,
        text: memberWords[what] || "바뀜",
        more: why || text || (what === "failed" ? member?.error : ""),
        tone: what === "failed" ? "bad" : undefined,
      };
    }
    case "turn":
      return what === "cut"
        ? { who, text: "차례가 도중에 끊김", more: why || text, tone: "wait" }
        : { who, text: didText(event.did, event.ms) || "차례가 끝남", more: text };
    case "check": {
      const check = team?.checks.find((one) => one.id === ref);
      const code = event.code ?? check?.code;
      const ms = event.ms ?? (check?.endedAt ? check.endedAt - check.startedAt : 0);
      const passed = what === "passed";
      return {
        text: facts(
          passed ? "검사 통과" : "검사 실패",
          !passed && typeof code === "number" && `코드 ${code}`,
          !!ms && spanLabel(ms),
        ),
        more: check?.command || text,
        output: check?.tail,
        tone: passed ? undefined : "bad",
      };
    }
    case "merge": {
      const files = !!event.files?.length && `파일 ${event.files.length}개`;
      if (what === "conflict")
        return {
          who,
          text: facts(named, "합치다 다른 일과 부딪힘"),
          more: event.files?.join("\n") || text,
          tone: "wait",
        };
      if (what === "left")
        return {
          who,
          text: facts(named, `함께 넣지 않은 파일 ${event.files?.length || 0}개`),
          more: event.files?.join("\n"),
        };
      return what === "applied"
        ? { who, text: text || facts("내 폴더에 넣음", files) }
        : { who, text: facts(named, "합침", files) };
    }
    case "question":
      return {
        who,
        text:
          what !== "unanswered"
            ? "질문이 필요 없어짐"
            : why
              ? "허락을 받지 않아 실행하지 않음"
              : "답을 받지 않고 끝남",
        more: why || text,
      };
    case "gather":
      return {
        text: facts(
          ref,
          what === "deciding" ? "다 듣고 정하는 중" : "모두 답해서 서로 반박하기 시작",
        ),
      };
    case "finish":
      return what === "accepted"
        ? { text: "결과를 받아들임", more: text }
        : { text: "다시 고치기로 함", more: why || text, tone: "wait" };
    case "state":
      return {
        text: stateWords[what] || text || "바뀜",
        more: why || (stateWords[what] ? text : ""),
        tone: what === "resting" || what === "waiting" ? "wait" : undefined,
      };
    default:
      return { who, text: text || why || "", more: text && why };
  }
}

/* ---- what the user writes --------------------------------------------------- */

/** What is said of a text longer than Harbor takes. It is not cut: the end of a
 * pasted text is often what matters. */
export function overLimit(text: string, most: number): string {
  const { length } = text.trim();
  return length > most
    ? `${most.toLocaleString()}자까지 쓸 수 있는데 지금 ${length.toLocaleString()}자입니다.`
    : "";
}

const standsStill: Partial<Record<Team["status"], string>> = {
  starting: "준비가 끝나면 읽습니다.",
  resting: "사용량이 풀리면 읽습니다.",
  paused: "이어서를 누르면 읽습니다.",
};
/** When a team that stands still reads what the user writes now; "" is at once.
 * Whoever is still at work reads it before its turn ends. */
export const readsNext = ({ team, live }: Pick<TeamFeed, "team" | "live">, to: string): string =>
  (live[to]?.state !== "working" && team && standsStill[team.status]) || "";
/** The same for something the user has said: "" once it was read. */
export function readsWhen(
  { kind, seq, at, to = "" }: TeamEvent,
  feed: Pick<TeamFeed, "team" | "live" | "log">,
): string {
  if (kind !== "user") return "";
  const next = readsNext(feed, to);
  if (!next) return "";
  const since = feed.log.filter((event) => event.kind === "state").at(-1)?.seq ?? 0;
  const atWork = feed.log.some(
    (event) =>
      event.kind === "turn" && event.who === to && event.seq > seq && event.at - event.ms! <= at,
  );
  return seq > since && !atWork ? next : "";
}

/* ---- what the user missed -------------------------------------------------- */

export type AwayPart = { text: string; go: "questions" | "tasks" | "opinions" | "checks" | "flow" };
export function awayParts(away: TeamAway): AwayPart[] {
  const { passed, failed } = away.checks;
  const decided = [
    away.kept.length && `${away.kept.length}개 채택`,
    away.dropped.length && `${away.dropped.length}개 버림`,
  ].filter(Boolean);
  const parts: (AwayPart | false)[] = [
    !!away.tasksDone.length && { text: `할 일 ${away.tasksDone.length}개 끝남`, go: "tasks" },
    !!decided.length && { text: `의견 ${decided.join(", ")}`, go: "opinions" },
    !!away.disputed.length && { text: `다투는 의견 ${away.disputed.length}개`, go: "opinions" },
    !!(passed || failed) && {
      text: failed ? `검사 ${failed}번 실패` : `검사 ${passed}번 통과`,
      go: "checks",
    },
    !!away.joined.length && { text: `팀원 ${away.joined.length}명 들어옴`, go: "flow" },
    !!away.left.length && { text: `팀원 ${away.left.length}명 나감`, go: "flow" },
    !!away.said && { text: `오간 말 ${away.said}개`, go: "flow" },
    !!away.questions.length && { text: `답할 질문 ${away.questions.length}개`, go: "questions" },
  ];
  return parts.filter((part): part is AwayPart => !!part);
}

/* ---- tasks, opinions, gatherings ------------------------------------------- */

export type TaskGroup = {
  id: "doing" | "blocked" | "next" | "over";
  name: string;
  tasks: TeamTask[];
};
export function taskGroups(tasks: TeamTask[]): TaskGroup[] {
  const of = (...states: TeamTask["state"][]) =>
    tasks.filter((task) => states.includes(task.state));
  const groups: TaskGroup[] = [
    { id: "doing", name: "하는 중", tasks: of("doing", "merging") },
    { id: "blocked", name: "막힘", tasks: of("blocked") },
    { id: "next", name: "다음", tasks: of("open") },
    {
      id: "over",
      name: "끝남",
      tasks: of("done", "dropped").sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)),
    },
  ];
  return groups.filter((group) => group.tasks.length);
}

export type OpinionGroup = { id: TeamOpinion["state"]; name: string; opinions: TeamOpinion[] };
const lastWord = (opinion: TeamOpinion) =>
  opinion.decidedAt || opinion.stances.at(-1)?.at || opinion.at;
/** What still needs a decision first, and the newest first in each group. */
export const opinionGroups = (opinions: TeamOpinion[]): OpinionGroup[] =>
  (
    [
      ["disputed", "다투는 중"],
      ["open", "정해지기 전"],
      ["kept", "채택"],
      ["dropped", "버림"],
    ] as const
  ).map(([id, name]) => ({
    id,
    name,
    opinions: opinions
      .filter((opinion) => opinion.state === id)
      .sort((a, b) => lastWord(b) - lastWord(a)),
  }));
/** Where everybody stands by their last word. */
export function sides(stances: TeamStance[]) {
  const last = new Map(stances.map(({ member, stance }) => [member, stance]));
  const of = (side: TeamStance["stance"]) =>
    [...last].filter(([, stance]) => stance === side).map(([member]) => member);
  return { for: of("for"), against: of("against"), changed: of("changed") };
}

/** What each one said in a gathering: first alone, then to the others. */
export function gatheringTalk(gathering: TeamGathering, log: TeamEvent[]) {
  const said = log.filter((event) => event.kind === "say" && event.ref === gathering.id);
  return {
    first: said.filter((event) => event.what === "first"),
    answers: said.filter((event) => event.what === "answer"),
  };
}

/* ---- the turns of one member ------------------------------------------------ */

const endWords: Record<NonNullable<TeamTurn["how"]>, string> = {
  done: "",
  stopped: "멈춤",
  lost: "도중에 끊김",
  limit: "사용량 한도에 닿음",
  login: "로그인이 필요함",
  failed: "실패",
};
export const turnText = ({ how, did, startedAt, endedAt }: TeamTurn) =>
  endedAt ? facts(how && endWords[how], didText(did, endedAt - startedAt)) : "일하는 중";

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
/** The step in which a turn wrote its last words, which the turn itself has
 * only in one line and cut. */
export const lastWords = (steps: TeamStep[], text = "") =>
  steps
    .filter((step) => step.kind === "text" && text && flat(step.text).startsWith(text.slice(0, 80)))
    .at(-1);

/** How Harbor begins a message to an AI that is more than what somebody said. */
const beginnings: [RegExp, string][] = [
  [/^offers: /, "의견"],
  [/^is for it: /, "찬성"],
  [/^objects: /, "반대"],
  [/^has changed its mind: /, "생각을 바꿈"],
  [/^It is decided: /, "채택"],
  [/^Dropped: /, "버림"],
  [/^wrote the plan: /, "계획"],
  [/^finished "(.*?)": /, "끝냄: $1"],
  [/^is blocked on "(.*?)": /, "막힘: $1"],
  [/^cannot work any more: /, "일할 수 없음"],
  [/^ended (G\d+) \(.*?\): /, "$1의 결론"],
  [/^answers Q\d+ \([\s\S]*?\): /, "답"],
  [/^added (?=T\d)/, "할 일 더함"],
  [/^changed (T\d+): /, "$1 바꿈"],
  [/^took (T\d+ \(.*?\)) off the list(?:: |\. )/, "$1 뺌"],
];
/** What Harbor tells an AI in the user's name, and in its own words. */
const forUser =
  /^(?:The user (?:calls|opened|changed|took) |The conditions nobody may |There are no fixed |The check is now `|You may (?:run commands now|read and change files|only read))/;
/** What reached a member while it worked. */
export function heardOf({ text: line, detail }: TeamStep) {
  const [, from = "", said = line] = /^([^:\n]{1,40}): ([\s\S]*)$/.exec(line) || [];
  const text = detail || said;
  const who = from !== "사용자" ? from : forUser.test(text) ? "Harbor" : "나";
  for (const [begins, how] of beginnings) {
    const match = begins.exec(text);
    if (match)
      return {
        who,
        how: how.replace("$1", () => match[1]),
        text: text
          .slice(match[0].length)
          .replace(/ (?:Reason|Because): /, "\n이유: ")
          .replace(/ Files: (?=[^\n]+$)/, "\n파일: ")
          .replace(/ ?Stop working on it\.$/, ""),
      };
  }
  return { who, how: undefined, text };
}

const valueWords = new Map(
  Object.entries({
    ...teamRoleNames,
    ...trialOutcomeLabel,
    all: "모두",
    plan: "계획",
    for: "찬성",
    against: "반대",
    changed: "생각을 바꿈",
    fact: "알아낸 것",
    trial: "해 본 것",
  }),
);
/** What a member told its team with one of the team's tools. Harbor keeps the
 * values of such a call, one to a line, and lists among them as JSON. */
export function toldOf(detail: string, people: People) {
  const about: string[] = [];
  const said: string[] = [];
  const files: string[] = [];
  const names = Object.values(people).map((person) => person.name);
  for (const [index, line] of detail.split("\n").entries()) {
    const word = valueWords.get(line);
    const list = listOf(line);
    if (word) about.push(word);
    else if (/^[TOGC]\d{1,5}$/.test(line) || names.includes(line)) about.push(line);
    else if (!index && /^\d{1,4}$/.test(line)) about.push(`${line}분 뒤`);
    else if (line === "true" || line === "false") {
      const [yes, no] = about.some((one) => /^O\d/.test(one))
        ? ["채택", "버림"]
        : about.some((one) => /^T\d/.test(one))
          ? ["다시 엶", ""]
          : ["통과", "틀린 곳이 있음"];
      about.push(line === "true" ? yes : no);
    } else if (list)
      for (const item of list) {
        if (/^T\d{1,5}$/.test(item)) about.push(`${item} 다음`);
        else if (/\.\w{1,8}$/.test(item)) files.push(item);
        else said.push(`- ${item}`);
      }
    // The number of an entry says nothing to the reader.
    else if (!/^#\d+$/.test(line)) said.push(line);
  }
  return { about: about.filter(Boolean), text: said.join("\n").trim(), files };
}
/** Texts, or the names of tasks, members and ideas. Harbor cuts a long call
 * off: then those that are whole. */
function listOf(line: string): string[] | undefined {
  if (!/^\[(?:"|\{|\]$)/.test(line) || !/(?:\]|…)$/.test(line)) return;
  const each =
    line[1] === "{" ? /"(?:title|job|text)":("(?:[^"\\]|\\.)*")/g : /("(?:[^"\\]|\\.)*")/g;
  try {
    return [...line.matchAll(each)].map(([, text]) => JSON.parse(text));
  } catch {
    return;
  }
}

export type StepGroup = { n: number; steps: TeamStep[] };
/** Looking around is one line, however many files it takes. */
export function stepGroups(steps: TeamStep[]): StepGroup[] {
  const groups: StepGroup[] = [];
  const looks = (step: TeamStep) => step.kind === "read" || step.kind === "search";
  for (const step of steps) {
    const last = groups.at(-1);
    if (last && looks(step) && looks(last.steps[0])) last.steps.push(step);
    else groups.push({ n: step.n, steps: [step] });
  }
  return groups;
}

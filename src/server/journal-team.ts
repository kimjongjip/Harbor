import { TEAM_TALK } from "../shared/day.js";
import { teamRoleNames, type Team, type TeamEvent, type TeamEventKind } from "../shared/team.js";
import type { MessageItem } from "../shared/types.js";
import { teamShort } from "./team-shell.js";

/** Among the conversations of a day a team is one, under this name. */
export const teamChatId = (teamId: string) => TEAM_TALK + teamId;
export const teamOfChat = (sessionId: string) =>
  sessionId.startsWith(TEAM_TALK) ? sessionId.slice(TEAM_TALK.length) : undefined;
/** Reports lie in a folder of the team among Harbor's own: where that is says
 * nothing to a reader. */
export const teamFile = (teamId: string, file: string) =>
  file.split(`/${teamShort(teamId)}/`).at(-1)!;

/** What a reader of the day needs of a team: what the user said, what was
 * planned, tried and decided and why, and what came out. Not who told whom
 * what. */
const kinds: TeamEventKind[] = ["user", "note", "opinion", "gather", "task", "check", "question", "verdict", "state", "turn"];

const joined = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" ");
/** Lines come together in the journal's material: each has to end by itself. */
const ended = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const nameIn = (team: Team, id?: string) =>
  !id || id === "harbor"
    ? "Harbor"
    : id === "user"
      ? "사용자"
      : team.members.find((member) => member.id === id)?.name || "팀원";
/** Of a turn the journal takes one answer, so each statement is a turn. */
const statement = (id: string, at: number, text: string): MessageItem[] => [
  { id: `${id}:from`, kind: "user", origin: "channel", text: "팀", at },
  { id, kind: "assistant", phase: "final_answer", text, at },
];

/** The log as statements, in order. */
export function teamTalk(team: Team, log: TeamEvent[]): MessageItem[] {
  const name = (id?: string) => nameIn(team, id);
  const items: MessageItem[] = [];
  const user = (id: string, at: number, text: string) => {
    if (text.trim()) items.push({ id, kind: "user", text, at });
  };
  const says = (id: string, at: number, text: string) => void items.push(...statement(id, at, text));
  for (const event of log) {
    const { at, ref, what } = event;
    const id = String(event.seq);
    const text = event.text?.trim() || "";
    const why = event.why?.trim() || "";
    if (event.kind === "user") user(id, at, text);
    else if (event.kind === "note" && what === "plan")
      says(id, at, `계획 (${name(event.who)}): ${text}`);
    else if (event.kind === "note" && (what === "fact" || what === "trial"))
      says(id, at, joined(`${what === "fact" ? "알아낸 것" : "해 본 것"} (${name(event.who)}): ${ended(text)}`, why));
    else if (event.kind === "opinion" && (what === "kept" || what === "dropped")) {
      const opinion = team.opinions.find((one) => one.id === ref);
      if (!opinion) continue;
      const against = opinion.stances
        .filter((stance) => stance.stance === "against")
        .map((stance) => `${name(stance.member)}: ${stance.text}`);
      says(
        id,
        at,
        joined(
          `${what === "kept" ? "채택한" : "버린"} 의견 (${name(opinion.by)}): ${ended(opinion.text)}`,
          `정한 이유 (${name(event.who)}): ${ended(why || opinion.decision || "적지 않음")}`,
          against.length > 0 && `반대한 말: ${against.join(" / ")}`,
        ),
      );
    } else if (event.kind === "gather" && what === "over") {
      const gathering = team.gatherings.find((one) => one.id === ref);
      if (gathering)
        says(id, at, `모여서 생각한 것: ${ended(gathering.topic)} 결론: ${gathering.conclusion || text || "정하지 못함"}`);
    } else if (event.kind === "task" && (what === "done" || what === "blocked" || what === "dropped")) {
      const task = team.tasks.find((one) => one.id === ref);
      if (!task) continue;
      const head = what === "done" ? "끝난 일" : what === "blocked" ? "막힌 일" : "하지 않기로 한 일";
      const reason = why || task.why;
      says(
        id,
        at,
        joined(
          `${head} (${name(task.owner || event.who)}): ${ended(task.title)}`,
          what === "done" ? `결과: ${task.result || text}` : reason && `이유: ${reason}`,
        ),
      );
    } else if (event.kind === "check" && (what === "passed" || what === "failed")) {
      const check = team.checks.find((one) => one.id === ref);
      says(id, at, joined(`검사 ${what === "passed" ? "통과" : "실패"}:`, check?.command || team.check || text));
    } else if (event.kind === "question" && what === "answered") {
      const question = team.questions.find((one) => one.id === ref);
      // A command that was let through is no word about the work.
      if (question?.kind === "question")
        user(id, at, `“${question.text}”라는 물음에: ${question.answer || text}`);
    } else if (event.kind === "question" && what === "asked") {
      if (team.questions.find((one) => one.id === ref)?.state === "open")
        says(id, at, `사용자의 답을 기다리는 물음 (${name(event.who)}): ${text}`);
    } else if (event.kind === "question" && what === "unanswered") {
      const held = team.questions.find((one) => one.id === ref)?.kind === "permission";
      const head = held ? "허락을 받지 않아 실행하지 않은 명령" : "답을 받지 않고 끝난 물음";
      says(id, at, `${head} (${name(event.who)}): ${why || text}`);
    } else if (event.kind === "verdict") {
      const member = team.members.find((one) => one.id === event.who);
      says(
        id,
        at,
        joined(
          `결과를 검토한 말 (${name(event.who)}${member ? `, ${teamRoleNames[member.role]}` : ""}):`,
          what === "pass" ? "문제없음." : "다시 하도록 돌려보냄.",
          text,
          why,
        ),
      );
    } else if (event.kind === "state" && what === "done")
      says(id, at, `팀의 결과: ${team.result?.text || text}`);
    else if (event.kind === "state" && what === "stopped")
      says(id, at, joined("끝내지 않고 그만둠.", why || text || team.why, team.result?.text));
  }
  return items;
}

/** So long after a day its page can still tell what a team is at now. */
const SOON_MS = 12 * 3600_000;
/** What a team is at, for a day on which it did not end. */
function atWork(team: Team) {
  const doing = team.tasks.filter((task) => task.state === "doing" || task.state === "merging");
  const open = team.tasks.filter((task) => task.state === "open").length;
  return joined(
    "아직 일하는 중.",
    doing.length > 0 && `하고 있는 일: ${doing.map((task) => `${task.title} (${nameIn(team, task.owner)})`).join(", ")}.`,
    open > 0 && `기다리는 할 일: ${open}개.`,
    team.line && `지금까지: ${team.line}`,
  );
}

/** One page of a team as the journal reads a conversation, the newest first,
 * for a day that ends at `to`. `spans`: when its members were at work. */
export function readTeamChat(
  teams: {
    get(id: string): Team;
    log(
      id: string,
      options: { before?: number; limit?: number; kinds?: TeamEventKind[] },
    ): { log: TeamEvent[]; more: boolean };
  },
  id: string,
  cursor: string | undefined,
  to: number,
  now = Date.now(),
): { items: MessageItem[]; nextCursor: string | null; spans?: [number, number][] } {
  let team: Team;
  try {
    team = teams.get(id);
  } catch {
    // Deleted since: what the day's record says about it remains.
    return { items: [], nextCursor: null };
  }
  const newest = cursor === undefined;
  const spans = team.members.flatMap(({ turn, turnStartedAt }): [number, number][] =>
    newest && turn && turnStartedAt ? [[turnStartedAt, now]] : [],
  );
  const present =
    newest && team.status === "working" && now - to < SOON_MS
      ? statement("now", to - 1, atWork(team))
      : [];
  for (let before = newest ? undefined : Number(cursor); ; ) {
    const page = teams.log(id, { ...(before === undefined ? {} : { before }), limit: 200, kinds });
    const first = page.log.at(0)?.seq;
    for (const { kind, at, ms } of page.log) if (kind === "turn" && ms) spans.push([at - ms, at]);
    const items = [...teamTalk(team, page.log), ...present];
    if (!page.more || first === undefined || first === before) {
      const goal = team.rules ? `${ended(team.goal)} 바꿀 수 없는 조건: ${team.rules}` : team.goal;
      return {
        items: [{ id: "goal", kind: "user", text: goal, at: team.createdAt }, ...items],
        nextCursor: null,
        spans,
      };
    }
    // A page of which nothing is told must not look like the end.
    if (items.length) return { items, nextCursor: String(first), spans };
    before = first;
  }
}

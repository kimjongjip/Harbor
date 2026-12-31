import type { CrewPose } from "./crew-poses";
import { hearerOf, isTalk, memberStanding, peopleOf, saidOf } from "./team-words";
import type { TeamFeed } from "./team-data";
import {
  teamMemberStateNames,
  teamStatusNames,
  type Team,
  type TeamChanges,
  type TeamEvent,
  type TeamMember,
} from "../shared/team";

/* A member of a team as somebody in the office: what the scene shows of it. */

export type SceneMember = {
  id: string;
  name: string;
  job: string;
  animal: string;
  outfit: number;
  leader: boolean;
  look: "working" | "calling" | "thinking" | "asleep" | "queued" | "failed" | "done" | "paused";
  /** What its picture shows it doing. */
  scene?: CrewPose;
  doing?: string;
  since: number;
  says?: { id: string; text: string; to?: string };
};
type Look = SceneMember["look"];

const standing: Record<Look, string> = {
  working: "일하는 중",
  thinking: "생각하는 중",
  calling: "내 답 기다림",
  queued: "차례 기다림",
  failed: teamMemberStateNames.failed,
  asleep: "쉼",
  done: "끝남",
  paused: "잠시 멈춤",
};
/** What it does, or what it waits for, in a few words. */
export const standingOf = ({ look, doing }: SceneMember) =>
  (look !== "failed" && look !== "working" && doing) || standing[look];

/** How long words stand over a head. */
const SAID_MS = 45_000;

/** "src/client/App.tsx 고치는 중" as "App.tsx 고치는 중"; of a web address the
 * site stays. No line ends behind the hyphens of an option like "--test". */
const brief = (doing: string) =>
  doing
    .replace(/[^\s"'|]*[\\/][^\s"'|]*/g, (path) => {
      const parts = path.split(/[\\/]/).filter(Boolean);
      if (parts.length < 2) return path;
      if (/^[\w-]+(?:\.[\w-]+)+$/.test(parts[0])) return parts[0];
      const last = parts[parts.length - 1];
      return parts.length > 2 || /\.\w+$/.test(last) ? last : path;
    })
    .replace(/(?<=(?:^|\s)-*)-(?=\S)/g, "-\u2060");
/** The sentence ends with what is done: "… 읽는 중". */
function sceneOf(doing: string): CrewPose {
  if (/찾는 중$/.test(doing)) return "search";
  if (/(?:읽는|보는) 중$/.test(doing)) return "read";
  if (/(?:고치는|쓰는|적는|정리하는) 중$/.test(doing)) return "write";
  return /(?:실행 중|검사.* 중)$/.test(doing) ? "run" : "type";
}
/** Words without the marks of Markdown. */
const bare = (text: string) =>
  text
    .replace(/```[^\n]*|^\s*(?:#+|>+|[-*+])\s+|\||-{3,}/gm, " ")
    .replace(/(\*\*|__|`+)(.+?)\1/gs, "$2")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

function lookOf(team: Team, member: TeamMember, state: string, doing?: string): Look {
  if (state === "failed") return "failed";
  if (state === "left") return "paused";
  if (team.status === "done") return "done";
  if (team.status === "stopped") return "paused";
  if (
    team.questions.some((one) => one.member === member.id && one.state === "open") ||
    (state === "asleep" && member.waitsFor === "user")
  )
    return "calling";
  if (state === "working") return !doing || /생각하는 중$/.test(doing) ? "thinking" : "working";
  if (team.status === "paused") return "paused";
  return state === "queued" ? "queued" : "asleep";
}
/** What stands over the head: the last thing said, for a while. A question goes
 * with its answer. */
function wordsOf(team: Team, last: TeamEvent | undefined, now: number): SceneMember["says"] {
  if (!last || now - last.at >= SAID_MS) return;
  const waits = (one: Team["questions"][number]) => one.id === last.ref && one.state === "open";
  if (last.kind === "question" && !team.questions.some(waits)) return;
  const text = bare(saidOf(last, team));
  const to = hearerOf(last, team);
  return text ? { id: `${last.seq}`, text, ...(to ? { to } : {}) } : undefined;
}
export function sceneMember(
  team: Team,
  member: TeamMember,
  live: TeamChanges["live"][string] | undefined,
  last: TeamEvent | undefined,
  now: number,
): SceneMember {
  const { id, name, job, animal, outfit } = member;
  const { state, doing } = live || member;
  const look = lookOf(team, member, state, doing);
  const says = wordsOf(team, last, now);
  return {
    id,
    name,
    job,
    animal,
    outfit,
    leader: member.role === "leader",
    look,
    ...(look === "working" ? { scene: sceneOf(doing!), doing: brief(doing!) } : {}),
    ...(look === "asleep" && member.waitsFor
      ? { doing: memberStanding(member, peopleOf(team)) }
      : {}),
    ...(look === "failed" && member.error ? { doing: member.error } : {}),
    ...(look === "paused" && team.status === "stopped" ? { doing: teamStatusNames.stopped } : {}),
    ...(state === "left" ? { doing: teamMemberStateNames.left } : {}),
    since:
      (look === "done"
        ? team.endedAt
        : look === "working" || look === "thinking"
          ? member.turnStartedAt
          : undefined) ??
      member.lastAt ??
      member.joinedAt,
    ...(says ? { says } : {}),
  };
}

function lastSaid(log: TeamEvent[], member: string) {
  for (let i = log.length - 1; i >= 0; i--)
    if (log[i].who === member && log[i].text && isTalk(log[i])) return log[i];
}
/** All who are in the office. */
export const onStage = ({ team, live, log }: Pick<TeamFeed, "team" | "live" | "log">) =>
  (team?.members || [])
    .filter((member) => member.state !== "left")
    .map((member) =>
      sceneMember(team!, member, live[member.id], lastSaid(log, member.id), Date.now()),
    );

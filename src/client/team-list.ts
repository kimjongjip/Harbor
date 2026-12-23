import { spanLabel } from "../shared/journal";
import { teamPhaseNames, teamStatusNames, type TeamSummary } from "../shared/team";

/** The lists of teams in words. */
export const teamIsOver = ({ status }: Pick<TeamSummary, "status">) =>
  status === "done" || status === "stopped";

/** Those that go on, first the ones that wait for the user, and the finished
 * ones. Inside a list nothing moves while a team works. */
export function teamLists(teams: readonly TeamSummary[]) {
  const newest = (a: TeamSummary, b: TeamSummary) => b.createdAt - a.createdAt;
  return {
    now: teams
      .filter((team) => !teamIsOver(team))
      .sort((a, b) => Number(!!b.asking.length) - Number(!!a.asking.length) || newest(a, b)),
    over: teams
      .filter(teamIsOver)
      .sort((a, b) => (b.endedAt || b.updatedAt) - (a.endedAt || a.updatedAt)),
  };
}

const day = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const time = (at: number) => {
  const date = new Date(at);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
};
/** "15:20", "어제 15:20", "12월 21일". */
export function whenLabel(at: number, now: number) {
  if (day(at) === day(now)) return time(at);
  if (day(at) === day(day(now) - 1)) return `어제 ${time(at)}`;
  if (day(at) === day(day(now) + 26 * 3600_000)) return `내일 ${time(at)}`;
  const date = new Date(at);
  const label = `${date.getMonth() + 1}월 ${date.getDate()}일`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? label
    : `${date.getFullYear()}년 ${label}`;
}
/** How long, also over days. */
export function longSpan(ms: number) {
  const hours = Math.floor(ms / 3600_000);
  if (hours < 48) return spanLabel(ms);
  return `${Math.floor(hours / 24)}일${hours % 24 ? ` ${hours % 24}시간` : ""}`;
}

/** How the team stands: a word, and more about it when there is more. */
export function teamStanding(team: TeamSummary, now: number) {
  const { status, phase, restUntil } = team;
  return {
    word: teamStatusNames[status],
    more:
      status === "working" && phase !== "work"
        ? teamPhaseNames[phase]
        : status === "resting" && restUntil
          ? `${whenLabel(restUntil, now)}에 이어서`
          : !teamIsOver(team)
            ? ""
            : team.codeWaits
              ? "아직 내 폴더에 넣지 않음"
              : team.unseen
                ? "아직 안 봄"
                : "",
  };
}

/** What an AI wrote, without the marks of Markdown, where it stands as simple
 * text. Without lookbehind, which older phones cannot read. */
export const withoutMarks = (text: string) =>
  text
    // The end of the text may have cut a link or bold in two.
    .replace(/!?\[([^\]]+)\]\([^)\s]+(?:\)|$)/g, "$1")
    .replace(/(^|[^/\w])\*\*([^\s/*](?:.*?[^\s/])?)\*\*(?!\/)/g, "$1$2")
    .replace(/(^|\s)\*\*(?=[^\s/*])/g, "$1")
    .replace(/`{3,}[\w-]*|`/g, "")
    .replace(/(^|\s)#{1,6}\s+(?=\S)/g, "$1");
/** The same for a text whose lines Harbor has joined: no table survives that. */
function inOneLine(text = "") {
  const end = /\|\s*:?-{3,}/.test(text) ? text.indexOf("|") : text.length;
  return withoutMarks(text.slice(0, end))
    .replace(/^\s*[-*]\s+/, "")
    .trim();
}

/** What the team last had to say. */
export function teamSays(team: TeamSummary) {
  if (teamIsOver(team)) return inOneLine(team.result) || team.why || inOneLine(team.line);
  if (team.why && !team.asking.length) return team.why;
  return (
    inOneLine(team.line) ||
    (team.status === "starting"
      ? "폴더와 사본을 준비하고 있습니다."
      : team.phase === "plan"
        ? "리더가 프로젝트를 보고 일을 나누고 있습니다."
        : "")
  );
}

export const teamPeople = ({ members, working }: TeamSummary) =>
  !working
    ? `${members}명`
    : working < members
      ? `${members}명 중 ${working}명 일하는 중`
      : `${members}명 일하는 중`;

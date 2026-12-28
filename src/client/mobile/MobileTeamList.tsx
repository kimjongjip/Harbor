import { memo } from "react";
import { ChevronLeft, Users } from "lucide-react";
import type { TeamsState, TeamSummary } from "../../shared/team";
import { teamIsOver, teamLists, teamStanding } from "../team-list";

/** "일하는 중 · 할 일 2/5", "계획 짜는 중", "끝남 · 아직 안 봄" */
function factsOf(team: TeamSummary) {
  const { word, more } = teamStanding(team, Date.now());
  const tasks = !teamIsOver(team) && team.tasks ? `할 일 ${team.tasksDone}/${team.tasks}` : "";
  // A line breaks between two facts, not inside of one.
  return [word, more || tasks]
    .filter(Boolean)
    .map((fact) => fact.replaceAll(" ", "\u00a0"))
    .join(" · ");
}
/** The same colours as the sessions: at work, or the user's turn. */
const activityOf = (team: TeamSummary) =>
  team.asking.length ? "waiting" : team.status === "working" ? "working" : "";

/** The teams in the order of the list, of those that `query` finds. */
export function teamsFound(state: TeamsState | undefined, query: string) {
  const { now, over } = teamLists(state?.teams || []);
  const wanted = query.trim().toLocaleLowerCase();
  return [...now, ...over].filter((team) =>
    `팀 ${team.title}`.toLocaleLowerCase().includes(wanted),
  );
}
/** The teams above the sessions. Without teams there is nothing. */
export const TeamList = memo(function TeamList({
  teams,
  onOpen,
}: {
  teams: TeamSummary[];
  onOpen(id: string): void;
}) {
  if (!teams.length) return null;
  return (
    <section className="host-group" aria-label="팀">
      <h2>팀</h2>
      {teams.map((team) => {
        const [ask] = team.asking;
        return (
          <button
            key={team.id}
            className="session card"
            data-activity={activityOf(team)}
            onClick={() => onOpen(team.id)}
          >
            <span className="session-icon">
              <Users size={20} />
            </span>
            <span className="session-copy">
              <strong>{team.title}</strong>
              {ask ? (
                <small className="team-asking">{`${ask.who}: ${ask.text}`}</small>
              ) : (
                <small>{factsOf(team)}</small>
              )}
            </span>
            {ask ? (
              <span className="request-dot" aria-label="답할 질문 있음" />
            ) : (
              <span className="session-chevron">›</span>
            )}
          </button>
        );
      })}
    </section>
  );
});

/** What stands at the top of the page while a team is open. */
export function TeamHeading({ team, onBack }: { team?: TeamSummary; onBack(): void }) {
  return (
    <>
      <button className="icon-button back-sessions" aria-label="세션 목록" onClick={onBack}>
        <ChevronLeft size={22} />
      </button>
      <div className="session-picker team-heading">
        <strong>{team?.title || "팀"}</strong>
        <small>{team && factsOf(team)}</small>
      </div>
    </>
  );
}

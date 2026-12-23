import { memo, useEffect, useRef, type ComponentProps } from "react";
import { Plus } from "lucide-react";
import type { TeamSummary, TeamsState } from "../shared/team";
import { DebateSidebar } from "./DebateRoom";
import { ResearchSidebar } from "./ResearchLab";
import { teamIsOver, teamLists, teamSays, teamStanding } from "./team-list";
import "./team-page.css";

/** Finished teams beside the ones at work; the page has them all. */
const OVER = 5;

/** The left panel of the tab "팀": the teams, the debates and what is left of
 * the joint work of two AIs, which teams have replaced. */
export function TeamSidebar({
  teams,
  teamId,
  onTeam,
  onNewTeam,
  debates,
  labs,
}: {
  teams?: TeamsState;
  /** The team that is open. */
  teamId: string;
  onTeam(id: string): void;
  onNewTeam(): void;
  debates: ComponentProps<typeof DebateSidebar>;
  labs: ComponentProps<typeof ResearchSidebar>;
}) {
  const past = useRef<HTMLDivElement>(null);
  const opened = useRef(labs.selectedId);
  useEffect(() => {
    // A record opened on the page has its buttons here, below the other lists.
    if (labs.selectedId && labs.selectedId !== opened.current)
      past.current?.scrollIntoView({ block: "nearest" });
    opened.current = labs.selectedId;
  }, [labs.selectedId]);
  return (
    <div className="debate-side teams-side">
      <TeamList teams={teams?.teams} selected={teamId} onTeam={onTeam} onNew={onNewTeam} />
      <DebateSidebar {...debates} />
      {!!labs.state.researchLabs?.length && (
        <div className="teams-side-labs" ref={past}>
          <div className="harbor-side-label">
            <span>지난 공동 작업</span>
          </div>
          <ResearchSidebar {...labs} />
        </div>
      )}
    </div>
  );
}

const TeamList = memo(function TeamList({
  teams,
  selected,
  onTeam,
  onNew,
}: {
  teams?: TeamSummary[];
  selected: string;
  onTeam(id: string): void;
  onNew(): void;
}) {
  const { now, over } = teamLists(teams || []);
  return (
    <div className="teams-side-list">
      <div className="harbor-side-label">
        <span>팀</span>
        <button className="icon-button compact" aria-label="새 팀" title="새 팀" onClick={onNew}>
          <Plus size={14} />
        </button>
      </div>
      {teams && !teams.length && (
        <p className="debate-sidebar-hint">목표를 적으면 여러 AI가 나눠서 함께 합니다.</p>
      )}
      <ul>
        {[...now, ...over.slice(0, OVER)].map((team) => {
          const { word, more } = teamStanding(team, Date.now());
          const does = team.asking.length
            ? `${team.asking[0].who}의 질문에 답해 주세요`
            : teamSays(team);
          return (
            <li key={team.id}>
              <button
                className={team.id === selected ? "active" : ""}
                aria-current={team.id === selected || undefined}
                title={`${team.title} · ${[word, more].filter(Boolean).join(" · ")}`}
                onClick={() => onTeam(team.id)}
              >
                <i
                  data-look={
                    team.asking.length
                      ? "asks"
                      : teamIsOver(team)
                        ? team.unseen
                          ? "new"
                          : "over"
                        : team.status === "working" || team.status === "starting"
                          ? "works"
                          : "rests"
                  }
                  aria-hidden
                />
                <b>{team.title}</b>
                <small>{does || word}</small>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
});

import { memo, useEffect, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { DebateSummary } from "../shared/debate";
import { researchPhaseLabel, researchStatusLabel, type ResearchLabView } from "../shared/research";
import type { Team, TeamFace, TeamSummary, TeamsState } from "../shared/team";
import type { HostView } from "../shared/types";
import { CrewFace, crewKind } from "./CrewCharacter";
import { debateStatusText } from "./DebateRoom";
import { TeamAskBox } from "./TeamAsk";
import { TeamStart } from "./TeamStart";
import {
  longSpan,
  teamIsOver,
  teamLists,
  teamPeople,
  teamSays,
  teamStanding,
  whenLabel,
} from "./team-list";
import { placeName, type TeamPlaceChoice } from "./team-start";
import "./team-page.css";

export type TeamPart = "teams" | "debates" | "labs";
const FACES = 6;
/** Finished teams shown at once. */
const OVER = 10;

/** The page behind the tab "팀": what to begin, what goes on, what came out. */
export const TeamPage = memo(function TeamPage({
  teams,
  debates,
  labs,
  labsWaiting,
  hosts,
  known,
  here,
  part,
  onPart,
  askedAt,
  creating,
  onStarted,
  onTeam,
  onDebate,
  onNewDebate,
  onLab,
  onRemoveLabs,
}: {
  /** Missing while an older Harbor still runs behind this window. */
  teams?: TeamsState;
  debates?: DebateSummary[];
  labs: ResearchLabView[];
  labsWaiting: number;
  hosts: HostView[];
  known: TeamPlaceChoice[];
  here?: TeamPlaceChoice;
  part: TeamPart;
  onPart(part: TeamPart): void;
  /** When a new team was last asked for with a button elsewhere. */
  askedAt: number;
  creating: boolean;
  onStarted(team: Team): void;
  onTeam(id: string): void;
  onDebate(id: string): void;
  onNewDebate(): void;
  onLab(id: string): void;
  onRemoveLabs(ids: string[]): void;
}) {
  const now = useNow();
  const shown = part === "labs" && !labs.length ? "teams" : part;
  const waiting = teams?.teams.filter((team) => team.asking.length).length || 0;
  const parts: { id: TeamPart; name: string; waiting: number }[] = [
    { id: "teams", name: "팀", waiting },
    { id: "debates", name: "토론방", waiting: 0 },
    ...(labs.length ? [{ id: "labs" as const, name: "지난 공동 작업", waiting: labsWaiting }] : []),
  ];
  /** With one computer its name tells nothing apart. */
  const hostName = (id: string) => (hosts.length > 1 && hosts.find((h) => h.id === id)?.name) || "";
  const place = ({ hostId, cwd }: TeamPlaceChoice) =>
    [placeName(cwd), hostName(hostId)].filter(Boolean).join(" · ");
  return (
    <div className="teams-scroll">
      <div className="teams-page">
        <header className="teams-parts">
          <div role="group" aria-label="보기">
            {parts.map(({ id, name, waiting }) => (
              <button key={id} type="button" aria-pressed={shown === id} onClick={() => onPart(id)}>
                {name}
                {!!waiting && <b title="내 답을 기다립니다">{waiting}</b>}
              </button>
            ))}
          </div>
          {shown === "debates" && (
            <button type="button" className="teams-new" disabled={creating} onClick={onNewDebate}>
              <Plus size={14} aria-hidden />새 토론방
            </button>
          )}
          {shown === "labs" && labs.length > 1 && (
            <button
              type="button"
              className="teams-quiet"
              onClick={() => onRemoveLabs(labs.map((lab) => lab.id))}
            >
              모두 지우기
            </button>
          )}
        </header>
        {shown === "teams" ? (
          teams ? (
            <Teams
              teams={teams.teams}
              lost={teams.lost}
              hosts={hosts}
              known={known}
              here={here}
              now={now}
              askedAt={askedAt}
              place={place}
              onStarted={onStarted}
              onTeam={onTeam}
            />
          ) : (
            // Before the first news from Harbor there are no computers either.
            !!hosts.length && (
              <p className="teams-none">
                하던 일을 마친 뒤 Harbor를 완전히 껐다 켜면 팀을 쓸 수 있습니다.
              </p>
            )
          )
        ) : shown === "debates" ? (
          <Debates list={debates} now={now} hostName={hostName} onOpen={onDebate} />
        ) : (
          <section className="teams-sheet teams-rows" aria-label="지난 공동 작업">
            {labs.map((lab) => (
              <Row
                key={lab.id}
                word={researchStatusLabel[lab.status]}
                waiting={
                  lab.status === "needs-input" || (lab.status === "paused" && !!lab.attention)
                }
                title={lab.title}
                place={place(lab)}
                says={lab.attention || lab.goal}
                end={
                  lab.status === "completed" || lab.status === "preparing"
                    ? ""
                    : researchPhaseLabel[lab.phase]
                }
                endMore={whenLabel(lab.updatedAt, now)}
                onOpen={() => onLab(lab.id)}
                act={
                  <button
                    type="button"
                    className="teams-icon"
                    aria-label={`공동 작업 기록 삭제: ${lab.title}`}
                    title="기록 지우기"
                    onClick={() => onRemoveLabs([lab.id])}
                  >
                    <Trash2 size={15} aria-hidden />
                  </button>
                }
              />
            ))}
          </section>
        )}
      </div>
    </div>
  );
});

/** The time, twice a minute: the rows tell how long something has been going on. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => !document.hidden && setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Teams({
  teams,
  lost,
  hosts,
  known,
  here,
  now,
  askedAt,
  place,
  onStarted,
  onTeam,
}: {
  teams: TeamSummary[];
  lost: TeamsState["lost"];
  hosts: HostView[];
  known: TeamPlaceChoice[];
  here?: TeamPlaceChoice;
  now: number;
  askedAt: number;
  place(of: TeamPlaceChoice): string;
  onStarted(team: Team): void;
  onTeam(id: string): void;
}) {
  const [all, setAll] = useState(false);
  const lists = teamLists(teams);
  const over = all ? lists.over : lists.over.slice(0, OVER);
  return (
    <>
      <TeamStart
        hosts={hosts}
        known={known}
        here={here}
        first={!teams.length}
        askedAt={askedAt}
        onStarted={onStarted}
      />
      {!!lists.now.length && (
        <TeamRows title="끝나지 않은 팀">
          {lists.now.map((team) => (
            <TeamRow key={team.id} team={team} place={place(team)} now={now} onOpen={onTeam} />
          ))}
        </TeamRows>
      )}
      {!!over.length && (
        <TeamRows title="끝난 팀">
          {over.map((team) => (
            <TeamRow key={team.id} team={team} place={place(team)} now={now} onOpen={onTeam} />
          ))}
          {over.length < lists.over.length && (
            <button type="button" className="teams-quiet" onClick={() => setAll(true)}>
              {`${lists.over.length - over.length}개 더 보기`}
            </button>
          )}
        </TeamRows>
      )}
      {!!lost?.length && (
        <details className="teams-lost">
          <summary>{`읽지 못한 팀 ${lost.length}개`}</summary>
          <p>파일은 그대로 있습니다.</p>
          {lost.map(({ id, error }) => (
            <p key={id}>{error}</p>
          ))}
        </details>
      )}
    </>
  );
}

const TeamRows = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="teams-list" aria-label={title}>
    <h2>{title}</h2>
    <div className="teams-sheet teams-rows">{children}</div>
  </section>
);

const TeamRow = memo(function TeamRow({
  team,
  place,
  now,
  onOpen,
}: {
  team: TeamSummary;
  place: string;
  now: number;
  onOpen(id: string): void;
}) {
  const { word, more } = teamStanding(team, now);
  const over = teamIsOver(team);
  const from = team.createdAt;
  const to = team.endedAt || team.updatedAt;
  const ran = now - from;
  return (
    <Row
      word={word}
      more={more}
      waiting={!!team.asking.length}
      title={team.title}
      about={over ? `${longSpan(to - from)} 걸림` : teamPeople(team)}
      place={place}
      says={teamSays(team)}
      crew={!over && <Faces team={team} />}
      end={team.tasks ? `할 일 ${team.tasksDone}/${team.tasks}` : ""}
      endMore={
        over ? whenLabel(to, Math.max(now, to)) : ran < 60_000 ? "방금 시작" : `${longSpan(ran)}째`
      }
      onOpen={() => onOpen(team.id)}
    >
      {!!team.asking.length &&
        team.asking.map((ask) => <TeamAskBox key={ask.id} teamId={team.id} ask={ask} />)}
    </Row>
  );
});

/** One line of a list. The columns stand below each other in every list. */
function Row({
  word,
  more,
  waiting,
  title,
  about,
  place,
  says,
  crew,
  end,
  endMore,
  act,
  onOpen,
  children,
}: {
  word: string;
  more?: string;
  /** For the user. */
  waiting: boolean;
  title: string;
  /** Shown while the mouse rests on the row. */
  about?: string;
  place: string;
  says: string;
  crew?: ReactNode;
  end: string;
  endMore: string;
  act?: ReactNode;
  onOpen(): void;
  children?: ReactNode;
}) {
  return (
    <article className="teams-row" data-act={act ? "" : undefined}>
      <div className="teams-row-state">
        <b data-waiting={waiting || undefined}>{word}</b>
        {more && <small>{more}</small>}
      </div>
      <div className="teams-row-name">
        <button type="button" title={about} onClick={onOpen}>
          {title}
        </button>
        {place && <small>{place}</small>}
      </div>
      {says && <p className="teams-row-says">{says}</p>}
      {crew && <div className="teams-row-crew">{crew}</div>}
      <div className="teams-row-end">
        <span>{end}</span>
        <small>{endMore}</small>
      </div>
      {act}
      {children && <div className="teams-row-more">{children}</div>}
    </article>
  );
}

/** The faces of a team: bright while at work, faded while asleep. */
function Faces({ team }: { team: TeamSummary }) {
  const people = team.crew.filter((face) => face.state !== "left");
  const shown = people.length > FACES ? people.slice(0, FACES - 1) : people;
  return (
    <div className="teams-faces" role="img" aria-label={teamPeople(team)}>
      {shown.map((face) => (
        <Face key={face.id} face={face} />
      ))}
      {people.length > shown.length && <span>{`+${people.length - shown.length}`}</span>}
    </div>
  );
}
const Face = memo(function Face({ face }: { face: TeamFace }) {
  return (
    <i className="teams-face" data-state={face.state} title={face.name}>
      <CrewFace kind={crewKind(face.animal)} outfit={face.outfit} leader={face.leader} size={24} />
    </i>
  );
});

function Debates({
  list,
  now,
  hostName,
  onOpen,
}: {
  list?: DebateSummary[];
  now: number;
  hostName(id: string): string;
  onOpen(id: string): void;
}) {
  if (!list?.length) return list ? <p className="teams-none">아직 토론방이 없습니다.</p> : null;
  return (
    <section className="teams-sheet teams-rows" aria-label="토론방">
      {list.map((debate) => (
        <Row
          key={debate.id}
          word={debateStatusText(debate)}
          more={debate.working && debate.status !== "running" ? "답하는 중" : ""}
          waiting={debate.status === "paused"}
          title={debate.title}
          place={hostName(debate.hostId)}
          says={debate.participants.map((p) => p.name).join(", ")}
          end={debate.round ? `${debate.round}라운드` : ""}
          endMore={whenLabel(debate.updatedAt, now)}
          onOpen={() => onOpen(debate.id)}
        />
      ))}
    </section>
  );
}

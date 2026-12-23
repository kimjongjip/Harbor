import { memo, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { ArrowDown } from "lucide-react";
import type { Team, TeamEvent } from "../../shared/team";
import { clock } from "../DayRecord";
import {
  commandOf,
  hearerOf,
  isMilestone,
  isTalk,
  lineOf,
  nameOf,
  reasonOf,
  rowsOf,
  saidOf,
  talkWord,
  topicOf,
  type People,
  type Row,
} from "../team-words";
import { useChatPlace } from "./chat-place";
import { useDoing, Words, type RenderText } from "./mobile-team-parts";

const shows = (event: TeamEvent) => isTalk(event) || isMilestone(event);
const dayLine = (at: number) =>
  new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" });

/** Everything as plain words, so that an entry without news is not drawn again. */
function wordsOf(
  { event, about, under, head }: Row & { kind: "talk" },
  team: Team,
  people: People,
) {
  const said = saidOf(event, team);
  const why = reasonOf(event);
  const topic = about
    ? `${nameOf(people, about.who)}: ${saidOf(about, team)}`
    : topicOf(event, team);
  return {
    mine: event.who === "user",
    head,
    from: nameOf(people, event.who),
    to: nameOf(people, hearerOf(event, team)),
    word: talkWord(event),
    at: event.at,
    topic: under ? "" : topic.replace(/\s+/g, " ").slice(0, 160),
    said,
    command: commandOf(event, team),
    why,
    files: (event.files || [])
      .filter((path) => !said.includes(path) && !why.includes(path))
      .join("\n"),
  };
}
const Said = memo(function Said({
  id,
  mine,
  head,
  from,
  to,
  word,
  at,
  topic,
  said,
  command,
  why,
  files,
  renderText,
}: ReturnType<typeof wordsOf> & { id: string; renderText: RenderText }) {
  return (
    <article className="team-said" data-message-key={id} data-mine={mine} data-goes-on={!head}>
      {head && (
        <header>
          {!mine && <b>{from}</b>}
          {to && <span>{mine ? `${to}에게` : `→ ${to}`}</span>}
          {word && <em>{word}</em>}
          <time>{clock(at)}</time>
        </header>
      )}
      {topic && <p className="team-quote">{topic}</p>}
      {said && <Words text={said} lines={12} renderText={renderText} />}
      {command && <pre>{command}</pre>}
      {why && (
        <div className="team-why">
          <Words text={why} lines={6} renderText={renderText} />
        </div>
      )}
      {files && <p className="team-files">{files}</p>}
    </article>
  );
});
/** Something that happened, in one quiet line. */
const Happened = memo(function Happened({
  id,
  who,
  text,
  more,
  exact,
  tone,
  renderText,
}: {
  id: string;
  who: string;
  text: string;
  more?: string;
  /** `more` is a command or names of files. */
  exact: boolean;
  tone?: string;
  renderText: RenderText;
}) {
  return (
    <div className="team-happened" data-message-key={id} data-tone={tone}>
      <p>
        {who && <b>{who}</b>} {text}
      </p>
      {more &&
        (exact ? (
          <p className="team-files">{more}</p>
        ) : (
          <Words text={more} lines={3} renderText={renderText} />
        ))}
    </div>
  );
});

/** What the members and the user say, and between it what came of it. */
export const Talk = memo(function Talk({
  team,
  people,
  log,
  more,
  loading,
  older,
  mark,
  latest,
  onPlace,
  renderText,
}: {
  team: Team;
  people: People;
  log: TeamEvent[];
  more: boolean;
  loading: boolean;
  older(show: (event: TeamEvent) => boolean): Promise<void>;
  /** The last entry the user had seen before. */
  mark: number;
  /** Bumped to go to the newest entry. */
  latest: number;
  onPlace(newest: boolean): void;
  renderText: RenderText;
}) {
  const { scroller, content, following, atBottom, keepPlace, toNewest } = useChatPlace();
  const { failure, run } = useDoing();
  const rows = useMemo(() => rowsOf(log, shows, mark), [log, mark]);
  // A text that is unfolded grows downwards from where it is read.
  const [unfolded, setUnfolded] = useState(0);
  useLayoutEffect(() => keepPlace.current(), [rows, unfolded]);
  useLayoutEffect(() => {
    if (latest) toNewest();
  }, [latest]);
  useEffect(() => onPlace(atBottom), [atBottom]);
  return (
    <div className="chat-stage">
      <div
        className="chat-scroll"
        ref={scroller}
        role="log"
        aria-label="오가는 말"
        aria-live="off"
        onClick={(event) => {
          if (!(event.target as Element).closest(".team-more")) return;
          following.current = false;
          setUnfolded((n) => n + 1);
        }}
      >
        <div className="chat-content" ref={content}>
          {more && (
            <button
              className="team-older"
              disabled={loading}
              onClick={() => void run(() => older(shows))}
            >
              {loading ? "불러오는 중…" : "이전 보기"}
            </button>
          )}
          {failure && <p role="alert">{failure}</p>}
          {!rows.length && <p className="team-none">아직 오간 말이 없습니다.</p>}
          {rows.map((row) => {
            if (row.kind === "talk")
              return (
                <Said
                  key={row.key}
                  id={row.key}
                  {...wordsOf(row, team, people)}
                  renderText={renderText}
                />
              );
            if (row.kind === "line") {
              const { event } = row;
              const { who, text, more, tone } = lineOf(event, team);
              return (
                <Happened
                  key={row.key}
                  id={row.key}
                  who={who === "harbor" ? "" : nameOf(people, who)}
                  text={text}
                  more={more}
                  exact={
                    /^(check|merge)$/.test(event.kind) || (event.kind === "question" && !!event.why)
                  }
                  tone={tone}
                  renderText={renderText}
                />
              );
            }
            return (
              <p key={row.key} className={row.kind === "new" ? "team-new" : "team-day"}>
                {row.kind === "new" ? "여기부터 새 소식" : dayLine(row.at)}
              </p>
            );
          })}
        </div>
      </div>
      {!atBottom && (
        <button className="jump-latest chat-jump" aria-label="맨 아래로" onClick={toNewest}>
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
});

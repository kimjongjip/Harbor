import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useFeed, usePart } from "./team-data";
import { Talk } from "./TeamTalk";
import { Face, Fold, Name, Ref, Text, Time, useDo, useRoom } from "./team-parts";
import {
  claimOf,
  gatheringTalk,
  nameOf,
  opinionGroups,
  overLimit,
  sides,
  type OpinionGroup,
} from "./team-words";
import {
  teamGatherRoundNames,
  type TeamGathering,
  type TeamOpinion,
  type TeamStance,
} from "../shared/team";

/** Which opinions there are, who is for and against, and why each was kept or
 * dropped. `goal` is one the user came for. */
export const TeamOpinions = memo(function TeamOpinions({ goal }: { goal?: string }) {
  const { feed } = useRoom();
  const opinions = useFeed(feed, ({ team }) => team?.opinions || []);
  const gatherings = useFeed(feed, ({ team }) => team?.gatherings || []);
  const [disputed, open, kept, dropped] = useMemo(() => opinionGroups(opinions), [opinions]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!goal) return;
    const card = box.current!.querySelector(`[data-id="${goal}"]`);
    card?.scrollIntoView({ block: "center" });
    card?.animate([{ background: "var(--accent-soft)" }, {}], 1800);
  }, [goal]);
  if (!opinions.length && !gatherings.length)
    return (
      <div className="team-page">
        <p className="team-none">
          나온 의견이 없습니다. 팀원이 의견을 내면 누가 왜 찬성하고 반대했는지, 왜 그렇게 정했는지가
          여기에 모입니다.
        </p>
      </div>
    );
  const columns = [[disputed, open], [kept], [dropped]].filter((groups) =>
    groups.some((group) => group.opinions.length),
  );
  return (
    <div className="team-page team-opinions" ref={box}>
      {[...gatherings].reverse().map((gathering) => (
        <Gathering
          key={gathering.id}
          gathering={gathering}
          start={gathering.stage !== "over" || gathering.id === goal}
        />
      ))}
      <div className="team-columns" data-count={columns.length}>
        {columns.map((groups) => (
          <div key={groups[0].id}>
            {groups.map((group) => (
              <Group key={group.id} group={group} goal={goal} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
});

function Group({ group, goal }: { group: OpinionGroup; goal?: string }) {
  if (!group.opinions.length) return null;
  return (
    <section aria-label={group.name} data-group={group.id}>
      <h2>
        {group.name} <small>{group.opinions.length}</small>
      </h2>
      {group.opinions.map((opinion) => (
        <Opinion key={opinion.id} opinion={opinion} start={opinion.id === goal} />
      ))}
    </section>
  );
}

const Opinion = memo(function Opinion({
  opinion,
  start,
}: {
  opinion: TeamOpinion;
  start: boolean;
}) {
  const { over } = useRoom();
  const { id, state, stances, decision, decidedBy } = opinion;
  const decided = state === "kept" || state === "dropped";
  const side = useMemo(() => sides(stances), [stances]);
  const { title, more } = claimOf(opinion);
  // Of a decided one its claim and the decision are enough to read; the rest opens.
  const folded = decided && !!title && !!more;
  const whole = more && <Text text={more} lines={folded ? 0 : 5} by={opinion.by} />;
  const reason = opinion.reason && (
    <div className="team-why">
      <Text text={opinion.reason} lines={8} by={opinion.by} />
    </div>
  );
  const sidesTaken = (
    <span className="team-sides">
      <Side name="찬성" who={side.for} />
      <Side name="반대" who={side.against} />
      <Side name="생각을 바꿈" who={side.changed} />
    </span>
  );
  return (
    <article className="team-opinion" data-id={id} data-state={state}>
      <header>
        <b>{id}</b>
        <Face who={opinion.by} />
        <Name who={opinion.by} />
        {opinion.task && <Ref id={opinion.task} />}
        <Time at={opinion.at} dated />
      </header>
      {title && (
        <div className="team-claim">
          <Text text={title} by={opinion.by} />
        </div>
      )}
      {!folded && whole}
      {decided && (
        <div className="team-decision">
          <p>
            <b>{state === "kept" ? "채택" : "버림"}</b>
            {decidedBy && (
              <>
                <Face who={decidedBy} />
                <Name who={decidedBy} />
              </>
            )}
            {opinion.decidedAt && <Time at={opinion.decidedAt} dated />}
          </p>
          {decision && <Text text={decision} lines={8} by={decidedBy} />}
        </div>
      )}
      {decided && !folded && !reason && !stances.length && over ? null : decided ? (
        <Fold
          open={start}
          title={stances.length ? sidesTaken : folded || reason ? "자세히" : "결정 바꾸기"}
          note={!!stances.length && `오간 말 ${stances.length}개`}
        >
          {() => (
            <>
              {folded && whole}
              {reason}
              {!!stances.length && <Exchange stances={stances} />}
              {!over && <Decide opinion={opinion} />}
            </>
          )}
        </Fold>
      ) : (
        <>
          {reason}
          {stances.length > 1 && <p>{sidesTaken}</p>}
          {!!stances.length && <Exchange stances={stances} />}
          {!over && <Decide opinion={opinion} />}
        </>
      )}
    </article>
  );
});

const Side = ({ name, who }: { name: string; who: string[] }) => {
  const { people } = useRoom();
  if (!who.length) return null;
  return (
    <span title={who.map((id) => nameOf(people, id)).join(", ")}>
      {name}
      {who.map((id) => (
        <Face key={id} who={id} />
      ))}
      {who.length > 3 ? `${who.length}명` : who.map((id) => nameOf(people, id)).join(", ")}
    </span>
  );
};

const stanceWords: Record<TeamStance["stance"], string> = {
  for: "찬성",
  against: "반대",
  changed: "생각을 바꿈",
};
const Exchange = ({ stances }: { stances: TeamStance[] }) => (
  <ol className="team-exchange">
    {stances.map((stance, index) => (
      <li key={index} data-stance={stance.stance}>
        <Face who={stance.member} />
        <div>
          <p>
            <Name who={stance.member} />
            <em>{stanceWords[stance.stance]}</em>
            <Time at={stance.at} dated />
          </p>
          <Text text={stance.text} lines={8} by={stance.member} />
        </div>
      </li>
    ))}
  </ol>
);

/** Letters of a reason that Harbor takes. */
const REASON_SIZE = 1500;
/** The user's own word. It ends a dispute, and turns a decision around. */
function Decide({ opinion }: { opinion: TeamOpinion }) {
  const { run, busy } = useDo();
  const [keep, setKeep] = useState<boolean>();
  const [why, setWhy] = useState("");
  const long = overLimit(why, REASON_SIZE);
  const decided = opinion.state === "kept" || opinion.state === "dropped";
  const choices = [
    ...(opinion.state === "kept"
      ? []
      : [{ keep: true, name: decided ? "채택으로 바꾸기" : "채택" }]),
    ...(opinion.state === "dropped"
      ? []
      : [{ keep: false, name: decided ? "버리기로 바꾸기" : "버림" }]),
  ];
  return (
    <div className="team-decide">
      {choices.map((choice) => (
        <button
          key={choice.name}
          type="button"
          aria-expanded={keep === choice.keep}
          onClick={() => setKeep(keep === choice.keep ? undefined : choice.keep)}
        >
          {choice.name}
        </button>
      ))}
      {keep !== undefined && (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const done = await run(`/opinions/${opinion.id}`, {
              keep,
              ...(why.trim() ? { why: why.trim() } : {}),
            });
            if (done) {
              setKeep(undefined);
              setWhy("");
            }
          }}
        >
          <input
            autoFocus
            aria-label="그렇게 정한 이유"
            placeholder="이유 (안 써도 됩니다)"
            value={why}
            onChange={(event) => setWhy(event.target.value)}
          />
          <button className="team-main-button" disabled={busy || !!long}>
            {keep ? "채택합니다" : "버립니다"}
          </button>
          {long && <p role="alert">{long}</p>}
        </form>
      )}
    </div>
  );
}

/* ---- gatherings -------------------------------------------------------------------- */

const Gathering = memo(function Gathering({
  gathering,
  start,
}: {
  gathering: TeamGathering;
  start: boolean;
}) {
  const { people } = useRoom();
  const { id, stage, ready, members, conclusion } = gathering;
  const over = stage === "over";
  return (
    <section className="team-gathering" data-id={id} aria-label={`모임 ${id}`}>
      <header>
        <b>모임 {id}</b>
        <Face who={gathering.by} />
        <Name who={gathering.by} />
        <span>{over ? `${members.length}명이 모임` : teamGatherRoundNames[stage]}</span>
        {(stage === "first" || stage === "answer") && (
          <span>
            {members.length}명 중 {ready.length}명 답함
          </span>
        )}
        <Time at={gathering.at} dated />
      </header>
      <Text text={gathering.topic} lines={over ? 2 : 6} />
      {conclusion && (
        <div className="team-decision">
          <p>
            <b>결론</b>
          </p>
          <Text text={conclusion} lines={3} />
        </div>
      )}
      <Fold
        open={start}
        title="각자 한 말"
        note={members.map((member) => nameOf(people, member)).join(", ")}
      >
        {() => <Views gathering={gathering} />}
      </Fold>
    </section>
  );
});

/** First what each one thought alone, side by side, then the answers. */
function Views({ gathering }: { gathering: TeamGathering }) {
  const { feed } = useRoom();
  const { log, loading, error } = usePart(feed, { task: gathering.id });
  const { first, answers } = useMemo(() => gatheringTalk(gathering, log), [gathering, log]);
  if (!first.length)
    return (
      <p className="team-none">
        {error || (loading ? "불러오는 중…" : "아직 아무도 답하지 않았습니다.")}
      </p>
    );
  return (
    <>
      <h3>먼저 각자 생각한 것</h3>
      <div className="team-views">
        {first.map((event) => (
          <Talk key={event.seq} event={event} fold={14} />
        ))}
      </div>
      {!!answers.length && (
        <>
          <h3>서로에게 한 답</h3>
          <div className="team-views">
            {answers.map((event) => (
              <Talk key={event.seq} event={event} fold={14} />
            ))}
          </div>
        </>
      )}
    </>
  );
}

import { memo } from "react";
import {
  teamCodeWaits,
  teamGatherRoundNames,
  teamTaskStateNames,
  type Team,
  type TeamGathering,
  type TeamOpinion,
} from "../../shared/team";
import { teamIsOver } from "../team-list";
import {
  claimOf,
  nameOf,
  opinionGroups,
  resultFacts,
  taskGroups,
  type People,
} from "../team-words";
import { Words, type RenderText } from "./mobile-team-parts";

const stanceWords = { for: "찬성", against: "반대", changed: "생각을 바꿈" };

/** What was offered, who was against it, and why it was kept or dropped. */
export const Opinions = memo(function Opinions({
  opinions,
  gatherings,
  people,
  renderText,
}: {
  opinions: TeamOpinion[];
  gatherings: TeamGathering[];
  people: People;
  renderText: RenderText;
}) {
  const groups = opinionGroups(opinions).filter((group) => group.opinions.length);
  return (
    <div className="team-sheet">
      {!groups.length && !gatherings.length && <p className="team-none">나온 의견이 없습니다.</p>}
      {groups.map((group) => (
        <section key={group.id} aria-label={group.name}>
          <h2>
            {group.name} <small>{group.opinions.length}</small>
          </h2>
          {group.opinions.map(({ id, by, title, text, reason, stances, decision, decidedBy }) => {
            const claim = claimOf({ title, text });
            return (
              <article key={id}>
                {claim.title && <b>{claim.title}</b>}
                <small>
                  {id} · {nameOf(people, by)}
                </small>
                {claim.more && (
                  <Words text={claim.more} lines={claim.title ? 4 : 8} renderText={renderText} />
                )}
                {decision && (
                  <div className="team-why">
                    <small>
                      {nameOf(people, decidedBy)} · {group.id === "kept" ? "채택한" : "버린"} 이유
                    </small>
                    <Words text={decision} lines={5} renderText={renderText} />
                  </div>
                )}
                {(reason || !!stances.length) && (
                  <details open={group.id === "disputed"}>
                    <summary>
                      {stances.length ? `오간 말 ${stances.length}개` : "의견을 낸 이유"}
                    </summary>
                    {reason && <Words text={reason} lines={8} renderText={renderText} />}
                    {stances.map((stance, n) => (
                      <div key={n} data-stance={stance.stance}>
                        <small>
                          <b>{nameOf(people, stance.member)}</b> {stanceWords[stance.stance]}
                        </small>
                        <Words text={stance.text} lines={8} renderText={renderText} />
                      </div>
                    ))}
                  </details>
                )}
              </article>
            );
          })}
        </section>
      ))}
      {!!gatherings.length && (
        <section aria-label="모임">
          <h2>
            모임 <small>{gatherings.length}</small>
          </h2>
          {[...gatherings].reverse().map(({ id, by, stage, topic, conclusion, members, ready }) => (
            <article key={id}>
              <small>
                {id} · {nameOf(people, by)}
                {stage !== "over" && ` · ${teamGatherRoundNames[stage]}`}
                {(stage === "first" || stage === "answer") &&
                  ` · ${members.length}명 중 ${ready.length}명 답함`}
              </small>
              <Words text={topic} lines={6} renderText={renderText} />
              {conclusion && (
                <div className="team-why">
                  <small>결론</small>
                  <Words text={conclusion} lines={8} renderText={renderText} />
                </div>
              )}
            </article>
          ))}
        </section>
      )}
    </div>
  );
});

export const Tasks = memo(function Tasks({
  tasks,
  plan,
  people,
  renderText,
}: {
  tasks: Team["tasks"];
  plan: Team["plan"];
  people: People;
  renderText: RenderText;
}) {
  return (
    <div className="team-sheet">
      {plan && (
        <section aria-label="계획">
          <article>
            <details>
              <summary>계획</summary>
              <Words text={plan.text} lines={24} renderText={renderText} />
            </details>
          </article>
        </section>
      )}
      {!tasks.length && (
        <p className="team-none">
          {plan ? "아직 나눈 할 일이 없습니다." : "리더가 계획을 세우면 할 일이 여기에 나옵니다."}
        </p>
      )}
      {taskGroups(tasks).map((group) => (
        <section key={group.id} aria-label={group.name} data-group={group.id}>
          <h2>
            {group.name} <small>{group.tasks.length}</small>
          </h2>
          {group.tasks.map(({ id, title, state, owner, why, result }) => (
            <article key={id}>
              <b>{title}</b>
              <small>
                {id}
                {owner && ` · ${nameOf(people, owner)}`}
                {(state === "merging" || state === "dropped") && ` · ${teamTaskStateNames[state]}`}
              </small>
              {(why || result) && <Words text={why || result!} lines={3} renderText={renderText} />}
            </article>
          ))}
        </section>
      ))}
    </div>
  );
});

export const Result = memo(function Result({
  team,
  renderText,
}: {
  team: Team;
  renderText: RenderText;
}) {
  const { status, why, result } = team;
  const facts = resultFacts(team);
  const unanswered = team.questions.filter((question) => question.unanswered);
  return (
    <div className="team-sheet team-result">
      {status === "stopped" && <p>{why || "결과를 내지 않고 그만두었습니다."}</p>}
      {!!facts.length && <small>{facts.join(" · ")}</small>}
      {teamIsOver(team) && teamCodeWaits(team) && (
        <p>바뀐 코드는 PC에서 내 폴더에 넣을 수 있습니다.</p>
      )}
      {result && renderText(result.text)}
      <Left
        title="답을 받지 않고 끝남"
        texts={unanswered.filter((q) => q.kind === "question").map((q) => q.text)}
      />
      <Left
        title="허락을 받지 않아 실행하지 않음"
        texts={unanswered
          .filter((q) => q.kind === "permission")
          .map((q) => q.part || q.detail || q.text)}
        commands
      />
      <Left title="끝까지 남은 반대" texts={result?.objections} />
      {!!result?.files.length && (
        <>
          <h2>파일</h2>
          <p className="team-files">{result.files.join("\n")}</p>
        </>
      )}
      {result && <p className="team-none">파일과 바뀐 코드는 PC에서 볼 수 있습니다.</p>}
    </div>
  );
});

/** Something the result leaves open. */
function Left({
  title,
  texts = [],
  commands = false,
}: {
  title: string;
  texts?: string[];
  commands?: boolean;
}) {
  if (!texts.length) return null;
  return (
    <>
      <h2>{title}</h2>
      {commands ? (
        texts.map((text, n) => <pre key={n}>{text}</pre>)
      ) : (
        <ul>
          {texts.map((text, n) => (
            <li key={n}>{text}</li>
          ))}
        </ul>
      )}
    </>
  );
}

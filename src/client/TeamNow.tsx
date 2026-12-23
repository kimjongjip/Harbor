import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { FlatSelect } from "./AgentPicker";
import { TeamScene } from "./TeamScene";
import { onStage } from "./team-scene-member";
import { useCrewClock, useCrewMotion } from "./crew-motion";
import { useFeed } from "./team-data";
import { withoutMarks } from "./team-list";
import { Composer, Log } from "./TeamTalk";
import { Face, Files, Fold, Text, Time, useDo, useRoom, useShown } from "./team-parts";
import { isMilestone, isTalk, nameOf, overLimit, taskGroups } from "./team-words";
import {
  teamGatherRoundNames,
  teamTaskStateNames,
  TEAM_TITLE_SIZE,
  type TeamEvent,
  type TeamTask,
} from "../shared/team";

/** From this width on the plan stands beside the tasks and nothing is folded. */
const ROOMY = 860;

/** What the team does at this moment: who is at work, what is to do, and what
 * was just said. */
export const TeamNow = memo(function TeamNow({ member }: { member?: string }) {
  const left = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const measure = () => {
      const { offsetWidth: width, offsetHeight: height } = left.current!;
      // What is hidden keeps its size.
      if (width) setSize({ width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(left.current!);
    return () => observer.disconnect();
  }, []);
  const roomy = width >= ROOMY;
  return (
    <div className="team-now">
      <div ref={left} className="team-left" data-roomy={roomy || undefined}>
        {/* The tasks begin on the screen. */}
        <Scene selected={member} height={height * (roomy ? 1 / 2 : 2 / 3)} />
        <div className="team-aims">
          <Gatherings />
          <Plan open={roomy} />
        </div>
        <Tasks roomy={roomy} />
      </div>
      <TalkNow />
    </div>
  );
});

/* ---- who is at work ------------------------------------------------------------ */

const Scene = memo(function Scene({ selected, height }: { selected?: string; height: number }) {
  const { feed, open } = useRoom();
  const shown = useShown();
  const motion = useCrewMotion(shown);
  const members = useFeed(feed, onStage);
  // Words over a head go away by themselves after a while.
  useCrewClock(shown, () =>
    onStage(feed)
      .map((member) => member.says?.id)
      .join(),
  );
  return <TeamScene {...{ members, height, motion, selected }} onPick={open} />;
});

/* ---- what is to do ------------------------------------------------------------- */

/** What some of them talk over together at this moment, and who has not said
 * anything yet. */
const Gatherings = memo(function Gatherings() {
  const { feed, people, go } = useRoom();
  const open = useFeed(feed, ({ team }) =>
    (team?.gatherings || []).filter((one) => one.stage !== "over"),
  );
  return open.map(({ id, topic, stage, members, ready }) => {
    const missing = stage === "decide" ? [] : members.filter((one) => !ready.includes(one));
    return (
      <section key={id} className="team-meets" aria-label={`모임 ${id}`}>
        <header>
          <b>모임 {id}</b>
          <small>{teamGatherRoundNames[stage]}</small>
          <button type="button" onClick={() => go(id)}>
            각자 한 말 보기
          </button>
        </header>
        <Text text={topic} lines={4} />
        <p>
          {members.map((one) => (
            <span key={one} data-missing={missing.includes(one) || undefined}>
              <Face who={one} />
              {nameOf(people, one)}
            </span>
          ))}
          {!!missing.length && (
            <small>
              {members.length}명 중 {members.length - missing.length}명 답함
            </small>
          )}
        </p>
      </section>
    );
  });
});

/** How the leader wants to reach the goal, as it wrote it last. */
const Plan = memo(function Plan({ open }: { open: boolean }) {
  const { feed } = useRoom();
  const plan = useFeed(feed, ({ team }) => team?.plan);
  if (!plan) return null;
  const written = (
    <small>
      <Time at={plan.at} dated />에 씀
    </small>
  );
  if (open)
    return (
      <section aria-label="계획">
        <header>
          <h2>계획</h2>
          {written}
        </header>
        <div className="team-plan">
          <Text text={plan.text} />
        </div>
      </section>
    );
  return (
    <div className="team-plan">
      <Fold title="계획" note={withoutMarks(plan.text).replace(/\s+/g, " ").slice(0, 200)}>
        {() => (
          <>
            <Text text={plan.text} />
            {written}
          </>
        )}
      </Fold>
    </div>
  );
});

const Tasks = memo(function Tasks({ roomy }: { roomy: boolean }) {
  const { feed, over } = useRoom();
  const tasks = useFeed(feed, ({ team }) => team?.tasks || []);
  const groups = useMemo(() => taskGroups(tasks), [tasks]);
  const wanted = tasks.filter((task) => task.state !== "dropped");
  const done = wanted.filter((task) => task.state === "done").length;
  const [chosen, choose] = useState<boolean>();
  const finished = chosen ?? roomy;
  const [adding, setAdding] = useState(false);
  return (
    <section className="team-tasks" aria-label="할 일">
      <header>
        <h2>할 일</h2>
        {!!tasks.length && (
          <small>
            {wanted.length}개 중 {done}개 끝남
          </small>
        )}
        {!over && (
          <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Plus size={14} aria-hidden="true" />할 일 더하기
          </button>
        )}
      </header>
      {adding && <AddTask onClose={() => setAdding(false)} />}
      {!tasks.length && !adding && (
        <p className="team-none">리더가 계획을 세우면 할 일이 여기에 나옵니다.</p>
      )}
      {groups.map((group) => {
        const fold = group.id === "over" && groups.length > 1;
        const open = !fold || finished;
        return (
          <div key={group.id} data-group={group.id}>
            <h3>
              {fold ? (
                <button type="button" aria-expanded={finished} onClick={() => choose(!finished)}>
                  <ChevronRight size={14} aria-hidden="true" />
                  {group.name} <small>{group.tasks.length}</small>
                </button>
              ) : (
                <>
                  {group.name} <small>{group.tasks.length}</small>
                </>
              )}
            </h3>
            {open && group.tasks.map((task) => <TaskRow key={task.id} task={task} roomy={roomy} />)}
          </div>
        );
      })}
    </section>
  );
});

/** A task as one line, with the reason when it is blocked and with room for it
 * the result; a click shows everything. */
const TaskRow = memo(function TaskRow({ task, roomy }: { task: TeamTask; roomy: boolean }) {
  const { feed, people, over, go } = useRoom();
  const [open, setOpen] = useState(false);
  const { run, busy } = useDo();
  const { id, title, state, owner, why, result, files } = task;
  const waits = useFeed(feed, ({ team }) =>
    state === "open"
      ? task.after
          .filter((one) => {
            const before = team?.tasks.find((other) => other.id === one);
            return before && before.state !== "done" && before.state !== "dropped";
          })
          .join(", ")
      : "",
  );
  const at = task.endedAt || task.startedAt;
  const change = (body: { state?: string; owner?: string }) =>
    void run(`/tasks/${id}`, body, "PATCH");
  return (
    <div className="team-task" data-state={state}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>{id}</b>
        <span>{title}</span>
        <small>
          {owner && people[owner] && (
            <span>
              <Face who={owner} />
              {people[owner].name}
            </span>
          )}
          {state === "merging" || state === "dropped" ? (
            <span>{teamTaskStateNames[state]}</span>
          ) : waits ? (
            <span>{waits} 다음</span>
          ) : null}
          {at && state !== "open" && (
            <span>
              <Time at={at} dated />
              {!task.endedAt && "부터"}
            </span>
          )}
        </small>
      </button>
      {!open && state === "blocked" && why && <Text text={why} lines={2} />}
      {!open && state === "done" && result && roomy && <Text text={result} by={owner} lines={3} />}
      {open && (
        <div>
          {task.detail && <Text text={task.detail} lines={12} />}
          {why && (
            <>
              <h4>{state === "blocked" ? "막힌 이유" : "이유"}</h4>
              <Text text={why} />
            </>
          )}
          {result && (
            <>
              <h4>나온 것</h4>
              <Text text={result} by={owner} />
            </>
          )}
          {!!files?.length && <Files paths={files} by={owner} />}
          <footer>
            <button type="button" onClick={() => go(id)}>
              오간 말과 한 일 보기
            </button>
            {!over && (state === "blocked" || state === "dropped") && (
              <button type="button" disabled={busy} onClick={() => change({ state: "open" })}>
                다시 하게 하기
              </button>
            )}
            {!over && (state === "open" || state === "blocked") && (
              <button type="button" disabled={busy} onClick={() => change({ state: "dropped" })}>
                하지 않기
              </button>
            )}
            {!over && state === "open" && (
              <FlatSelect
                label={`${id} 맡을 팀원`}
                value={owner || ""}
                disabled={busy}
                onChange={(next) => next && change({ owner: next })}
              >
                {!owner && <option value="">누가 할지 Harbor가 정함</option>}
                {Object.values(people)
                  .filter((person) => !person.left)
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}에게 맡김
                    </option>
                  ))}
              </FlatSelect>
            )}
          </footer>
        </div>
      )}
    </div>
  );
});

function AddTask({ onClose }: { onClose(): void }) {
  const { feed, people } = useRoom();
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const long = overLimit(title, TEAM_TITLE_SIZE) || overLimit(detail, 4000);
  return (
    <form
      className="team-form"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          await feed.act("/tasks", {
            title: title.trim(),
            ...(detail.trim() ? { detail: detail.trim() } : {}),
            ...(owner ? { owner } : {}),
          });
          onClose();
        } catch (e) {
          setError((e as Error).message);
          setBusy(false);
        }
      }}
    >
      <input
        // The user has just asked for this field.
        autoFocus
        aria-label="할 일 이름"
        placeholder="할 일"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <textarea
        rows={2}
        aria-label="자세한 설명"
        placeholder="어떻게 되면 끝난 것인지 (안 써도 됩니다)"
        value={detail}
        onChange={(event) => setDetail(event.target.value)}
      />
      <footer>
        <FlatSelect label="맡을 팀원" value={owner} onChange={setOwner}>
          <option value="">누가 할지 Harbor가 정함</option>
          {Object.values(people)
            .filter((person) => !person.left)
            .map((person) => (
              <option key={person.id} value={person.id}>
                {nameOf(people, person.id)}에게 맡김
              </option>
            ))}
        </FlatSelect>
        <button type="button" onClick={onClose}>
          취소
        </button>
        <button className="team-main-button" disabled={!title.trim() || !!long || busy}>
          더하기
        </button>
      </footer>
      {(long || error) && <p role="alert">{long || error}</p>}
    </form>
  );
}

/* ---- what was just said ---------------------------------------------------------- */

const showsNow = (event: TeamEvent) => isTalk(event) || isMilestone(event);

const TalkNow = memo(function TalkNow() {
  return (
    <section className="team-says" aria-label="오가는 말">
      <Log label="오가는 말" show={showsNow} fold={7} />
      <Composer />
    </section>
  );
});

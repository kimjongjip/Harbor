import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useFeed, usePart } from "./team-data";
import { FlatSelect } from "./AgentPicker";
import { Composer, Log, Rows, Stream } from "./TeamTalk";
import { Face, useRoom } from "./team-parts";
import { rowsOf, taskGroups, threads } from "./team-words";
import { teamTaskStateNames, type TeamEvent, type TeamTask } from "../shared/team";

/** How the user reads the flow. The room keeps it while another view is open. */
export type FlowView = { by: "time" | "task"; member: string; task: string };

/** A merge that went well is told by the end of its task. */
const told = ({ kind, what }: TeamEvent) => kind !== "merge" || what !== "merged";

/** Everything that was said and done, in order or by task. */
export const TeamFlow = memo(function TeamFlow({
  view,
  onView,
}: {
  view: FlowView;
  onView(view: FlowView): void;
}) {
  const { people } = useRoom();
  const member = people[view.member] ? view.member : "";
  return (
    <div className="team-flow">
      <div className="team-bar">
        <div role="group" aria-label="묶는 방법">
          <button
            type="button"
            aria-pressed={view.by === "time"}
            onClick={() => onView({ ...view, by: "time" })}
          >
            시간 순서
          </button>
          <button
            type="button"
            aria-pressed={view.by === "task"}
            onClick={() => onView({ ...view, by: "task" })}
          >
            할 일별
          </button>
        </div>
        <div role="group" aria-label="누구 것만">
          <button
            type="button"
            aria-pressed={!member}
            onClick={() => onView({ ...view, member: "" })}
          >
            모두
          </button>
          {Object.values(people).map((person) => (
            <button
              key={person.id}
              type="button"
              aria-pressed={member === person.id}
              title={person.job}
              onClick={() => onView({ ...view, member: member === person.id ? "" : person.id })}
            >
              <Face who={person.id} />
              {person.name}
            </button>
          ))}
        </div>
        <FlatSelect
          label="누구 것만"
          value={member}
          onChange={(member) => onView({ ...view, member })}
        >
          <option value="">모두</option>
          {Object.values(people).map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </FlatSelect>
      </div>
      {view.by === "task" ? (
        <ByTask member={member} task={view.task} />
      ) : member ? (
        <OfMember key={member} member={member} />
      ) : (
        <Log label="흐름" show={told} lanes />
      )}
      <Composer />
    </div>
  );
});

const OfMember = memo(function OfMember({ member }: { member: string }) {
  const { feed } = useRoom();
  const { log, more, loading, error, older } = usePart(feed, { member });
  const rows = useMemo(() => rowsOf(log, told), [log]);
  return (
    <Stream
      rows={rows}
      label="한 사람의 흐름"
      empty={error || "아직 한 말이나 한 일이 없습니다."}
      more={more}
      loading={loading}
      onOlder={older}
      piece={200}
      lanes
    />
  );
});

const ByTask = memo(function ByTask({ member, task }: { member: string; task: string }) {
  const { feed } = useRoom();
  const tasks = useFeed(feed, ({ team }) => team?.tasks || []);
  const groups = useMemo(
    () => taskGroups(member ? tasks.filter((one) => one.owner === member) : tasks),
    [tasks, member],
  );
  // One is open from the start: the one asked for, or the first at work.
  const [first] = useState(
    () => task || (groups[0]?.id === "doing" ? groups[0].tasks[0].id : undefined),
  );
  return (
    <div className="team-by-task">
      {!groups.length && <p className="team-none">아직 할 일이 없습니다.</p>}
      {groups.map((group) => (
        <div key={group.id}>
          <h3>{group.name}</h3>
          {group.tasks.map((one) => (
            <TaskFlow key={one.id} task={one} start={one.id === first} asked={one.id === task} />
          ))}
        </div>
      ))}
    </div>
  );
});

const TaskFlow = memo(function TaskFlow({
  task,
  start,
  asked,
}: {
  task: TeamTask;
  start: boolean;
  /** The user came from this task. */
  asked: boolean;
}) {
  const { people } = useRoom();
  const [open, setOpen] = useState(start);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (asked) box.current!.scrollIntoView({ block: "start" });
  }, []);
  return (
    <section ref={box} data-state={task.state}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={15} aria-hidden="true" />
        <b>{task.id}</b>
        <span>{task.title}</span>
        <small>
          {task.owner && people[task.owner] && (
            <>
              <Face who={task.owner} />
              {people[task.owner].name}
            </>
          )}
          {(task.state === "merging" || task.state === "dropped") && (
            <i>{teamTaskStateNames[task.state]}</i>
          )}
        </small>
      </button>
      {open && <TaskLog task={task.id} />}
    </section>
  );
});

function TaskLog({ task }: { task: string }) {
  const { feed, fail } = useRoom();
  const { log, more, loading, error, older } = usePart(feed, { task });
  const rows = useMemo(() => threads(rowsOf(log, told)), [log]);
  return (
    <div className="team-task-log">
      {more && (
        <button
          type="button"
          className="team-older"
          disabled={loading}
          onClick={() => void older().catch((e: Error) => fail(e.message))}
        >
          {loading ? "불러오는 중…" : "이전 보기"}
        </button>
      )}
      {!rows.length && (
        <p className="team-none">
          {error || (loading ? "불러오는 중…" : "이 일로 오간 말이 아직 없습니다.")}
        </p>
      )}
      <Rows rows={rows} lanes fold={9} />
    </div>
  );
}

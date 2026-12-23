import { Fragment, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Check, ChevronRight, HelpCircle, X } from "lucide-react";
import {
  DAY_FILES_LIMIT,
  dayAmount,
  daySpent,
  dayStateLabel,
  dayTaskName,
  type DayNumber,
  type DayQuestion,
  type DaySpan,
  type DayState,
  type DayTaskView,
} from "../shared/day";
import { placeKey, spanLabel, spanTime } from "../shared/journal";
import type { HarborAnswer } from "../shared/requests";

const MINUTE = 60_000,
  HOUR = 60 * MINUTE;
export const agents = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "agy",
};
export const clock = (at: number) => {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** One line of the record: how it stands, its name, the text, and what is at
 * its end. Without a name the text takes both places. */
const Row = ({
  side,
  name,
  end,
  className = "",
  children,
}: {
  side?: ReactNode;
  name?: ReactNode;
  end?: ReactNode;
  className?: string;
  children?: ReactNode;
}) => (
  <div className={`journal-row ${name === undefined ? "whole" : ""} ${className}`}>
    <div className="journal-side">{side}</div>
    {name !== undefined && <div className="journal-label">{name}</div>}
    <div className="journal-main">{children}</div>
    <div className="journal-end">{end}</div>
  </div>
);
/** How a piece of work stands: always a word, never a colour alone. */
export const State = ({
  state,
  label = dayStateLabel[state],
}: {
  state: DayState;
  label?: string;
}) => <b className={`journal-state ${state}`}>{label}</b>;
/** A number that came out, with what it was before. */
export const Change = ({ number: { from, value, unit } }: { number: DayNumber }) => (
  <span className="journal-change">
    {from !== undefined && `${dayAmount(from)} → `}
    <b>{dayAmount(value, unit)}</b>
  </span>
);

function Question({
  question,
  answer,
  open,
}: {
  question: DayQuestion;
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [error, setError] = useState("");
  const here = !!question.requestId && !!answer;
  async function send(value: HarborAnswer) {
    setState("busy");
    setError("");
    try {
      await answer!(question, value);
      setState("sent");
    } catch (e) {
      setError((e as Error).message);
      setState("");
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const said = [...picked, text.trim()].filter(Boolean).join(", ");
    if (said) void send({ text: said });
  };
  return (
    <Row
      className="journal-question"
      side={<b className="journal-state waiting">내가 답할 것</b>}
      end={`${clock(question.since)}부터`}
    >
      <h2>{question.title}</h2>
      {question.detail && <pre>{question.detail}</pre>}
      <small>
        {[question.group, question.tab, question.provider && agents[question.provider]]
          .filter(Boolean)
          .join(", ")}
      </small>
      {state === "sent" ? (
        <p role="status">답을 보냈습니다.</p>
      ) : here ? (
        <form onSubmit={submit}>
          {question.options.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={question.multi ? picked.includes(option.label) : undefined}
              title={option.description}
              disabled={state === "busy"}
              onClick={() =>
                question.multi
                  ? setPicked((all) =>
                      all.includes(option.label)
                        ? all.filter((label) => label !== option.label)
                        : [...all, option.label],
                    )
                  : void send({ text: "", optionId: option.id })
              }
            >
              {option.label}
            </button>
          ))}
          {(question.free || question.multi) && (
            <div>
              {question.free && (
                <input
                  value={text}
                  maxLength={4000}
                  aria-label="직접 답하기"
                  placeholder={question.multi ? "더 적을 말" : "직접 답하기"}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
              <button
                className="journal-send"
                disabled={state === "busy" || (!text.trim() && !picked.length)}
              >
                보내기
              </button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      ) : (
        <form>
          <button type="button" onClick={() => open(question.terminalId)}>
            터미널에서 답하기
          </button>
        </form>
      )}
    </Row>
  );
}
export const Questions = ({
  questions,
  ...rest
}: {
  questions: DayQuestion[];
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
}) =>
  questions.length ? (
    <section className="journal-card" aria-label="내가 답할 것">
      {questions.map((question) => (
        <Question key={question.id} question={question} {...rest} />
      ))}
    </section>
  ) : null;

/** A task's spans, the last one up to now while it goes on. */
export const spansOf = (task: DayTaskView, now: number) =>
  task.spans.map(([from, to, kind], index): DaySpan => [
    from,
    task.open && index === task.spans.length - 1 ? Math.max(to, now) : to,
    kind,
  ]);
/** The time in which at least one of them was at work. */
export const worked = (tasks: DayTaskView[], now: number) =>
  spanTime(
    tasks.flatMap((task) =>
      spansOf(task, now).flatMap(([from, to, kind]): [number, number][] =>
        kind === "work" ? [[from, to]] : [],
      ),
    ),
  );

/** The hours a page shows, from the day's midnight on. A page can begin the
 * evening before, where the last one ended. */
export interface Hours {
  from: number;
  to: number;
  marks: number[];
}
export function hoursOf(times: number[], upTo?: number): Hours | undefined {
  if (!times.length) return;
  let from = Math.floor(Math.min(...times) / HOUR) * HOUR;
  const end = Math.min(36 * HOUR, Math.ceil(Math.max(upTo ?? -Infinity, ...times) / HOUR) * HOUR);
  // A short time gets some room around it, but none after midnight.
  const to = Math.max(end, Math.min(from + 4 * HOUR, 24 * HOUR));
  from = Math.min(from, to - 4 * HOUR);
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 9) || 8;
  const marks: number[] = [];
  for (let at = from; at <= to; at += step * HOUR) marks.push(at);
  return { from, to, marks };
}
const place = (at: number, { from, to }: Hours) =>
  `${Math.min(100, Math.max(0, (100 * (at - from)) / (to - from))).toFixed(2)}%`;

/** What the marks of the bands below it mean. */
export const HourLine = ({ hours, now }: { hours: Hours; now?: number }) => (
  <div className="journal-hours" aria-hidden="true">
    <div>
      {/* The name of an hour begins at it: one just before now would lie under
          the word for now. */}
      {hours.marks
        .filter((at) => {
          const past = ((now ?? Infinity) - at) / (hours.to - hours.from);
          return past > 0.12 || past < -0.05;
        })
        .map((at) => (
          <span
            key={at}
            className={at === hours.to ? "last" : undefined}
            style={{ left: place(at, hours) }}
          >
            {(((at / HOUR) % 24) + 24) % 24 || (at > 0 ? 24 : 0)}시
          </span>
        ))}
      {now !== undefined && (
        <b style={{ left: `clamp(2.6em, ${place(now, hours)}, 100% - 2.6em)` }}>지금</b>
      )}
    </div>
  </div>
);
/** When it was worked on. */
export const Band = ({
  spans,
  start,
  hours,
  now,
}: {
  spans: DaySpan[];
  /** The day's midnight. */
  start: number;
  hours: Hours;
  now?: number;
}) => (
  <div
    className="journal-band"
    role="img"
    aria-label={
      spans
        .map(
          ([a, b, kind]) => `${clock(a)}~${clock(b)} ${kind === "wait" ? "답을 기다림" : "일함"}`,
        )
        .join(", ") || "일한 시간 없음"
    }
  >
    {hours.marks.map((at) => (
      <i key={at} className="mark" style={{ left: place(at, hours) }} />
    ))}
    {spans.map(([a, b, kind], n) => (
      <i
        key={n}
        className={kind}
        style={{
          left: place(a - start, hours),
          right: `calc(100% - ${place(b - start, hours)})`,
        }}
        title={`${clock(a)}~${clock(b)}${kind === "wait" ? " 답을 기다림" : ""}`}
      />
    ))}
    {now !== undefined && <i className="now" style={{ left: place(now, hours) }} />}
  </div>
);

/** Of a team the record knows only that it is not over. */
export const isGoing = ({ state }: DayTaskView) => state === "working" || state === "waiting";
/** What goes on now, one line for each conversation: what waits comes first. */
export function Now({
  tasks,
  now,
  open,
}: {
  tasks: DayTaskView[];
  now: number;
  open(terminalId: string): void;
}) {
  const going = tasks
    .filter(isGoing)
    .sort(
      (a, b) =>
        Number(b.state === "waiting") - Number(a.state === "waiting") ||
        b.spans.at(-1)![0] - a.spans.at(-1)![0],
    );
  if (!going.length) return <p className="journal-none">지금 일하는 AI는 없습니다.</p>;
  return going.map((task) => {
    const asked = task.more.at(-1) || task.ask;
    const from = task.team ? task.askedAt : task.spans.at(-1)![0];
    const line = (
      <>
        <State state={task.state} />
        <span>
          {task.doing && <b>{task.doing}</b>}
          {asked ? (
            <span className={task.doing ? "journal-said small" : "journal-said"}>“{asked}”</span>
          ) : (
            !task.doing &&
            !task.team && <span className="journal-none">무엇을 시켰는지 기록되지 않음</span>
          )}
          <small>
            {[
              ...new Set([
                task.group,
                task.tab,
                task.team ? "" : agents[task.provider],
                ...(task.hostId === "local" ? [] : [task.host]),
              ]),
            ]
              .filter(Boolean)
              .join(", ")}
          </small>
        </span>
        <time>{from !== undefined && `${spanLabel(now - from)}째`}</time>
      </>
    );
    return task.live ? (
      <button
        key={task.id}
        type="button"
        className="journal-now"
        title="이 대화 열기"
        onClick={() => open(task.terminalId)}
      >
        {line}
      </button>
    ) : (
      <div key={task.id} className="journal-now">
        {line}
      </div>
    );
  });
}

/** At the end of a line that opens. */
export const Opens = ({ children }: { children?: ReactNode }) => (
  <div className="journal-end">
    {children}
    <ChevronRight size={14} aria-hidden="true" />
  </div>
);
const checkMark = (ok?: boolean) =>
  ok === undefined ? (
    <HelpCircle size={13} aria-label="통과했는지 알 수 없음" />
  ) : ok ? (
    <Check size={13} aria-label="통과" />
  ) : (
    <X size={13} className="bad" aria-label="실패" />
  );
function Task({
  task,
  now,
  open,
}: {
  task: DayTaskView;
  now: number;
  open(terminalId: string): void;
}) {
  const spans = spansOf(task, now);
  const waited = daySpent(spans, "wait");
  const { result } = task;
  const name = dayTaskName(task);
  const unlisted = Math.max(0, task.files.length - DAY_FILES_LIMIT) + (task.moreFiles || 0);
  return (
    <details className="journal-task">
      <summary className={name ? "journal-row" : "journal-row whole"}>
        <div className="journal-side">
          <State state={task.state} />
        </div>
        {name && (
          <div className="journal-label">
            <h4>{name}</h4>
          </div>
        )}
        <div className="journal-main">
          {result ? (
            <p>
              {result.text}
              {result.number && (
                <>
                  {/* This space stays behind when the number goes to the next line. */}
                  {"\u2003"}
                  <small>
                    {result.number.name} <Change number={result.number} />
                  </small>
                </>
              )}
            </p>
          ) : task.ask ? (
            <p className="journal-said">“{task.ask}”</p>
          ) : (
            !name && <p className="journal-none">무엇을 시켰는지 기록되지 않음</p>
          )}
        </div>
        <Opens>
          <time>{spanLabel(daySpent(spans))}</time>
        </Opens>
      </summary>
      <Row className="journal-facts">
        <dl>
          {task.ask && (
            <>
              <dt>{task.auto ? "시작한 알림" : "시킨 말"}</dt>
              <dd>
                {task.ask}
                {!task.auto && task.more.map((said, index) => <span key={index}>{said}</span>)}
              </dd>
            </>
          )}
          {task.auto && !!task.more.length && (
            <>
              <dt>시킨 말</dt>
              <dd>
                {task.more.map((said, index) => (
                  <span key={index}>{said}</span>
                ))}
              </dd>
            </>
          )}
          {!!task.parts?.length && (
            <>
              <dt>나눠 한 일</dt>
              <dd>
                {task.parts.map(({ title, text }, index) => (
                  <span key={index}>
                    {title}: {text}
                  </span>
                ))}
              </dd>
            </>
          )}
          <dt>{task.team ? "한 팀" : "한 AI"}</dt>
          <dd>
            {[task.team ? "" : agents[task.provider], task.tab, task.host]
              .filter(Boolean)
              .join(", ")}
          </dd>
          <dt>시각</dt>
          <dd>
            {clock(spans[0][0])}~{task.open ? "지금" : clock(spans.at(-1)![1])}
            {waited >= MINUTE && `, 그중 ${spanLabel(waited)}은 답을 기다림`}
          </dd>
          {!!task.checks.length && (
            <>
              <dt>검사</dt>
              <dd>
                {task.checks.map((check) => (
                  <span key={check.text}>
                    {checkMark(check.ok)} {check.text}
                  </span>
                ))}
              </dd>
            </>
          )}
          {!!task.files.length && (
            <>
              <dt>바뀐 파일</dt>
              <dd>
                {task.files.slice(0, DAY_FILES_LIMIT).map((file) => (
                  <span key={file}>{file}</span>
                ))}
                {!!unlisted && <span>그 밖에 {unlisted}개</span>}
              </dd>
            </>
          )}
          {result?.number && (
            <>
              <dt>근거 파일</dt>
              <dd>
                {result.number.evidence}
                {result.number.missing && " (지금은 이 파일이 없음)"}
              </dd>
            </>
          )}
        </dl>
        {task.live && (
          <button type="button" className="journal-link" onClick={() => open(task.terminalId)}>
            이 대화 열기
          </button>
        )}
      </Row>
    </details>
  );
}

/** What was done, project by project: what goes on now and is newest first. */
export function Tasks({
  tasks,
  now,
  open,
}: {
  tasks: DayTaskView[];
  now: number;
  open(terminalId: string): void;
}) {
  const groups = useMemo(() => {
    const found = new Map<string, DayTaskView[]>();
    for (const task of tasks) {
      const key = placeKey({
        name: task.group,
        ...(task.projectId ? { projectId: task.projectId } : {}),
      });
      found.set(key, [...(found.get(key) || []), task]);
    }
    const latest = (list: DayTaskView[]) =>
      Math.max(...list.map((task) => (isGoing(task) ? Infinity : task.spans.at(-1)![1])));
    return [...found]
      .sort(([, a], [, b]) => {
        const x = latest(a),
          y = latest(b);
        return x === y ? 0 : y > x ? 1 : -1;
      })
      .map(([key, list]) => ({
        key,
        list: list.sort(
          (a, b) => Number(isGoing(b)) - Number(isGoing(a)) || b.spans[0][0] - a.spans[0][0],
        ),
      }));
  }, [tasks]);
  return groups.map(({ key, list }) => {
    const talks = list.filter((task) => task.talk);
    const files = new Set(list.flatMap((task) => task.files)).size;
    return (
      <Fragment key={key}>
        <Row
          className="journal-name"
          name={<h3>{list[0].group}</h3>}
          end={spanLabel(worked(list, now))}
        >
          {!!files && <small>바뀐 파일 {files}개</small>}
        </Row>
        {list
          .filter((task) => !task.talk)
          .map((task) => (
            <Task key={task.id} task={task} now={now} open={open} />
          ))}
        {!!talks.length && (
          <details className="journal-short">
            <summary className="journal-row whole">
              <div className="journal-main">짧은 대화 {talks.length}개</div>
              <Opens />
            </summary>
            {talks.map((task) => (
              <Task key={task.id} task={task} now={now} open={open} />
            ))}
          </details>
        )}
      </Fragment>
    );
  });
}

export const workingNow = (tasks: DayTaskView[]) =>
  new Set(tasks.filter((task) => task.state === "working").map((task) => task.terminalId)).size;
/** How today stands: first what waits for the user. */
export function standing(tasks: DayTaskView[], questions: number) {
  const working = workingNow(tasks);
  return (
    [
      ...(questions ? [`내가 답할 것 ${questions}개`] : []),
      ...(working ? [`일하는 중인 대화 ${working}개`] : []),
    ].join(", ") || (tasks.length ? "지금 일하는 AI는 없습니다." : "아직 시킨 일이 없습니다.")
  );
}
export function recordFacts(tasks: DayTaskView[], now: number) {
  const files = new Set(
    tasks.flatMap((task) => task.files.map((file) => `${task.hostId}\n${task.cwd}\n${file}`)),
  ).size;
  return [
    ...(tasks.length ? [`시킨 일 ${tasks.length}개`] : []),
    ...(files ? [`바뀐 파일 ${files}개`] : []),
    ...(tasks.length ? [`AI가 일한 시간 ${spanLabel(worked(tasks, now))}`] : []),
  ].join(", ");
}

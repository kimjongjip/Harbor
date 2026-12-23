import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  ChevronRight,
  FilePen,
  Globe,
  Lightbulb,
  MessageSquare,
  Quote,
  Search,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  X,
} from "lucide-react";
import { api } from "./api";
import { AgentPicker, type AgentChoice } from "./AgentPicker";
import { TeamPortrait } from "./TeamScene";
import { onStage, sceneMember, standingOf } from "./team-scene-member";
import { useCrewMotion } from "./crew-motion";
import { useFeed, useFetched, usePart } from "./team-data";
import { withoutMarks } from "./team-list";
import { Composer, Stream } from "./TeamTalk";
import {
  Diff,
  Files,
  Fold,
  Output,
  Ref,
  Since,
  Text,
  Time,
  useDo,
  useFollow,
  useRoom,
  useShown,
  when,
} from "./team-parts";
import {
  heardOf,
  isTalk,
  lastWords,
  lineOf,
  nameOf,
  overLimit,
  rowsOf,
  saidOf,
  soFar,
  stepGroups,
  talkWord,
  toldOf,
  topicOf,
  turnText,
  type StepGroup,
} from "./team-words";
import { debateEffortLabel } from "../shared/debate";
import { providerName } from "../shared/agent-provider";
import { spanLabel } from "../shared/journal";
import {
  TEAM_DUTY_SIZE,
  teamRoleNames,
  type TeamCodeChange,
  type TeamEvent,
  type TeamMember as Member,
  type TeamStep,
  type TeamTurn,
} from "../shared/team";

/** Escape closes, but never over something that is being written. */
const onEscape = (close: () => void) => (event: KeyboardEvent) => {
  const { key, keyCode, nativeEvent, target } = event;
  if (key !== "Escape" || nativeEvent.isComposing || keyCode === 229) return;
  const field = target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
  if (field && target.value) return;
  event.stopPropagation();
  close();
};

/** One member: what it is for, and turn by turn what it read, changed, ran and
 * said. */
export const TeamMember = memo(function TeamMember({
  id,
  turn,
  onClose,
}: {
  id: string;
  /** The turn the user came for. */
  turn?: string;
  onClose(): void;
}) {
  const { feed } = useRoom();
  const member = useFeed(feed, ({ team }) => team?.members.find((one) => one.id === id));
  const [part, setPart] = useState<"turns" | "talk">("turns");
  useEffect(() => {
    if (turn) setPart("turns");
  }, [turn]);
  const box = useRef<HTMLElement>(null);
  // It has the focus while it is open, and gives it back to where it came from.
  useEffect(() => {
    const before = document.activeElement as HTMLElement;
    box.current?.querySelector<HTMLElement>(".team-back")?.focus();
    return () => {
      if (document.activeElement === document.body) before.focus();
    };
  }, []);
  if (!member) return null;
  return (
    <section
      ref={box}
      className="team-member"
      aria-label={`팀원 ${member.name}`}
      tabIndex={-1}
      onKeyDown={onEscape(onClose)}
    >
      <Head member={member} onClose={onClose} />
      <div className="team-bar">
        <div role="group" aria-label={`${member.name}에 대해 볼 것`}>
          <button type="button" aria-pressed={part === "turns"} onClick={() => setPart("turns")}>
            한 일
          </button>
          <button type="button" aria-pressed={part === "talk"} onClick={() => setPart("talk")}>
            오간 말
          </button>
        </div>
        <Do member={member} />
      </div>
      {part === "turns" ? <Turns key={turn} member={member} asked={turn} /> : <Said member={id} />}
      {member.state !== "left" && <Composer fixed={id} />}
    </section>
  );
});

/* ---- who it is ------------------------------------------------------------------------ */

const Head = memo(function Head({ member, onClose }: { member: Member; onClose(): void }) {
  const { feed, over, go } = useRoom();
  const [changing, setChanging] = useState(false);
  const { state, role, provider, model, effort, task } = member;
  const motion = useCrewMotion(useShown());
  const members = useFeed(feed, onStage);
  const figure = useFeed(
    feed,
    ({ team, live }) => team && sceneMember(team, member, live[member.id], undefined, Date.now()),
  );
  const here = !over && state !== "left";
  const ai = [
    providerName(provider),
    model || "기본 모델",
    effort && `effort ${debateEffortLabel[effort] || effort}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <header className="team-member-head">
      <button type="button" className="team-back" aria-label="팀원 닫기" onClick={onClose}>
        <ArrowLeft size={16} aria-hidden="true" />
        <span>돌아가기</span>
        <X size={16} aria-hidden="true" />
      </button>
      <div className="team-portrait" data-crew-motion={motion ? "on" : "off"} aria-hidden="true">
        {figure && <TeamPortrait member={figure} members={members} motion={motion} />}
      </div>
      <div>
        <h2>
          {member.name}
          <small>
            {teamRoleNames[role]}
            {member.job && member.job !== teamRoleNames[role] && ` · ${member.job}`}
          </small>
        </h2>
        <Doing member={member} standing={figure && standingOf(figure)} />
        {member.duty && <p className="team-soft">{member.duty}</p>}
        <p className="team-member-facts">
          {task && <TaskName id={task} onOpen={() => go(task)} />}
          <span>
            {ai}
            {here && (
              <button
                type="button"
                className="team-ref"
                aria-expanded={changing}
                onClick={() => setChanging(!changing)}
              >
                바꾸기
              </button>
            )}
          </span>
          {!!member.turns && (
            <span>
              차례 {member.turns}번{!!member.workedMs && ` · ${spanLabel(member.workedMs)} 일함`}
            </span>
          )}
        </p>
      </div>
      {changing && <Change member={member} onClose={() => setChanging(false)} />}
    </header>
  );
});

/** What the user can do with it. */
function Do({ member: { id, name, role, state } }: { member: Member }) {
  const { feed, over } = useRoom();
  const { run, busy } = useDo();
  const [leaving, setLeaving] = useState(false);
  const paused = useFeed(feed, ({ team }) => team?.status === "paused");
  if (over || state === "left") return null;
  return (
    <div className="team-member-do">
      {state === "working" && (
        <button type="button" disabled={busy} onClick={() => void run(`/members/${id}/stop`, {})}>
          이 차례 멈추기
        </button>
      )}
      {(state === "asleep" || state === "failed") && (
        <button
          type="button"
          disabled={busy || paused}
          title={paused ? "이어서를 누른 뒤에 부를 수 있습니다" : undefined}
          onClick={() => void run(`/members/${id}/wake`, {})}
        >
          지금 부르기
        </button>
      )}
      {role !== "leader" && (
        <button
          type="button"
          disabled={busy}
          onBlur={() => setLeaving(false)}
          onClick={() => (leaving ? void run(`/members/${id}/dismiss`, {}) : setLeaving(true))}
        >
          {leaving ? `정말 ${name} 내보내기` : "내보내기"}
        </button>
      )}
    </div>
  );
}

const TaskName = ({ id, onOpen }: { id: string; onOpen(): void }) => {
  const title = useFeed(
    useRoom().feed,
    ({ team }) => team?.tasks.find((task) => task.id === id)?.title || "",
  );
  return (
    <button type="button" className="team-ref" onClick={onOpen}>
      {id} {title}
    </button>
  );
};

/** What it does at this moment. The only part that moves while it works. */
function Doing({ member, standing }: { member: Member; standing?: string }) {
  const { feed } = useRoom();
  const live = useFeed(feed, (feed) => feed.live[member.id]);
  const { error } = member;
  const state = live?.state || member.state;
  const working = state === "working";
  return (
    <p
      className="team-standing"
      data-tone={state === "failed" ? "bad" : member.waitsFor === "user" ? "wait" : undefined}
    >
      <b>{standing}</b>
      {working && member.turnStartedAt && (
        <span>
          <Since from={member.turnStartedAt} words={soFar} />
        </span>
      )}
      {working && live?.doing && <span>{live.doing}</span>}
      {state === "failed" && error && <span>{error}</span>}
      {(live?.warning || member.warning) && (
        <span data-tone="wait">{live?.warning || member.warning}</span>
      )}
    </p>
  );
}

function Change({ member, onClose }: { member: Member; onClose(): void }) {
  const { feed, hostId } = useRoom();
  const [choice, setChoice] = useState<AgentChoice>({
    provider: member.provider,
    model: member.model,
    effort: member.effort,
  });
  const [duty, setDuty] = useState(member.duty);
  const long = overLimit(duty, TEAM_DUTY_SIZE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="team-form"
      onKeyDown={onEscape(onClose)}
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          await feed.act(
            `/members/${member.id}`,
            {
              provider: choice.provider,
              model: choice.model || "",
              effort: choice.effort || "",
              duty: duty.trim(),
            },
            "PATCH",
          );
          onClose();
        } catch (e) {
          setError((e as Error).message);
          setBusy(false);
        }
      }}
    >
      <AgentPicker hostId={hostId} value={choice} onChange={setChoice} label={member.name} />
      <label>
        <small>맡은 일</small>
        <textarea rows={2} value={duty} onChange={(event) => setDuty(event.target.value)} />
      </label>
      <p className="team-none">
        다음 차례부터 바뀝니다.
        {choice.provider !== member.provider &&
          " 다른 AI로 바꾸면 새 대화로 시작하고, 지금까지 한 일은 요약해서 건넵니다."}
      </p>
      <footer>
        <button type="button" onClick={onClose}>
          취소
        </button>
        <button className="team-main-button" disabled={busy || !!long}>
          바꾸기
        </button>
      </footer>
      {(long || error) && <p role="alert">{long || error}</p>}
    </form>
  );
}

/* ---- what it did ------------------------------------------------------------------------ */

const Turns = memo(function Turns({ member, asked }: { member: Member; asked?: string }) {
  const { feed } = useRoom();
  const on = useShown();
  const { value: turns, error } = useFetched(
    `${feed.id}/turns/${member.id}`,
    async (signal) =>
      (
        await api<{ turns: TeamTurn[] }>(
          `/teams/${feed.id}/turns?member=${encodeURIComponent(member.id)}`,
          undefined,
          "GET",
          signal,
        )
      ).turns,
    { on, version: `${member.turns}/${member.turn || ""}` },
  );
  const { box, stay, onScroll } = useFollow(!asked);
  // Open: the turn that was asked for, else the newest one.
  const [chosen, choose] = useState<string>();
  useEffect(() => choose(undefined), [asked]);
  const open = chosen ?? asked ?? turns?.[0]?.id;
  const inOrder = useMemo(() => [...(turns || [])].reverse(), [turns]);
  return (
    <>
      {member.place === "own" && <InHand member={member} />}
      <div
        ref={box}
        className="team-turns"
        tabIndex={0}
        role="region"
        aria-label="차례마다 한 일"
        onScroll={onScroll}
      >
        <div>
          {!inOrder.length && (
            <p className="team-none">
              {error || (turns ? "아직 부른 적이 없습니다." : "불러오는 중…")}
            </p>
          )}
          {inOrder.map((turn) => (
            <Turn
              key={turn.id}
              turn={turn}
              open={turn.id === open}
              asked={turn.id === asked}
              onOpen={() => {
                stay();
                choose(turn.id === open ? "" : turn.id);
              }}
            />
          ))}
        </div>
      </div>
    </>
  );
});

/** Files changed in its own copy that are not put together yet. */
function InHand({ member }: { member: Member }) {
  const { feed } = useRoom();
  const on = useShown();
  const { value } = useFetched(
    `${feed.id}/hand/${member.id}`,
    (signal) =>
      api<{ members: { id: string; changes: TeamCodeChange[] }[] }>(
        `/teams/${feed.id}/code`,
        undefined,
        "GET",
        signal,
      ),
    { on, version: `${member.turns}` },
  );
  const changes = value?.members.find((one) => one.id === member.id)?.changes || [];
  if (!changes.length) return null;
  return (
    <div className="team-in-hand">
      <Fold title={`아직 합치지 않은 파일 ${changes.length}개`}>
        {() => (
          <ul>
            {changes.map((change) => (
              <li key={change.path}>
                {change.path}
                {!!change.added && <ins>+{change.added}</ins>}
                {!!change.removed && <del>−{change.removed}</del>}
              </li>
            ))}
          </ul>
        )}
      </Fold>
    </div>
  );
}

const Turn = memo(
  function Turn({
    turn,
    open,
    asked,
    onOpen,
  }: {
    turn: TeamTurn;
    open: boolean;
    asked: boolean;
    onOpen(): void;
  }) {
    const box = useRef<HTMLElement>(null);
    useEffect(() => {
      if (asked) box.current!.scrollIntoView({ block: "start" });
    }, [asked]);
    const bad = turn.how && turn.how !== "done";
    return (
      <article className="team-turn" ref={box} data-open={open || undefined}>
        <button type="button" aria-expanded={open} onClick={onOpen}>
          <ChevronRight size={14} aria-hidden="true" />
          <time>{when(turn.startedAt)}</time>
          <b>{turn.why}</b>
          <small data-tone={bad ? "bad" : undefined}>
            {turn.endedAt ? (
              turnText(turn)
            ) : (
              <>
                일하는 중 · <Since from={turn.startedAt} words={soFar} />
              </>
            )}
          </small>
        </button>
        {!open && turn.text && <p>{withoutMarks(turn.text)}</p>}
        {open && <Steps turn={turn} />}
      </article>
    );
  },
  (a, b) => a.turn === b.turn && a.open === b.open && a.asked === b.asked,
);

function Steps({ turn }: { turn: TeamTurn }) {
  const { feed } = useRoom();
  const on = useShown();
  const running = !turn.endedAt;
  const { value, error } = useFetched<TeamStep[]>(
    `${feed.id}/turn/${turn.id}`,
    async (signal, before = []) => {
      const { steps } = await api<{ steps: TeamStep[] }>(
        `/teams/${feed.id}/turns/${turn.id}?after=${before.at(-1)?.n ?? -1}`,
        undefined,
        "GET",
        signal,
      );
      return steps.length ? [...before, ...steps] : before;
    },
    { on, every: running ? 1000 : 0, version: running ? "running" : "over" },
  );
  const steps = value || [];
  const { groups, words } = useMemo(() => {
    const last = turn.endedAt ? lastWords(steps, turn.text) : undefined;
    return {
      groups: stepGroups(last ? steps.filter((step) => step !== last) : steps),
      words: last?.text || turn.text,
    };
  }, [steps, turn]);
  return (
    <div className="team-steps">
      {steps[0]?.n > 1 && <p className="team-none">앞의 {steps[0].n - 1}단계는 길어서 뺐습니다.</p>}
      {groups.map((group) => (
        <Step key={group.n} group={group} by={turn.member} />
      ))}
      {!steps.length && (
        <p className="team-none">
          {error ||
            (value ? (running ? "이제 시작했습니다." : "남은 기록이 없습니다.") : "불러오는 중…")}
        </p>
      )}
      {turn.error && <p data-tone="bad">{turn.error}</p>}
      {words && (
        <div className="team-last">
          <Text text={words} lines={16} by={turn.member} />
        </div>
      )}
    </div>
  );
}

const icons = {
  think: Lightbulb,
  read: Search,
  search: Search,
  web: Globe,
  edit: FilePen,
  command: SquareTerminal,
  tool: Wrench,
  text: Quote,
  message: MessageSquare,
  warning: TriangleAlert,
} as const;

/** One thing it did. Steps never change once they are there. */
const Step = memo(
  function Step({ group, by }: { group: StepGroup; by: string }) {
    const [step] = group.steps;
    const Icon = icons[step.kind];
    const { text, detail, ok, kind } = step;
    return (
      <div className="team-step" data-kind={kind} data-tone={ok === false ? "bad" : undefined}>
        <Icon size={14} aria-hidden="true" />
        <div>
          {kind === "read" || kind === "search" ? (
            <Looked steps={group.steps} />
          ) : kind === "command" ? (
            <Fold
              title={<code>{text}</code>}
              note={ok === false ? "실패" : undefined}
              open={ok === false}
            >
              {() => (detail ? <Output text={detail} /> : <p className="team-none">출력 없음</p>)}
            </Fold>
          ) : kind === "edit" ? (
            <>
              <p>{text}</p>
              {detail && <Diff text={detail} lines={12} />}
            </>
          ) : kind === "message" ? (
            <Heard step={step} by={by} />
          ) : kind === "tool" && detail ? (
            <Told text={text} detail={detail} by={by} />
          ) : (
            <>
              <Text text={text} lines={kind === "think" ? 3 : 10} by={by} />
              {detail && detail !== text && (
                <Fold title="자세히">{() => <Output text={detail} />}</Fold>
              )}
            </>
          )}
        </div>
        <Time at={group.steps.at(-1)!.at} />
      </div>
    );
  },
  (a, b) => a.group.steps.length === b.group.steps.length && a.group.n === b.group.n,
);

/** What it told the team. */
function Told({ text, detail, by }: { text: string; detail: string; by: string }) {
  const { people } = useRoom();
  const told = useMemo(() => toldOf(detail, people), [detail, people]);
  return (
    <>
      <p>
        {text}
        {told.about.map((word, index) => (
          <small key={index}>{/^[TOGC]\d{1,5}$/.test(word) ? <Ref id={word} /> : word}</small>
        ))}
      </p>
      {told.text && <Text text={told.text} lines={3} by={by} />}
      {!!told.files.length && <Files paths={told.files} by={by} />}
    </>
  );
}

/** What it was told meanwhile. */
const Heard = ({ step, by }: { step: TeamStep; by: string }) =>
  step.entry ? <HeardOf entry={step.entry} by={by} /> : <HeardWords step={step} by={by} />;

/** In the words of the running log. */
function HeardOf({ entry, by }: { entry: TeamEvent; by: string }) {
  const { feed, people } = useRoom();
  const { head, how, topic, text } = useFeed(feed, ({ team }) => {
    if (!isTalk(entry)) {
      const { who, text, more } = lineOf(entry, team);
      return { head: nameOf(people, who || "harbor"), how: text, topic: "", text: more };
    }
    return {
      head: entry.who === "user" ? "내가 한 말" : `${nameOf(people, entry.who)}의 말`,
      how: talkWord(entry),
      topic: withoutMarks(topicOf(entry, team)),
      text: saidOf(entry, team),
    };
  });
  return (
    <>
      <p>
        {head}
        {how && <small>{how}</small>}
      </p>
      {topic && <p className="team-soft">{topic}</p>}
      {text && <Text text={text} lines={3} by={by} />}
    </>
  );
}
/** What Harbor said by itself, or before it kept the entry. */
function HeardWords({ step, by }: { step: TeamStep; by: string }) {
  const { who, how, text } = heardOf(step);
  if (who === "Harbor") return <Fold title="Harbor의 안내">{() => <Text text={text} />}</Fold>;
  return (
    <>
      <p>
        {who === "나" ? "내가 한 말" : who ? `${who}의 말` : "들은 말"}
        {how && <small>{how}</small>}
      </p>
      {text && <Text text={text} lines={3} by={by} />}
    </>
  );
}

function Looked({ steps }: { steps: TeamStep[] }) {
  const reads = [...new Set(steps.filter((s) => s.kind === "read").map((s) => s.text))];
  const searches = steps.length - steps.filter((s) => s.kind === "read").length;
  if (steps.length < 3) return steps.map((step) => <p key={step.n}>{step.text}</p>);
  return (
    <Fold
      title={[reads.length && `파일 ${reads.length}개 읽음`, searches && `검색 ${searches}번`]
        .filter(Boolean)
        .join(" · ")}
      note={reads.map((path) => path.split(/[\\/]/).pop()).join(", ")}
    >
      {() => (
        <ul>
          {steps.map((step) => (
            <li key={step.n}>{step.text}</li>
          ))}
        </ul>
      )}
    </Fold>
  );
}

/* ---- what was said ------------------------------------------------------------------------ */

const Said = memo(function Said({ member }: { member: string }) {
  const { feed } = useRoom();
  const { log, more, loading, error, older } = usePart(feed, { member });
  const rows = useMemo(() => rowsOf(log, isTalk), [log]);
  return (
    <Stream
      rows={rows}
      label="오간 말"
      empty={error || "아직 오간 말이 없습니다."}
      more={more}
      loading={loading}
      onOlder={older}
      fold={8}
    />
  );
});

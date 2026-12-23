import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronRight, Pause, Play } from "lucide-react";
import { More } from "./Act";
import { TeamAskBox } from "./TeamAsk";
import { TeamFlow, type FlowView } from "./TeamFlow";
import { TeamMember } from "./TeamMember";
import { TeamNow } from "./TeamNow";
import { TeamOpinions } from "./TeamOpinions";
import { AddMember, TeamSettings } from "./TeamSettings";
import { TeamWork } from "./TeamWork";
import { useFeed, useTeam } from "./team-data";
import { RoomProvider, ShownProvider, Since, useDo, useRoom, type Room } from "./team-parts";
import { awayParts, peopleOf, type AwayPart } from "./team-words";
import { whenLabel, withoutMarks } from "./team-list";
import { spanLabel } from "../shared/journal";
import {
  TEAM_TITLE_SIZE,
  teamCodeWaits,
  teamPhaseNames,
  teamStatusNames,
  type TeamAsk,
} from "../shared/team";
import type { HostView } from "../shared/types";
import "./team-room.css";

type View = "now" | "flow" | "opinions" | "work";
const views: { id: View; name: string }[] = [
  { id: "now", name: "지금" },
  { id: "flow", name: "흐름" },
  { id: "opinions", name: "의견" },
  { id: "work", name: "결과물" },
];

/**
 * One team, beside the terminals. The window is drawn again several times a
 * second and passes new functions each time; the room behind this takes none of
 * it and is drawn only when its team has news.
 */
export function TeamRoom({
  id,
  visible,
  hosts,
  onError,
  onClosed,
}: {
  id: string;
  visible: boolean;
  hosts: HostView[];
  onError(message: string): void;
  /** The team is gone: its tab can go too. */
  onClosed(): void;
}) {
  const latest = useRef({ onError, onClosed });
  latest.current = { onError, onClosed };
  const fail = useCallback((message: string) => latest.current.onError(message), []);
  const closed = useCallback(() => latest.current.onClosed(), []);
  const names = hosts.map((host) => `${host.id}\t${host.name}`).join("\n");
  return (
    <OpenTeam key={id} id={id} visible={visible} hosts={names} onError={fail} onClosed={closed} />
  );
}

const OpenTeam = memo(function OpenTeam({
  id,
  visible,
  hosts,
  onError,
  onClosed,
}: {
  id: string;
  visible: boolean;
  /** Numbers and names of the computers, one per line. */
  hosts: string;
  onError(message: string): void;
  onClosed(): void;
}) {
  const feed = useTeam(id, visible);
  const place = useFeed(
    feed,
    ({ team }) =>
      team && {
        hostId: team.hostId,
        cwd: team.code?.shared || team.cwd,
        files: team.files,
        over: team.status === "done" || team.status === "stopped",
        people: peopleOf(team),
      },
  );
  const missing = useFeed(feed, (feed) => feed.missing);
  const [view, setView] = useState<View>();
  const [flow, setFlow] = useState<FlowView>({ by: "time", member: "", task: "" });
  /** What the user went to, with a number: twice the same is twice asked. */
  const [goal, setGoal] = useState({ ref: "", times: 0 });
  const [member, setMember] = useState<{ id: string; turn?: string }>();
  const open = useCallback((id: string, turn?: string) => setMember({ id, turn }), []);
  const go = useCallback((ref: string) => {
    setGoal((old) => ({ ref, times: old.times + 1 }));
    setMember(undefined);
    if (ref.startsWith("T")) {
      setFlow({ by: "task", member: "", task: ref });
      setView("flow");
    } else setView(ref.startsWith("C") ? "work" : "opinions");
  }, []);
  const room = useMemo<Room | undefined>(
    () => place && { ...place, feed, open, go, fail: onError },
    [place, feed, open, go, onError],
  );
  const goAway = useCallback((to: AwayPart["go"]) => {
    setMember(undefined);
    if (to === "flow") setFlow({ by: "time", member: "", task: "" });
    if (to !== "questions")
      setView(({ tasks: "now", opinions: "opinions", checks: "work", flow: "flow" } as const)[to]);
  }, []);

  if (missing)
    return (
      <section className="team-room">
        <div className="team-gone">
          <p>이 팀은 지워졌습니다.</p>
          <button type="button" onClick={onClosed}>
            탭 닫기
          </button>
        </div>
      </section>
    );
  if (!room) return <Opening feed={feed} />;
  // A team that is over is opened for what came out.
  if (!view) setView(room.over ? "work" : "now");
  const aim = goal.ref || undefined;
  return (
    <RoomProvider value={room}>
      <ShownProvider value={visible}>
        <section className="team-room" data-member={!!member}>
          <Head hosts={hosts} onClosed={onClosed} />
          <Tabs view={view} onView={setView} />
          <Attention onGo={goAway} />
          <Body>
            <div className="team-main">
              {view === "now" ? (
                <TeamNow member={member?.id} />
              ) : view === "flow" ? (
                <TeamFlow key={flow.task && goal.times} view={flow} onView={setFlow} />
              ) : view === "opinions" ? (
                <TeamOpinions key={goal.times} goal={aim} />
              ) : (
                <TeamWork key={goal.times} goal={aim} />
              )}
            </div>
            {member && (
              <TeamMember
                key={member.id}
                id={member.id}
                turn={member.turn}
                onClose={() => setMember(undefined)}
              />
            )}
          </Body>
        </section>
      </ShownProvider>
    </RoomProvider>
  );
});

function Opening({ feed }: { feed: Room["feed"] }) {
  const error = useFeed(feed, (feed) => feed.error);
  return (
    <section className="team-room">
      <p className="team-none team-gone">{error || "불러오는 중…"}</p>
    </section>
  );
}

/* ---- the head ------------------------------------------------------------------------ */

const providers = { claude: "Claude", codex: "Codex" } as const;

const Head = memo(function Head({ hosts, onClosed }: { hosts: string; onClosed(): void }) {
  const { feed, over, fail } = useRoom();
  const team = useFeed(feed, ({ team }) => {
    const { title, status, phase, why, line, restUntil, startedAt, createdAt, endedAt } = team!;
    const from = startedAt || createdAt;
    const codeWaits = teamCodeWaits(team!);
    return { title, status, phase, why, line, restUntil, from, endedAt, codeWaits };
  });
  const tasks = useFeed(feed, ({ team }) => {
    const counted = team!.tasks.filter((task) => task.state !== "dropped");
    return `${counted.filter((task) => task.state === "done").length}/${counted.length}`;
  });
  const left = useFeed(feed, ({ team }) =>
    team!.usage
      .filter((one) => one.left !== undefined)
      .map((one) => `${providers[one.provider]} ${Math.round(one.left!)}%`)
      .join(", "),
  );
  const { run, busy } = useDo();
  const [dialog, setDialog] = useState<"" | "settings" | "member">("");
  const [asking, setAsking] = useState<"" | "finish" | "stop" | "delete">("");
  // A team can end or go on while the question stands there.
  if (asking && (asking === "delete") !== over) setAsking("");
  const [deleting, setDeleting] = useState(false);
  const { status } = team;
  const control = async (action: "pause" | "resume" | "stop" | "finish") => {
    if (await run("/control", { action })) setAsking("");
  };
  const remove = async () => {
    setDeleting(true);
    try {
      const { left: stay } = await feed.act<{ left?: string[] }>("", undefined, "DELETE");
      if (stay)
        fail(`프로젝트 폴더에 닿을 수 없어 이 브랜치는 저장소에 남았습니다: ${stay.join(", ")}`);
      onClosed();
    } catch (error) {
      setDeleting(false);
      fail((error as Error).message);
    }
  };
  // Why it does not go on comes before where the work stands. What came out in
  // the end stands with the results.
  const { why } = team;
  const line =
    why ||
    (over ? "" : withoutMarks(team.line || "")) ||
    (status === "starting"
      ? "폴더와 사본을 준비하고 있습니다."
      : status === "working" && team.phase === "plan"
        ? "리더가 프로젝트를 보고 일을 나누고 있습니다."
        : "");
  return (
    <header className="team-head">
      <Title title={team.title} />
      <p className="team-facts" data-status={status}>
        <b>{status === "working" ? teamPhaseNames[team.phase] : teamStatusNames[status]}</b>
        {status === "resting" && team.restUntil && (
          <span>{whenLabel(team.restUntil, Date.now())}에 이어서</span>
        )}
        <span title="시작하고 지난 시간">
          <Since from={team.from} to={team.endedAt} />
        </span>
        {!tasks.endsWith("/0") && <span>할 일 {tasks}</span>}
        {left && !over && <span>{left} 남음</span>}
      </p>
      <div className="team-do">
        {status === "paused" || over ? (
          <button
            type="button"
            disabled={busy}
            title={over ? "목표에 아직 필요한 일을 찾아 이어서 합니다." : undefined}
            onClick={() => void control("resume")}
          >
            <Play size={14} aria-hidden="true" />
            이어서
          </button>
        ) : (
          status !== "starting" && (
            <button
              type="button"
              disabled={busy}
              title="하던 차례까지만 하고 쉽니다."
              onClick={() => void control("pause")}
            >
              <Pause size={14} aria-hidden="true" />
              멈춤
            </button>
          )
        )}
        {!over && status !== "starting" && (
          <button
            type="button"
            aria-expanded={asking === "finish"}
            onClick={() => setAsking(asking === "finish" ? "" : "finish")}
          >
            끝내기
          </button>
        )}
        <More>
          <button type="button" onClick={() => setDialog("settings")}>
            목표와 설정
          </button>
          {!over && (
            <button type="button" onClick={() => setDialog("member")}>
              팀원 더하기
            </button>
          )}
          {over ? (
            <button type="button" onClick={() => setAsking("delete")}>
              지우기
            </button>
          ) : (
            <button type="button" onClick={() => setAsking("stop")}>
              그만두기
            </button>
          )}
        </More>
      </div>
      {line && (
        <p className="team-stands" data-tone={why ? "wait" : undefined}>
          {line}
        </p>
      )}
      {asking === "finish" && (
        <Sure
          text="리더가 지금 있는 것으로 결과를 정리하고 끝냅니다."
          label="끝내기"
          busy={busy}
          onYes={() => void control("finish")}
          onNo={() => setAsking("")}
        />
      )}
      {asking === "stop" && (
        <Sure
          text="하던 차례를 멈추고 결과를 정리하지 않은 채 그만둡니다. 기록과 사본은 남습니다."
          label="그만두기"
          busy={busy}
          onYes={() => void control("stop")}
          onNo={() => setAsking("")}
        />
      )}
      {asking === "delete" && (
        <Sure
          text={
            team.codeWaits
              ? "팀이 고친 코드는 아직 내 폴더에 없습니다. 지우면 함께 사라집니다."
              : "사본과 브랜치, 기록을 모두 지웁니다. 내 폴더는 그대로입니다."
          }
          label="지우기"
          busy={deleting}
          onYes={() => void remove()}
          onNo={() => setAsking("")}
        />
      )}
      {dialog === "settings" && <TeamSettings hosts={hosts} onClose={() => setDialog("")} />}
      {dialog === "member" && <AddMember onClose={() => setDialog("")} />}
    </header>
  );
});

/** A question before something that cannot be taken back. */
const Sure = ({
  text,
  label,
  busy,
  onYes,
  onNo,
}: {
  text: string;
  label: string;
  busy: boolean;
  onYes(): void;
  onNo(): void;
}) => (
  <div className="team-sure" role="group" aria-label={label}>
    <span>{text}</span>
    <button type="button" className="team-main-button" disabled={busy} onClick={onYes}>
      {label}
    </button>
    <button type="button" onClick={onNo}>
      취소
    </button>
  </div>
);

function Title({ title }: { title: string }) {
  const { run } = useDo();
  const [text, setText] = useState<string>();
  const save = () => {
    const next = text?.trim();
    setText(undefined);
    if (next && next !== title) void run("", { title: next }, "PATCH");
  };
  return (
    <h1 data-text={text ?? title}>
      <input
        aria-label="팀 이름"
        title="눌러서 이름을 바꿀 수 있습니다"
        maxLength={TEAM_TITLE_SIZE}
        spellCheck={false}
        value={text ?? title}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") setText(undefined);
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </h1>
  );
}

const Tabs = memo(function Tabs({ view, onView }: { view?: View; onView(view: View): void }) {
  const { feed } = useRoom();
  const undecided = useFeed(
    feed,
    ({ team }) =>
      team!.opinions.filter((one) => one.state === "open" || one.state === "disputed").length,
  );
  return (
    <nav className="team-tabs" aria-label="팀에서 볼 것">
      {views.map(({ id, name }) => (
        <button
          key={id}
          type="button"
          aria-current={view === id ? "page" : undefined}
          title={
            id === "opinions" && undecided ? `아직 정하지 않은 의견 ${undecided}개` : undefined
          }
          onClick={() => onView(id)}
        >
          {name}
          {id === "opinions" && !!undecided && <small>{undecided}</small>}
        </button>
      ))}
    </nav>
  );
});

/** What scrolls in the views. */
const LISTS =
  ".team-left, .team-aims, .team-tasks, .team-stream-list, .team-by-task, .team-page, .team-turns";

/** The view, and beside it a member. When a question comes or goes above, what
 * somebody reads or writes here stays where it is on the screen. */
function Body({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    /** Where the lists begin that were scrolled or had the focus. */
    const edges = new WeakMap<Element, number>();
    const observer = new ResizeObserver((entries) => {
      for (const { target: list } of entries) {
        if (!list.clientHeight) continue;
        const { top } = list.getBoundingClientRect();
        const moved = top - edges.get(list)!;
        edges.set(list, top);
        // At its beginning and at its end it stays there.
        const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 2;
        if (moved > 0 ? list.scrollTop || list.contains(document.activeElement) : !atEnd)
          list.scrollTop += moved;
      }
    });
    const note = ({ target }: Event) => {
      let list = (target as Element).closest(LISTS);
      for (; list; list = list.parentElement!.closest(LISTS))
        if (!edges.has(list)) {
          edges.set(list, list.getBoundingClientRect().top);
          observer.observe(list);
        }
    };
    box.current!.addEventListener("scroll", note, true);
    box.current!.addEventListener("focusin", note);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className="team-body">
      {children}
    </div>
  );
}

/* ---- what needs the user ---------------------------------------------------------------- */

const Attention = memo(function Attention({ onGo }: { onGo(to: AwayPart["go"]): void }) {
  const { feed, people } = useRoom();
  const error = useFeed(feed, (feed) => feed.error);
  const away = useFeed(feed, (feed) => feed.away);
  const open = useFeed(feed, ({ team }) => team!.questions.filter((one) => one.state === "open"));
  const asks = useMemo<TeamAsk[]>(
    () =>
      open.map(({ id, member, kind, text, detail, part, options, at }) => ({
        id,
        who: people[member]?.name || "Harbor",
        kind,
        text,
        detail,
        part,
        options,
        at,
      })),
    [open, people],
  );
  const box = useRef<HTMLDivElement>(null);
  // Only the oldest at first: the page below is needed to answer it.
  const [all, showAll] = useState(false);
  const others = asks.length - 1;
  if (all && others < 1) showAll(false);
  const parts = useMemo(() => (away ? awayParts(away) : []), [away]);
  // How long it was stays what it was when the user came.
  const span = useMemo(() => (away ? spanLabel(Date.now() - away.since) : ""), [away]);
  if (!error && !away && !asks.length) return null;
  return (
    <div className="team-attention">
      {error && <p role="status">{error}</p>}
      {away && (
        <div className="team-away" role="status">
          <b>{span} 동안</b>
          {parts.map((part) => (
            <button
              key={part.text}
              type="button"
              onClick={() =>
                part.go === "questions"
                  ? box.current?.querySelector<HTMLElement>("textarea, button")?.focus()
                  : onGo(part.go)
              }
            >
              {part.text}
            </button>
          ))}
          <button type="button" className="team-away-close" onClick={feed.dismissAway}>
            봤음
          </button>
        </div>
      )}
      {!!asks.length && (
        <div
          className="team-asks"
          ref={box}
          onClickCapture={(event) => {
            // The second press of a double one: the next question may be there by now.
            if (event.detail < 2) return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {(all ? asks : asks.slice(0, 1)).map((ask) => (
            <TeamAskBox key={ask.id} teamId={feed.id} ask={ask} />
          ))}
        </div>
      )}
      {others > 0 && (
        <button
          type="button"
          className="team-other-asks"
          aria-expanded={all}
          onClick={() => showAll(!all)}
        >
          <ChevronRight size={14} aria-hidden="true" />
          질문 {others}개 더
        </button>
      )}
    </div>
  );
});

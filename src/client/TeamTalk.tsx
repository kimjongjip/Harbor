import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowDown, ArrowUp, CornerDownRight } from "lucide-react";
import { FlatSelect } from "./AgentPicker";
import { useFeed, type TeamFeed } from "./team-data";
import { withoutMarks } from "./team-list";
import {
  blocksOf,
  chunksOf,
  claimOf,
  commandOf,
  didText,
  hearerOf,
  lineOf,
  nameOf,
  overLimit,
  readsNext,
  readsWhen,
  reasonOf,
  rowsOf,
  saidOf,
  talkWord,
  topicOf,
  wholeCommandOf,
  type Chunk,
  type Row,
} from "./team-words";
import { dayLine, Face, Files, Fold, Name, Output, Ref, Text, Time, useRoom } from "./team-parts";
import { TEAM_TEXT_SIZE, type TeamEvent } from "../shared/team";

/* ---- a list that may be very long ------------------------------------------ */

/** Pieces farther from the screen are only their height. */
const AHEAD = 1400;

/** Tells pieces of a list whether they are near the visible part. */
class Nearness {
  private observer?: IntersectionObserver;
  private readonly pieces = new Map<Element, (near: boolean, height: number) => void>();
  /** The list is on the page. */
  get started() {
    return !!this.observer;
  }
  add(root: Element, piece: Element, tell: (near: boolean, height: number) => void) {
    this.observer ??= new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting, boundingClientRect, rootBounds } of entries)
          // A page that is not shown has no size, and says nothing about its pieces.
          if (rootBounds?.height)
            this.pieces.get(target)?.(isIntersecting, boundingClientRect.height);
      },
      { root, rootMargin: `${AHEAD}px 0px` },
    );
    this.pieces.set(piece, tell);
    this.observer.observe(piece);
    return () => {
      this.pieces.delete(piece);
      this.observer?.unobserve(piece);
    };
  }
}

const Piece = memo(function Piece({
  chunk,
  always,
  nearness,
  lanes,
  fold,
}: {
  chunk: Chunk;
  /** The end of the list, and a place that is being gone to. */
  always: boolean;
  nearness: Nearness;
  lanes: boolean;
  fold: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** Its height while it is not drawn: a guess when a long list is opened. What
   * comes in later is drawn once, or what is being read would move by the
   * difference. */
  const [height, setHeight] = useState(() =>
    always || nearness.started ? 0 : chunk.rows.length * 48,
  );
  useEffect(
    () =>
      nearness.add(box.current!.parentElement!.parentElement!, box.current!, (near, size) =>
        setHeight(near ? 0 : size),
      ),
    [nearness],
  );
  const drawn = always || !height;
  return (
    <div ref={box} className="team-piece" style={drawn ? undefined : { height }}>
      {drawn && <Rows rows={chunk.rows} lanes={lanes} fold={fold} />}
    </div>
  );
});

/** Gives each block a side to stand on where there is room for two: the next one
 * goes where the text ends higher, so that none stands above an older one. It
 * stays there when more come in, until the width and with it all heights change. */
function fillSides(box: HTMLElement) {
  // A page that is not shown has no size, and everything stays where it was.
  if (!box.offsetWidth) return;
  const width = `${box.offsetWidth}`;
  const anew = box.dataset.width !== width;
  box.dataset.width = width;
  const blocks = [...box.children] as HTMLElement[];
  const heights = blocks.map((block) => block.offsetHeight);
  const ends = { left: 0, right: 0 };
  for (const [index, { dataset }] of blocks.entries())
    if (dataset.side === "both") ends.left = ends.right = 0;
    else {
      const side = ends.right < ends.left ? "right" : "left";
      if (anew || !dataset.side) dataset.side = side;
      ends[dataset.side as typeof side] += heights[index];
    }
}

/** Rows one after the other; with `lanes`, in a wide place, in two columns. */
export const Rows = memo(function Rows({
  rows,
  lanes,
  fold,
}: {
  rows: Row[];
  lanes: boolean;
  fold: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!lanes) return;
    const fill = () => fillSides(box.current!);
    fill();
    const observer = new ResizeObserver(fill);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [rows, lanes]);
  return (
    <div ref={box} className="team-rows" data-lanes={lanes || undefined}>
      {blocksOf(rows).map((block) => (
        <div key={block[0].key} data-side={"event" in block[0] ? undefined : "both"}>
          {block.map((row) => (
            <RowItem key={row.key} row={row} fold={fold} />
          ))}
        </div>
      ))}
    </div>
  );
});

/**
 * The log as a list that follows the newest entry while the reader is at the
 * end, and stays where it is while they read something older.
 */
export const Stream = memo(function Stream({
  rows,
  label,
  empty,
  more,
  loading,
  onOlder,
  onPlace,
  piece = 40,
  lanes = false,
  fold = 9,
}: {
  rows: Row[];
  label: string;
  empty: string;
  more: boolean;
  loading: boolean;
  onOlder(): Promise<unknown>;
  /** Whether the newest entry is on the screen; undefined when nothing is. */
  onPlace?(where: "end" | "back" | undefined): void;
  /** How much of the log is drawn as one piece: more where only some of it is
   * shown. */
  piece?: number;
  /** In a wide place it has two columns. */
  lanes?: boolean;
  /** Lines of a text before it is folded. */
  fold?: number;
}) {
  const { fail } = useRoom();
  const box = useRef<HTMLDivElement>(null);
  const end = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  const [nearness] = useState(() => new Nearness());
  const place = useRef(onPlace);
  place.current = onPlace;

  const last = useRef<Chunk[]>([]);
  const chunks = useMemo(() => (last.current = chunksOf(rows, piece, last.current)), [rows, piece]);

  const newest = rows.at(-1)?.key;
  const known = useRef(newest);
  if (atEnd) known.current = newest;
  const behind = atEnd ? 0 : rows.length - 1 - rows.findIndex((row) => row.key === known.current);

  const toEnd = () => {
    const list = box.current!;
    list.scrollTop = list.scrollHeight;
  };
  const top = useRef(0);
  const look = () => {
    const list = box.current!;
    if (!list.clientHeight) return;
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    const up = list.scrollTop < top.current;
    top.current = list.scrollTop;
    // Something that came in below is not the reader going up.
    if (near === end.current || (!near && !up)) return;
    end.current = near;
    setAtEnd(near);
    place.current?.(near ? "end" : "back");
  };
  useLayoutEffect(() => {
    if (end.current) toEnd();
  }, [chunks]);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (!box.current!.clientHeight) return place.current?.(undefined);
      if (end.current) toEnd();
      place.current?.(end.current ? "end" : "back");
    });
    observer.observe(box.current!);
    // Pieces get their real height when they come near.
    observer.observe(box.current!.firstElementChild!);
    return () => {
      observer.disconnect();
      place.current?.(undefined);
    };
  }, []);

  // Older entries come in above: what is being read stays where it is. The first
  // row can go, when it tells the end of something older.
  const held = useRef<{ row: Element; top: number }[]>([]);
  const older = () => {
    held.current = [...box.current!.querySelectorAll("[data-key]")]
      .slice(0, 9)
      .map((row) => ({ row, top: row.getBoundingClientRect().top }));
    end.current = false;
    setAtEnd(false);
    onOlder().catch((error: Error) => fail(error.message));
  };
  const first = rows[0]?.key;
  useLayoutEffect(() => {
    const kept = held.current.find(({ row }) => row.isConnected);
    held.current = [];
    if (kept) box.current!.scrollTop += kept.row.getBoundingClientRect().top - kept.top;
  }, [first]);

  /** The piece that holds the place somebody asked for. */
  const [goal, setGoal] = useState<{ key: string }>();
  const goalPiece = goal
    ? chunks.findIndex((chunk) => chunk.rows.some((row) => row.key === goal.key))
    : -1;
  useLayoutEffect(() => {
    const row = goal && box.current!.querySelector(`[data-key="${goal.key}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    row.animate([{ background: "var(--accent-soft)" }, { background: "transparent" }], 1800);
  }, [goal]);
  const goTo = (event: { target: EventTarget }) => {
    const to = (event.target as Element).closest?.<HTMLElement>("[data-to]")?.dataset.to;
    if (to) setGoal({ key: to });
  };

  return (
    <div className="team-stream">
      <div
        ref={box}
        className="team-stream-list"
        role="log"
        aria-label={label}
        aria-live="off"
        tabIndex={0}
        onScroll={look}
        onClick={goTo}
      >
        <div>
          {more && (
            <button type="button" className="team-older" disabled={loading} onClick={older}>
              <ArrowUp size={14} aria-hidden="true" />
              {loading ? "불러오는 중…" : "이전 보기"}
            </button>
          )}
          {!rows.length && <p className="team-none">{loading ? "불러오는 중…" : empty}</p>}
          {chunks.map((chunk, index) => (
            <Piece
              key={chunk.id}
              chunk={chunk}
              always={
                index >= chunks.length - 2 || (goalPiece >= 0 && Math.abs(index - goalPiece) < 2)
              }
              nearness={nearness}
              lanes={lanes}
              fold={fold}
            />
          ))}
        </div>
      </div>
      {!atEnd && (
        <button
          type="button"
          className="team-to-end"
          onClick={() => {
            toEnd();
            look();
          }}
        >
          <ArrowDown size={14} aria-hidden="true" />
          {behind > 0 ? `새 소식 ${behind}개` : "맨 아래로"}
        </button>
      )}
    </div>
  );
});

/** What the user asked for: the first word of every team. */
const goalOf = ({ team }: TeamFeed): TeamEvent => ({
  seq: 0,
  at: team!.createdAt,
  kind: "user",
  what: "goal",
  who: "user",
  to: "all",
  text: team!.goal,
});
/** The log of the team, or the part of it that `show` lets through. */
export const Log = memo(function Log({
  label,
  show,
  lanes,
  fold,
}: {
  label: string;
  show(event: TeamEvent): boolean;
  lanes?: boolean;
  fold?: number;
}) {
  const { feed } = useRoom();
  const log = useFeed(feed, (feed) => feed.log);
  const mark = useFeed(feed, (feed) => feed.mark);
  const more = useFeed(feed, (feed) => feed.more);
  const loading = useFeed(feed, (feed) => feed.loading);
  const goal = useFeed(feed, goalOf);
  const rows = useMemo(
    () => rowsOf(more ? log : [goal, ...log], show, mark),
    [log, more, goal, show, mark],
  );
  return (
    <Stream
      rows={rows}
      label={label}
      empty="아직 오간 말이 없습니다."
      more={more}
      loading={loading}
      onOlder={() => feed.older(show)}
      onPlace={(where) => feed.read(where)}
      lanes={lanes}
      fold={fold}
    />
  );
});

/* ---- one entry --------------------------------------------------------------- */

const RowItem = memo(function RowItem({ row, fold }: { row: Row; fold: number }) {
  switch (row.kind) {
    case "talk":
      return (
        <Talk
          id={row.key}
          event={row.event}
          about={row.about}
          under={row.under}
          head={row.head}
          fold={fold}
        />
      );
    case "line":
      return <Line event={row.event} turn={row.turn} id={row.key} />;
    case "day":
      return <h3 className="team-day">{dayLine(row.at)}</h3>;
    case "new":
      return <p className="team-new">여기부터 새 소식</p>;
  }
});

/** Something somebody said, and to whom. */
export const Talk = memo(function Talk({
  id,
  event,
  about,
  under = false,
  head = true,
  fold,
}: {
  id?: string;
  event: TeamEvent;
  about?: TeamEvent;
  under?: boolean;
  head?: boolean;
  fold: number;
}) {
  const { feed, people } = useRoom();
  const said = useFeed(feed, ({ team }) => saidOf(event, team));
  const claim = useFeed(feed, ({ team }) => {
    if (event.kind !== "opinion" || event.what !== "offered") return undefined;
    const opinion = team?.opinions.find((one) => one.id === event.ref);
    return claimOf(opinion || { text: said });
  });
  const topic = useFeed(feed, ({ team }) => (about ? saidOf(about, team) : topicOf(event, team)));
  const [command, whole] = useFeed(feed, ({ team }) => [
    commandOf(event, team),
    wholeCommandOf(event, team),
  ]);
  const to = useFeed(feed, ({ team }) => hearerOf(event, team));
  const unread = useFeed(feed, (feed) => readsWhen(event, feed));
  const why = reasonOf(event);
  const word = talkWord(event);
  // The text may name them itself, and is a link there.
  const files = (event.files || []).filter((path) => !said.includes(path) && !why.includes(path));
  return (
    <article
      className="team-talk"
      data-key={id}
      data-kind={event.kind}
      data-what={event.what}
      data-mine={event.who === "user" || undefined}
      data-under={under || undefined}
      data-goes-on={!head || undefined}
    >
      {head && (
        <>
          <Face who={event.who} />
          <header>
            <Name who={event.who} />
            {to && (
              <span>→ {/^T\d+$/.test(to) ? <Ref id={to}>{to}</Ref> : nameOf(people, to)}</span>
            )}
            {word &&
              (event.kind === "opinion" ? <Ref id={event.ref || ""}>{word}</Ref> : <em>{word}</em>)}
            <Time at={event.at} />
          </header>
        </>
      )}
      <div>
        {topic && !under && (
          <button
            type="button"
            className="team-quote"
            data-to={about?.seq}
            disabled={!about}
            title={topic}
          >
            <CornerDownRight size={13} aria-hidden="true" />
            <span>
              {about && `${nameOf(people, about.who)}: `}
              {withoutMarks(topic).replace(/\s+/g, " ").slice(0, 300)}
            </span>
          </button>
        )}
        {claim?.title && claim.more && (
          <div className="team-claim">
            <Text text={claim.title} by={event.who} />
          </div>
        )}
        {said && <Text text={claim?.more || said} lines={fold} by={event.who} />}
        {command && <pre className="team-command">{command}</pre>}
        {whole && (
          <Fold title="명령 전체 보기" note={`${whole.length.toLocaleString()}자`}>
            {() => <pre className="team-command">{whole}</pre>}
          </Fold>
        )}
        {why && (
          <div className="team-why">
            <Text text={why} lines={fold} by={event.who} />
          </div>
        )}
        {!!files.length && <Files paths={files} by={event.who} />}
        {unread && <small>{unread}</small>}
      </div>
    </article>
  );
});

/** Something that was done, in one quiet line. */
const Line = memo(function Line({
  id,
  event,
  turn = event.kind === "turn" ? event : undefined,
}: {
  id: string;
  event: TeamEvent;
  turn?: TeamEvent;
}) {
  const { feed, open } = useRoom();
  const { who, text, more, whole, output, tone } = useFeed(feed, ({ team }) =>
    lineOf(event, team, turn),
  );
  const isCommand = event.kind === "check" || (event.kind === "question" && !!event.why);
  return (
    <div className="team-line" data-key={id} data-kind={event.kind} data-tone={tone}>
      <Time at={Math.min(event.at, turn?.at ?? event.at)} />
      <div>
        {who && who !== "harbor" && <Name who={who} />}
        {turn !== event && <span>{text}</span>}
        {turn && (
          <button
            type="button"
            title="이 차례에 한 일 보기"
            onClick={() => open(event.who, turn.turn)}
          >
            {turn === event ? text : didText(turn.did, turn.ms)}
          </button>
        )}
        {event.kind === "merge" ? (
          <Files paths={event.files || []} by={event.who} />
        ) : (
          more && (isCommand ? <code>{more}</code> : <Text text={more} lines={3} by={event.who} />)
        )}
        {whole && (
          <Fold title="결과 전체 보기" note={`${whole.length.toLocaleString()}자`}>
            {() => <Text text={whole} by={event.who} />}
          </Fold>
        )}
        {output && <Fold title="출력 보기">{() => <Output text={output} />}</Fold>}
      </div>
    </div>
  );
});

/* ---- the place to write ------------------------------------------------------- */

/** What is being written, so that a look somewhere else costs nothing. */
const drafts = new Map<string, { to: string; text: string }>();
const ownKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Speaks to everybody or to one member. `fixed` is a member's own page. */
export const Composer = memo(function Composer({ fixed }: { fixed?: string }) {
  const { feed, people, over } = useRoom();
  const place = `${feed.id}/${fixed || ""}`;
  const [draft, setDraft] = useState(() => drafts.get(place) || { to: fixed || "all", text: "" });
  const [state, setState] = useState<"" | "busy">("");
  const [error, setError] = useState("");
  /** The same words sent again after a failure are the same message. */
  const sent = useRef({ text: "", to: "", key: "" });
  const here = Object.values(people).filter((person) => !person.left);
  const to = fixed || (people[draft.to] && !people[draft.to].left ? draft.to : "all");
  const write = (next: { to: string; text: string }) => {
    setDraft(next);
    drafts.set(place, next);
    setError("");
  };
  const text = draft.text.trim();
  const long = overLimit(text, TEAM_TEXT_SIZE);
  const reads = useFeed(
    feed,
    (feed) =>
      readsNext(feed, to) || (to === "all" ? "리더가 답하고, 일하는 팀원도 바로 읽습니다." : ""),
  );
  async function send() {
    if (!text || long || state) return;
    if (sent.current.text !== text || sent.current.to !== to)
      sent.current = { text, to, key: ownKey() };
    setState("busy");
    setError("");
    try {
      await feed.act("/say", { to, text, key: sent.current.key });
      sent.current = { text: "", to: "", key: "" };
      const empty = { to: draft.to, text: "" };
      setDraft((now) => (now.text.trim() === text ? empty : now));
      if (drafts.get(place)?.text.trim() === text) drafts.set(place, empty);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setState("");
    }
  }
  const typed = (event: KeyboardEvent) => {
    // The Enter that ends a Korean syllable is not the one that sends.
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    void send();
  };
  const name = to === "all" ? "모두" : nameOf(people, to);
  return (
    <form
      className="team-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {!fixed && (
        <FlatSelect label="받는 사람" value={to} onChange={(to) => write({ ...draft, to })}>
          <option value="all">모두에게</option>
          {here.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}에게{person.job ? ` · ${person.job}` : ""}
            </option>
          ))}
        </FlatSelect>
      )}
      <textarea
        rows={1}
        value={draft.text}
        aria-label={`${name}에게 말하기`}
        placeholder={
          over
            ? "끝난 팀입니다. 물어보면 답하고, 일을 시키면 다시 시작합니다."
            : `${name}에게 말하기${reads && `. ${reads}`}`
        }
        onChange={(event) => write({ ...draft, text: event.target.value })}
        onKeyDown={typed}
      />
      <button disabled={!text || !!long || !!state}>{state ? "보내는 중…" : "보내기"}</button>
      {(long || error) && <p role="alert">{long || error}</p>}
    </form>
  );
});

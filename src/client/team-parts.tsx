import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Anchor, ChevronRight } from "lucide-react";
import { CrewFace, crewKind } from "./crew-figure";
import { Markdown } from "./RichMarkdown";
import { usePreview } from "./ResourcePreview";
import { parseDiff } from "./transcript-steps";
import { clock } from "./DayRecord";
import { spanLabel } from "../shared/journal";
import type { TeamFeed } from "./team-data";
import { nameOf, type People } from "./team-words";

/** What every part of an open team needs. It changes only when somebody comes,
 * goes or gets another name. */
export type Room = {
  feed: TeamFeed;
  people: People;
  hostId: string;
  /** The folder names in texts and results belong to. */
  cwd: string;
  /** The team's folder for reports and results. */
  files?: string;
  /** Finished or given up: nobody works on it any more. */
  over: boolean;
  /** Opens a member, at one of its turns. */
  open(member: string, turn?: string): void;
  /** Goes to where T3, O2, G1 or C1 stands. */
  go(ref: string): void;
  fail(message: string): void;
};
const RoomContext = createContext<Room | undefined>(undefined);
export const RoomProvider = RoomContext.Provider;
export const useRoom = () => useContext(RoomContext)!;
/** Whether the room is on the screen; read by the parts that tick or ask. */
const ShownContext = createContext(false);
export const ShownProvider = ShownContext.Provider;
export const useShown = () => useContext(ShownContext);

/* ---- people --------------------------------------------------------------- */

export const Face = memo(function Face({ who }: { who: string }) {
  const { people } = useRoom();
  const person = people[who];
  return (
    <span className="team-face" data-who={person ? undefined : who} aria-hidden="true">
      {person ? (
        <CrewFace
          kind={crewKind(person.animal)}
          outfit={person.outfit}
          leader={person.role === "leader"}
        />
      ) : who === "user" ? (
        "나"
      ) : (
        <Anchor />
      )}
    </span>
  );
});

/** A name; the name of a member opens it. */
export function Name({ who }: { who: string }) {
  const { people, open } = useRoom();
  return people[who] ? (
    <button
      type="button"
      className="team-name"
      title="무엇을 했는지 보기"
      onClick={() => open(who)}
    >
      {people[who].name}
    </button>
  ) : (
    <b className="team-name">{nameOf(people, who)}</b>
  );
}

/* ---- time ------------------------------------------------------------------ */

const day = (at: number) =>
  new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
export const dayLine = (at: number) =>
  new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" });
/** "14:02", with the date when it was another day. */
export const when = (at: number) =>
  new Date(at).toDateString() === new Date().toDateString() ? clock(at) : `${day(at)} ${clock(at)}`;
export const Time = ({ at, dated = false }: { at: number; dated?: boolean }) => (
  <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString("ko-KR")}>
    {dated ? when(at) : clock(at)}
  </time>
);
/** How long something has been going on. It ticks alone, so that nothing
 * around it is drawn again, and is drawn itself only when it says another time. */
export function Since({
  from,
  to,
  words = spanLabel,
}: {
  from: number;
  to?: number;
  words?(ms: number): string;
}) {
  const shown = useShown();
  const text = () => words(Math.max(0, (to || Date.now()) - from));
  const [, say] = useState(text);
  useEffect(() => {
    if (to || !shown) return;
    say(text());
    const timer = setInterval(() => say(text()), 10_000);
    return () => clearInterval(timer);
  }, [from, to, shown]);
  return <>{text()}</>;
}

/* ---- text ------------------------------------------------------------------ */

/** Where the files somebody names are. What a member makes is in its own copy
 * before it is put together with the rest. */
function usePlace(by = "") {
  const { hostId, cwd, files, people } = useRoom();
  // A report is often named without its folder.
  return { hostId, cwd: people[by]?.cwd || cwd, also: files };
}
const written = /[`*_#|[\]<>$\\~]|^\s*(?:[-+]|\d+[.)])\s|https?:/m;
/** Markdown does not take "**91%**로" for bold: after a sign a letter must not
 * follow at once. A space nobody sees makes it one. */
const readable = (text: string) =>
  text.includes("```")
    ? text
    : text.replace(/(\*\*[^*\n]*[^\s\p{L}\p{N}*]\*\*)(?=\p{L})/gu, "$1\u200a");
const rows = (text: string) =>
  text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 60)), 0);

/** What an AI or the user wrote. A long text shows its first `lines`. */
export const Text = memo(function Text({
  text,
  lines = 0,
  by,
}: {
  text: string;
  lines?: number;
  /** The member who wrote it. */
  by?: string;
}) {
  const place = usePlace(by);
  const [open, setOpen] = useState(false);
  const long = lines > 0 && rows(text) > lines * 1.3;
  const body = written.test(text) ? (
    <Markdown text={readable(text)} location={place} />
  ) : (
    <p className="team-plain">{text}</p>
  );
  if (!long) return <div className="team-text">{body}</div>;
  return (
    <div className="team-text" data-long={open ? "open" : "folded"}>
      <div style={open ? undefined : { maxHeight: `${lines * 1.62}em` }}>{body}</div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "접기" : "더 보기"}
      </button>
    </div>
  );
});

/** Something that opens below its own line. */
export function Fold({
  title,
  note,
  open = false,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  open?: boolean;
  children(): ReactNode;
}) {
  const [shown, setShown] = useState(open);
  return (
    <div className="team-opens" data-open={shown || undefined}>
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>
        <ChevronRight size={14} aria-hidden="true" />
        <span>{title}</span>
        {note && <small>{note}</small>}
      </button>
      {shown && children()}
    </div>
  );
}

const OUTPUT_LINES = 14;
/** What a command printed: its end, which is where the outcome stands. */
export function Output({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const lines = useMemo(() => text.replace(/\s+$/, "").split("\n"), [text]);
  const rest = lines.length - OUTPUT_LINES;
  return (
    <div className="team-output">
      {rest > 2 && (
        <button type="button" onClick={() => setAll(!all)}>
          {all ? "접기" : `위의 ${rest}줄 더 보기`}
        </button>
      )}
      <pre>{(all || rest <= 2 ? lines : lines.slice(-OUTPUT_LINES)).join("\n")}</pre>
    </div>
  );
}

const DIFF_LINES = 400;
/** Changed lines, red out and green in, with their numbers. */
export const Diff = memo(function Diff({
  text,
  lines = DIFF_LINES,
}: {
  text: string;
  lines?: number;
}) {
  const [all, setAll] = useState(false);
  // The newline that ends it is not a line of the file.
  const diff = useMemo(() => parseDiff(text.replace(/\n$/, "")), [text]);
  if (!diff) return <Output text={text} />;
  // The page names the file already.
  const body = diff.filter((line) => line.kind !== "file");
  const shown = all ? body : body.slice(0, lines);
  return (
    <div className="team-diff" role="table" aria-label="바뀐 줄">
      {shown.map((line, index) =>
        line.kind === "hunk" ? (
          <div key={index} data-kind="hunk">
            {line.text.replace(/^@@.*?@@\s*/, "") || "⋯"}
          </div>
        ) : (
          <div key={index} data-kind={line.kind} role="row">
            <i aria-hidden="true">{line.kind === "remove" ? line.oldLine : line.newLine}</i>
            <i aria-hidden="true">
              {line.kind === "add" ? "+" : line.kind === "remove" ? "−" : ""}
            </i>
            <span>{line.text || " "}</span>
          </div>
        ),
      )}
      {body.length > shown.length && (
        <button type="button" onClick={() => setAll(true)}>
          {body.length - shown.length}줄 더 보기
        </button>
      )}
    </div>
  );
});

/** Files somebody named; a click shows them. */
export function Files({ paths, by }: { paths: string[]; by?: string }) {
  const place = usePlace(by);
  const show = usePreview();
  return (
    <div className="team-files">
      {paths.map((path) => (
        <button key={path} type="button" title={path} onClick={() => show(path, place)}>
          {path.split(/[\\/]/).pop() || path}
        </button>
      ))}
    </div>
  );
}

/** T3, O2 or G1 in a text: a click goes there. */
export function Ref({ id, children }: { id: string; children?: ReactNode }) {
  const { go } = useRoom();
  return (
    <button type="button" className="team-ref" onClick={() => go(id)}>
      {children || id}
    </button>
  );
}
/** Keeps a list at its end while the reader is there. The element inside it is
 * what grows. `stay` leaves the list where it is. */
export function useFollow(from: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(from);
  const top = useRef(0);
  useEffect(() => {
    const list = box.current!;
    const observer = new ResizeObserver(() => {
      if (following.current) list.scrollTop = list.scrollHeight;
    });
    observer.observe(list);
    observer.observe(list.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return {
    box,
    stay: () => void (following.current = false),
    onScroll() {
      const { clientHeight, scrollHeight, scrollTop } = box.current!;
      if (!clientHeight) return;
      // Something that came in below is not the reader going up.
      if (scrollHeight - scrollTop - clientHeight < 60) following.current = true;
      else if (scrollTop < top.current) following.current = false;
      top.current = scrollTop;
    },
  };
}

/** What a press of a button does, with its failure shown where failures of the
 * window are shown. */
export function useDo() {
  const { feed, fail } = useRoom();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    async run(path: string, body?: unknown, method = "POST") {
      if (busy) return false;
      setBusy(true);
      try {
        await feed.act(path, body, method);
        return true;
      } catch (error) {
        fail((error as Error).message);
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

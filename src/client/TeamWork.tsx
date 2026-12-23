import { Fragment, memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, Copy, File, X } from "lucide-react";
import { api } from "./api";
import { usePreview } from "./ResourcePreview";
import { useFeed, useFetched, type TeamFeed } from "./team-data";
import { Diff, Files, Fold, Output, Text, Time, useRoom, useShown, when } from "./team-parts";
import { missingCount, nameOf, resultFacts } from "./team-words";
import { spanLabel } from "../shared/journal";
import {
  teamCodeWaits,
  teamIsLive,
  type TeamCheck,
  type TeamCode,
  type TeamCodeChange,
  type TeamTaken,
} from "../shared/team";

type Changes = { changes: TeamCodeChange[]; members: { id: string; changes: TeamCodeChange[] }[] };

/** The last answers about each open team. Who comes back to this page sees them
 * at once, until the new ones are there. */
const answers = new WeakMap<TeamFeed, Map<string, unknown>>();
function useAnswer<T>(path: string, options?: Parameters<typeof useFetched>[2]) {
  const { feed } = useRoom();
  if (!answers.has(feed)) answers.set(feed, new Map());
  const kept = answers.get(feed)!;
  const { value = kept.get(path) as T | undefined, ...rest } = useFetched(
    `${feed.id}/${path}`,
    async (signal) => {
      const answer = await api<T>(`/teams/${feed.id}/${path}`, undefined, "GET", signal);
      kept.set(path, answer);
      return answer;
    },
    options,
  );
  return { value, ...rest };
}

/** What came out so far: the result, the code, the files and the checks. */
export const TeamWork = memo(function TeamWork({ goal }: { goal?: string }) {
  const { feed, over } = useRoom();
  const code = useFeed(feed, ({ team }) => team?.code);
  const checks = useFeed(feed, ({ team }) => team?.checks || []);
  const command = useFeed(feed, ({ team }) => team?.check);
  const result = useFeed(feed, ({ team }) => team?.result);
  const folder = useFeed(feed, ({ team }) => team?.files);
  const nothing = !result && !code && !folder && !checks.length && !command;
  return (
    <div className="team-page team-work" data-code={!!code}>
      {nothing && (
        <p className="team-none">
          {over
            ? "나온 것이 없습니다."
            : "아직 나온 것이 없습니다. 바뀐 코드와 검사, 보고서, 마지막 결과가 여기에 모입니다."}
        </p>
      )}
      <div>
        <Result />
        <Checks checks={checks} command={command} goal={goal} />
        {folder && <TeamFiles />}
      </div>
      {code && <Code code={code} />}
    </div>
  );
});

const Result = memo(function Result() {
  const { feed, over } = useRoom();
  const result = useFeed(feed, ({ team }) => team?.result);
  const facts = useFeed(feed, ({ team }) => (team ? resultFacts(team) : []));
  const asked = useFeed(feed, ({ team }) => team?.questions.filter((q) => q.unanswered) || []);
  const last = over && !!result;
  // Of a team that is over this is the newest there is: it counts as seen.
  useEffect(() => {
    if (!last) return;
    feed.read("end");
    return () => feed.read(undefined);
  }, [feed, last]);
  if (!result) return null;
  const proposed = result.reviewed === undefined;
  return (
    <section className="team-result" aria-label="결과">
      <h2>{proposed ? "리더가 낸 결과" : over ? "결과" : "지난 결과"}</h2>
      <p>
        {facts.map((fact) => (
          <span key={fact} data-tone={fact === "검사 실패" ? "bad" : undefined}>
            {fact}
          </span>
        ))}
        <Time at={result.at} dated />
      </p>
      <Text text={result.text} />
      {!!result.files.length && <Files paths={result.files} />}
      <Left
        title="답을 받지 않고 끝남"
        texts={asked.filter((q) => q.kind === "question").map((q) => q.text)}
      />
      <Left
        title="허락을 받지 않아 실행하지 않음"
        texts={asked
          .filter((q) => q.kind === "permission")
          .map((q) => q.part || q.detail || q.text)}
        commands
      />
      <Left title="끝까지 남은 반대" texts={result.objections} />
    </section>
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
      <h3>{title}</h3>
      <ul>
        {texts.map((text, index) => (
          <li key={index}>
            {commands ? <pre className="team-command">{text}</pre> : <Text text={text} lines={8} />}
          </li>
        ))}
      </ul>
    </>
  );
}

/* ---- checks ------------------------------------------------------------------------ */

function Checks({
  checks,
  command,
  goal,
}: {
  checks: TeamCheck[];
  command?: string;
  goal?: string;
}) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (goal) box.current?.scrollIntoView({ block: "start" });
  }, [goal]);
  if (!checks.length && !command) return null;
  return (
    <section className="team-checks" ref={box} aria-label="검사">
      <h2>
        검사 <small>{checks.length || ""}</small>
      </h2>
      {command && (
        <p>
          <code>{command}</code>
        </p>
      )}
      {!checks.length && <p className="team-none">아직 돌리지 않았습니다.</p>}
      {[...checks].reverse().map((check, index) => (
        <CheckRow
          key={check.id}
          check={check}
          named={check.command !== command}
          open={check.id === goal || (index === 0 && !!check.endedAt && check.code !== 0)}
        />
      ))}
    </section>
  );
}

const CheckRow = memo(function CheckRow({
  check,
  named,
  open,
}: {
  check: TeamCheck;
  /** It ran another command than the agreed one. */
  named: boolean;
  open: boolean;
}) {
  const { people } = useRoom();
  const { endedAt, startedAt, code, tail, by, final } = check;
  const passed = code === 0;
  const text = !endedAt ? "돌리는 중" : passed ? "통과" : "실패";
  const line = (
    <>
      <span data-tone={endedAt && !passed ? "bad" : undefined}>
        {endedAt && (passed ? <Check size={14} /> : <X size={14} />)}
        {text}
      </span>
      {endedAt && !passed && typeof code === "number" && ` 코드 ${code}`}
    </>
  );
  const note = [
    when(startedAt),
    endedAt && spanLabel(endedAt - startedAt),
    final ? "끝내기 전 검사" : by !== "harbor" && nameOf(people, by),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="team-check">
      {tail ? (
        <Fold title={line} note={note} open={open}>
          {() => (
            <>
              {named && <code>{check.command}</code>}
              <Output text={tail} />
            </>
          )}
        </Fold>
      ) : (
        <p>
          <span>{line}</span>
          <small>{note}</small>
        </p>
      )}
    </div>
  );
});

/* ---- files ------------------------------------------------------------------------- */

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function TeamFiles() {
  const { hostId, over } = useRoom();
  const show = usePreview();
  const on = useShown();
  const { value, error } = useAnswer<{
    folder: string;
    files: { path: string; size: number; at: number }[];
  }>("files", { on, every: over ? 0 : 15_000 });
  const files = value?.files || [];
  return (
    <section className="team-folder" aria-label="파일">
      <h2>
        보고서와 결과 파일 <small>{files.length || ""}</small>
      </h2>
      {!files.length && (
        <p className="team-none">{error || (value ? "아직 파일이 없습니다." : "불러오는 중…")}</p>
      )}
      {files.map((file) => (
        <button
          key={file.path}
          type="button"
          title={`${value!.folder}/${file.path}`}
          onClick={() => show(`${value!.folder}/${file.path}`, { hostId, cwd: value!.folder })}
        >
          <File size={14} aria-hidden="true" />
          <Path path={file.path} />
          <small>
            {size(file.size)} · {when(file.at)}
          </small>
        </button>
      ))}
    </section>
  );
}

/** The folder of a file in quiet letters, its name in full. */
const Path = ({ path }: { path: string }) => {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  return (
    <span className="team-path">
      {at > 0 && <i>{path.slice(0, at)}</i>}
      {path.slice(at)}
    </span>
  );
};

/* ---- code -------------------------------------------------------------------------- */

const stateWords = { new: "새 파일", changed: "", gone: "지움" } as const;
const ChangeRow = ({
  change,
  open,
  onPick,
}: {
  change: TeamCodeChange;
  open?: boolean;
  onPick?(): void;
}) => {
  const inside = (
    <>
      <Path path={change.path} />
      <small>
        {stateWords[change.state] && <span>{stateWords[change.state]}</span>}
        {!!change.added && <ins>+{change.added}</ins>}
        {!!change.removed && <del>−{change.removed}</del>}
      </small>
    </>
  );
  return onPick ? (
    <button
      type="button"
      className="team-change"
      aria-expanded={!!open}
      title={change.path}
      onClick={onPick}
    >
      {inside}
    </button>
  ) : (
    <div className="team-change">{inside}</div>
  );
};

const Code = memo(function Code({ code }: { code: TeamCode }) {
  const { feed, people, over } = useRoom();
  const on = useShown();
  // Read again when something was put together, not all the time.
  const merged = useFeed(
    feed,
    ({ team, log }) =>
      `${team?.tasks.filter((task) => task.state === "done").length}/${log.filter((e) => e.kind === "merge").at(-1)?.seq}`,
  );
  const { value, error, again } = useAnswer<Changes>("code", { on, version: merged });
  const { changes, members } = value || { changes: [], members: [] };
  const [picked, pick] = useState<string>();
  const path = changes.find((change) => change.path === picked)?.path;
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const removed = changes.reduce((sum, change) => sum + change.removed, 0);
  return (
    <section className="team-code" aria-label="바뀐 코드">
      <h2>
        바뀐 코드{" "}
        <small>
          {!!changes.length && (
            <>
              파일 {changes.length}개 <ins>+{added}</ins> <del>−{removed}</del>
            </>
          )}
        </small>
      </h2>
      <Take code={code} files={changes.length} onTaken={again} />
      {!changes.length && (
        <p className="team-none">
          {error || (value ? "아직 합친 변경이 없습니다." : "불러오는 중…")}
        </p>
      )}
      {!!changes.length && (
        <div
          className="team-changes"
          // With room beside the list there is always one to look at.
          ref={(list) => {
            if (list && picked === undefined && list.clientWidth > 1000) pick(changes[0].path);
          }}
          role="group"
          aria-label="바뀐 파일"
          data-open={!!path || undefined}
          style={{ "--files": changes.length } as CSSProperties}
        >
          {changes.map((change) => (
            <Fragment key={change.path}>
              <ChangeRow
                change={change}
                open={change.path === path}
                onPick={() => pick(change.path === path ? "" : change.path)}
              />
              {change.path === path && <FileDiff path={path} version={merged} />}
            </Fragment>
          ))}
        </div>
      )}
      {members
        .filter((member) => member.changes.length)
        .map((member) => (
          <Fold
            key={member.id}
            title={`${nameOf(people, member.id)}의 사본에 있는 것`}
            note={`파일 ${member.changes.length}개 · ${over ? "합치지 않음" : "아직 합치기 전"}`}
          >
            {() => (
              <div className="team-changes">
                {member.changes.map((change) => (
                  <ChangeRow key={change.path} change={change} />
                ))}
              </div>
            )}
          </Fold>
        ))}
      {!!code.missing?.length && (
        <Fold
          title={`사본에 없는 파일 ${missingCount(code.missing)}개`}
          note="내 폴더에는 그대로 있습니다"
        >
          {() => <pre>{code.missing!.join("\n")}</pre>}
        </Fold>
      )}
    </section>
  );
});

function FileDiff({ path, version }: { path: string; version: string }) {
  const { value, error } = useAnswer<{ diff: string }>(
    `code/diff?${new URLSearchParams({ path })}`,
    { version },
  );
  return (
    <div className="team-file-diff">
      {value ? (
        value.diff.trim() ? (
          <Diff text={value.diff} />
        ) : (
          <p className="team-none">글로 보여 줄 수 없는 파일입니다.</p>
        )
      ) : (
        <p className="team-none">{error || "불러오는 중…"}</p>
      )}
    </div>
  );
}

/** Takes the team's work over into the folder of the user. */
const Take = memo(function Take({
  code,
  files,
  onTaken,
}: {
  code: TeamCode;
  files: number;
  onTaken(): void;
}) {
  const { feed } = useRoom();
  const cwd = useFeed(feed, ({ team }) => team?.cwd);
  const live = useFeed(feed, ({ team }) => !!team && teamIsLive(team.status));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [taken, setTaken] = useState<TeamTaken>();
  const { appliedAt } = code;
  const waits = teamCodeWaits({ code });
  const upToDate = !!appliedAt && !waits;
  const writing = busy || !!code.applying;
  if (!files && !waits) return null;
  const state = !appliedAt
    ? "아직 내 폴더에 넣지 않음"
    : upToDate
      ? `${when(appliedAt)}에 내 폴더에 넣음`
      : `${when(appliedAt)}에 넣은 뒤 합친 것은 아직 내 폴더에 넣지 않음`;
  return (
    <div className="team-take">
      <button
        type="button"
        className={upToDate ? undefined : "team-main-button"}
        disabled={writing}
        onClick={async () => {
          setBusy(true);
          setError("");
          setTaken(undefined);
          try {
            setTaken(await feed.act<TeamTaken>("/apply", {}));
            onTaken();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {writing ? "넣는 중…" : upToDate ? "다시 넣기" : "내 폴더에 넣기"}
      </button>
      <div>
        <h3>{state}</h3>
        {taken ? (
          <Taken taken={taken} branch={code.branch} />
        ) : (
          !upToDate && (
            <p>
              바뀐 파일만 <code>{cwd}</code>에 넣습니다. 커밋은 하지 않습니다. 그사이 고친 곳과
              부딪히면 아무것도 넣지 않고 알려 줍니다.
              {live && " 팀이 아직 일하고 있어 지금까지 합친 것만 들어갑니다."}
            </p>
          )
        )}
        {error && (
          <p role="alert" data-tone="bad">
            {error}
          </p>
        )}
      </div>
    </div>
  );
});

/** What became of taking it over. */
function Taken({ taken, branch }: { taken: TeamTaken; branch: string }) {
  const { ok, files, conflicts, held, kept, skipped } = taken;
  return (
    <div role="status">
      {ok && (
        <p>
          {files
            ? `파일 ${files}개를 넣었습니다. 커밋은 하지 않았습니다.`
            : "내 폴더에 이미 모두 들어 있습니다."}
        </p>
      )}
      <Named files={conflicts} bad>
        그사이 내가 고친 파일과 부딪혀 아무것도 넣지 않았습니다.
      </Named>
      {!!conflicts?.length && (
        <>
          <p>새 파일까지 모두 커밋한 뒤 이 명령을 실행하면 Git이 합칩니다.</p>
          <Command text={`git merge ${branch}`} />
          <p>합친 뒤 '내 폴더에 넣기'를 한 번 더 누르면 넣은 것으로 표시됩니다.</p>
        </>
      )}
      <Named files={held} bad>
        다른 프로그램이 쓰고 있거나 쓸 수 없는 파일이 있어 아무것도 넣지 않았습니다.
      </Named>
      <Named files={kept}>팀이 지웠지만 Git에 없던 내 파일이라 그대로 두었습니다.</Named>
      <Named files={skipped}>안에 든 다른 저장소는 넣지 않았습니다.</Named>
    </div>
  );
}
/** A sentence about some files, with their names below it. */
const Named = ({
  files = [],
  bad = false,
  children,
}: {
  files?: string[];
  bad?: boolean;
  children: string;
}) =>
  !!files.length && (
    <>
      <p data-tone={bad ? "bad" : undefined}>{children}</p>
      <pre>{files.join("\n")}</pre>
    </>
  );

/** A command the user runs himself. */
function Command({ text }: { text: string }) {
  const { fail } = useRoom();
  const [copied, setCopied] = useState(false);
  return (
    <p>
      <code>{text}</code>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
          } catch {
            fail("복사하지 못했습니다. 명령을 직접 선택해 복사하세요.");
          }
        }}
      >
        <Copy size={13} aria-hidden="true" />
        {copied ? "복사했습니다" : "복사"}
      </button>
    </p>
  );
}

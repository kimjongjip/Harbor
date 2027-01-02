import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Folder,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  noteAuthorLabel,
  noteMetricLabel,
  noteTidyProviders,
  trialOutcomeLabel,
  trialOutcomes,
  type NoteAuthor,
  type NoteEntry,
  type NoteKind,
  type NoteMetric,
  type NoteProblem,
  type NoteSettings,
  type Notebook,
  type NotebookSummary,
  type NotesState,
  type NotesView,
  type TrialOutcome,
} from "../shared/notes";
import type { HostView } from "../shared/types";
import { api } from "./api";
import { Modal } from "./Dialogs";
import { when } from "./when";
import "./notes.css";
import { tabKeys, tabStop } from "./tab-keys";

/** Who wrote a line, in one part: the talk, or the CLI of one without a name.
 * noteAuthorLabel has the server and the rest, for the line's `title`. */
const writer = (author: NoteAuthor) =>
  author.by === "agent"
    ? author.title || noteAuthorLabel({ ...author, host: undefined })
    : noteAuthorLabel(author).replace(/ \(.*/, "");
/** Whether a result has this number. A short one can stand there for something
 * else, so its name has to be there too. */
function named(result: string, { name, value }: NoteMetric) {
  const number = String(value);
  return (
    new RegExp(`(?<![\\d.])${number.replace(/[.+]/g, "\\$&")}(?!\\d|\\.\\d)`).test(
      result.replace(/(\d),(?=\d{3})/g, "$1"),
    ) &&
    (number.length > 2 || result.includes(name))
  );
}
/** A trial's result as it was written, with what it is compared against, and
 * then the numbers it does not have. */
function resultLine({ result = "", metrics = [] }: NoteEntry) {
  const inside = metrics.filter((m) => named(result, m));
  const against = inside
    .filter((m) => m.baseline !== undefined)
    .map(({ name, unit, baseline }) => noteMetricLabel({ name, unit, value: baseline! }))
    .join(", ");
  return [
    result + (against && ` (기준 ${against})`),
    ...metrics.filter((m) => !inside.includes(m)).map(noteMetricLabel),
  ]
    .filter(Boolean)
    .join(" · ");
}
/** A notebook leaves the list; the file with the choices ("state") has only a
 * message to close. */
const removable = (p: NoteProblem) => !p.restored && p.id !== "state";
const providerNames = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

export function NotesSidebar({
  state,
  selectedId,
  onSelect,
  onError,
}: {
  state?: NotesState;
  selectedId: string;
  onSelect(id: string): void;
  onError(message: string): void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const list = state?.notebooks || [];
  const problems = state?.problems || [];
  const projects = list
    .filter((n) => n.kind === "project")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const others = list
    .filter((n) => n.kind !== "project")
    .sort((a, b) => Number(b.kind === "common") - Number(a.kind === "common"));
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      const made = await api<Notebook>("/notes", { name });
      setName("");
      setAdding(false);
      onSelect(made.id);
    } catch (error) {
      onError((error as Error).message);
    }
  }
  const row = (n: NotebookSummary) => (
    <li key={n.id}>
      <button
        className={n.id === selectedId ? "active" : ""}
        aria-current={n.id === selectedId || undefined}
        onClick={() => onSelect(n.id)}
      >
        <b title={n.name}>{n.name}</b>
        {n.work > 0 && <em>진행 중</em>}
        {n.conflicts > 0 && (
          <em className="warn" title="서로 다른 결과가 적힌 항목">
            확인 {Math.ceil(n.conflicts / 2)}
          </em>
        )}
      </button>
    </li>
  );
  return (
    <div className="notes-sidebar">
      <div className="harbor-side-label">
        <span>프로젝트</span>
        <button
          className="icon-button compact"
          aria-label="새 프로젝트"
          title="새 프로젝트"
          onClick={() => setAdding(!adding)}
        >
          <Plus size={14} />
        </button>
      </div>
      {adding && (
        <form className="notes-new" onSubmit={(e) => void create(e)}>
          <input
            autoFocus
            value={name}
            maxLength={60}
            placeholder="프로젝트 이름"
            aria-label="프로젝트 이름"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setAdding(false);
            }}
          />
          <button className="button small" disabled={!name.trim()}>
            만들기
          </button>
        </form>
      )}
      {problems.map((p) => (
        <div key={p.id} className="notes-problem" role="note">
          <p>
            {p.name && <b>{p.name} </b>}
            {p.text}
          </p>
          <button
            className="button small"
            onClick={() =>
              void api(`/notes/problems/${p.id}`, undefined, "DELETE").catch(
                (e: Error) => onError(e.message),
              )
            }
          >
            {removable(p) ? "목록에서 빼기" : "확인"}
          </button>
          {removable(p) && <small>빼도 파일은 이 PC에 남습니다.</small>}
        </div>
      ))}
      {!projects.length && !adding && !problems.length && (
        <p className="notes-muted notes-side-hint">프로젝트가 없습니다.</p>
      )}
      <ul>{projects.map(row)}</ul>
      {others.length > 0 && (
        <>
          <div className="harbor-side-label">
            <span>서버 · 공통</span>
          </div>
          <ul>{others.map(row)}</ul>
        </>
      )}
    </div>
  );
}

type Tab = "facts" | "trials" | "board" | "archive" | "history";
type Draft = {
  text: string;
  topic: string;
  outcome: TrialOutcome;
  result: string;
  reason: string;
  to: string;
};
const emptyDraft: Draft = {
  text: "",
  topic: "",
  outcome: "open",
  result: "",
  reason: "",
  to: "",
};

/** What the user writes or corrects: only the fields its kind has. */
function EntryForm({
  kind,
  initial,
  submit,
  onCancel,
}: {
  kind: NoteKind;
  initial?: NoteEntry;
  submit(fields: Record<string, unknown>): Promise<void>;
  onCancel(): void;
}) {
  const [draft, setDraft] = useState<Draft>({
    ...emptyDraft,
    text: initial?.text || "",
    topic: initial?.topic || "",
    outcome: initial?.outcome || "open",
    result: initial?.result || "",
    reason: initial?.reason || "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = (key: keyof Draft, label: string, rows = 0) => (
    <label>
      <span>{label}</span>
      {rows ? (
        <textarea
          rows={rows}
          value={draft[key]}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        />
      ) : (
        <input
          value={draft[key]}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        />
      )}
    </label>
  );
  return (
    <form
      className="notes-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        void submit({
          text: draft.text,
          ...(kind === "fact" ? { topic: draft.topic } : {}),
          ...(kind === "trial"
            ? {
                outcome: draft.outcome,
                result: draft.result,
                reason: draft.reason,
              }
            : {}),
          ...(kind === "post" && !initial && draft.to ? { to: draft.to } : {}),
        })
          .then(onCancel)
          .catch((e: Error) => {
            setError(e.message);
            setBusy(false);
          });
      }}
    >
      {field(
        "text",
        kind === "fact" ? "내용" : kind === "trial" ? "해 본 것" : "글",
        kind === "post" ? 4 : 2,
      )}
      {kind === "fact" && field("topic", "주제 (선택)")}
      {kind === "trial" && (
        <>
          <label>
            <span>결과 구분</span>
            <select
              value={draft.outcome}
              onChange={(e) =>
                setDraft({ ...draft, outcome: e.target.value as TrialOutcome })
              }
            >
              {trialOutcomes.map((o) => (
                <option key={o} value={o}>
                  {trialOutcomeLabel[o]}
                </option>
              ))}
            </select>
          </label>
          {field("result", "결과")}
          {field("reason", draft.outcome === "dropped" ? "버린 이유" : "이유 (선택)")}
        </>
      )}
      {kind === "post" && !initial && field("to", "받는 터미널 이름 (비우면 모두)")}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="button" className="button small ghost" onClick={onCancel}>
          취소
        </button>
        <button className="button small primary" disabled={busy || !draft.text.trim()}>
          저장
        </button>
      </div>
    </form>
  );
}

function Entry({
  entry,
  onAct,
  onEdit,
}: {
  entry: NoteEntry;
  onAct(action: string): void;
  onEdit?(fields: Record<string, unknown>): Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  if (editing && onEdit)
    return (
      <li className="notes-entry">
        <EntryForm
          kind={entry.kind}
          initial={entry}
          submit={onEdit}
          onCancel={() => setEditing(false)}
        />
      </li>
    );
  return (
    <li
      className={`notes-entry ${entry.pinned ? "pinned" : ""} ${entry.conflicts?.length ? "conflict" : ""}`}
    >
      <div className="notes-entry-main">
        <code>{entry.id}</code>
        <div>
          <p>
            {entry.kind === "trial" && (
              <span className="notes-outcome" data-outcome={entry.outcome}>
                {trialOutcomeLabel[entry.outcome || "open"]}
              </span>
            )}
            {entry.topic && <span className="notes-topic">{entry.topic}</span>}
            {entry.to && <span className="notes-topic">받는 터미널: {entry.to}</span>}
            {entry.replyTo && <span className="notes-topic">{entry.replyTo}에 답함</span>}
            {entry.text}
          </p>
          {(entry.result || !!entry.metrics?.length) && (
            <p className="notes-detail">
              <b>결과</b> {resultLine(entry)}
            </p>
          )}
          {entry.reason && (
            <p className="notes-detail">
              <b>이유</b> {entry.reason}
            </p>
          )}
          {!!entry.conflicts?.length && (
            <p className="notes-conflict" role="note">
              <AlertTriangle size={13} />
              <span>결과가 다른 항목: {entry.conflicts.join(", ")}</span>
              <button onClick={() => onAct("keep")}>이것이 맞음</button>
              <button onClick={() => onAct("agree")}>둘 다 맞음</button>
            </p>
          )}
          <small
            title={
              noteAuthorLabel(entry.author) +
              (entry.archived || entry.editedAt ? `\n처음 적음 ${when(entry.at)}` : "")
            }
          >
            {entry.archived
              ? `${when(entry.archived.at)} 보관${entry.archived.reason ? ` · ${entry.archived.reason}` : ""}`
              : `${when(entry.editedAt || entry.at)} · ${writer(entry.author)}`}
            {entry.evidence?.map((e) => (
              <span
                key={e.path}
                className={e.state === "missing" ? "missing" : ""}
                title={
                  e.state === "missing"
                    ? "이 파일을 찾지 못했습니다."
                    : e.state === "found"
                      ? "파일이 있는 것을 확인했습니다."
                      : "아직 확인하지 못한 파일입니다."
                }
              >
                {e.path}
                {e.state === "missing" ? " 없음" : ""}
              </span>
            ))}
          </small>
        </div>
      </div>
      <div className="notes-entry-actions">
        {entry.archived ? (
          <button aria-label={`${entry.id} 되돌리기`} title="되돌리기" onClick={() => onAct("restore")}>
            <ArchiveRestore size={14} />
          </button>
        ) : (
          <>
            {onEdit && (
              <button aria-label={`${entry.id} 고치기`} title="고치기" onClick={() => setEditing(true)}>
                <Pencil size={14} />
              </button>
            )}
            <button
              aria-label={`${entry.id} ${entry.pinned ? "고정 풀기" : "고정"}`}
              title={entry.pinned ? "고정 풀기" : "고정: 항상 먼저 읽고 AI가 바꾸지 못합니다"}
              onClick={() => onAct(entry.pinned ? "unpin" : "pin")}
            >
              {entry.pinned ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
            <button aria-label={`${entry.id} 보관`} title="보관함으로" onClick={() => onAct("archive")}>
              <Archive size={14} />
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function Goal({
  notebook,
  onSave,
}: {
  notebook: Notebook;
  onSave(goal: string, constraints: string): Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState("");
  const [constraints, setConstraints] = useState("");
  const [error, setError] = useState("");
  if (!editing) {
    const written = !!(notebook.goal || notebook.constraints);
    const edit = (
      <button
        className="button small"
        title="AI는 읽기만 하고 바꾸지 못합니다."
        onClick={() => {
          setGoal(notebook.goal);
          setConstraints(notebook.constraints);
          setError("");
          setEditing(true);
        }}
      >
        <Pencil size={13} /> {written ? "고치기" : "목표 적기"}
      </button>
    );
    if (!written) return edit;
    return (
      <section className="notes-goal">
        {notebook.goal && (
          <div>
            <h3>목표</h3>
            <p>{notebook.goal}</p>
          </div>
        )}
        {notebook.constraints && (
          <div>
            <h3>고정 조건</h3>
            <p>{notebook.constraints}</p>
          </div>
        )}
        {edit}
      </section>
    );
  }
  return (
    <form
      className="notes-form notes-goal-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(goal, constraints)
          .then(() => setEditing(false))
          .catch((e: Error) => setError(e.message));
      }}
    >
      <label>
        <span>목표</span>
        <textarea rows={4} value={goal} onChange={(e) => setGoal(e.target.value)} />
      </label>
      <label>
        <span>고정 조건: 바꾸면 안 되는 것</span>
        <textarea
          rows={4}
          value={constraints}
          onChange={(e) => setConstraints(e.target.value)}
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="button" className="button small ghost" onClick={() => setEditing(false)}>
          취소
        </button>
        <button className="button small primary">저장</button>
      </div>
    </form>
  );
}

function History({
  notebook,
  onUndo,
}: {
  notebook: Notebook;
  onUndo(revision: number): void;
}) {
  if (!notebook.changes.length)
    return <p className="notes-muted">아직 바뀐 것이 없습니다.</p>;
  const describe = (e: NoteEntry) =>
    `${e.id} ${e.kind === "trial" ? `(${trialOutcomeLabel[e.outcome || "open"]}) ` : ""}${e.text}${e.result ? ` — ${e.result}` : ""}${e.archived ? " [보관됨]" : ""}`;
  return (
    <ul className="notes-history">
      {[...notebook.changes].reverse().map((c) => (
        <li key={c.revision} className={c.undone ? "undone" : ""}>
          <details>
            <summary>
              {/* The others say themselves what was done. */}
              {c.action === "add" && <span className="notes-topic">추가</span>}
              <span>{c.summary}</span>
              <small title={noteAuthorLabel(c.author)}>
                {when(c.at)}
                {c.action === "tidy" ? "" : ` · ${writer(c.author)}`}
              </small>
            </summary>
            {[
              ["전", c.before.map(describe), c.goal?.before, c.constraints?.before],
              ["후", c.after.map(describe), c.goal?.after, c.constraints?.after],
            ].map(([label, lines, goal, constraints]) => (
              <div key={label as string}>
                <b>{label as string}</b>
                <pre>
                  {[
                    ...(lines as string[]),
                    ...(c.goal ? [`목표: ${(goal as string) || "(없음)"}`] : []),
                    ...(c.constraints
                      ? [`고정 조건: ${(constraints as string) || "(없음)"}`]
                      : []),
                  ].join("\n") || "(없음)"}
                </pre>
              </div>
            ))}
          </details>
          {c.undone ? (
            <small>되돌림</small>
          ) : (
            c.action !== "undo" && (
              <button className="button small ghost" onClick={() => onUndo(c.revision)}>
                <Undo2 size={13} /> 되돌리기
              </button>
            )
          )}
        </li>
      ))}
    </ul>
  );
}

/** The notes' settings, and those of the work at night, which the journal
 * shares. */
export function NightSettings({
  value,
  onSaved,
  onClose,
}: {
  value: NoteSettings;
  onSaved(): void;
  onClose(): void;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  return (
    <Modal title="노트와 일지 설정" onClose={onClose}>
      <div className="modal-body notes-settings">
        <label className="notes-check">
          <input
            type="checkbox"
            checked={draft.remind}
            onChange={(e) => setDraft({ ...draft, remind: e.target.checked })}
          />
          <span>
            <b>일을 끝낼 때 한 번 더 확인</b>
            <small>
              실험이나 코드 수정을 끝낸 AI에게 노트에 남길 것이 있는지 묻습니다.
            </small>
          </span>
        </label>
        <label className="notes-check">
          <input
            type="checkbox"
            checked={draft.journal}
            onChange={(e) => setDraft({ ...draft, journal: e.target.checked })}
          />
          <span>
            <b>일지 쓰기</b>
            <small>
              한 일과 결과를 날마다, 주마다 기록합니다. 새 대화가 있을 때마다 AI
              사용량을 씁니다.
            </small>
          </span>
        </label>
        <label className="notes-check">
          <input
            type="checkbox"
            checked={draft.tidy}
            onChange={(e) => setDraft({ ...draft, tidy: e.target.checked })}
          />
          <span>
            <b>밤마다 노트 정리</b>
            <small>
              빠진 것을 채우고 겹치는 줄을 보관함으로 옮깁니다. 하루 한 번 AI
              사용량을 씁니다.
            </small>
          </span>
        </label>
        <div className="notes-tidy-fields">
          <label title="이 시각 뒤에 한 일은 다음 날 일지에 들어갑니다. PC나 Harbor가 꺼져 있었으면 다음에 켰을 때 합니다.">
            <span>시작 시각</span>
            <input
              type="time"
              value={`${String(Math.floor(draft.nightAt / 60)).padStart(2, "0")}:${String(draft.nightAt % 60).padStart(2, "0")}`}
              disabled={!draft.tidy && !draft.journal}
              onChange={(e) => {
                const [hours, minutes] = e.target.value.split(":").map(Number);
                if (Number.isInteger(hours) && Number.isInteger(minutes))
                  setDraft({ ...draft, nightAt: hours * 60 + minutes });
              }}
            />
          </label>
          <label>
            <span>사용할 AI</span>
            <select
              value={draft.tidyProvider}
              disabled={!draft.tidy && !draft.journal}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  tidyProvider: e.target.value as NoteSettings["tidyProvider"],
                })
              }
            >
              {noteTidyProviders.map((p) => (
                <option key={p} value={p}>
                  {providerNames[p]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-footer">
        <button className="button ghost" onClick={onClose}>
          취소
        </button>
        <button
          className="button primary"
          onClick={() =>
            void api("/notes/settings", draft, "PUT")
              .then(() => {
                onSaved();
                onClose();
              })
              .catch((e: Error) => setError(e.message))
          }
        >
          저장
        </button>
      </footer>
    </Modal>
  );
}

export function NotesPage({
  id,
  state,
  hosts,
  onSelect,
  onError,
}: {
  id: string;
  state?: NotesState;
  hosts: HostView[];
  onSelect(id: string): void;
  onError(message: string): void;
}) {
  const [notebook, setNotebook] = useState<Notebook>();
  const [view, setView] = useState<NotesView>();
  const [tab, setTab] = useState<Tab>("facts");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const known = state?.notebooks.some((n) => n.id === id);
  const revision = state?.revision;
  // Requests overlap: an answer is shown only when nothing asked later is
  // shown already.
  const turns = useRef({ asked: 0, notebook: 0, view: 0 });
  const show = useCallback((turn: number, next?: Notebook) => {
    if (turn < turns.current.notebook) return;
    turns.current.notebook = turn;
    setNotebook(next);
  }, []);
  const load = useCallback(async () => {
    const turn = ++turns.current.asked;
    try {
      const [next, all] = await Promise.all([
        known ? api<Notebook>(`/notes/${id}`, undefined, "GET") : undefined,
        api<NotesView>("/notes", undefined, "GET"),
      ]);
      show(turn, next);
      if (turn < turns.current.view) return;
      turns.current.view = turn;
      setView(all);
    } catch (error) {
      if (turn === turns.current.asked) onError((error as Error).message);
    }
  }, [id, known, show]);
  useEffect(() => {
    void load();
  }, [load, revision]);
  useEffect(() => {
    setAdding(false);
    setRenaming(undefined);
    setQuery("");
    setTab("facts");
  }, [id]);
  const current = notebook?.id === id ? notebook : undefined;
  const hostName = (hostId: string) =>
    hosts.find((h) => h.id === hostId)?.name || "지워진 서버";
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const order = (list: NoteEntry[]) =>
      [...list].sort(
        (a, b) =>
          Number(b.pinned || false) - Number(a.pinned || false) ||
          (b.editedAt || b.at) - (a.editedAt || a.at),
      );
    const entries = current?.entries || [];
    if (words.length)
      return order(entries).filter((e) => {
        const text = [
          e.id, e.text, e.topic, e.result, e.reason, e.to,
          ...(e.metrics || []).map(noteMetricLabel),
          ...(e.evidence || []).map((x) => x.path),
          noteAuthorLabel(e.author),
        ].join(" ").toLowerCase();
        return words.every((w) => text.includes(w));
      });
    if (tab === "archive")
      return entries
        .filter((e) => e.archived)
        .sort((a, b) => b.archived!.at - a.archived!.at);
    const kind = { facts: "fact", trials: "trial", board: "post", history: "" }[tab];
    return order(entries.filter((e) => !e.archived && e.kind === kind));
  }, [current, query, tab]);

  async function change(path: string, body?: unknown, method = "POST") {
    const turn = ++turns.current.asked;
    const next = await api<Notebook>(`/notes/${id}${path}`, body, method);
    if (next?.entries) show(turn, next);
  }
  async function act(path: string, body?: unknown, method = "POST") {
    try {
      await change(path, body, method);
    } catch (error) {
      onError((error as Error).message);
    }
  }
  if (!current)
    return (
      <div className="notes-page notes-empty">
        {known ? (
          <p>불러오는 중…</p>
        ) : (
          <>
            <h2>프로젝트 노트</h2>
            <p>
              터미널 위쪽의 ‘프로젝트 선택’에서 고르면 그 프로젝트의 AI들이
              노트를 함께 읽고 씁니다.
            </p>
          </>
        )}
      </div>
    );
  const count = (kind: NoteKind) =>
    current.entries.filter((e) => !e.archived && e.kind === kind).length;
  const project = current.kind === "project";
  const tabs: [Tab, string, number?][] = [
    ["facts", "알아낸 사실", count("fact")],
    ...(project
      ? ([
          ["trials", "시도 기록", count("trial")],
          ["board", "게시판", count("post")],
        ] as [Tab, string, number][])
      : []),
    ["archive", "보관함"],
    ["history", "변경 이력"],
  ];
  const kind: NoteKind = tab === "trials" ? "trial" : tab === "board" ? "post" : "fact";
  const failed = view?.copies.filter(
    (c) =>
      c.error &&
      (current.kind === "project"
        ? current.folders.some((f) => f.hostId === c.hostId)
        : current.kind === "common" || current.hostId === c.hostId),
  );
  const report = view?.tidy.reports.find((r) => r.notebookId === id);
  const others = state?.notebooks.some((n) => n.kind === "common");
  let body: ReactNode;
  if (!query.trim() && tab === "history")
    body = <History notebook={current} onUndo={(r) => void act("/undo", { revision: r })} />;
  else
    body = (
      <>
        {!query.trim() && tab !== "archive" &&
          (adding ? (
            <EntryForm
              kind={kind}
              submit={(fields) => change("/entries", { kind, ...fields })}
              onCancel={() => setAdding(false)}
            />
          ) : (
            <button className="notes-add" onClick={() => setAdding(true)}>
              <Plus size={14} />{" "}
              {kind === "post" ? "글 쓰기" : "직접 적기"}
            </button>
          ))}
        {shown.length ? (
          <ul className="notes-entries">
            {shown.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                onAct={(action) => void act(`/entries/${entry.id}/${action}`, {})}
                onEdit={
                  entry.archived
                    ? undefined
                    : (fields) => change(`/entries/${entry.id}`, fields, "PATCH")
                }
              />
            ))}
          </ul>
        ) : (
          <p className="notes-muted">
            {query.trim() ? "찾은 항목이 없습니다." : "아직 없습니다."}
          </p>
        )}
      </>
    );
  return (
    <div className="notes-page">
      <header>
        {renaming === undefined ? (
          <h2>
            {current.kind === "host" ? `서버 · ${current.name}` : current.name}
            {project && (
              <button
                className="icon-button compact"
                aria-label="프로젝트 이름 바꾸기"
                title="이름 바꾸기"
                onClick={() => setRenaming(current.name)}
              >
                <Pencil size={13} />
              </button>
            )}
          </h2>
        ) : (
          <form
            className="notes-new"
            onSubmit={(e) => {
              e.preventDefault();
              void act("", { name: renaming }, "PATCH").then(() => setRenaming(undefined));
            }}
          >
            <input
              autoFocus
              aria-label="프로젝트 이름"
              value={renaming}
              maxLength={60}
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setRenaming(undefined);
              }}
            />
            <button className="button small">저장</button>
          </form>
        )}
        <input
          type="search"
          placeholder="노트에서 찾기"
          aria-label="노트에서 찾기"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {project && (
          <button
            className="button small"
            disabled={view?.tidy.running}
            title={
              "빠진 것을 채우고 겹치는 줄을 합칩니다. AI를 한 번 씁니다." +
              (report?.ok
                ? `\n마지막 정리 ${when(report.at)}${report.detail ? `\n${report.detail}` : ""}`
                : "")
            }
            onClick={() => void act("/tidy", {})}
          >
            <Sparkles size={13} /> {view?.tidy.running ? "정리 중…" : "지금 정리"}
          </button>
        )}
        <button
          className="icon-button compact"
          aria-label="노트 설정"
          title="노트 설정"
          disabled={!view}
          onClick={() => setSettings(true)}
        >
          <Settings2 size={15} />
        </button>
        {project && (
          <button
            className="icon-button compact"
            aria-label="프로젝트 지우기"
            title="프로젝트 지우기"
            onClick={() => setRemoving(true)}
          >
            <Trash2 size={15} />
          </button>
        )}
      </header>
      <div className="notes-scroll">
        {project ? (
          <Goal
            notebook={current}
            onSave={(goal, constraints) =>
              change("/goal", { goal, constraints }, "PUT")
            }
          />
        ) : (
          <p className="notes-muted">
            {current.kind === "common"
              ? "모든 프로젝트의 AI가 읽습니다. 직접 적은 것만 들어갑니다."
              : "이 서버를 쓰는 프로젝트의 AI가 읽습니다."}
          </p>
        )}
        {current.work.length > 0 && (
          <section className="notes-work">
            <h3>지금 하는 일</h3>
            <ul>
              {current.work.map((w) => (
                <li key={w.id}>
                  <span>{w.text}</span>
                  <small title={noteAuthorLabel(w.author)}>
                    {writer(w.author)} · {when(w.startedAt)}
                  </small>
                  <button
                    aria-label={`${w.text} 표시 지우기`}
                    title="표시 지우기"
                    onClick={() => void act(`/work/${w.id}`, undefined, "DELETE")}
                  >
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="notes-tabs" role="tablist" aria-label="노트 보기" onKeyDown={tabKeys}>
          {tabs.map(([key, label, lines]) => (
            <button
              key={key}
              role="tab"
              aria-selected={!query.trim() && tab === key}
              // A search shows all of them: none is chosen, and the last stays the way in.
              tabIndex={tabStop(tab === key)}
              onClick={() => {
                setTab(key);
                setQuery("");
                setAdding(false);
              }}
            >
              {label}
              {!!lines && ` ${lines}`}
            </button>
          ))}
        </div>
        {body}
        <footer>
          {project && current.folders.length > 0 && (
            <section>
              <h3>연결된 폴더</h3>
              <ul>
                {current.folders.map((f) => (
                  <li key={f.hostId + f.path}>
                    <Folder size={13} />
                    <span>
                      {hostName(f.hostId)} · {f.path}
                      {f.exact ? " (이 폴더만)" : ""}
                    </span>
                    <button
                      aria-label={`${f.path} 연결 풀기`}
                      title="연결 풀기"
                      onClick={() => void act("/unlink", f)}
                    >
                      <X size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!failed?.length && (
            <section>
              <h3>서버 사본</h3>
              <ul>
                {failed.map((c) => (
                  <li key={c.hostId}>
                    <span>
                      {hostName(c.hostId)} · <em className="missing">{c.error}</em>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {report && !report.ok && (
            <p className="notes-muted" title={when(report.at)}>
              정리하지 못했습니다. {report.detail}
            </p>
          )}
          {!!view?.rejected.length && (
            <section>
              <h3>저장하지 못한 메모</h3>
              <button
                className="button small"
                onClick={() =>
                  void api("/notes/rejected", undefined, "DELETE")
                    .then(load)
                    .catch((e: Error) => onError(e.message))
                }
              >
                모두 지우기
              </button>
              <ul className="notes-rejected">
                {view.rejected.map((r) => (
                  <li key={r.id}>
                    <div>
                      <small title={when(r.at)}>
                        {hostName(r.hostId)} · {r.reason}
                      </small>
                      <p>{r.text || "(내용을 표시하지 않음)"}</p>
                    </div>
                    <button
                      aria-label="확인하고 지우기"
                      title="확인하고 지우기"
                      onClick={() =>
                        void api(`/notes/rejected/${r.id}`, undefined, "DELETE")
                          .then(load)
                          .catch((e: Error) => onError(e.message))
                      }
                    >
                      <X size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!view?.ignored.length && (
            <section>
              <h3>묻지 않기로 한 폴더</h3>
              <ul>
                {view.ignored.map((f) => (
                  <li key={f.hostId + f.path}>
                    <Folder size={13} />
                    <span>
                      {hostName(f.hostId)} · {f.path}
                    </span>
                    <button
                      aria-label={`${f.path} 다시 묻기`}
                      title="다시 묻기"
                      onClick={() =>
                        void api("/notes/unignore", f)
                          .then(load)
                          .catch((e: Error) => onError(e.message))
                      }
                    >
                      <Undo2 size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!others && (
            <button
              className="button small ghost"
              title="모든 프로젝트의 AI가 읽습니다."
              onClick={() =>
                void api<Notebook>("/notes/common", {})
                  .then((n) => onSelect(n.id))
                  .catch((e: Error) => onError(e.message))
              }
            >
              <Plus size={13} /> 공통 노트 만들기
            </button>
          )}
        </footer>
      </div>
      {settings && view && (
        <NightSettings
          value={view.settings}
          onSaved={() => void load()}
          onClose={() => setSettings(false)}
        />
      )}
      {removing && (
        <Modal title="프로젝트 지우기" subtitle={current.name} onClose={() => setRemoving(false)}>
          <div className="modal-body">
            <p>
              노트가 목록에서 없어지고 AI들도 더 이상 읽지 않습니다. 프로젝트
              파일은 그대로이고 노트 원본은 이 PC의 Harbor 데이터 폴더에
              남습니다.
            </p>
          </div>
          <footer className="modal-footer">
            <button className="button ghost" onClick={() => setRemoving(false)}>
              취소
            </button>
            <button
              className="button danger"
              onClick={() => {
                setRemoving(false);
                void api(`/notes/${id}`, undefined, "DELETE")
                  .then(() => onSelect(""))
                  .catch((e: Error) => onError(e.message));
              }}
            >
              지우기
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}

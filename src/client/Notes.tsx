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
  type NoteChange,
  type NoteEntry,
  type NoteKind,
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
import "./notes.css";

const when = (at: number) =>
  new Date(at).toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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
        <span>
          <b title={n.name}>{n.name}</b>
          {n.work > 0 && <em>{n.work}개 진행 중</em>}
          {n.conflicts > 0 && (
            <em className="warn" title="서로 다른 결과가 적힌 항목">
              확인 {Math.ceil(n.conflicts / 2)}
            </em>
          )}
        </span>
        <small>
          {n.kind === "project"
            ? `사실 ${n.facts} · 시도 ${n.trials} · 글 ${n.posts}`
            : `사실 ${n.facts}`}
        </small>
      </button>
    </li>
  );
  return (
    <div className="notes-sidebar">
      <div className="harbor-side-label">
        <span>프로젝트 노트</span>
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
        <p className="notes-muted notes-side-hint">
          아직 프로젝트가 없습니다. 터미널에서 AI를 켜면 위쪽에 ‘어느
          프로젝트?’가 나옵니다. 한 번 고르면 AI들이 여기에 스스로 적습니다.
        </p>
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
              <b>결과</b>{" "}
              {[entry.result, ...(entry.metrics || []).map(noteMetricLabel)]
                .filter(Boolean)
                .join(" · ")}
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
          <small>
            {when(entry.editedAt || entry.at)}
            {entry.editedAt ? " 고침" : ""} · {noteAuthorLabel(entry.author)}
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
                {" · "}근거 {e.path}
                {e.state === "missing" ? " (없음)" : ""}
              </span>
            ))}
            {entry.archived && (
              <>
                {" · "}
                {when(entry.archived.at)} 보관
                {entry.archived.reason ? `: ${entry.archived.reason}` : ""}
              </>
            )}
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
  if (!editing)
    return (
      <section className="notes-goal">
        <div>
          <h3>목표</h3>
          <p>{notebook.goal || <i>아직 없습니다.</i>}</p>
        </div>
        <div>
          <h3>고정 조건</h3>
          <p>{notebook.constraints || <i>아직 없습니다.</i>}</p>
        </div>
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
          <Pencil size={13} /> 고치기
        </button>
      </section>
    );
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

const actionLabel: Record<NoteChange["action"], string> = {
  add: "추가",
  edit: "수정",
  archive: "보관",
  restore: "되돌림",
  settings: "목표·조건",
  tidy: "밤 정리",
  undo: "변경 취소",
};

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
              <span className="notes-topic">{actionLabel[c.action]}</span>
              <span>{c.summary}</span>
              <small>
                {when(c.at)} · {noteAuthorLabel(c.author)}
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
              실험이나 코드 수정을 한 AI에게 끝내기 전에 남길 것이 있는지 한 번
              묻습니다. 간단한 질문에는 묻지 않습니다.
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
              하는 일, 나눈 얘기, 결과를 낮에는 한 시간쯤마다 더하고 밤에 하루치로
              마무리합니다. 일요일 밤에는 한 주를 한 장으로 씁니다. 쓴 일지는 지우지
              않습니다. 새로 나눈 얘기가 있을 때마다 고른 AI의 사용량을 씁니다.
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
              그날 일한 프로젝트마다 하루 한 번, 빠진 것을 채우고 겹치는 줄을
              합칩니다. 고른 AI의 사용량을 조금 씁니다. 지우지 않고 보관함으로
              옮깁니다.
            </small>
          </span>
        </label>
        <div className="notes-tidy-fields">
          <label>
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
            <span>쓰고 정리할 AI (이 PC)</span>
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
        <small>
          이 시각 뒤에 한 일은 다음 날 일지에 들어갑니다. PC나 Harbor가 꺼져 있었으면 다음에
          켰을 때 합니다.
        </small>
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
          <p>노트를 읽는 중…</p>
        ) : (
          <>
            <h2>AI들이 함께 쓰는 노트</h2>
            <p>
              이 PC와 서버의 Claude Code·Codex·agy가 같은 프로젝트의 노트를 함께
              읽고 씁니다. 알아낸 것, 해 본 것과 결과, 서로에게 남긴 글이
              자동으로 쌓입니다.
            </p>
            <ol>
              <li>터미널에서 평소처럼 AI를 켭니다.</li>
              <li>터미널 위쪽의 ‘어느 프로젝트?’를 눌러 한 번 고릅니다.</li>
              <li>그 뒤에는 AI가 알아서 읽고 적습니다.</li>
            </ol>
          </>
        )}
      </div>
    );
  const count = (kind: NoteKind) =>
    current.entries.filter((e) => !e.archived && e.kind === kind).length;
  const project = current.kind === "project";
  const tabs: [Tab, string][] = [
    ["facts", `알아낸 사실 ${count("fact")}`],
    ...(project
      ? ([
          ["trials", `시도 기록 ${count("trial")}`],
          ["board", `게시판 ${count("post")}`],
        ] as [Tab, string][])
      : []),
    ["archive", `보관함 ${current.entries.filter((e) => e.archived).length}`],
    ["history", "변경 이력"],
  ];
  const kind: NoteKind = tab === "trials" ? "trial" : tab === "board" ? "post" : "fact";
  const copies = view?.copies.filter((c) =>
    current.kind === "project"
      ? current.folders.some((f) => f.hostId === c.hostId)
      : current.kind === "common" || current.hostId === c.hostId,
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
            title="빠진 것을 채우고 겹치는 줄을 합칩니다. AI를 한 번 씁니다."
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
              ? "노트가 있는 모든 프로젝트의 AI가 읽습니다. 여기에는 직접 적은 것만 들어갑니다."
              : "이 서버에서 쓰는 프로젝트의 AI가 읽습니다. 서버의 GPU, 폴더, 설치된 버전처럼 이 서버에만 맞는 내용입니다."}
          </p>
        )}
        {current.work.length > 0 && (
          <section className="notes-work">
            <h3>지금 하는 일</h3>
            <ul>
              {current.work.map((w) => (
                <li key={w.id}>
                  <span>{w.text}</span>
                  <small>
                    {noteAuthorLabel(w.author)} · {when(w.startedAt)} 시작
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
        <div className="notes-tabs" role="tablist">
          {tabs.map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={!query.trim() && tab === key}
              onClick={() => {
                setTab(key);
                setQuery("");
                setAdding(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {body}
        <footer>
          {project && (
            <section>
              <h3>연결된 폴더</h3>
              {current.folders.length ? (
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
              ) : (
                <p className="notes-muted">
                  아직 없습니다. 터미널 위쪽의 ‘어느 프로젝트?’에서 고르면
                  연결됩니다.
                </p>
              )}
            </section>
          )}
          {!!copies?.length && (
            <section>
              <h3>서버 사본</h3>
              <ul>
                {copies.map((c) => (
                  <li key={c.hostId}>
                    <span>
                      {hostName(c.hostId)} ·{" "}
                      {c.error ? (
                        <em className="missing">{c.error}</em>
                      ) : c.syncedAt ? (
                        `${when(c.syncedAt)}에 맞춤`
                      ) : (
                        "연결되면 만듭니다"
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {report && (
            <section>
              <h3>최근 정리</h3>
              <p className="notes-muted">
                {when(report.at)} ·{" "}
                {report.ok
                  ? `추가 ${report.added} · 합침 ${report.merged} · 보관 ${report.retired}`
                  : "하지 못했습니다"}
                {report.detail ? ` · ${report.detail}` : ""}
              </p>
            </section>
          )}
          {!!view?.rejected.length && (
            <section>
              <h3>서버에서 왔지만 적지 못한 메모</h3>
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
                      <small>
                        {hostName(r.hostId)} · {when(r.at)} · {r.reason}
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
            <section>
              <button
                className="button small ghost"
                onClick={() =>
                  void api<Notebook>("/notes/common", {})
                    .then((n) => onSelect(n.id))
                    .catch((e: Error) => onError(e.message))
                }
              >
                <Plus size={13} /> 모든 프로젝트에 적용할 공통 노트 만들기
              </button>
              <p className="notes-muted">
                노트가 있는 모든 프로젝트의 AI가 읽습니다. 프로젝트가 없는
                대화는 읽지 않습니다.
              </p>
            </section>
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
              이 프로젝트의 노트를 목록에서 지웁니다. AI들은 더 이상 읽지 않고,
              서버의 사본도 지웁니다. 프로젝트 폴더의 파일은 그대로입니다. 노트
              원본 파일은 이 PC의 Harbor 데이터 폴더에 남습니다.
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

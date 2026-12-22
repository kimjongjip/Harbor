import { useContext, useEffect, useState } from "react";
import { NotebookText } from "lucide-react";
import type { NotePlace } from "../shared/notes";
import type { TerminalInfo } from "../shared/types";
import { api } from "./api";
import { Modal } from "./Dialogs";
import { NotesContext } from "./notes-context";
import "./notes.css";

/** The project whose notes a terminal's AI reads and writes, and the place to
 * choose it. A question waits here; it never covers or resizes the terminal. */
export default function TerminalProject({
  terminal,
  hostName,
}: {
  terminal: TerminalInfo;
  hostName?: string;
}) {
  const { state, open: openNotes } = useContext(NotesContext);
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Undefined while Harbor looks at the folder, null when it could not.
  const [place, setPlace] = useState<NotePlace | null>();
  const address = `/notes/terminals/${encodeURIComponent(terminal.id)}`;
  useEffect(() => {
    if (!open) return;
    let live = true;
    setPlace(undefined);
    api<NotePlace>(address, undefined, "GET").then(
      (found) => live && setPlace(found),
      () => live && setPlace(null),
    );
    return () => {
      live = false;
    };
  }, [open, address]);
  if (!state || terminal.exited || !terminal.agentSessionId) return null;
  const projects = state.notebooks.filter((n) => n.kind === "project");
  const current = projects.find((n) => n.id === state.terminals[terminal.id]);
  const question = state.questions.find((q) => q.terminalId === terminal.id);
  const choice = state.chosen[terminal.id];
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
      setOpen(false);
      setName("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const answer = (body: object) => act(() => api(address, body));
  const pick = (id: string) =>
    answer(
      own
        ? { action: "session", notebookId: id }
        : { action: "link", notebookId: id },
    );
  const create = () =>
    own
      ? act(async () => {
          const made = await api<{ id: string }>("/notes", { name });
          await api(address, { action: "session", notebookId: made.id });
        })
      : answer({ action: "create", name });
  const folder =
    place === undefined
      ? "폴더 확인 중…"
      : place?.path || question?.path || terminal.title;
  const suggested = place?.suggestion?.id;
  const label = current
    ? `프로젝트 노트: ${current.name}`
    : question
      ? "이 폴더는 어느 프로젝트인가요?"
      : "프로젝트 노트를 쓰지 않는 대화";
  return (
    <>
      <button
        className={`terminal-project ${current ? "" : question ? "asking" : "none"}`}
        aria-label={`${label} · ${terminal.title}`}
        title={label}
        onClick={() => {
          setError("");
          setOwn(choice !== undefined);
          setOpen(true);
        }}
      >
        <NotebookText size={14} />
        {current ? (
          <span>{current.name}</span>
        ) : question ? (
          <span>어느 프로젝트?</span>
        ) : null}
      </button>
      {open && (
        <Modal
          title={question && !own ? "이 폴더는 어느 프로젝트인가요?" : "프로젝트 노트"}
          subtitle={[hostName, folder].filter(Boolean).join(" · ")}
          isolateEvents
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="modal-body notes-choice">
            <p>
              같은 프로젝트의 AI들은 노트를 함께 읽고 씁니다. 서버가 달라도
              됩니다.
              {current && (
                <>
                  {" "}
                  지금은 <b>{current.name}</b>입니다.
                </>
              )}
            </p>
            <div className="segmented" role="group" aria-label="적용 범위">
              <button
                aria-pressed={!own}
                className={own ? "" : "active"}
                onClick={() => setOwn(false)}
              >
                이 폴더 전체
              </button>
              <button
                aria-pressed={own}
                className={own ? "active" : ""}
                onClick={() => setOwn(true)}
              >
                이 대화만
              </button>
            </div>
            {!own && (
              <p className="notes-muted">
                {place?.home
                  ? "홈 폴더라서 이 폴더 자체에만 적용됩니다. 안쪽 폴더는 따로 묻습니다."
                  : "한 번 고르면 이 폴더와 안쪽 폴더에서 계속 적용됩니다."}
              </p>
            )}
            <ul>
              {[...projects]
                .sort(
                  (a, b) =>
                    Number(b.id === suggested) - Number(a.id === suggested) ||
                    b.updatedAt - a.updatedAt,
                )
                .map((n) => (
                  <li key={n.id}>
                    <button
                      disabled={busy}
                      aria-pressed={n.id === current?.id}
                      onClick={() => void pick(n.id)}
                    >
                      <b>{n.name}</b>
                      <small>
                        {n.id === suggested
                          ? "같은 저장소를 쓰는 프로젝트"
                          : `사실 ${n.facts} · 시도 ${n.trials}`}
                      </small>
                    </button>
                  </li>
                ))}
            </ul>
            <form
              className="notes-new"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim() && !busy) void create();
              }}
            >
              <input
                value={name}
                maxLength={60}
                placeholder="새 프로젝트 이름"
                aria-label="새 프로젝트 이름"
                onChange={(e) => setName(e.target.value)}
              />
              <button className="button" disabled={busy || !name.trim()}>
                만들기
              </button>
            </form>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer className="modal-footer">
            {own ? (
              choice === undefined ? (
                <button
                  className="button ghost"
                  disabled={busy}
                  onClick={() =>
                    void answer({ action: "session", notebookId: null })
                  }
                >
                  이 대화는 노트 쓰지 않기
                </button>
              ) : (
                <button
                  className="button ghost"
                  disabled={busy}
                  onClick={() => void answer({ action: "folder" })}
                >
                  폴더 설정 따르기
                </button>
              )
            ) : question ? (
              <button
                className="button ghost"
                disabled={busy}
                onClick={() => void answer({ action: "ignore" })}
              >
                이 폴더는 묻지 않기
              </button>
            ) : null}
            {current && openNotes && (
              <button
                className="button primary"
                onClick={() => {
                  setOpen(false);
                  openNotes(current.id);
                }}
              >
                노트 열기
              </button>
            )}
            <button
              className="button ghost"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {question ? "나중에" : "닫기"}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}

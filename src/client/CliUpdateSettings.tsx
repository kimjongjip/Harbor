import { useState } from "react";
import { MoonStar } from "lucide-react";
import type { HostView } from "../shared/types";
import {
  cliKinds,
  cliNames,
  type CliInstallView,
  type CliKind,
  type CliUpdateEvent,
  type CliUpdateSettings as Settings,
  type CliUpdateView,
} from "../shared/cli-updates";
import { Modal } from "./Dialogs";
import { api } from "./api";
import "./cli-updates.css";

const hours = Array.from({ length: 24 }, (_, hour) => hour);

function method(install: CliInstallView) {
  if (!install.found) return "설치되어 있지 않음";
  if (install.method === "npm") return "npm 전역 설치 · Harbor가 설치";
  if (install.method === "standalone")
    return "공식 설치 프로그램 · Harbor가 설치";
  return "CLI가 스스로 업데이트 · 대화만 다시 열기";
}

function eventText(event: CliUpdateEvent) {
  const name = cliNames[event.kind];
  const tab = event.title ? `"${event.title}" ` : "";
  switch (event.type) {
    case "updated":
      return `${name} ${event.from} → ${event.to} 설치`;
    case "rolled-back":
      return `${name} ${event.from} → ${event.to} 되돌림`;
    case "update-failed":
      return `${name} ${event.to} 설치 실패${event.detail ? ` · ${event.detail}` : ""}`;
    case "restarted":
      return `${tab}대화를 ${name} ${event.to}(으)로 다시 열었습니다`;
    case "restart-failed":
      return `${tab}대화를 다시 열지 못했습니다`;
    default:
      return event.detail || `${tab}다음 확인 때 다시 시도합니다`;
  }
}

/** An answer stands at the end of a dialog that may be taller than the window. */
function intoView(answer: HTMLElement | null) {
  answer?.scrollIntoView({ block: "center" });
}

/** This PC only: when and which AI CLIs Harbor updates at night. */
export function CliUpdateSettings({ host }: { host: HostView }) {
  return host.kind === "local" ? <CliUpdateDialog /> : null;
}

function CliUpdateDialog() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<CliUpdateView>();
  const [draft, setDraft] = useState<Settings>();
  const [busy, setBusy] = useState<"" | "load" | "save" | CliKind>("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = async () => {
    setBusy("load");
    setError("");
    try {
      const next = await api<CliUpdateView>("/cli-updates", undefined, "GET");
      setView(next);
      setDraft(next.settings);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const close = () => {
    if (busy !== "save" && !cliKinds.includes(busy as CliKind)) setOpen(false);
  };
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label="AI CLI 자동 업데이트 설정"
        title="AI CLI 자동 업데이트 · 밤에 쉬고 있는 대화를 새 버전으로 다시 엽니다"
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          setNotice("");
          setOpen(true);
          void load();
        }}
      >
        <MoonStar size={15} />
      </button>
      {open && (
        <Modal
          isolateEvents
          title="AI CLI 자동 업데이트"
          subtitle="이 PC의 Codex · Claude Code · agy"
          onClose={close}
        >
          <form
            className="cli-updates"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onSubmit={async (event) => {
              event.preventDefault();
              if (!draft) return;
              setBusy("save");
              setError("");
              try {
                const next = await api<CliUpdateView>(
                  "/cli-updates",
                  draft,
                  "PUT",
                );
                setView(next);
                setDraft(next.settings);
                setOpen(false);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy("");
              }
            }}
          >
            <div className="modal-body">
              {!draft ? (
                <p>{busy === "load" ? "설치된 버전을 확인하는 중…" : ""}</p>
              ) : (
                <>
                  <label className="cli-updates-check">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(event) =>
                        setDraft({ ...draft, enabled: event.target.checked })
                      }
                    />
                    밤사이 자동 업데이트 사용
                  </label>
                  <div className="cli-updates-window">
                    <label className="field">
                      시작
                      <select
                        aria-label="업데이트 시작 시각"
                        value={draft.startHour}
                        disabled={!draft.enabled}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            startHour: Number(event.target.value),
                          })
                        }
                      >
                        {hours.map((hour) => (
                          <option key={hour} value={hour}>
                            {hour}시
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      끝
                      <select
                        aria-label="업데이트 끝 시각"
                        value={draft.endHour}
                        disabled={!draft.enabled}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            endHour: Number(event.target.value),
                          })
                        }
                      >
                        {hours.map((hour) => (
                          <option key={hour} value={hour}>
                            {hour}시
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <ul className="cli-updates-list">
                    {view?.installs.map((install) => (
                      <li key={install.kind}>
                        <label className="cli-updates-check">
                          <input
                            type="checkbox"
                            checked={draft.kinds[install.kind]}
                            disabled={!draft.enabled || !install.found}
                            onChange={(event) =>
                              setDraft({
                                ...draft,
                                kinds: {
                                  ...draft.kinds,
                                  [install.kind]: event.target.checked,
                                },
                              })
                            }
                          />
                          <b>{cliNames[install.kind]}</b>
                          {install.version && <code>{install.version}</code>}
                        </label>
                        <small>{method(install)}</small>
                        {install.previousVersion && (
                          <button
                            type="button"
                            className="button ghost small"
                            disabled={!!busy}
                            title={`${install.previousVersion}을(를) 다시 설치합니다. 쉬고 있는 대화는 그 버전으로 다시 엽니다.`}
                            onClick={async () => {
                              setBusy(install.kind);
                              setError("");
                              setNotice("");
                              try {
                                const result = await api<{
                                  version: string;
                                  view: CliUpdateView;
                                }>(`/cli-updates/${install.kind}/rollback`, {});
                                setView(result.view);
                                setNotice(
                                  `${cliNames[install.kind]}를 ${result.version}(으)로 되돌렸습니다.`,
                                );
                              } catch (e) {
                                setError((e as Error).message);
                              } finally {
                                setBusy("");
                              }
                            }}
                          >
                            {busy === install.kind
                              ? "되돌리는 중…"
                              : `${install.previousVersion}(으)로 되돌리기`}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p>
                    정한 시간 안에 10분마다 확인합니다. 나온 지 24시간이 지난
                    버전만 설치합니다. 예전 버전으로 실행 중인 대화는 작업·승인
                    대기·보내지 않은 입력 없이 15분 이상 조용할 때만 같은 탭에서
                    다시 엽니다. 사용 중인 대화는 미룹니다.
                  </p>
                  <p className="cli-updates-muted">
                    Harbor가 설치하는 Claude Code는 Harbor 터미널에서 자체 자동
                    업데이트를 끕니다. 결과는 알림함에 남습니다.
                  </p>
                  {view && !view.active && (
                    <p className="cli-updates-muted">
                      이 실행(개발·테스트용 데이터 폴더)에서는 자동 업데이트가
                      동작하지 않습니다.
                    </p>
                  )}
                  {!!view?.report?.events.length && (
                    <details className="cli-updates-report">
                      <summary>지난 결과 · {view.report.night}</summary>
                      <ul>
                        {view.report.events
                          .slice(-30)
                          .reverse()
                          .map((event, index) => (
                            <li key={`${event.at}-${index}`}>
                              <time>
                                {new Date(event.at).toLocaleTimeString("ko-KR", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </time>
                              {eventText(event)}
                            </li>
                          ))}
                      </ul>
                    </details>
                  )}
                </>
              )}
              {notice && (
                <p ref={intoView} className="cli-updates-notice">
                  {notice}
                </p>
              )}
              {error && (
                <div ref={intoView} className="form-error" role="alert">
                  {error}
                </div>
              )}
            </div>
            <footer className="modal-footer">
              <button
                type="button"
                className="button ghost"
                disabled={busy === "save"}
                onClick={close}
              >
                닫기
              </button>
              <button
                type="submit"
                className="button primary"
                disabled={!draft || !!busy}
              >
                {busy === "save" ? "저장 중…" : "설정 저장"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}

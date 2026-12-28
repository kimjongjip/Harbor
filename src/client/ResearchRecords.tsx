import { useState } from "react";
import type { AppState } from "../shared/types";
import { researchStatusLabel } from "../shared/research";
import { api } from "./api";
import { Modal } from "./Dialogs";

export function DeleteResearchDialog({
  state,
  ids,
  onClose,
  onRemoved,
}: {
  state: AppState;
  ids: string[];
  onClose(): void;
  onRemoved(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const labs = (state.researchLabs || []).filter((lab) => ids.includes(lab.id));
  const liveWork = labs.flatMap((lab) =>
    lab.works
      .filter((work) => {
        const owner = lab.participants[work.participant];
        return (
          work.status === "running" &&
          state.terminals.some(
            (terminal) => terminal.id === owner?.terminalId && !terminal.exited,
          )
        );
      })
      .map((work) => `${lab.title} · ${work.title}`),
  );
  return (
    <Modal
      title="공동 작업 기록 삭제"
      onClose={() => !busy && onClose()}
    >
      <div className="research-records-dialog">
        <ul className="research-records-targets">
          {labs.map((lab) => (
            <li key={lab.id}>
              <b>{lab.title}</b>
              <small>{researchStatusLabel[lab.status]}</small>
            </li>
          ))}
        </ul>
        <p>
          계획·토론·실험 기록과 주고받은 메시지를 삭제합니다. 되돌릴 수 없습니다.
          터미널, AI 대화, 프로젝트 파일은 그대로 둡니다.
        </p>
        {labs.some(
          (lab) => lab.status !== "completed" && lab.status !== "preparing",
        ) && (
          <p className="research-attention">
            이미 보낸 과제와 실행 중인 명령은 멈추지 않습니다. 필요하면 터미널에서
            멈추세요.
          </p>
        )}
        {!!liveWork.length && (
          <div className="research-attention" role="alert">
            <b>실행 중인 작업이 있습니다.</b>
            <ul>
              {liveWork.map((title, index) => (
                <li key={index}>{title}</li>
              ))}
            </ul>
            작업을 끝내거나 그 터미널을 닫은 뒤 삭제하세요.
          </div>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="research-records-actions">
          <button disabled={busy} onClick={onClose}>
            취소
          </button>
          <button
            className="danger"
            disabled={busy || !!liveWork.length}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await api("/research", { ids }, "DELETE");
                onRemoved();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy
              ? "삭제 중…"
              : ids.length > 1
                ? "전체 기록 삭제"
                : "기록 삭제"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

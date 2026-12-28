import { useEffect, useState } from "react";
import type { AppState } from "../shared/types";
import type { ResearchLabView } from "../shared/research";
import { insertTerminalDraft } from "./terminalDraft";
import { writeLocalClipboard } from "./terminalSelection";

/** What waits for an AI that takes nothing by itself. */
export function ResearchReceive({
  lab,
  participant: p,
  state,
  onOpen,
}: {
  lab: ResearchLabView;
  participant: ResearchLabView["participants"][number];
  state: AppState;
  onOpen(id: string): void;
}) {
  const [notice, setNotice] = useState("");
  const [inserted, setInserted] = useState("");
  const pending = (state.mailbox || []).filter(
    (m) =>
      m.recipient.terminalId === p.terminalId &&
      m.recipient.sessionId === p.sessionId &&
      (m.research?.labId === lab.id || m.labId === lab.id) &&
      !m.consumedAt,
  );
  const key = pending
    .map((m) => m.id)
    .sort()
    .join(",");
  const prompt = `Harbor 공동 작업 ${JSON.stringify(lab.id)}의 harbor_lab_context와 harbor_inbox를 확인하고 현재 배정과 받은 질문을 처리해줘. 같은 대화에서 이어가고 네이티브 실행 승인은 유지해줘.`;
  useEffect(() => {
    setNotice("");
    setInserted("");
  }, [lab.id, p.sessionId]);
  // One that works takes it with its next step.
  const comesByItself = p.connection === "boundary" && p.activity === "working";
  if (
    !pending.length ||
    !["running", "connecting"].includes(lab.status) ||
    comesByItself
  )
    return null;
  return (
    <div className="research-attention" role="status">
      <b>{p.name}</b>
      <p>터미널 입력칸에 확인 요청을 넣고 Enter로 보내야 받습니다.</p>
      <div className="research-controls">
        <button
          type="button"
          disabled={
            p.activity === "working" || !p.sessionId || inserted === key
          }
          onClick={async () => {
            try {
              onOpen(p.terminalId);
              await new Promise<void>((done) =>
                requestAnimationFrame(() => done()),
              );
              insertTerminalDraft({
                terminalId: p.terminalId,
                sessionId: p.sessionId || "",
                text: prompt,
              });
              setInserted(key);
              setNotice("");
            } catch (e) {
              setNotice(
                `${(e as Error).message} ‘확인 요청 복사’로 직접 붙여넣을 수 있습니다.`,
              );
            }
          }}
        >
          {inserted === key
            ? "입력에 추가됨 · Enter로 전송"
            : "받은 과제 확인 요청"}
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              await writeLocalClipboard(prompt);
              setNotice("복사했습니다.");
            } catch (e) {
              setNotice((e as Error).message);
            }
          }}
        >
          확인 요청 복사
        </button>
      </div>
      {notice && <p>{notice}</p>}
      <button type="button" onClick={() => onOpen(p.terminalId)}>
        터미널 열기
      </button>
    </div>
  );
}

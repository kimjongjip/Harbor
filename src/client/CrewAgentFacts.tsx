import { memo } from "react";
import type {
  TerminalAgent,
  TerminalAgentState,
} from "../shared/terminal-agents";
import { compactTokens } from "../shared/terminal-usage";
import { modelName } from "./team-words";

export const crewStatus: Record<TerminalAgentState, string> = {
  working: "작업 중",
  waiting: "입력 대기",
  idle: "대기",
  completed: "완료",
  failed: "실패",
  stopped: "중단",
  unknown: "",
};
const tools: Record<string, string> = {
  Read: "파일 읽기",
  Edit: "파일 수정",
  Write: "파일 쓰기",
  Bash: "명령 실행",
  Grep: "코드 검색",
  Glob: "파일 검색",
  WebSearch: "자료 검색",
  WebFetch: "웹 문서 읽기",
};
/** What a helper does at this moment, else its state. The internal name of any
 * other tool says nothing. */
export const crewWord = ({ state, activity = "" }: TerminalAgent) =>
  (state === "working" &&
    (tools[activity] || (/[가-힣]/.test(activity) && activity))) ||
  crewStatus[state];

/** "Opus 5.6", without the mark of a longer context ("[1m]"). */
export const crewModel = (id: string) => modelName(id).replace(/\[\w+\]$/, "");

/** Model, time and tokens in one line. What is not known is left out. */
export const CrewAgentFacts = memo(function CrewAgentFacts({
  agent: { model, tokens, workedMs, workingSince },
  sampledAt,
}: {
  agent: TerminalAgent;
  sampledAt?: number;
}) {
  const running =
    sampledAt && workingSince !== undefined ? Math.max(0, sampledAt - workingSince) : 0;
  const seconds = Math.floor(((workedMs || 0) + running) / 1000);
  if (!model && !seconds && !tokens) return null;
  const parts = [
    ["입력", tokens?.input],
    ["출력", tokens?.output],
    ["캐시", tokens?.cached],
  ] as const;
  return (
    <div className="crew-agent-facts">
      {model && (
        <span className="crew-agent-model" title={model}>
          {crewModel(model)}
        </span>
      )}
      {seconds > 0 && (
        <span className="crew-agent-time">
          {seconds >= 60 && `${Math.floor(seconds / 60)}분 `}
          {seconds % 60}초
        </span>
      )}
      {tokens && (
        <span
          className="crew-agent-tokens"
          title={
            parts
              .flatMap(([name, count]) =>
                count === undefined ? [] : `${name} ${count.toLocaleString()}`,
              )
              .join(", ") || undefined
          }
        >
          {compactTokens(tokens.total)} 토큰
        </span>
      )}
    </div>
  );
});

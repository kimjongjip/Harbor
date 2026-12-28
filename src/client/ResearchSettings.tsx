import { useEffect, useId, useState } from "react";
import { debateEffortLabel } from "../shared/debate";
import {
  codexModelId,
  researchEffortLabel,
  researchEffortsFor,
} from "../shared/research";
import type {
  ResearchAgentSettings,
  ResearchEffort,
  ResearchModel,
} from "../shared/research";
import { api } from "./api";
import { modelName } from "./team-words";

/** What Harbor started an AI with: "Opus 5.6 · 높음", "높음" or nothing. */
export const settingsLine = (settings?: ResearchAgentSettings) =>
  settings
    ? [
        settings.model && modelName(settings.model),
        debateEffortLabel[settings.effort],
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
const effortName = (effort: ResearchEffort) =>
  debateEffortLabel[effort] || researchEffortLabel[effort];

export function ResearchSettingsFields({
  kind,
  hostId,
  label,
  model,
  effort,
  onModel,
  onEffort,
}: {
  kind: import("../shared/agent-provider.js").AgentProvider;
  hostId: string;
  label: string;
  model: string;
  effort: ResearchEffort;
  onModel(value: string): void;
  onEffort(value: ResearchEffort): void;
}) {
  const id = useId();
  const [catalog, setCatalog] = useState<{
    hostId: string;
    data?: ResearchModel[];
    error?: string;
  }>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (kind !== "codex" || !hostId) return;
    let active = true;
    setCatalog({ hostId });
    void api<{ data: ResearchModel[] }>(
      `/hosts/${encodeURIComponent(hostId)}/research-models`,
      undefined,
      "GET",
    )
      .then((result) => {
        if (!Array.isArray(result.data))
          throw new Error("모델 목록을 읽을 수 없습니다.");
        if (active) setCatalog({ hostId, data: result.data });
      })
      .catch(() => {
        if (active)
          setCatalog({
            hostId,
            error:
              "모델 목록을 확인하지 못했습니다. 해당 서버의 CLI 로그인·연결을 확인하세요.",
          });
      });
    return () => {
      active = false;
    };
  }, [kind, hostId, refresh]);
  const models = catalog?.hostId === hostId ? catalog.data : undefined;
  const selected = model.trim()
    ? models?.find(
        (m) => m.id.toLowerCase() === codexModelId(model).toLowerCase(),
      )
    : models?.find((m) => m.isDefault);
  const levels =
    kind === "codex" && selected?.efforts
      ? ["default" as const, ...selected.efforts]
      : researchEffortsFor(kind);
  return (
    <fieldset className="research-agent-settings">
      <legend>{label} 설정</legend>
      <label>
        모델
        <input
          aria-label={`${label} 모델`}
          value={model}
          maxLength={150}
          placeholder="CLI 기본 모델"
          list={id}
          onChange={(e) => onModel(e.target.value)}
          onBlur={() => {
            if (kind === "codex" && model.trim()) onModel(codexModelId(model));
          }}
        />
      </label>
      {kind === "claude" && (
        <datalist id={id}>
          <option value="opus" />
          <option value="sonnet" />
          <option value="haiku" />
          <option value="fable" />
        </datalist>
      )}
      {kind === "codex" && (
        <>
          <datalist id={id}>
            {models?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.isDefault ? " · 기본" : ""}
              </option>
            ))}
          </datalist>
          {catalog?.hostId === hostId && catalog.error && (
            <p role="status">{catalog.error}</p>
          )}
          <button type="button" onClick={() => setRefresh((v) => v + 1)}>
            모델 목록 새로고침
          </button>
          {models && model.trim() && !selected && (
            <p role="alert">모델 목록에 없는 ID입니다. 목록에서 선택하세요.</p>
          )}
        </>
      )}
      <label>
        effort
        <select
          aria-label={`${label} effort`}
          value={effort}
          onChange={(e) => onEffort(e.target.value as ResearchEffort)}
        >
          {!levels.includes(effort) && (
            <option value={effort}>{effortName(effort)} (지원하지 않음)</option>
          )}
          {levels.map((level) => (
            <option key={level} value={level}>
              {effortName(level)}
            </option>
          ))}
        </select>
      </label>
      {kind === "codex" && selected?.efforts && !levels.includes(effort) && (
        <p role="alert">
          이 모델이 지원하지 않는 effort입니다. 다른 값을 선택하세요.
        </p>
      )}
    </fieldset>
  );
}

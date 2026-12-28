import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { api } from "./api";
import { providerName, type AgentProvider } from "../shared/agent-provider";
import { debateEffortLabel, debateEfforts, type DebateCatalog } from "../shared/debate";
import "./agent-picker.css";

const catalogs = new Map<string, { at: number; pending: Promise<DebateCatalog> }>();
/** The models an account on one server can use. Asked for again after ten
 * minutes, as the server does: an updated CLI may bring new ones. */
export function useCatalog(hostId: string, provider: AgentProvider) {
  const [state, setState] = useState<{
    key: string;
    catalog?: DebateCatalog;
    error?: string;
  }>();
  const [refresh, setRefresh] = useState(0);
  const key = hostId + "\0" + provider;
  useEffect(() => {
    if (!hostId) return;
    let active = true;
    const known = catalogs.get(key);
    let pending = known && Date.now() - known.at < 600_000 ? known.pending : undefined;
    if (!pending || refresh) {
      pending = api<{ catalog: DebateCatalog }>(
        `/hosts/${encodeURIComponent(hostId)}/debate-models?provider=${provider}${refresh ? "&refresh=1" : ""}`,
        undefined,
        "GET",
      ).then((r) => r.catalog);
      catalogs.set(key, { at: Date.now(), pending });
      pending.catch(() => catalogs.delete(key));
    }
    setState({ key });
    pending.then(
      (catalog) => active && setState({ key, catalog }),
      (error) => active && setState({ key, error: (error as Error)?.message || String(error) }),
    );
    return () => {
      active = false;
    };
  }, [key, refresh]);
  return {
    catalog: state?.key === key ? state.catalog : undefined,
    error: state?.key === key ? state.error : undefined,
    reload: () => setRefresh((n) => n + 1),
  };
}

export type AgentChoice = {
  provider: AgentProvider;
  /** Unset: what the CLI takes by itself. */
  model?: string;
  effort?: string;
};
export const agentProviders: readonly AgentProvider[] = ["claude", "codex", "antigravity"];

const effortName = (effort: string) => debateEffortLabel[effort] || effort;
/** No model has a name with spaces. */
const BY_HAND = "by hand";

/** Which AI, which model, how much effort. `compact` is one row without
 * labels, for lists that have a heading for each column. */
export function AgentPicker({
  hostId,
  value,
  onChange,
  compact = false,
  providers = agentProviders,
  disabled = false,
  label = "",
}: {
  hostId: string;
  value: AgentChoice;
  onChange(value: AgentChoice): void;
  compact?: boolean;
  /** The AIs this server can run. */
  providers?: readonly AgentProvider[];
  disabled?: boolean;
  /** Whose AI it is, when a page has several of these. */
  label?: string;
}) {
  const { provider, model = "", effort = "" } = value;
  const { catalog, error, reload } = useCatalog(hostId, provider);
  const [byHand, setByHand] = useState(false);
  useEffect(() => setByHand(false), [hostId, provider]);
  const modelOf = (id: string) => catalog?.models.find((m) => (id ? m.id === id : m.isDefault));
  const effortsOf = (id: string) =>
    modelOf(id)?.efforts ?? catalog?.efforts ?? debateEfforts(provider);
  const standard = modelOf("");
  const efforts = effortsOf(model);
  const usual = modelOf(model)?.defaultEffort;
  const change = (next: AgentChoice) =>
    onChange({
      provider: next.provider,
      ...(next.model ? { model: next.model } : {}),
      ...(next.effort ? { effort: next.effort } : {}),
    });
  const chooseModel = (id: string) =>
    change({ provider, model: id, effort: effortsOf(id).includes(effort) ? effort : "" });
  const name = (part: string) => (label ? `${label} ${part}` : part);
  const failure = error && "모델 목록을 불러오지 못했습니다. 이름을 직접 입력하세요.";
  const field = (title: string, control: ReactNode) =>
    compact ? (
      control
    ) : (
      <div>
        <small>{title}</small>
        {control}
      </div>
    );
  return (
    <div className="agent-picker" data-compact={compact || undefined}>
      {field(
        "AI",
        <FlatSelect
          label={name("AI")}
          value={provider}
          disabled={disabled}
          onChange={(next) => change({ provider: next as AgentProvider })}
        >
          {(providers.includes(provider) ? providers : [provider, ...providers]).map((p) => (
            <option key={p} value={p}>
              {providerName(p)}
            </option>
          ))}
        </FlatSelect>,
      )}
      {field(
        "모델",
        byHand ? (
          <ModelName
            label={name("모델 이름")}
            initial={model}
            onDone={(typed) => {
              setByHand(false);
              if (typed !== undefined) chooseModel(typed);
            }}
          />
        ) : (
          <FlatSelect
            label={name("모델")}
            title={failure || (catalog?.verified ? undefined : catalog?.note)}
            value={model}
            disabled={disabled}
            onChange={(next) => (next === BY_HAND ? setByHand(true) : chooseModel(next))}
          >
            <option value="">{standard ? `기본 (${standard.name})` : "기본 모델"}</option>
            {!catalog && !error && <option disabled>불러오는 중…</option>}
            {model && !modelOf(model) && <option value={model}>{model}</option>}
            {catalog?.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
            <option value={BY_HAND}>직접 입력…</option>
          </FlatSelect>
        ),
      )}
      {field(
        "effort",
        <FlatSelect
          label={name("effort")}
          title={efforts.length ? undefined : "이 모델은 effort를 고를 수 없습니다."}
          value={effort}
          disabled={disabled || (!efforts.length && !effort)}
          onChange={(next) => change({ provider, model, effort: next })}
        >
          <option value="">
            {usual ? `기본 (${effortName(usual)})` : "기본 effort"}
          </option>
          {effort && !efforts.includes(effort) && (
            <option value={effort}>{effortName(effort)}</option>
          )}
          {efforts.map((e) => (
            <option key={e} value={e}>
              {effortName(e)}
            </option>
          ))}
        </FlatSelect>,
      )}
      {!compact && failure && (
        <p role="status" title={error}>
          {failure}
          <button type="button" disabled={disabled} onClick={reload}>
            <RefreshCw size={12} aria-hidden /> 다시 확인
          </button>
        </p>
      )}
    </div>
  );
}

/** A model that is not in the list: Enter or leaving the field takes the
 * name, Esc keeps the model as it was. */
function ModelName({
  label,
  initial,
  onDone,
}: {
  label: string;
  initial: string;
  onDone(name?: string): void;
}) {
  const [name, setName] = useState(initial);
  const over = useRef(false);
  const finish = (value?: string) => {
    if (over.current) return;
    over.current = true;
    onDone(value);
  };
  return (
    <input
      className="flat-input"
      aria-label={label}
      placeholder="모델 이름"
      value={name}
      maxLength={150}
      spellCheck={false}
      // It takes the place of the list the user has just used.
      autoFocus
      onChange={(e) => setName(e.target.value)}
      onBlur={() => finish(name.trim())}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        finish(e.key === "Enter" ? name.trim() : undefined);
      }}
    />
  );
}

/** The browser's own list with nothing around it but a line below. */
export function FlatSelect({
  label,
  title,
  value,
  disabled,
  onChange,
  children,
}: {
  label: string;
  title?: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
  children: ReactNode;
}) {
  return (
    <span className="flat-select">
      <select
        aria-label={label}
        title={title}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
      <ChevronDown size={14} aria-hidden />
    </span>
  );
}

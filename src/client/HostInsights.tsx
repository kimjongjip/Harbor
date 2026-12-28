import { memo, useEffect, useState } from "react";
import { Activity, ChevronDown, Coffee, Cpu, RefreshCw } from "lucide-react";
import { api } from "./api";
import { when } from "./when";
import type {
  AccountQuota,
  CodexContextSettings as ContextSettings,
  TerminalWorkSnapshot,
} from "../shared/host-insights";
import "./host-insights.css";

/** Polling lives here, never in App/TerminalPane, so telemetry cannot invalidate input. */
function usePoll<T>(
  path: string | undefined,
  interval: number,
  forceRefresh = false,
) {
  const [value, setValue] = useState<{ path: string; data: T }>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === path)
        setRefresh((n) => n + 1);
    };
    window.addEventListener("harbor:context-settings-changed", changed);
    return () =>
      window.removeEventListener("harbor:context-settings-changed", changed);
  }, [path]);
  useEffect(() => {
    if (!path) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    const read = async (manual = false) => {
      if (disposed) return;
      if (document.visibilityState !== "hidden") {
        controller = new AbortController();
        const timeout = setTimeout(() => controller?.abort(), 30000);
        try {
          const url = manual && forceRefresh ? `${path}?refresh=1` : path;
          const data = await api<T>(url, undefined, "GET", controller.signal);
          if (!disposed) {
            setValue({ path, data });
            setError("");
          }
        } catch {
          if (!disposed)
            setError(
              "불러오지 못했습니다. 서버 연결을 확인하세요.",
            );
        } finally {
          clearTimeout(timeout);
        }
      }
      if (!disposed) timer = setTimeout(() => void read(), interval);
    };
    void read(refresh > 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [path, interval, refresh, forceRefresh]);
  return {
    data: value && value.path === path ? value.data : undefined,
    error,
    refresh: () => setRefresh((n) => n + 1),
  };
}
const tokens = (n: number) =>
  n >= 1000000
    ? `${(n / 1000000).toFixed(2)}M`
    : `${(n / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })}k`;
/** Of Claude the weekly limits, that of Fable last. */
function displayedWindows({ provider, windows }: AccountQuota) {
  if (provider !== "claude") return windows;
  return ["7일 한도", "7일 Fable 한도"].flatMap(
    (label) => windows.find((w) => w.label === label) ?? [],
  );
}
/** A limit resets within days, so the year says nothing. */
const resetTime = (at: number) => when(at).replace(/^\d+년 /, "");
function AccountQuotaRow({ account }: { account: AccountQuota }) {
  const name = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" }[account.provider];
  const windows = displayedWindows(account);
  if (!windows.length && !account.error) return null;
  const measured = `${account.stale ? "이전 수치, " : ""}${when(account.updatedAt)} 기준`;
  return <article className="account-quota" aria-label={name}>
    <strong className="quota-provider" title={[account.account, account.plan, measured].filter(Boolean).join("\n")}>{name}</strong>
    {windows.length > 0 && <div className="quota-limits">
      {windows.map((w,i) => <div className="quota-window" key={w.label+i}>
        <div><span title={w.label}>{w.label.replace(/^codex\s+/i, "").replace(/ 한도$/, "").replace("7일 Fable","Fable")}</span>
          <b>{Math.round(w.remaining)}%</b></div>
        <progress aria-label={w.label+" 남은 비율"} max={100} value={w.remaining} className={w.remaining<10?"critical":w.remaining<30?"low":undefined}/>
        {w.resetsAt && <small className="quota-reset">{resetTime(w.resetsAt)} 초기화</small>}
      </div>)}
    </div>}
    {account.error && <p className="insights-warning">{account.error}</p>}
  </article>;
}
export const AccountUsagePanel = memo(function AccountUsagePanel({
  hostId,
  hostName,
}: {
  hostId?: string;
  hostName?: string;
}) {
  const [open, setOpen] = useState(true);
  const { data, error, refresh } = usePoll<{ accounts: AccountQuota[] }>(
    hostId && open
      ? `/hosts/${encodeURIComponent(hostId)}/account-usage`
      : undefined,
    120000,
    true,
  );
  const agy = usePoll<AccountQuota>(hostId && open ? `/hosts/${encodeURIComponent(hostId)}/antigravity-quota` : undefined,600000,true);
  const accounts = [...(Array.isArray(data?.accounts) ? data.accounts : []), ...(agy.data?.provider==="antigravity" ? [agy.data] : [])];
  if (!hostId || (data && !Array.isArray(data.accounts))) return null;
  return (
    <section className="account-usage-panel" aria-label="AI 남은 한도">
      <header>
        <button
          className="insights-heading"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          <ChevronDown size={14} /> AI 남은 한도
        </button>
        <small className="quota-server" title={hostName}>{hostName}</small>
        <button
          className="icon-button"
          title="사용 한도 새로고침"
          onClick={() => { refresh(); agy.refresh(); }}
        >
          <RefreshCw size={13} />
        </button>
      </header>
      {open && (
        <>
          {error && <p role="status">{error}</p>}
          {!data && !error && <p>불러오는 중…</p>}
          <div className="quota-accounts">
            {accounts.map(account => <AccountQuotaRow key={account.provider} account={account}/>)}
          </div>
        </>
      )}
    </section>
  );
});

export function CodexContextSettings({
  hostId,
  compact = false,
}: {
  hostId: string;
  compact?: boolean;
}) {
  const path = `/hosts/${encodeURIComponent(hostId)}/codex-context`;
  const { data, error } = usePoll<ContextSettings>(path, 300000);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const configure = async (action: "expand" | "compact") => {
    setBusy(true);
    setMessage("");
    try {
      await api(path, { action });
      window.dispatchEvent(
        new CustomEvent("harbor:context-settings-changed", { detail: path }),
      );
      setMessage("저장했습니다. 다음 Codex 실행부터 적용됩니다.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={`codex-context-settings${compact ? " compact" : ""}`}>
      <h3>Codex 컨텍스트</h3>
      <p title={data?.profile && `프로필 ${data.profile}`}>
        {data
          ? `${data.model}${data.current ? ` · ${tokens(data.current)}` : ""}`
          : error || "불러오는 중…"}
      </p>
      <div className="insights-actions">
        <button
          disabled={busy || !data?.maximum || data.customProvider}
          onClick={() => configure("expand")}
        >
          컨텍스트 최대 확장{data?.maximum ? ` · ${tokens(data.maximum)}` : ""}
        </button>
      </div>
      {!compact && (
        <details className="context-advanced">
          <summary>압축 기준</summary>
          <button
            disabled={busy || !data?.current || data.customProvider}
            onClick={() => configure("compact")}
          >
            사용량 기준 압축 설정
          </button>
          <p>
            토큰 90% 또는 답변 완료 후 85%에서 압축합니다. 유휴 시간 기준은
            아닙니다.
          </p>
          {data && (
            <p>
              {data.usable != null
                ? `CLI 사용 가능 한도: ${tokens(data.usable)} (${data.usablePercent}%). `
                : ""}
              현재 압축 기준:{" "}
              {data.compactAt ? tokens(data.compactAt) : "모델 기본값"} · 답변
              후 압축:{" "}
              {data.postTurnPercent ? `${data.postTurnPercent}%` : "CLI 기본값"}
              .
            </p>
          )}
        </details>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

/** Config is the next-launch default; never replace the running CLI's actual limit. */
export function CodexSessionContext({
  hostId,
  model,
  sessionWindow,
  active,
}: {
  hostId: string;
  model?: string;
  sessionWindow: number | null;
  active: boolean;
}) {
  const { data } = usePoll<ContextSettings>(
    active ? `/hosts/${encodeURIComponent(hostId)}/codex-context` : undefined,
    60000,
  );
  if (
    !data ||
    data.customProvider ||
    !data.current ||
    (model && data.model !== model) ||
    sessionWindow == null ||
    sessionWindow === data.current ||
    sessionWindow === data.usable
  )
    return null;
  return (
    <p
      className="codex-session-context"
      role="status"
      title="Codex를 정상 종료한 뒤 같은 대화를 재개하고 다음 응답에서 한도를 확인하세요."
    >
      다음 실행부터 {tokens(data.current)}
      {data.usable != null && ` (사용 가능 ${tokens(data.usable)})`}
    </p>
  );
}

export const TerminalWorkList = memo(function TerminalWorkList({
  terminalId,
  active,
}: {
  terminalId: string;
  active: boolean;
}) {
  const { data, error } = usePoll<TerminalWorkSnapshot>(
    active ? `/terminals/${encodeURIComponent(terminalId)}/work` : undefined,
    10000,
  );
  const labels = {
    gpu: "GPU 작업",
    simulator: "시뮬레이터",
    monitor: "모니터링",
    background: "백그라운드",
  };
  const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  const failure = error || data?.error;
  if (!jobs.length && !failure) return null;
  return (
    <section className="terminal-work-list" aria-label="백그라운드 작업">
      <h4>
        <Activity size={14} /> 백그라운드 작업
      </h4>
      {failure && <p className="insights-warning">{failure}</p>}
      {jobs.map((job) => (
        <article key={job.id} className={job.state === "ended" ? "ended" : ""}>
          {job.state === "running" ? (
            <Cpu size={18} className="work-pulse" role="img" aria-label="실행 중" />
          ) : (
            <Coffee size={18} />
          )}
          <div>
            <b title={`${job.task}, PID ${job.pid}`}>{job.task}</b>
            <small>
              {labels[job.kind]}
              {job.state === "ended"
                ? " · 종료"
                : job.memoryMiB !== undefined &&
                  ` · ${job.memoryMiB.toLocaleString()} MiB`}
            </small>
          </div>
        </article>
      ))}
    </section>
  );
});

import type { Terminal } from "@xterm/xterm";
import { terminalModelFooter } from "../shared/terminal-model-footer";
import { providerName as agentLabel } from "../shared/agent-provider";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api, ApiError } from "./api";
import { TerminalPanelResize } from "./TerminalPanelResize";
import { crewModel } from "./CrewAgentFacts";
import { TerminalCrew } from "./TerminalCrew";
import { TerminalSideShell } from "./TerminalSideShell";
import { TerminalWorkList, CodexSessionContext } from "./HostInsights";
import {
  claudeUsageSnapshot,
  mergeClaudeUsage,
  compactTokens,
  type TerminalUsage,
  type TerminalUsageResponse,
} from "../shared/terminal-usage";
import { nativeCrewFooter, type NativeCrewFooter } from "./native-crew-footer";
import type { CrewPose } from "./crew-poses";
import { screenPose } from "./crew-screen";
import type { LiveDrafts } from "./live-drafts";
import { clock, when } from "./when";
import { tabKeys, tabStop } from "./tab-keys";

interface Props {
  onRosterShown?(key: string | undefined): void;
  terminal?:Terminal|null;
  /** What Claude writes at this moment. */
  drafts?: LiveDrafts;
  terminalId: string;
  /** The AI terminal's folder, where its side shell starts. */
  cwd?: string;
  hostId?: string;
  provider: import("../shared/agent-provider").AgentProvider;
  sessionId?: string;
  active: boolean;
  visible?: boolean;
  working: boolean;
  waiting?: boolean;
  /** It waits for another session's answer. */
  talking?: boolean;
  /** When its last work ended, and how when it did not end well. */
  restsSince?: number;
  restsAfter?: "failed" | "stopped";
}

/** Own state only: a usage tick never invalidates TerminalPane or its transcript. */
export const TerminalUsageBar = memo(function TerminalUsageBar({
  terminalId,
  cwd = "~",
  onRosterShown,
  terminal,
  drafts,
  hostId,
  provider,
  sessionId,
  active: terminalActive,
  visible = true,
  working,
  waiting = false,
  talking = false,
  restsSince,
  restsAfter,
}: Props) {
  const mobileQuery = "(max-width: 760px), (hover: none) and (pointer: coarse)";
  const [mobile, setMobile] = useState(() => matchMedia(mobileQuery).matches);
  useEffect(() => {
    const media = matchMedia(mobileQuery);
    const changed = () => setMobile(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  const shown = visible && !mobile;
  const active = terminalActive && shown;
  const [collapsed, setCollapsed] = useState(false);
  // The status view, or a plain shell on the same server. The shell stays
  // mounted once opened so its screen and connection survive switching.
  const [view, setView] = useState<"status" | "shell">("status");
  const [shellFocus, setShellFocus] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const scope = `${terminalId}:${provider}:${sessionId || ""}`;
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    usage: TerminalUsage | null;
    unavailable?: boolean;
  }>();
  const current = snapshot?.scope === scope ? snapshot : undefined;
  const [roster, setRoster] = useState<{scope: string; value: NativeCrewFooter}>();
  const nativeCrew = active && !collapsed && roster?.scope === scope ? roster.value : undefined;
  useEffect(() => {
    onRosterShown?.(nativeCrew?.key);
    return () => onRosterShown?.(undefined);
  }, [onRosterShown, nativeCrew?.key]);
  const [doing, setDoing] = useState<CrewPose>();
  // What it did in one turn says nothing about the next.
  if (!working && doing) setDoing(undefined);
  const works = useRef(working);
  const look = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    works.current = working;
    if (working) look.current?.();
  }, [working]);
  const [footer,setFooter]=useState<{scope:string;model:string;effort?:string}>();
  useEffect(()=>{
    if(!terminal || !active || collapsed)return;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let lastRosterAt = 0;
    const read=()=>{
      timer=undefined;
      const b=terminal.buffer.active,lines:string[]=[],first=Math.max(b.baseY,b.baseY+terminal.rows-64);
      for(let row=first;row<Math.min(b.length,b.baseY+terminal.rows);row++)
        lines.push(b.getLine(row)?.translateToString(true) || "");
      const crew = nativeCrewFooter(provider, lines);
      if (crew) {
        lastRosterAt = performance.now();
        setRoster(old => old?.scope === scope && JSON.stringify(old.value) === JSON.stringify(crew) ? old : {scope, value:crew});
      } else if (lastRosterAt && performance.now() - lastRosterAt < 800) {
        timer = setTimeout(read, 800 - (performance.now() - lastRosterAt));
      } else {
        setRoster(undefined);
      }
      if (works.current) {
        // Claude's screen on Windows has a text only when all of it is written.
        const draft = drafts?.list().at(-1);
        const pose = draft && !draft.done && Date.now() - draft.at < 2000
          ? "type"
          : screenPose(provider, lines, row => !b.getLine(first + row)?.getCell(0)?.isBgDefault());
        if (pose) setDoing(pose);
      }
      const value=terminalModelFooter(provider,lines.slice(-12));
      if(value)setFooter(old=>old?.scope===scope && old.model===value.model && old.effort===value.effort ? old : {scope,...value});
    };
    const schedule=()=>{if(!timer)timer=setTimeout(read,300);};
    look.current=schedule;
    read();
    const sub=terminal.onWriteParsed(schedule),resize=terminal.onResize(schedule);
    return ()=>{look.current=undefined;sub.dispose();resize.dispose();clearTimeout(timer);};
  },[terminal,drafts,scope,active,collapsed,provider]);
  const nativeFooter=footer?.scope===scope ? footer : undefined;
  useEffect(() => {
    if (!active || !sessionId) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let unsupported = false;
    const read = async () => {
      if (disposed || unsupported || document.visibilityState === "hidden")
        return;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 15000);
      let delay = working ? 2000 : 5000;
      try {
        const result = await api<TerminalUsageResponse>(
          `/terminals/${encodeURIComponent(terminalId)}/usage?sessionId=${encodeURIComponent(sessionId)}`,
          undefined,
          "GET",
          controller.signal,
        );
        if (!result || !("usage" in result)) {
          unsupported = true;
          if (!disposed) setSnapshot({ scope, usage: null, unavailable: true });
          return;
        }
        if (disposed) return;
        let usage =
          result.usage?.sessionId === sessionId &&
          result.usage.provider === provider
            ? result.usage
            : null;
        // Older running servers cannot receive /claude/usage. Their existing,
        // authenticated file reader can read the tiny native snapshot instead.
        if (
          provider === "claude" &&
          hostId &&
          (!usage ||
            usage.contextWindow === null ||
            usage.costUsd === null ||
            !usage.crew?.detailVersion)
        ) {
          try {
            const path = `~/.cache/harbor/usage/claude-${sessionId}.json`;
            const file = await api<{ kind: string; text?: string }>(
              `/hosts/${encodeURIComponent(hostId)}/files/preview?path=${encodeURIComponent(path)}`,
              undefined,
              "GET",
              controller.signal,
            );
            const native =
              file.kind === "text" && typeof file.text === "string"
                ? claudeUsageSnapshot(file.text, sessionId)
                : null;
            usage = mergeClaudeUsage(usage, native);
            if (
              usage &&
              native?.crew?.detailVersion &&
              !usage.crew?.detailVersion &&
              Date.now() - native.crew.updatedAt < 30000
            )
              usage = { ...usage, crew: native.crew };
          } catch {
            /* Keep the last available reading during reconnect/write. */
          }
        }
        if (disposed) return;
        setSnapshot((previous) => {
          if (
            previous?.scope === scope &&
            previous.usage?.source === "native" &&
            previous.usage.contextWindow !== null &&
            (!usage || usage.contextWindow === null)
          )
            return { ...previous, unavailable: true };
          return previous?.scope === scope &&
            !previous.unavailable &&
            JSON.stringify(previous.usage) === JSON.stringify(usage)
            ? previous
            : { scope, usage };
        });
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        unsupported =
          (error instanceof ApiError && [404, 405].includes(error.status)) ||
          error instanceof SyntaxError;
        delay = 15000;
        setSnapshot((previous) => ({
          scope,
          usage: previous?.scope === scope ? previous.usage : null,
          unavailable: true,
        }));
      } finally {
        clearTimeout(timeout);
        controller = undefined;
        if (!disposed && !unsupported) timer = setTimeout(read, delay);
      }
    };
    const visibility = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") controller?.abort();
      else if (!controller) void read();
    };
    document.addEventListener("visibilitychange", visibility);
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [scope, terminalId, hostId, provider, sessionId, active, working]);
  // Keep cached usage/collapse state while releasing the panel's space, resize
  // observer and Crew animations. The terminal DOM and socket stay mounted.
  if (!shown) return null;
  const usage = current?.usage;
  const percent = usage?.usedPercent ?? null;
  const used = usage?.usedTokens ?? null;
  const limit = usage?.contextWindow ?? null;
  const cost = usage?.costUsd ?? null;
  const older = usage?.metadataUpdatedAt;
  const title = [
    usage && `갱신 ${clock(usage.updatedAt)}`,
    current?.unavailable
      ? "새 값을 받지 못해 마지막 값을 표시합니다."
      : older && `한도와 비용은 ${when(older)}에 잰 값`,
  ]
    .filter(Boolean)
    .join("\n");
  const costTitle = [
    provider === "codex"
      ? "API 단가로 환산한 금액입니다. 구독 청구액이 아닙니다."
      : provider === "antigravity"
        ? "이 대화의 비용입니다."
        : "예상 금액입니다. 실제 청구액과 다를 수 있습니다.",
    older && "이전에 잰 값입니다.",
    ["loading", "partial"].includes(usage?.costStatus || "") &&
      "일부만 더한 값입니다.",
  ]
    .filter(Boolean)
    .join("\n");
  const providerName = agentLabel(provider);
  const model = nativeFooter?.model || usage?.model;
  const effort = nativeFooter?.effort || usage?.effort;
  const tone =
    percent === null
      ? "unknown"
      : percent >= 85
        ? "critical"
        : percent >= 60
          ? "warning"
          : "healthy";
  return (
    <aside
      ref={panel}
      id={panelId}
      className={`terminal-usage${collapsed ? " collapsed" : ""}`}
      data-tone={tone}
      aria-label={`${providerName} 컨텍스트 사용량`}
    >
      <TerminalPanelResize
        key={view}
        panel={panel}
        collapsed={collapsed}
        controls={panelId}
        {...(view === "shell"
          ? { storageKey: "harbor.usagePanelWidth.shell", defaultWidth: 460 }
          : {})}
      />
      <header className="terminal-usage-header">
        {!collapsed && (
          <div
            className="terminal-usage-views"
            role="tablist"
            aria-label="Harbor 패널 보기"
            onKeyDown={tabKeys}
          >
            {([
              ["status", "상태"],
              ["shell", "셸", "이 서버의 셸"],
            ] as const).map(([value, label, title]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={view === value}
                tabIndex={tabStop(view === value)}
                title={title}
                onClick={() => {
                  setView(value);
                  if (value === "shell") setShellFocus((count) => count + 1);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          aria-label={collapsed ? "상태 패널 펼치기" : "상태 패널 접기"}
          title={collapsed ? "상태 패널 펼치기" : "상태 패널 접기"}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
        </button>
      </header>
      {collapsed ? (
        percent !== null && (
          <span className="terminal-usage-compact" title={title}>
            {Math.round(percent)}%
          </span>
        )
      ) : (
        <div className="terminal-usage-scroll terminal-usage-pane" hidden={view !== "status"}>
          <div className="terminal-usage-session">
            <strong>{providerName}</strong>
            {/* Seen only in a window so narrow that the title row has no room for it. */}
            <span className="terminal-usage-state">
              {waiting ? "승인 대기" : working ? "작업 중" : "입력 대기"}
            </span>
            {model && (
              <span title={model}>
                {crewModel(model)}
                {effort && ` · ${effort}`}
              </span>
            )}
          </div>
          {(percent !== null || used !== null) && (
            <section className="terminal-usage-context" title={title}>
              <div className="terminal-usage-heading">
                <span className="terminal-usage-label">컨텍스트</span>
                {used !== null && (
                  <span
                    className="terminal-usage-tokens"
                    title={
                      limit === null
                        ? undefined
                        : `${used.toLocaleString()} / ${limit.toLocaleString()} 토큰`
                    }
                  >
                    {compactTokens(used)}
                    {limit !== null && (
                      <>
                        <span className="terminal-usage-divider">/</span>
                        {compactTokens(limit)}
                      </>
                    )}
                  </span>
                )}
                {percent !== null && (
                  <strong className="terminal-usage-percent">
                    {Math.round(percent)}%
                  </strong>
                )}
              </div>
              {percent !== null && (
                <span
                  className={`terminal-usage-meter ${tone}`}
                  role="progressbar"
                  aria-label="컨텍스트 사용률"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, percent)}
                  aria-valuetext={`${Math.round(percent)}%`}
                >
                  <span style={{ width: `${Math.min(100, percent)}%` }} />
                </span>
              )}
              {tone === "critical" && (
                <p className="terminal-usage-remaining">압축 권장</p>
              )}
              {provider === "codex" && hostId && (
                <CodexSessionContext
                  hostId={hostId}
                  model={usage?.model}
                  sessionWindow={limit}
                  active={active && !collapsed}
                />
              )}
            </section>
          )}
          {cost !== null && (
            <div className="terminal-usage-cost" title={costTitle}>
              <span>비용</span>
              <strong>${cost.toFixed(2)}</strong>
            </div>
          )}
          <TerminalCrew
            key={scope}
            id={terminalId}
            provider={provider}
            state={waiting ? "waiting" : working ? "working" : "idle"}
            doing={doing}
            talking={talking}
            restsSince={restsSince}
            restsAfter={restsAfter}
            active={active}
            crew={usage?.crew}
            nativeCrew={nativeCrew}
            unavailable={current?.unavailable}
          />
          <TerminalWorkList
            terminalId={terminalId}
            active={active && !collapsed}
          />
        </div>
      )}
      {(view === "shell" || shellFocus > 0) && (
        <div
          className="terminal-usage-pane shell"
          hidden={collapsed || view !== "shell"}
        >
          <TerminalSideShell
            parentId={terminalId}
            cwd={cwd}
            shown={active && !collapsed && view === "shell"}
            focusRequest={shellFocus}
          />
        </div>
      )}
    </aside>
  );
});

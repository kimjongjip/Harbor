import { providerName as agentLabel } from "../shared/agent-provider";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Settings2 } from "lucide-react";
import {
  CrewCharacter,
  CrewFace,
  crewCharacters,
  crewCharacterNames,
  crewOf,
  type CrewCharacterKind,
} from "./CrewCharacter";
import { castAgents, type Cast } from "./crew-cast";
import { CrewAgentFacts, crewModel, crewStatus, crewWord } from "./CrewAgentFacts";
import { nativeAgentModels, type NativeCrewFooter } from "./native-crew-footer";
import { CrewDemo } from "./CrewDemo";
import {
  CrewMotion,
  changeCrewAppearance as change,
  useCrewAppearance,
  useCrewClock,
  useCrewMotion,
  useInSight,
  useRestPose,
} from "./crew-motion";
import { statePose, workPose, type CrewPose } from "./crew-poses";
import { tabActivityLabel } from "./terminal-activity";
import { when } from "./when";
import "./terminal-crew.css";
import type {
  TerminalAgentState,
  TerminalCrewSnapshot,
} from "../shared/terminal-agents";

/** The animals of the helpers, kept while the list changes. */
function useCast(now: readonly { id: string; role: string }[]) {
  const [had, keep] = useState<Cast>([]);
  const cast = castAgents(had, now);
  if (cast !== had) keep(cast);
  return cast;
}

/** One of the helpers. What it does in a break changes only this picture. */
const Helper = memo(function Helper({
  id,
  character,
  state,
  activity,
  still,
  active,
}: {
  id: string;
  character: CrewCharacterKind;
  state: TerminalAgentState;
  activity?: string;
  still: boolean;
  /** Its terminal is in front. */
  active: boolean;
}) {
  const rest = useRestPose(id, state === "idle", active && !still);
  return (
    <CrewCharacter
      character={character}
      pose={rest || statePose(state, activity)}
      seed={id}
      still={still}
    />
  );
});

/** The joy about work that was seen to end here. */
const CHEER_MS = 9_000;
/** An error is seen for longer. */
const OOPS_MS = 60_000;
/** A quick step is seen for a moment, however fast the next one comes. */
const STEP_MS = 2_400;
function useStep(pose: CrewPose | undefined) {
  const [step, setStep] = useState({ pose, at: 0 });
  // The first one of a turn is there at once.
  if (step.pose !== pose && !(step.pose && pose)) setStep({ pose, at: performance.now() });
  useEffect(() => {
    if (step.pose === pose) return;
    const left = step.at + STEP_MS - performance.now();
    const timer = setTimeout(() => setStep({ pose, at: performance.now() }), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [pose, step]);
  return step.pose;
}
/** The terminal itself. */
const Main = memo(function Main({
  id,
  name,
  character,
  state,
  doing,
  talking,
  restsSince,
  restsAfter,
  active,
}: {
  id: string;
  name: string;
  character: CrewCharacterKind;
  state: TerminalAgentState;
  doing?: CrewPose;
  talking: boolean;
  restsSince?: number;
  restsAfter?: "failed" | "stopped";
  active: boolean;
}) {
  const talks = talking && state === "idle",
    resting = state === "idle" && !talking;
  // A turn begins with a thought.
  const step = useStep(state === "working" ? doing || "think" : undefined);
  const rest = useRestPose(id, resting, active, restsSince);
  const [last, setLast] = useState({ state, ended: 0 });
  if (last.state !== state)
    setLast({ state, ended: last.state === "working" && state === "idle" ? Date.now() : 0 });
  const first = useCrewClock(active && resting, () => {
    // Without a time nobody has seen how it ended.
    if (!resting || !restsSince || restsAfter === "stopped") return undefined;
    if (restsAfter) return Date.now() - restsSince < OOPS_MS ? "oops" : undefined;
    return Date.now() - last.ended < CHEER_MS ? "cheer" : undefined;
  });
  // The day belongs to it from the next one on.
  const since = useCrewClock(active && resting, () =>
    resting && restsSince ? `${when(restsSince)}부터 쉬는 중` : undefined,
  );
  const pose = first || rest || (talks ? "talk" : step || statePose(state));
  return (
    <div
      className="crew-main"
      data-state={state}
      role="img"
      aria-label={`${name} ${talks ? tabActivityLabel.talking : crewStatus[state]}`.trim()}
      title={since}
    >
      <div className="crew-stage">
        <CrewCharacter character={character} pose={pose} seed={id} />
      </div>
    </div>
  );
});

export const TerminalCrew = memo(function TerminalCrew({
  id = "",
  provider,
  state,
  doing,
  talking = false,
  restsSince,
  restsAfter,
  active,
  crew,
  nativeCrew,
  unavailable = false,
}: {
  /** Of the terminal. */
  id?: string;
  provider: import("../shared/agent-provider").AgentProvider;
  state: TerminalAgentState;
  /** What its screen shows it doing. */
  doing?: CrewPose;
  /** It waits for another session's answer. */
  talking?: boolean;
  /** When its last work ended, and how when it did not end well. */
  restsSince?: number;
  restsAfter?: "failed" | "stopped";
  active: boolean;
  crew?: TerminalCrewSnapshot;
  nativeCrew?: NativeCrewFooter;
  unavailable?: boolean;
}) {
  const preferences = useCrewAppearance();
  const [settings, setSettings] = useState(false);
  const [demo, setDemo] = useState(false);
  const closeDemo = useCallback(() => setDemo(false), []);
  useEffect(() => {
    if (!active) setDemo(false);
  }, [active]);
  const place = useRef<HTMLElement>(null);
  const moves = useCrewMotion(useInSight(place) && active);
  const settingsId = useId();
  const character =
    preferences.character === "auto" ? crewOf[provider] : preferences.character;
  const agents = crew?.agents || [];
  const nativeModels = nativeAgentModels(nativeCrew?.agents || [], crew?.source === "native" && !unavailable ? agents : []);
  // Codex delivers state transitions; Claude sends a periodic native snapshot.
  const live =
    !unavailable &&
    crew?.source === "native" &&
    (provider === "codex" || Date.now() - crew.updatedAt < 30000);
  const previous = useRef({
    live: false,
    states: new Map<string, TerminalAgentState>(),
  });
  const [celebrations, setCelebrations] = useState<Record<string, number>>({});
  useEffect(() => {
    const now = Date.now(),
      current = crew?.agents || [];
    const completed = previous.current.live
      ? current.filter(
          (agent) =>
            agent.state === "completed" &&
            ["working", "waiting", "idle"].includes(
              previous.current.states.get(agent.id) || "",
            ),
        )
      : [];
    previous.current = {
      live: active && !!live,
      states: new Map(current.map((agent) => [agent.id, agent.state])),
    };
    setCelebrations((existing) => {
      const next: Record<string, number> = {};
      if (active && live) {
        for (const agent of current)
          if (agent.state === "completed" && existing[agent.id] > now)
            next[agent.id] = existing[agent.id];
        for (const agent of completed) next[agent.id] = now + 12000;
      }
      return JSON.stringify(existing) === JSON.stringify(next)
        ? existing
        : next;
    });
  }, [crew, active, live]);
  useEffect(() => {
    const deadlines = Object.values(celebrations);
    if (!active || !deadlines.length) return;
    const timer = setTimeout(
      () =>
        setCelebrations((current) =>
          Object.fromEntries(
            Object.entries(current).filter(([, until]) => until > Date.now()),
          ),
        ),
      Math.max(1, Math.min(...deadlines) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [celebrations, active]);
  const onStage = (agent: (typeof agents)[number]) =>
    ["working", "waiting", "idle"].includes(agent.state) ||
    (live && !!celebrations[agent.id]);
  const running = agents.filter(onStage),
    finished = agents.filter((agent) => !onStage(agent));
  const cast = useCast(agents.map(({ id }) => ({ id, role: id })));
  const nativeRows = useMemo(
    () =>
      (nativeCrew?.agents || []).map((agent) => ({
        ...agent,
        id: agent.name + "\n" + agent.task,
        role: agent.name,
      })),
    [nativeCrew],
  );
  const nativeCast = useCast(nativeRows);
  const animal = (one: Cast[number] | undefined) =>
    preferences.character === "auto" && one ? one.kind : character;
  // A row of Claude's own list that found no model: the title has them all.
  const models = nativeModels.some((model) => !model)
    ? agents
        .filter((agent) => agent.state === "working" && agent.model)
        .map((agent) => `${agent.task || agent.name}: ${crewModel(agent.model!)}`)
        .join("\n")
    : "";
  const past = live ? undefined : "마지막으로 확인한 상태입니다.";
  const row = (agent: (typeof agents)[number]) => {
    const word = crewWord(agent);
    return (
      <div
        className="crew-agent"
        key={agent.id}
        data-state={agent.state}
        data-agent-id={agent.id}
        data-recent-completion={!!celebrations[agent.id] || undefined}
      >
        <Helper
          id={agent.id}
          character={animal(cast.find((one) => one.id === agent.id))}
          state={agent.state}
          activity={agent.activity || agent.task}
          still={!live || !onStage(agent)}
          active={active}
        />
        <div className="crew-agent-name">
          <strong
            className="crew-agent-title"
            title={agent.task && `${agent.task}\n${agent.name}`}
          >
            {agent.task || agent.name}
          </strong>
          {word && <span className="crew-state">{word}</span>}
          <CrewAgentFacts agent={agent} sampledAt={crew?.source === "native" && live ? Date.now() : crew?.updatedAt} />
        </div>
      </div>
    );
  };
  return (
    <CrewMotion.Provider value={moves}>
      <section
        ref={place}
        className="terminal-crew"
        aria-label="에이전트 활동"
        data-motion={moves ? "on" : "off"}
        style={{ "--crew-scale": preferences.scale / 100 } as CSSProperties}
      >
        <div className="crew-heading">
          <span>에이전트</span>
          <button
            type="button"
            aria-label="캐릭터 설정"
            aria-expanded={settings}
            aria-controls={settingsId}
            title="캐릭터 설정"
            onClick={() => setSettings((value) => !value)}
          >
            <Settings2 size={15} />
          </button>
        </div>
        {settings && (
          <div id={settingsId} className="crew-settings">
            <div
              role="group"
              aria-label="캐릭터 선택"
              className="crew-character-options"
            >
              {(
                [
                  ["auto", "자동"],
                  ...crewCharacters.map(
                    (value) => [value, crewCharacterNames[value]] as const,
                  ),
                ] as const
              ).map(([value, title]) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={preferences.character === value}
                  onClick={() => change({ character: value })}
                >
                  <CrewFace kind={value === "auto" ? crewOf[provider] : value} size={26} />
                  {title}
                </button>
              ))}
            </div>
            <label className="crew-scale-label">
              캐릭터 크기 <output>{preferences.scale}%</output>
              <input
                aria-label="캐릭터 크기"
                type="range"
                min={70}
                max={150}
                step={5}
                value={preferences.scale}
                onChange={(event) =>
                  change({ scale: Number(event.target.value) })
                }
              />
            </label>
            <label className="crew-motion-label">
              <input
                type="checkbox"
                checked={preferences.motion}
                onChange={(event) => change({ motion: event.target.checked })}
              />
              애니메이션
            </label>
            <button
              type="button"
              className="button secondary small crew-demo-button"
              onClick={() => setDemo(true)}
            >
              미리보기
            </button>
          </div>
        )}
        <Main
          id={id}
          name={agentLabel(provider)}
          character={character}
          state={state}
          doing={doing}
          talking={talking}
          restsSince={restsSince}
          restsAfter={restsAfter}
          active={active}
        />
        {!!nativeCrew?.taskCount && <div className="crew-native-count crew-task-station">
          <CrewCharacter character={character} pose="run" />
          <span title="/tasks로 목록 보기">작업 {nativeCrew.taskCount}개</span>
        </div>}
        {!!nativeCrew?.agents.length && <div className="crew-agent-list" title={models || undefined}>
          {nativeRows.map((agent, index) => <div className="crew-native-row" key={agent.name + index}>
            <CrewCharacter character={animal(nativeCast[index])} pose={workPose(agent.task)} seed={agent.name + index} />
            <strong title={`${agent.task}\n${agent.name}`}>{agent.task}</strong>
            <div className="crew-native-metrics">
              {nativeModels[index] && (
                <span className="crew-native-model" title={nativeModels[index]}>
                  {crewModel(nativeModels[index])}
                </span>
              )}
              <span>{agent.elapsed}</span>
              <span>{agent.tokens} 토큰</span>
            </div>
          </div>)}
        </div>}
        {!nativeCrew?.agents.length && running.length > 0 && (
          <>
            <div className="crew-agent-list">{running.map(row)}</div>
            {past && <p className="crew-history-note">{past}</p>}
          </>
        )}
        {finished.length > 0 && (
          <details className="crew-finished">
            <summary>이전 에이전트 {finished.length}개</summary>
            <div className="crew-agent-list" title={past}>{finished.map(row)}</div>
          </details>
        )}
        {demo && active && (
          <CrewDemo onClose={closeDemo} character={character} />
        )}
      </section>
    </CrewMotion.Provider>
  );
});

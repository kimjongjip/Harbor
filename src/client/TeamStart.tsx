import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import type { AgentProvider } from "../shared/agent-provider";
import {
  TEAM_AT_ONCE_MAX,
  TEAM_MEMBERS_MAX,
  teamAccessNames,
  teamAccesses,
  teamRoleNames,
  teamRoles,
  type Team,
  type TeamAccess,
  type TeamRole,
  type TeamLook,
} from "../shared/team";
import type { DirectoryView, HostView } from "../shared/types";
import { api } from "./api";
import { AgentPicker, FlatSelect, agentProviders } from "./AgentPicker";
import { PathSuggestInput } from "./PathSuggestInput";
import { completion } from "./path-suggest";
import {
  defaultSettings,
  keepChoices,
  memberChoices,
  newRow,
  placeName,
  places,
  readDraft,
  readStarts,
  remember,
  samePlace,
  settingsFor,
  startInput,
  tooLong,
  untilChoices,
  untilTime,
  type MemberRow,
  type StartDraft,
  type StartSettings,
  type TeamPlaceChoice,
} from "./team-start";
import { whenLabel } from "./team-list";

const DRAFT = "harbor.teamDraft";
const STARTS = "harbor.teamStart";
const load = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const save = (key: string, value?: unknown) => {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* it is not remembered */
  }
};

/** Goals to begin with. A click writes one into the field. */
const examples = [
  {
    kind: "개발",
    goal: "설정 화면에 찾기를 넣고 자주 쓰는 설정이 위에 오게 해 줘. 테스트까지 통과해야 끝이야.",
  },
  {
    kind: "조사",
    goal: "이 프로젝트가 쓰는 라이브러리 가운데 오래된 것을 찾아 줘. 바꿀 만한 것과 그 이유를 표로 정리해 줘.",
  },
  {
    kind: "아이디어",
    goal: "처음 온 사람이 첫 화면에서 어디서 막힐지 따져 보고, 고칠 방법을 여럿 내서 가장 나은 셋을 골라 줘.",
  },
];

/** What Harbor finds in the chosen folder. */
function useLook({ hostId, cwd }: TeamPlaceChoice) {
  const key = `${hostId}\n${cwd.trim()}`;
  const [found, setFound] = useState<{ key: string; look?: TeamLook; error?: string }>();
  useEffect(() => {
    if (!hostId || !cwd.trim()) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      api<TeamLook>("/teams/look", { hostId, cwd: cwd.trim() }, "POST", stop.signal).then(
        (look) => setFound({ key, look }),
        (error) => stop.signal.aborted || setFound({ key, error: (error as Error).message }),
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [key]);
  return found?.key === key ? found : undefined;
}

/** What is left of the plans, and what follows when that is too little. */
function UsageLeft({ look: { usage, providers }, keep }: { look: TeamLook; keep: number }) {
  const name = { claude: "Claude", codex: "Codex" };
  const known = usage.filter((one) => one.left !== undefined);
  if (!known.length) return null;
  const short = known.filter((one) => one.left! <= keep);
  const back = short.flatMap((one) => one.resetsAt || []);
  const at = back.length ? whenLabel(Math.min(...back), Date.now()) : "";
  return (
    <p>
      {known.map((one) => `${name[one.provider]} ${Math.round(one.left!)}%`).join(", ")} 남음
      {!!short.length && (
        <b>
          {short.length < providers.length
            ? `${short.map((one) => name[one.provider]).join("·")}는 ${at && `${at}까지 `}쉽니다`
            : `${at ? `${at}부터` : "다시 차면"} 일합니다`}
        </b>
      )}
    </p>
  );
}

const Field = ({
  title,
  className = "",
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) => (
  <div className={`teams-field ${className}`}>
    <small>{title}</small>
    {children}
  </div>
);

/** Where a new team begins: the goal, where it works, and a few choices that
 * can stay as they are. */
export function TeamStart({
  hosts,
  known,
  here,
  first,
  askedAt = 0,
  onStarted,
}: {
  hosts: HostView[];
  /** Folders of teams and open terminals, to choose from. */
  known: TeamPlaceChoice[];
  /** Where the user works now. */
  here?: TeamPlaceChoice;
  /** There has been no team yet: show what a goal looks like. */
  first: boolean;
  /** When the user last asked for a new team with a button elsewhere. */
  askedAt?: number;
  onStarted(team: Team): void;
}) {
  const id = useId();
  const goalField = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [starts, setStarts] = useState(() => readStarts(load(STARTS)));
  const [draft, setDraft] = useState<StartDraft>(() => {
    const there = (place?: TeamPlaceChoice) =>
      place && hosts.some((h) => h.id === place.hostId) ? place : undefined;
    const old = readDraft(load(DRAFT));
    if (old && there(old.place)) return old;
    const host = hosts.find((h) => h.kind === "local") || hosts[0];
    // Where the user works now, if an AI or a team works there too: a shell may
    // only stand in the home folder.
    const near = known.find((p) => here && samePlace(p, here)) || known.find(there) || here;
    const place = starts.map((s) => there(s.place)).find(Boolean) ||
      there(near) || { hostId: host?.id || "", cwd: host?.defaultCwd || "~" };
    return {
      goal: old?.goal || "",
      place,
      settings: settingsFor(starts, place, place, defaultSettings()),
    };
  });
  const { goal, place, settings } = draft;
  const { crew } = settings;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);
  const closedCrew = useRef<MemberRow[]>(undefined);
  // The project whose settings the form shows; typing a path changes it only
  // when the path is finished.
  const settled = useRef(place);
  const found = useLook(place);
  const look = found?.look;
  const providers = look?.providers.length ? look.providers : agentProviders;

  useEffect(() => save(DRAFT, draft), [draft]);
  /** The end of a long path says more than its beginning. */
  const showFolder = () => {
    const input = form.current?.querySelector<HTMLInputElement>(".teams-folder input");
    if (input && input !== document.activeElement) input.scrollLeft = input.scrollWidth;
  };
  useEffect(showFolder, [place.cwd]);
  useEffect(() => {
    // Only for the click itself, not whenever this page opens again.
    if (Date.now() - askedAt < 1000) goalField.current?.focus();
  }, [askedAt]);

  const set = (change: Partial<StartSettings>) =>
    setDraft((now) => ({ ...now, settings: { ...now.settings, ...change } }));
  const move = (next: TeamPlaceChoice) => {
    const before = settled.current;
    settled.current = next;
    setDraft((now) => ({
      ...now,
      place: next,
      settings: samePlace(before, next)
        ? now.settings
        : settingsFor(starts, before, next, now.settings),
    }));
  };
  const recent = useMemo(
    () =>
      places(
        starts.map((s) => s.place),
        known,
      )
        .filter((p) => hosts.some((h) => h.id === p.hostId))
        .slice(0, 12),
    [starts, known, hosts],
  );
  const chosen = recent.findIndex((p) => samePlace(p, place));
  /** What tells a project from another one with the same name. */
  const twin = (p: TeamPlaceChoice) => {
    const others = recent.filter((o) => o !== p && placeName(o.cwd) === placeName(p.cwd));
    if (!others.length) return [];
    return others.some((o) => o.hostId === p.hostId)
      ? [p.cwd]
      : [hosts.find((h) => h.id === p.hostId)!.name];
  };
  const until = untilTime(settings.until, Date.now());
  const pickedEnd = !!settings.until && !/^\d+$/.test(settings.until);
  const wrong =
    tooLong({ goal, ...settings }) ||
    (pickedEnd && (!until || until <= Date.now())
      ? "끝낼 시각이 이미 지났습니다."
      : look?.exists && !look.providers.length
        ? "이 서버에서 Claude Code, Codex, agy를 찾지 못했습니다."
        : "");
  const ready =
    !!goal.trim() &&
    !!place.hostId &&
    !!place.cwd.trim() &&
    look?.exists !== false &&
    !wrong &&
    !busy;

  async function start() {
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      const { team } = await api<{ team: Team }>("/teams", startInput(draft, Date.now()));
      const next = remember(starts, { place: { ...place, cwd: team.cwd }, settings });
      const fresh = { goal: "", ...next[0] };
      setStarts(next);
      setDraft(fresh);
      settled.current = fresh.place;
      save(STARTS, next);
      // The new team takes the place of this page before the effect that saves.
      save(DRAFT, fresh);
      onStarted(team);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const rows = (change: (crew: MemberRow[]) => MemberRow[]) => {
    const next = change(crew || []);
    set({
      crew: next,
      members: Math.max(settings.members, next.length),
    });
  };
  const other = (provider: AgentProvider): AgentProvider =>
    (["claude", "codex"] as const).find((p) => p !== provider && providers.includes(p)) || provider;

  return (
    <form
      ref={form}
      className="teams-sheet teams-start"
      aria-label="새 팀"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        const go = event.ctrlKey || event.metaKey;
        // A browser sends a form when Enter ends one of its lines.
        if (go || event.target instanceof HTMLInputElement) event.preventDefault();
        if (go) void start();
      }}
    >
      <div className="teams-goal">
        <label htmlFor={id}>무엇을 함께 할까요?</label>
        <textarea
          id={id}
          ref={goalField}
          rows={3}
          value={goal}
          placeholder="끝났을 때 무엇이 되어 있어야 하는지 적어 주세요. 일은 리더가 나눕니다."
          onChange={(event) => setDraft((now) => ({ ...now, goal: event.target.value }))}
        />
      </div>
      <div
        className="teams-choices"
        data-places={Number(!!recent.length) + Number(hosts.length > 1)}
      >
        {!!recent.length && (
          <Field title="프로젝트">
            <FlatSelect
              label="프로젝트"
              value={String(chosen)}
              onChange={(index) => recent[Number(index)] && move(recent[Number(index)])}
            >
              {chosen < 0 && <option value="-1">다른 폴더</option>}
              {recent.map((p, index) => (
                <option key={`${p.hostId}\n${p.cwd}`} value={index}>
                  {[placeName(p.cwd), ...twin(p)].join(" · ")}
                </option>
              ))}
            </FlatSelect>
          </Field>
        )}
        {hosts.length > 1 && (
          <Field title="서버">
            <FlatSelect
              label="서버"
              value={place.hostId}
              onChange={(hostId) =>
                move(
                  recent.find((p) => p.hostId === hostId) || {
                    hostId,
                    cwd: hosts.find((h) => h.id === hostId)?.defaultCwd || "~",
                  },
                )
              }
            >
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </FlatSelect>
          </Field>
        )}
        <Field title="폴더" className="teams-folder">
          <PathSuggestInput
            value={place.cwd}
            onChange={(cwd) => setDraft((now) => ({ ...now, place: { ...now.place, cwd } }))}
            base={hosts.find((h) => h.id === place.hostId)?.defaultCwd}
            scope={place.hostId}
            list={(path, signal) =>
              api<DirectoryView>(
                `/hosts/${encodeURIComponent(place.hostId)}/files?${new URLSearchParams({ path })}`,
                undefined,
                "GET",
                signal,
              ).then((view) => view.entries.filter((entry) => entry.kind === "directory"))
            }
            onPick={(entry) => {
              setDraft((now) => ({ ...now, place: { ...now.place, cwd: completion(entry) } }));
              return true;
            }}
            inputProps={{
              className: "flat-input",
              "aria-label": "폴더",
              placeholder: "프로젝트 폴더",
              title: place.cwd,
              onBlurCapture: () => {
                move(place);
                // The browser goes back to the beginning first.
                requestAnimationFrame(showFolder);
              },
            }}
          />
        </Field>
        <p className="teams-place" role="status" data-wrong={(look && !look.exists) || undefined}>
          {!place.cwd.trim()
            ? "프로젝트 폴더를 고르세요."
            : found?.error
              ? `폴더를 확인하지 못했습니다. ${found.error}`
              : !look
                ? "폴더를 확인하는 중…"
                : !look.exists
                  ? "그 폴더가 없습니다."
                  : look.code
                    ? "Git 프로젝트 · 각자 사본에서 일합니다"
                    : "Git이 아니어서 한 폴더에서 함께 일합니다"}
        </p>
        <Field title="인원">
          <FlatSelect
            label="인원"
            value={String(settings.members)}
            onChange={(value) => set({ members: Number(value) })}
          >
            {[...new Set([...memberChoices, settings.members])]
              .filter((n) => n >= (crew?.length || 0))
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>{`최대 ${n}명`}</option>
              ))}
          </FlatSelect>
        </Field>
        <Field title="동시에">
          <FlatSelect
            label="동시에"
            value={String(Math.min(settings.atOnce, settings.members))}
            onChange={(value) => set({ atOnce: Number(value) })}
          >
            {Array.from({ length: Math.min(TEAM_AT_ONCE_MAX, settings.members) }, (_, n) => (
              <option key={n} value={n + 1}>{`${n + 1}명`}</option>
            ))}
          </FlatSelect>
        </Field>
        <Field title="남길 사용량">
          <FlatSelect
            label="남길 사용량"
            title="Claude와 Codex 사용량이 이만큼 남으면 팀이 쉬었다가 다시 이어서 합니다."
            value={String(settings.keep)}
            onChange={(value) => set({ keep: Number(value) })}
          >
            {[...new Set([...keepChoices, settings.keep])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n ? `${n}%` : "안 남김"}
                </option>
              ))}
          </FlatSelect>
        </Field>
        <Field title="끝낼 시각">
          <FlatSelect
            label="끝낼 시각"
            value={pickedEnd ? "date" : settings.until}
            onChange={(value) => set({ until: value === "date" ? tomorrowMorning() : value })}
          >
            <option value="">없음</option>
            {untilChoices.map((minutes) => (
              <option key={minutes} value={minutes}>{`${minutes / 60}시간 뒤`}</option>
            ))}
            <option value="date">시각 정하기</option>
          </FlatSelect>
        </Field>
        {pickedEnd && (
          <input
            className="flat-input teams-until"
            type="datetime-local"
            aria-label="끝낼 날짜와 시각"
            // Half a date is no value; the field keeps it until it is whole.
            defaultValue={settings.until}
            onChange={(event) => event.target.value && set({ until: event.target.value })}
            onBlur={(event) => event.target.value || set({ until: "" })}
          />
        )}
        <Field title="할 수 있는 일">
          <FlatSelect
            label="할 수 있는 일"
            value={settings.access}
            onChange={(value) => set({ access: value as TeamAccess })}
          >
            {teamAccesses.map((access) => (
              <option key={access} value={access}>
                {teamAccessNames[access]}
              </option>
            ))}
          </FlatSelect>
        </Field>
        <Field title="검사 명령">
          <input
            className="flat-input"
            aria-label="검사 명령"
            title="결과가 맞는지 이 명령으로 검사합니다. 예: npm test"
            placeholder="리더가 정함"
            spellCheck={false}
            value={settings.check}
            onChange={(event) => set({ check: event.target.value })}
          />
        </Field>
        {(rulesOpen || !!settings.rules) && (
          <Field title="바꿀 수 없는 조건" className="teams-rules">
            <textarea
              className="flat-input"
              aria-label="바꿀 수 없는 조건"
              placeholder="예: 공개된 API는 그대로 둔다"
              rows={1}
              // Only after the click that asked for this field.
              autoFocus={rulesOpen}
              value={settings.rules}
              // It stays when all of it is deleted.
              onFocus={() => setRulesOpen(true)}
              onChange={(event) => set({ rules: event.target.value })}
            />
          </Field>
        )}
      </div>
      {crew && (
        <div className="teams-crew" role="group" aria-label="팀원">
          <div className="teams-crew-head" aria-hidden>
            <small>역할</small>
            <small>맡을 일</small>
            <small>AI</small>
            <small>모델</small>
            <small>effort</small>
          </div>
          <ul>
            {crew.map((row, index) => {
              const change = (next: Partial<MemberRow>) =>
                rows((all) => all.map((one) => (one === row ? { ...one, ...next } : one)));
              const name = index ? `팀원 ${index}` : "리더";
              return (
                <li key={row.key}>
                  {index ? (
                    <FlatSelect
                      label={`${name} 역할`}
                      value={row.role}
                      onChange={(role) => change({ role: role as TeamRole })}
                    >
                      {teamRoles
                        .filter((role) => role !== "leader")
                        .map((role) => (
                          <option key={role} value={role}>
                            {teamRoleNames[role]}
                          </option>
                        ))}
                    </FlatSelect>
                  ) : (
                    <b>리더</b>
                  )}
                  {index ? (
                    <input
                      className="flat-input"
                      aria-label={`${name} 맡을 일`}
                      placeholder="비워 두면 리더가 정합니다"
                      value={row.duty}
                      onChange={(event) => change({ duty: event.target.value })}
                    />
                  ) : (
                    <span className="teams-crew-duty">일을 나누고 결과를 모읍니다</span>
                  )}
                  <AgentPicker
                    compact
                    hostId={place.hostId}
                    providers={providers}
                    label={name}
                    value={row}
                    onChange={({ provider, model, effort }) => change({ provider, model, effort })}
                  />
                  {index ? (
                    <button
                      type="button"
                      className="teams-icon"
                      aria-label={`${name} 빼기`}
                      title="빼기"
                      onClick={() => rows((all) => all.filter((one) => one !== row))}
                    >
                      <X size={15} aria-hidden />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p>
            <button
              type="button"
              className="teams-quiet"
              disabled={crew.length >= TEAM_MEMBERS_MAX}
              onClick={() => rows((all) => [...all, newRow("maker", other(all.at(-1)!.provider))])}
            >
              <Plus size={14} aria-hidden />
              팀원 더하기
            </button>
            {crew.length === 1 && <small>리더만 정하면 나머지 팀원은 리더가 정합니다.</small>}
          </p>
        </div>
      )}
      <div className="teams-start-end">
        <div>
          <button
            type="button"
            className="teams-quiet"
            aria-expanded={!!crew}
            onClick={() => {
              if (crew) closedCrew.current = crew;
              set({
                crew: crew
                  ? undefined
                  : closedCrew.current || [newRow("leader", providers[0] || "claude")],
              });
            }}
          >
            {crew ? "리더에게 맡기기" : "팀원 직접 정하기"}
          </button>
          {!rulesOpen && !settings.rules && (
            <button type="button" className="teams-quiet" onClick={() => setRulesOpen(true)}>
              바꿀 수 없는 조건 적기
            </button>
          )}
        </div>
        <div>
          {wrong || error ? (
            <p role="alert">{wrong || error}</p>
          ) : (
            look && <UsageLeft look={look} keep={settings.keep} />
          )}
          <button className="teams-go" disabled={!ready} title="Ctrl+Enter">
            {busy ? "시작하는 중…" : "시작"}
          </button>
        </div>
      </div>
      {first && (
        <div className="teams-examples">
          <p>아직 팀이 없습니다. 이런 일을 맡겨 보세요.</p>
          <ul>
            {examples.map((example) => (
              <li key={example.kind}>
                <button
                  type="button"
                  onClick={() => {
                    setDraft((now) => ({ ...now, goal: example.goal }));
                    goalField.current?.focus();
                  }}
                >
                  <b>{example.kind}</b>
                  <span>{example.goal}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

function tomorrowMorning() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  const part = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T09:00`;
}

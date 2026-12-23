import type { AgentProvider } from "../shared/agent-provider";
import {
  TEAM_AT_ONCE_MAX,
  TEAM_DUTY_SIZE,
  TEAM_GOAL_SIZE,
  TEAM_JOB_SIZE,
  TEAM_MEMBERS_MAX,
  TEAM_TEXT_SIZE,
  defaultTeamLimits,
  teamAccesses,
  teamRoles,
  type TeamAccess,
  type TeamInput,
  type TeamRole,
} from "../shared/team";

/** What the form for a new team holds, sends and remembers. */
export type TeamPlaceChoice = { hostId: string; cwd: string };
/** A member the user sets up by hand. */
export type MemberRow = {
  /** Only for the list on the screen. */
  key: string;
  role: TeamRole;
  duty: string;
  provider: AgentProvider;
  model?: string;
  effort?: string;
};
export type StartSettings = {
  members: number;
  atOnce: number;
  /** Percent of the plan's limit that stays untouched. */
  keep: number;
  /** "": no end. "180": so many minutes after the start. Else a date and time
   * as `<input type="datetime-local">` writes it. */
  until: string;
  check: string;
  access: TeamAccess;
  rules: string;
  /** The user puts the team together; the leader comes first. Without it the
   * leader does. */
  crew?: MemberRow[];
};
export type StartDraft = { goal: string; place: TeamPlaceChoice; settings: StartSettings };
/** The projects a team was started in, the last one first. */
export type SavedStart = { place: TeamPlaceChoice; settings: StartSettings };
const SAVED_STARTS = 20;

export const memberChoices = [2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24] as const;
export const keepChoices = [0, 10, 20, 30, 50] as const;
/** Minutes after the start. */
export const untilChoices = [60, 180, 480, 720] as const;

export const newRow = (role: TeamRole, provider: AgentProvider): MemberRow => ({
  key: crypto.randomUUID(),
  role,
  duty: "",
  provider,
});
export const defaultSettings = (): StartSettings => {
  const limits = defaultTeamLimits();
  return {
    members: limits.members,
    atOnce: limits.atOnce,
    keep: limits.keep.claude,
    until: "",
    check: "",
    access: "full",
    rules: "",
  };
};

const folder = (path: string) => {
  const plain = path
    .trim()
    .replaceAll("\\", "/")
    .replace(/(?<=[^/:])\/+$/, "");
  return /^[a-z]:/i.test(plain) ? plain.toLowerCase() : plain;
};
export const samePlace = (a: TeamPlaceChoice, b: TeamPlaceChoice) =>
  a.hostId === b.hostId && folder(a.cwd) === folder(b.cwd);
/** What people call a project: the name of its folder. */
export const placeName = (cwd: string) =>
  cwd
    .trim()
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-1) || cwd.trim();

/** The known projects without repeats, in the order given. */
export function places(...lists: TeamPlaceChoice[][]) {
  const found: TeamPlaceChoice[] = [];
  for (const { hostId, cwd } of lists.flat())
    if (hostId && cwd.trim() && !found.some((f) => samePlace(f, { hostId, cwd })))
      found.push({ hostId, cwd });
  return found;
}

/** The settings when the project changes: those used there last time, or the
 * present ones without what only fitted the project before. */
export function settingsFor(
  saved: SavedStart[],
  before: TeamPlaceChoice,
  after: TeamPlaceChoice,
  now: StartSettings,
): StartSettings {
  const known = saved.find((s) => samePlace(s.place, after));
  if (known) return known.settings;
  const old = saved.find((s) => samePlace(s.place, before))?.settings;
  return {
    ...now,
    check: now.check === old?.check ? "" : now.check,
    rules: now.rules === old?.rules ? "" : now.rules,
  };
}

export function remember(saved: SavedStart[], start: SavedStart): SavedStart[] {
  // A date belongs to one team only.
  const until = /^\d+$/.test(start.settings.until) ? start.settings.until : "";
  return [
    { place: start.place, settings: { ...start.settings, until } },
    ...saved.filter((s) => !samePlace(s.place, start.place)),
  ].slice(0, SAVED_STARTS);
}

/** When the team ends, or undefined. */
export function untilTime(until: string, now: number) {
  if (!until) return undefined;
  const at = /^\d+$/.test(until) ? now + Number(until) * 60_000 : new Date(until).getTime();
  return Number.isFinite(at) ? at : undefined;
}

/** Which text is longer than Harbor takes, and by how much. It is told and
 * not cut: the end of a pasted text is often what matters. */
export function tooLong(texts: {
  goal?: string;
  rules?: string;
  check?: string;
  crew?: { duty: string }[];
}) {
  const limits: [name: string, text: string | undefined, most: number][] = [
    ["목표는", texts.goal, TEAM_GOAL_SIZE],
    ["조건은", texts.rules, TEAM_TEXT_SIZE],
    ["검사 명령은", texts.check, 1000],
    ...(texts.crew || []).map((row): [string, string, number] => [
      "맡을 일은",
      row.duty,
      TEAM_DUTY_SIZE,
    ]),
  ];
  for (const [name, text = "", most] of limits) {
    const { length } = text.trim();
    if (length > most)
      return `${name} ${most.toLocaleString()}자까지인데 지금 ${length.toLocaleString()}자입니다.`;
  }
  return "";
}

/** The few words that stand beside the member's name. */
function short(duty: string) {
  if (duty.length <= TEAM_JOB_SIZE) return duty;
  const cut = duty.slice(0, TEAM_JOB_SIZE - 1);
  const word = cut.lastIndexOf(" ");
  return (word > TEAM_JOB_SIZE / 2 ? cut.slice(0, word) : cut) + "…";
}
const ai = ({ provider, model, effort }: MemberRow) => ({
  provider,
  ...(model ? { model } : {}),
  ...(effort ? { effort } : {}),
});
export function startInput({ goal, place, settings }: StartDraft, now: number): TeamInput {
  const { check, rules, crew, keep, access } = settings;
  const until = untilTime(settings.until, now);
  const members = Math.max(settings.members, crew?.length || 0);
  return {
    goal: goal.trim(),
    hostId: place.hostId,
    cwd: place.cwd.trim(),
    access,
    limits: {
      members,
      atOnce: Math.min(settings.atOnce, members),
      keep: { claude: keep, codex: keep },
      ...(until ? { until } : {}),
    },
    ...(check.trim() ? { check: check.trim() } : {}),
    ...(rules.trim() ? { rules: rules.trim() } : {}),
    ...(crew?.length ? { leader: ai(crew[0]) } : {}),
    ...(crew && crew.length > 1
      ? {
          members: crew.slice(1).map((row) => {
            const duty = row.duty.trim();
            return {
              role: row.role,
              ...(duty ? { job: short(duty), duty } : {}),
              ...ai(row),
            };
          }),
        }
      : {}),
  };
}

const object = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const text = (value: unknown, size?: number) =>
  typeof value === "string" ? value.slice(0, size) : "";
const within = (value: unknown, least: number, most: number, usual: number) =>
  Number.isInteger(value) && (value as number) >= least && (value as number) <= most
    ? (value as number)
    : usual;
/** Settings that were saved, also by another version: what does not fit gets
 * its usual value. */
function readSettings(value: unknown): StartSettings {
  const saved = object(value);
  const usual = defaultSettings();
  const crew = (Array.isArray(saved.crew) ? saved.crew : [])
    .map(object)
    .filter(
      (row) =>
        teamRoles.includes(row.role as TeamRole) &&
        ["claude", "codex", "antigravity"].includes(row.provider as string),
    )
    .slice(0, TEAM_MEMBERS_MAX)
    .map((row) => ({
      ...newRow(row.role as TeamRole, row.provider as AgentProvider),
      duty: text(row.duty, TEAM_DUTY_SIZE),
      ...(row.model ? { model: text(row.model, 150) } : {}),
      ...(row.effort ? { effort: text(row.effort, 30) } : {}),
    }));
  return {
    members: within(saved.members, 2, TEAM_MEMBERS_MAX, usual.members),
    atOnce: within(saved.atOnce, 1, TEAM_AT_ONCE_MAX, usual.atOnce),
    keep: within(saved.keep, 0, 95, usual.keep),
    until: text(saved.until, 20),
    check: text(saved.check),
    access: teamAccesses.includes(saved.access as TeamAccess)
      ? (saved.access as TeamAccess)
      : usual.access,
    rules: text(saved.rules),
    ...(crew[0]?.role === "leader" ? { crew } : {}),
  };
}
const readPlace = (value: unknown): TeamPlaceChoice => {
  const { hostId, cwd } = object(value);
  return { hostId: text(hostId, 200), cwd: text(cwd) };
};
const parse = (json: string | null): unknown => {
  try {
    return JSON.parse(json || "null");
  } catch {
    return null;
  }
};
export function readStarts(json: string | null): SavedStart[] {
  const list = parse(json);
  return (Array.isArray(list) ? list : [])
    .map(object)
    .map((s) => ({ place: readPlace(s.place), settings: readSettings(s.settings) }))
    .filter((s) => s.place.hostId && s.place.cwd)
    .slice(0, SAVED_STARTS);
}
/** The team the user was about to start. */
export function readDraft(json: string | null): StartDraft | undefined {
  const draft = object(parse(json));
  const place = readPlace(draft.place);
  return typeof draft.goal === "string" && place.hostId
    ? { goal: draft.goal, place, settings: readSettings(draft.settings) }
    : undefined;
}

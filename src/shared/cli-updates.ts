/** Nightly updates of this PC's AI CLIs (Codex, Claude Code, agy). */
export const cliKinds = ["codex", "claude", "antigravity"] as const;
export type CliKind = (typeof cliKinds)[number];
export const cliNames: Record<CliKind, string> = {
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity (agy)",
};

export interface CliUpdateSettings {
  enabled: boolean;
  /** Local hours (the PC's clock). The window may cross midnight. */
  startHour: number;
  endHour: number;
  kinds: Record<CliKind, boolean>;
}

export const defaultCliUpdateSettings: CliUpdateSettings = {
  enabled: true,
  startHour: 2,
  endHour: 6,
  kinds: { codex: true, claude: true, antigravity: true },
};

/** How a CLI is installed, and so what Harbor does for it at night.
 * - standalone: the official Codex installer, pinned to a version.
 * - npm: a global npm package, pinned to a version.
 * - self: the CLI updates itself; Harbor only reopens its conversations. */
export type CliInstallMethod = "standalone" | "npm" | "self";

export interface CliInstallView {
  kind: CliKind;
  found: boolean;
  version?: string;
  method?: CliInstallMethod;
  /** Harbor installs new versions (24 hours after release) for this one. */
  managed: boolean;
  /** The version before Harbor's last update, still installable. */
  previousVersion?: string;
}

export type CliUpdateEventType =
  | "updated"
  | "update-failed"
  | "rolled-back"
  | "restarted"
  | "restart-failed"
  | "deferred";

export interface CliUpdateEvent {
  at: number;
  kind: CliKind;
  type: CliUpdateEventType;
  from?: string;
  to?: string;
  /** The terminal tab, for restarts. */
  terminalId?: string;
  title?: string;
  detail?: string;
}

export interface CliUpdateReport {
  /** The local date the window started on, YYYY-MM-DD. */
  night: string;
  events: CliUpdateEvent[];
}

export interface CliUpdateView {
  settings: CliUpdateSettings;
  installs: CliInstallView[];
  report?: CliUpdateReport;
  running: boolean;
  /** False in a development or test backend: nothing is updated there. */
  active: boolean;
}

export function inUpdateWindow(
  settings: Pick<CliUpdateSettings, "startHour" | "endHour">,
  date: Date,
) {
  const { startHour: start, endHour: end } = settings;
  const hour = date.getHours();
  if (start === end) return false;
  return start < end
    ? hour >= start && hour < end
    : hour >= start || hour < end;
}

/** The local date a window belongs to: a window crossing midnight belongs to
 * the evening it started on. */
export function updateNight(
  settings: Pick<CliUpdateSettings, "startHour" | "endHour">,
  date: Date,
) {
  const day = new Date(date);
  if (settings.startHour > settings.endHour && date.getHours() < settings.endHour)
    day.setDate(day.getDate() - 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

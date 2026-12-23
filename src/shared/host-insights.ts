export interface QuotaWindow {
  label: string;
  remaining: number;
  resetsAt?: number;
}
export interface AccountQuota {
  provider: "codex" | "claude" | "antigravity";
  account?: string;
  plan?: string;
  windows: QuotaWindow[];
  /** Claude's 5-hour window. Kept apart from `windows`, because the panels
   * show the weekly ones only. */
  session?: QuotaWindow;
  updatedAt: number;
  error?: string;
  stale?: boolean;
}
export interface CodexContextSettings {
  model: string;
  current: number | null;
  usable?: number | null;
  usablePercent?: number | null;
  maximum: number | null;
  compactAt: number | null;
  postTurnPercent: number | null;
  profile?: string;
  customProvider?: boolean;
}
export interface TerminalWork {
  id: string;
  pid: number;
  kind: "gpu" | "simulator" | "monitor" | "background";
  task: string;
  memoryMiB?: number;
  state: "running" | "ended";
}
export interface TerminalWorkSnapshot {
  jobs: TerminalWork[];
  updatedAt: number;
  error?: string;
}

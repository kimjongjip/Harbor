import type { TerminalInfo } from "./types";
import type { MessageItem } from "./types";

export interface MobileConversationPage {
  sessionId: string;
  provider: import("./agent-provider.js").AgentProvider;
  items: Pick<
    MessageItem,
    | "id"
    | "turnId"
    | "kind"
    | "text"
    | "at"
    | "imageCount"
    | "phase"
    | "turnStatus"
    | "midTurn"
    | "origin"
    | "detail"
    | "questions"
  >[];
  timeline?: MessageItem[];
  activity?: MessageItem[];
  timelineIds?: string[];
  nextCursor: string | null;
  /** Sent, and not read by the AI yet. */
  waiting?: string[];
  notice?: string;
}
import type { HarborRequest } from "./requests";
import type { ResearchLabView } from "./research";

export interface MobileState {
  viewer?: { deviceId: string; name: string; kind: "mobile" | "desktop" };
  controls?: Record<string, TerminalControlView>;
  runtimeId: string;
  /** The backend's Harbor version; a phone running older cached app code
   * reloads into it. Missing on backends before 2.0.53. */
  version?: string;
  hosts: { id: string; name: string; kind: "local" | "ssh" }[];
  terminals: TerminalInfo[];
  requests: HarborRequest[];
  /** Missing on backends before 2.2.0. */
  day?: import("./day.js").DaySummary;
  /** Missing on backends before 2.3.0. */
  journal?: import("./journal.js").JournalSummary;
  /** Missing on backends before 2.6.0. */
  teams?: import("./team.js").TeamsState;
  labs: Pick<
    ResearchLabView,
    | "id"
    | "title"
    | "goal"
    | "status"
    | "phase"
    | "participants"
    | "bestResult"
    | "attention"
  >[];
}
export interface MobileSettings {
  mode?: "private" | "funnel";
  enabled: boolean;
  origin: string;
  port: number;
  listening: boolean;
  error?: string;
  devices: {
    kind?: "mobile" | "desktop";
    id: string;
    name: string;
    createdAt: number;
    expiresAt: number;
    notifications: boolean;
  }[];
}
export interface TerminalControlView {
  clientId: string;
  deviceName: string;
  expiresAt: number;
}
export interface MobileNetworkStatus {
  origin: string;
  mode?: "private" | "funnel";
  connected: boolean;
  conflict: boolean;
  approvalUrl?: string;
  error?: string;
}

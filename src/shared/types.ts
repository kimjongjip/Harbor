export type HostStatus = "disconnected" | "connecting" | "connected" | "error";
export type SessionStatus =
  "idle" | "running" | "waiting" | "error" | "offline";
export type PermissionMode = "read-only" | "workspace-write";
export type CliApprovalMode = "native" | "full-access";

export interface HostConfig {
  /** User-selected default for new terminals, never an instruction from a peer. */
  cliApprovalMode?: CliApprovalMode;
  id: string;
  name: string;
  kind: "local" | "ssh";
  address: string;
  username: string;
  port: number;
  identityFile: string;
  codexPath: string;
  defaultCwd: string;
  mode: "auto" | "shared" | "isolated";
  color: string;
  createdAt: number;
}
export interface ModelOption {
  id: string;
  name: string;
  isDefault: boolean;
}
export interface HostView extends HostConfig {
  status: HostStatus;
  error?: string;
  transport?: "shared" | "isolated";
  models: ModelOption[];
  hasSavedPassword?: boolean;
  terminalConnected?: boolean;
}
export interface SessionMeta {
  id: string;
  hostId: string;
  threadId: string;
  title: string;
  cwd: string;
  model: string;
  permission: PermissionMode;
  createdAt: number;
  updatedAt: number;
  imported?: boolean;
  pinned?: boolean;
}
export interface SessionSummary extends SessionMeta {
  status: SessionStatus;
  preview: string;
  activeTurnId?: string;
  loaded: boolean;
  error?: string;
  jobId?: string;
}
export interface MessageItem {
  id: string;
  turnId?: string;
  /** When it was said, on request only (HistoryReadOptions.times). */
  at?: number;
  kind:
    | "user"
    | "assistant"
    | "command"
    | "change"
    | "plan"
    | "tool"
    | "notice"
    /** Words between this session and another one, whose name is the detail. */
    | "talk";
  /** Of a talk: this AI says it to the other, or the other says it. */
  way?: "to" | "from";
  text: string;
  detail?: string;
  /** Lazy reference to exact saved work output, scoped to its host and native session. */
  activityRef?: string;
  activityTruncated?: boolean;
  phase?: string;
  status?: string;
  /** Native turn outcome. Unknown/absent is never evidence that work finished. */
  turnStatus?:
    "completed" | "inProgress" | "failed" | "interrupted" | "unknown";
  imageCount?: number;
  /** A user-kind record the person did not type (slash command, notice, channel…). */
  origin?: import("./user-message-origin.js").UserMessageOrigin;
  /** What the CLI's screen shows above the text of such a record. */
  head?: string;
  /** Sent while the AI worked, and taken into that turn: it never begins one. */
  midTurn?: boolean;
  /** Said in a dialog of the CLI, whose screen never prints it as a prompt. */
  dialog?: boolean;
  /** What the AI asks here without waiting for the answer. The text has it too. */
  questions?: { title: string; options?: string[] }[];
  /** Native tool call id pairing a call with its result. */
  toolUseId?: string;
  /** detail is a unified diff with hunk line numbers, or a created file's text. */
  format?: "diff" | "file";
}

export interface FileEntry {
  name: string;
  path: string;
  kind: "directory" | "file" | "symlink" | "other";
  size: number;
  modifiedAt: number;
  mode: number;
}
export interface DirectoryView {
  path: string;
  parent: string;
  entries: FileEntry[];
  truncated: boolean;
}
export interface Question {
  id: string;
  header?: string;
  question: string;
  options?: { label: string; description?: string }[];
}
export interface Approval {
  id: string;
  requestId: string | number;
  method: string;
  kind: "command" | "file" | "question" | "permissions" | "unsupported";
  title: string;
  detail: string;
  questions?: Question[];
}
export interface SessionView extends SessionSummary {
  items: MessageItem[];
  approvals: Approval[];
  historyCursor?: string | null;
}
export interface Activity {
  id: string;
  type: "session" | "connection" | "transfer" | "discussion" | "error";
  text: string;
  at: number;
  sessionId?: string;
}
export interface Transfer {
  id: string;
  fromId: string;
  toId: string;
  kind: "context" | "review";
  text: string;
  createdAt: number;
}
export interface Discussion {
  id: string;
  topic: string;
  sessionIds: [string, string];
  status: "running" | "completed" | "failed" | "cancelled";
  steps: { sessionId: string; label: string; text: string }[];
  error?: string;
  createdAt: number;
}
export interface TerminalColors {
  foreground: string;
  background: string;
}
export type TerminalConnectionIssue =
  | "network"
  | "timeout"
  | "authentication"
  | "forwarding"
  | "remote-missing"
  | "management"
  | "capability"
  | "transport"
  | "remote-exit"
  | "backend-stop";
export interface TerminalInfo {
  autoApproval?: {
    enabled: boolean;
    accepted: number;
    sessionId?: string;
    lastAcceptedAt?: number;
    detail?: string;
  };
  /** Launch-time setting; does not claim to observe later native CLI changes. */
  cliApprovalMode?: CliApprovalMode;
  id: string;
  startupPlaceholder?: boolean;
  hostId: string;
  cwd: string;
  title: string;
  exited: boolean;
  connectionState?:
    "connecting" | "connected" | "reconnecting" | "disconnected" | "exited";
  persistent?: boolean;
  persistenceDetail?: string;
  disconnectReason?: string;
  connectionIssue?: TerminalConnectionIssue;
  lastDisconnectedAt?: number;
  reconnectAttempt?: number;
  exitCode?: number;
  exitSignal?: string;
  program?:
    | "shell"
    | "codex"
    | "resume"
    | "claude"
    | "claude-resume"
    | "antigravity"
    | "antigravity-cli";
  agentKind?: import("./agent-provider.js").AgentProvider;
  agentState?: "working" | "idle" | "waiting";
  /** When the AI's last work ended. Missing while it works, and when nobody
   * saw it work or saw it end. */
  restsSince?: number;
  /** That work ended with an error, or the user stopped it. */
  restsAfter?: "failed" | "stopped";
  /** Its screen shows a question to the user, and nothing else tells of it.
   * Only in the lists sent to a screen. */
  screenAsks?: boolean;
  /** The CLI's screen shows a running turn, whatever its hooks said last.
   * Only in the lists sent to a screen; the phone's names it for Claude. */
  screenWorking?: boolean;
  /** Another session is at a question of this one, and its answer starts this
   * AI again. Only in the lists sent to a screen. */
  awaitsPeer?: boolean;
  /** For the phones: how many questions Codex shows as open while it goes on. */
  questions?: number;
  /** Desktop state only: Codex runs here, seen on screen, but its launch
   * never reached Harbor (no agentKind). */
  screenAgent?: "codex";
  agentSessionId?: string;
  nativeAgySessionId?: string;
  /** The terminal whose AI opened this one, to talk with it. */
  openedBy?: string;
  /** Exact native Stop answer proof; contains no answer text and is not persisted. */
  agentCompletion?: { sessionId: string; textHash: string };
  integration?: "ready" | "unavailable";
  agentConnected?: boolean;
  peerDelivery?: "automatic" | "shared" | "hook" | "poll" | "unavailable";
  claudePeerChannel?: boolean;
  peerDetail?: string;
  resumeThreadId?: string;
  researchSettings?: import("./research.js").ResearchAgentSettings;
}
export interface AppState {
  researchLabs?: import("./research.js").ResearchLabView[];
  requests?: import("./requests.js").HarborRequest[];
  connections?: import("./requests.js").HarborConnection[];
  notices?: import("./notices.js").TerminalNotice[];
  mailbox?: import("./mailbox.js").MailboxMessage[];
  notes?: import("./notes.js").NotesState;
  day?: import("./day.js").DaySummary;
  journal?: import("./journal.js").JournalSummary;
  teams?: import("./team.js").TeamsState;
  hosts: HostView[];
  sessions: SessionSummary[];
  activities: Activity[];
  transfers: Transfer[];
  discussions: Discussion[];
  terminals: TerminalInfo[];
}
export interface TerminalReplayMetadata {
  /** Complete emulator state; data is a canonical snapshot, not a raw tail. */
  snapshot?: boolean;
  cols: number;
  rows: number;
  /** UTF-16 offsets into the same terminal-data packet's data string. */
  resizes: { offset: number; cols: number; rows: number }[];
  truncated?: boolean;
}
export type ServerEvent =
  | {
      type: "terminal-control";
      id: string;
      control: import("./mobile.js").TerminalControlView | null;
    }
  | { type: "terminal-resize"; id: string; cols: number; rows: number }
  | { type: "connection-heartbeat" }
  | import("./rich-terminal.js").RichTerminalEvent
  | import("./live-answer.js").LiveAnswerEvent
  | { type: "state"; state: AppState }
  | { type: "session"; session: SessionView }
  | {
      type: "terminal-data";
      id: string;
      data: string;
      replay?: TerminalReplayMetadata;
    }
  | {
      type: "terminal-exit";
      id: string;
      exitCode: number;
      connectionIssue?: TerminalConnectionIssue;
      disconnectReason?: string;
      persistent?: boolean;
    }
  | { type: "error"; message: string };

export const sessionKey = (hostId: string, threadId: string) =>
  `${hostId}:${threadId}`;

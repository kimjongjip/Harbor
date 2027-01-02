import { cliTextReply, createSideQuestions } from "./side-question.js";
import { SideChats, sideChatSend } from "./side-chats.js";
import {
  Debates,
  debateBegin,
  debateCreate,
  debateSend,
  debateUpdate,
} from "./debates.js";
import { gpuProbeScript, hostsInCommand, parseGpuProbe } from "./gpu-usage.js";
import { antigravityCatalog } from "./side-antigravity.js";
import {
  claudeDebateEfforts,
  codexDebateEfforts,
  debateDecision,
  debatePosition,
  debateProviders,
  type DebateCatalog,
} from "../shared/debate.js";
import { sideBinding } from "../shared/side-question.js";
import express from "express";
import { MobileAccess } from "./mobile-access.js";
import { MobileGateway } from "./mobile-gateway.js";
import { DesktopAccess } from "./desktop-access.js";
import {
  currentWorkspaceName,
  desktopPreferenceKeys,
  workspacePages,
  workspaceSidebars,
  type DesktopWorkspace,
} from "../shared/desktop-workspace.js";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { MobileNetwork } from "./mobile-network.js";
import { TailscaleSetup } from "./tailscale-setup.js";
import {
  EditorFiles,
  createEditorRouter,
  EditorError,
} from "./editor-files.js";
import { MobileConversations } from "./mobile-conversation.js";
import { IdeChats, IdeChatError, createIdeChatRouter } from "./ide-chat.js";
import { IdeLiveChats } from "./ide-chat-live.js";
import { ResearchLabManager, labAsTeam } from "./research-manager.js";
import {
  researchSettings,
  validateResearchSettings,
  researchReconnectOptions,
} from "./research-settings.js";
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve, join, posix } from "node:path";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import { AutoApproval } from "./auto-approval.js";
import { LocalSessions } from "./local-sessions.js";
import {
  CliUpdates,
  reportSummary,
  windowsCliSystem,
} from "./cli-updates.js";
import { cliKinds, type CliKind } from "../shared/cli-updates.js";
import { Store } from "./store.js";
import { ViewConnections, viewConnectionEvent } from "./view-connections.js";
import { startRuntimeDiagnostics } from "./runtime-diagnostics.js";
import { Hub, errorText } from "./hub.js";
import { AntigravityHistory, findAntigravity } from "./antigravity.js";
import { Terminals } from "./terminals.js";
import { disconnectCategory } from "./durable-ssh.js";
import { Credentials } from "./credentials.js";
import { History } from "./history.js";
import {
  serializeHistoryDetailForRead,
  TerminalHistorySnapshots,
} from "./history-response.js";
import { historyActivities } from "./history-activity.js";
import { HistoryResumer } from "./history-resume.js";
import { ClaudeHistory } from "./claude-history.js";
import { Mailbox } from "./mailbox.js";
import { StateMessages } from "./state-messages.js";
import { AgentBridge } from "./agent-bridge.js";
import { PeerOpener } from "./peer-open.js";
import { PeerKnocks } from "./peer-talk.js";
import {
  ordinaryPeerMessage,
  parsePeerPrompt,
  peerMessageMark,
  peerMessagePrompt,
} from "../shared/peer-message.js";
import { createBridgeRouter } from "./bridge-router.js";
import {
  claudeUsageSnapshot,
  mergeClaudeUsage,
} from "../shared/terminal-usage.js";
import { CodexPeerRuntime } from "./codex-peer-runtime.js";
import { queueSharedCodexMessages } from "./shared-codex-queue.js";
import { TerminalUsageStore } from "./terminal-usage.js";
import { CodexUsageHistory } from "./codex-usage-history.js";
import { CodexAgentTelemetry } from "./codex-agent-telemetry.js";
import {
  ResearchLabs,
  researchCreateSchema,
  researchProposalSchema,
  researchStartSchema,
} from "./research-lab.js";
import { researchConversation } from "./research-conversation.js";
import {
  prepareResearchWorkspaces,
  prepareRemoteResearchWorkspaces,
} from "./research-workspaces.js";
import {
  annotationCaptureSchema,
  annotationCommentsSchema,
  annotationNumbersSchema,
} from "./terminal-annotations.js";
import { TerminalAnnotations } from "./terminal-annotations.js";
import { annotationReference } from "../shared/annotations.js";
import { isTerminalProtocolResponse } from "../shared/terminal-protocol-response.js";
import { Requests, answerSchema } from "./requests.js";
import { TerminalNotices } from "./terminal-notices.js";
import { RichTerminals } from "./rich-terminal.js";
import { LiveAnswers } from "./live-answers.js";
import type { LiveAnswerPiece } from "../shared/live-answer.js";
import { passwordConnection } from "./ssh-connect.js";
import { Files, UPLOAD_CHUNK_BYTES } from "./files.js";
import { SkillLibrary, createSkillRouter } from "./skill-library.js";
import { HostInsights, createInsightsRouter } from "./host-insights.js";
import { noteFileExists, probeNoteFolder } from "./note-probe.js";
import { Notes, type NotesDependencies } from "./notes.js";
import { createNotesRouter } from "./notes-router.js";
import { DayLog, type DayDependencies } from "./day-log.js";
import { createDayRouter } from "./day-router.js";
import { NotesSync } from "./notes-sync.js";
import { NotesTidy } from "./notes-tidy.js";
import { NightWork } from "./night.js";
import { Journal, type JournalDependencies } from "./journal.js";
import type { JournalConversation } from "./journal-source.js";
import { readTeamChat, teamChatId, teamOfChat } from "./journal-team.js";
import { createJournalRouter } from "./journal-router.js";
import { createTeamGit } from "./team-git.js";
import { createTeamNotes, projectFile } from "./team-notes.js";
import type { TeamsDependencies } from "./team-ports.js";
import { createTeamProviders } from "./team-providers.js";
import { createTeamShell } from "./team-shell.js";
import { createTerminalTeams } from "./team-terminal-tools.js";
import { Turns } from "./team-turn.js";
import { createTeamUsage } from "./team-usage.js";
import { Teams } from "./teams.js";
import { createTeamLook, createTeamsRouter } from "./teams-router.js";
import { noteLine } from "./note-render.js";
import { dayKey } from "../shared/day.js";
import type { AgentProvider } from "../shared/agent-provider.js";
import { TerminalWorkMonitor } from "./terminal-work.js";
import { sendDownloadFile, sendMediaFile } from "./file-media.js";
import { HtmlPreviews } from "./html-preview.js";
import { UPLOAD_ENTRY_LIMIT } from "../shared/upload-tree.js";
import { pipeline } from "node:stream/promises";
import { allowedHost, allowedOrigin, validToken } from "./security.js";
import { shellQuote, sshAliases } from "./ssh.js";
import type { ServerEvent, TerminalInfo } from "../shared/types.js";
import { SideShells } from "./side-shells.js";

const port = Number(process.env.HARBOR_PORT || process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("PORT must be between 1024 and 65535");
const token = randomBytes(32).toString("hex");
const store = new Store();
const runtimeDiagnostics = startRuntimeDiagnostics(store.directory);
const hub = new Hub(store);
const terminals = new Terminals({ directory: store.directory });
// A plain shell beside an AI terminal; never listed with the terminals.
const sideShells = new SideShells({
  parent: (id) => terminals.list().find((t) => t.id === id),
  host: (id) => hub.host(id),
  password: (hostId) => passwordFor(hostId),
});
/** The manager that owns this id: a side shell or a listed terminal. */
const ptyOf = (id: string) =>
  sideShells.parentOf(id) ? sideShells.terminals : terminals;
/** Who may type in a side shell is whoever controls its AI terminal. */
const authorityOf = (id: string) => sideShells.parentOf(id) ?? id;
const richTerminals = new RichTerminals(
  12000,
  join(store.directory, "rich-answers.json"),
);
const liveAnswers = new LiveAnswers();
const terminalAnnotations = new TerminalAnnotations(store.directory);
const credentials = new Credentials(store.directory);
const history = new History();
const terminalUsage = new TerminalUsageStore();
let hostInsights: HostInsights | undefined;
const codexUsageHistory = new CodexUsageHistory();
const codexAgentTelemetry = new CodexAgentTelemetry();
const claudeHistory = new ClaudeHistory();
const antigravityHistory = new AntigravityHistory(
  join(store.directory, "antigravity"),
  async(host,id,cursor)=>{
    const match=()=>terminals.list().find(t=>!t.exited && t.hostId===host.id && t.nativeAgySessionId===id && t.agentSessionId===id && t.agentKind==="antigravity");
    const t=match();if(!t)return;
    const page=await files.nativeAgyPage(host,id,t.cwd,cursor);
    if(match()?.id!==t.id)throw Error("조회 중 Antigravity 세션이 바뀌었습니다.");
    return page;
  },
);
const historyProvider = z
  .enum(["codex", "claude", "antigravity"])
  .default("codex");
const historySnapshots = new TerminalHistorySnapshots();
const historyReader = (
  provider: import("../shared/agent-provider.js").AgentProvider,
) =>
  provider === "antigravity"
    ? antigravityHistory
    : provider === "claude"
      ? claudeHistory
      : history;
/** A list of a server's conversations. Those of a team's members are read on
 * the page of their team; a page that held nothing else is passed over. */
async function withoutMembers<T extends { data: { id: string }[]; nextCursor: string | null }>(
  hostId: string,
  provider: AgentProvider,
  cursor: string | undefined,
  read: (cursor?: string) => Promise<T>,
): Promise<T> {
  for (let left = 20; ; left--) {
    const page = await read(cursor);
    const data = page.data.filter((chat) => !teams.ownsSession(hostId, provider, chat.id));
    if (data.length || !page.data.length || !page.nextCursor || !left) return { ...page, data };
    cursor = page.nextCursor;
  }
}
// The rounds of two sessions that talk are nothing for the user to look at,
// but a question in between is. A CLI announces both alike, so a moment later
// its state tells.
const notices = new TerminalNotices((id) => {
  const talking = () =>
    bridge.talk.quiet(id, bridge.peers.runtime(id)?.sessionId);
  if (!talking()) return false;
  return new Promise((done) =>
    setTimeout(() => {
      const terminal = terminals.list().find((t) => t.id === id);
      done(talking() && terminal?.agentState !== "waiting");
    }, 1500),
  );
});
const requests = new Requests(store.directory, {
  terminal: (id) => terminals.list().find((item) => item.id === id),
  host: (id) => store.data.hosts.find((item) => item.id === id),
});
const autoApproval = new AutoApproval(
  requests,
  (id) => terminals.list().find((terminal) => terminal.id === id),
  () => broadcastState(),
);
history.asked = (threadId, since) => {
  const asker = terminals
    .list()
    .find((terminal) => terminal.agentSessionId === threadId);
  return asker
    ? mailbox
        .list(asker.id)
        .filter(
          (message) =>
            message.purpose === "question" &&
            ordinaryPeerMessage(message) &&
            message.sender.terminalId === asker.id &&
            message.createdAt >= since,
        )
        .map((message) => ({
          id: message.id,
          to: message.recipient.title,
          text: message.text.trim(),
        }))
    : [];
};
const mailbox = new Mailbox(store.directory, {
  terminal: (id) => terminals.list().find((item) => item.id === id),
  host: (id) => store.data.hosts.find((item) => item.id === id),
});
/** The last text of a Codex turn that runs. */
const codexAnswers = new Map<string, string>();
const peerFlushes = new Set<string>();
const peerFlushAgain = new Set<string>();
const sharedRetry = new Set<string>();
let researchManager: import("./research-manager.js").ResearchLabManager;
let research: ResearchLabs;
const peerGenerations = new Map<string, number>();
const codexPeers = new CodexPeerRuntime({
  onUsage: (id, usage) => terminalUsage.put(id, usage),
  onCrew: (id, sessionId, crew) =>
    terminalUsage.putCrew(id, "codex", sessionId, crew),
  onCompacted: (id) => terminalUsage.compact(id),
  connect: (id, peerPort) => terminals.connectPeerRuntime(id, peerPort),
  onSession: (id, sessionId) => {
    const runtime = bridge.peers.runtime(id);
    if (
      runtime?.state === "offline" ||
      !terminals.list().some((t) => t.id === id && !t.exited)
    )
      return;
    // The control connection identifies the primary conversation immediately,
    // including /resume before the next deferred native prompt hook.
    if (bridge.annotations.isReady(id))
      bridge.annotations.markReady(id, sessionId);
    bridge.setPeerRuntime(id, {
      kind: "codex",
      sessionId,
      state: runtime?.sessionId === sessionId ? runtime.state : "idle",
      delivery: "automatic",
    });
  },
  onState: (id, state, detail) => {
    const runtime = bridge.peers.runtime(id);
    bridge.setPeerRuntime(id, {
      kind: "codex",
      sessionId: runtime?.sessionId,
      state,
      delivery:
        state === "offline" ? "unavailable" : detail ? "poll" : "automatic",
      detail,
    });
  },
  onDelivered: (id, messageId, sessionId) => {
    try {
      const message = bridge.ackPeerDelivery(id, messageId, sessionId);
      if (ordinaryPeerMessage(message))
        bridge.talk.prompted(id, peerMessagePrompt(message), sessionId);
    } catch {
      /* The native conversation may have closed. */
    }
  },
  onAvailable: (id) => {
    void flushPeerMessages(id);
  },
  onTurnFailed: (id, sessionId, notice) => {
    terminals.markTurnEnding(id, sessionId, "failed");
    research?.nativeFailure(id, sessionId, notice);
  },
  onTurnCompleted: (id, sessionId, turnId) => {
    // Codex's own hook usually told already.
    const last = codexAnswers.get(id);
    bridge.talk.answered(id, last, sessionId, turnId);
    codexAnswers.delete(id);
    if (!bridge.talk.quiet(id, sessionId))
      mobile.completions.completed(id, sessionId, `codex-turn:${turnId}`);
  },
  // A turn that failed comes here first, then to onTurnFailed.
  onTurnStopped: (id, sessionId, turnId) => {
    terminals.markTurnEnding(id, sessionId, "stopped");
    bridge.talk.ended(id, sessionId, turnId);
  },
  onAnswer: (id, answer) => {
    if (answer.phase !== "commentary") codexAnswers.set(id, answer.text);
    const terminal = terminals
      .list()
      .find((item) => item.id === id && !item.exited);
    if (
      !terminal ||
      terminal.agentKind !== "codex" ||
      terminal.agentSessionId !== answer.sessionId
    )
      return;
    richTerminals.publishCard(id, {
      requestId: answer.id,
      sessionId: answer.sessionId,
      text: answer.text,
      cwd: answer.cwd || terminal.cwd,
      columns: 80,
      viewportRows: 30,
    });
  },
});
async function flushPeerMessages(id: string) {
  if (peerFlushes.has(id)) {
    peerFlushAgain.add(id);
    return;
  }
  const runtime = bridge.peers.runtime(id);
  const shared = runtime?.kind === "codex" && runtime.delivery === "shared";
  if (shared ? sharedRetry.has(id) : !codexPeers.available(id)) return;
  const sessionId = runtime?.sessionId;
  if (!sessionId) return;
  const events = bridge.peers.events(
    id,
    sessionId,
    shared ? "shared" : "automatic",
  );
  if (!events.messages.length) return;
  peerFlushes.add(id);
  try {
    if (shared) {
      await queueSharedCodexMessages({
        sessionId,
        messages: events.messages,
        connect: () => terminals.connectSharedCodex(id, sessionId),
        reserve: (messageId) => {
          const current = bridge.peers.runtime(id);
          const t = terminals.list().find((t) => t.id === id);
          return (
            current?.kind === "codex" &&
            current.delivery === "shared" &&
            current.state !== "offline" &&
            current.sessionId === sessionId &&
            t?.agentSessionId === sessionId &&
            !t.exited &&
            t.connectionState === "connected" &&
            mailbox.reserveQueue(id, messageId, sessionId)
          );
        },
        accepted: (messageId) => {
          mailbox.offer(id, messageId, sessionId);
        },
        rejected: (messageId) => {
          mailbox.releaseQueue(id, messageId, sessionId);
        },
      });
      return;
    }
    for (const message of events.messages) {
      const ordinary = ordinaryPeerMessage(message);
      // One that works gets it when it is done. In Codex's queue it would
      // stand behind a question of its own that waits for this very session.
      if (ordinary && bridge.peers.runtime(id)?.state !== "idle") continue;
      if (ordinary) bridge.peers.queued(message.id);
      const taken = await codexPeers.deliver(id, {
        ...message,
        prompt: bridge.codexPrompt(id, message),
        recipientSessionId: message.recipient.sessionId,
      });
      if (!taken && ordinary) bridge.peers.queued(message.id, false);
      if (!taken) break;
      // One begins a turn; the next waits for its end.
      if (ordinary) break;
    }
  } catch {
    if (shared && !sharedRetry.has(id)) {
      sharedRetry.add(id);
      setTimeout(() => {
        sharedRetry.delete(id);
        void flushPeerMessages(id);
      }, 30000).unref();
    }
  } finally {
    peerFlushes.delete(id);
    if (
      peerFlushAgain.delete(id) &&
      (shared ||
        bridge
          .peerEvents(id)
          .messages.some(
            (next) =>
              !events.messages.some((previous) => previous.id === next.id),
          ))
    )
      queueMicrotask(() => void flushPeerMessages(id));
  }
}
// The shared notes. This PC keeps the only original; see notes-sync.ts for
// the servers' copies and notes-tidy.ts for the nightly tidy-up.
const noteDependencies: NotesDependencies = {
  terminals: () => terminals.list(),
  host: (id) => store.data.hosts.find((item) => item.id === id),
  probe: async (hostId, cwd) => {
    const host = hub.host(hostId);
    await passwordFor(hostId);
    return probeNoteFolder(host, cwd, (...input) => files.remoteExchange(...input));
  },
  exists: async (hostId, path, cwd) => {
    const host = hub.host(hostId);
    await passwordFor(hostId);
    return noteFileExists(host, path, cwd, (...input) =>
      files.remoteExchange(...input),
    );
  },
  inLab: (id) =>
    research
      .list()
      .some(
        (lab) =>
          lab.status !== "completed" &&
          lab.participants.some((participant) => participant.terminalId === id),
      ),
  changed: () => broadcastState(),
  result: ({ terminalId, ...from }, result) => {
    dayLog.result(terminalId, result, from);
  },
};
/** False when this run has nowhere to keep them: then no server hands over its
 * lines, and no AI tidies up. */
let notesKept = true;
const openNotes = () => {
  try {
    return new Notes(join(store.directory, "notes"), noteDependencies);
  } catch (error) {
    console.warn("Project notes could not be opened; Harbor runs without them:", error);
    notesKept = false;
    return new Notes(
      undefined,
      noteDependencies,
      "노트 폴더를 열지 못했습니다. 이번 실행에서 적은 노트는 저장되지 않습니다. Harbor를 다시 시작해 보세요.",
    );
  }
};
const notes = openNotes();
let notesFailedAt = 0;
/** The notes never break the app's state, a debate or a lab. */
const withNotes = <T>(call: () => T): T | undefined => {
  try {
    return call();
  } catch (error) {
    if (Date.now() - notesFailedAt >= 60_000) {
      notesFailedAt = Date.now();
      console.warn("Project notes failed:", error);
    }
    return undefined;
  }
};
// The page of the day: what each conversation did and when (day-log.ts).
const dayDependencies: DayDependencies = {
  terminals: () => terminals.activityList(),
  lastOutput: (id) => terminals.lastOutput(id),
  requests: () => requests.list(),
  doing: (id) =>
    withNotes(
      () =>
        notes.store
          .list()
          .flatMap((notebook) => notebook.work)
          .find((work) => work.author.terminalId === id)?.text,
    ),
  hostName: (id) => store.data.hosts.find((item) => item.id === id)?.name,
  project: (hostId, cwd, sessionId) =>
    withNotes(() => notes.projectOf(hostId, cwd, sessionId)),
  read: async (hostId, provider, sessionId) => {
    const detail = await historyReader(provider).read(
      hub.host(hostId),
      await passwordFor(hostId),
      sessionId,
      undefined,
      { includeActivity: true },
    );
    return detail.timeline || detail.items;
  },
  exists: (...input) => noteDependencies.exists(...input),
  changed: () => {
    broadcastState();
    mobile.changed();
  },
};
const openDay = () => {
  try {
    return new DayLog(join(store.directory, "day"), dayDependencies);
  } catch (error) {
    console.warn("The day's record could not be opened; this run is not kept:", error);
    return new DayLog(undefined, dayDependencies);
  }
};
const dayLog = openDay();
// A notebook that cannot be read right now may be a project.
terminals.configureNotes(
  () =>
    withNotes(
      () =>
        notes.held().length > 0 ||
        notes.store.list().some((notebook) => notebook.kind === "project"),
    ) ?? false,
);
const peerOpener: PeerOpener = new PeerOpener({
  terminals: () => terminals.list(),
  host: (id) => hub.host(id),
  create: async (host, cwd, options) => {
    const opened = await terminals.create(
      host,
      cwd,
      await passwordFor(host.id),
      options,
    );
    broadcastState();
    return opened;
  },
  runtime: (id) => bridge.peers.runtime(id),
  input: (id) => terminals.promptInput(id),
});
/** AgY on a server at work, by its own hooks. */
const agyWorks = new Set<string>();
/** Where no hook hands over an answer: AgY keeps it in its record alone, and
 * a Codex on a shared server can run without Harbor's hooks. The record is
 * read when the turn ends, and now and then when nothing tells. */
const answerReads = new Map<string, ReturnType<typeof setTimeout>>();
/** What the terminal's AI said to this question; no text when it stopped. */
async function savedAnswer(
  { id, hostId, agentKind, agentSessionId, cwd }: TerminalInfo,
  asked: string,
): Promise<{ text?: string } | undefined> {
  if (await terminals.codexWorks(id)) return;
  const codex = agentKind === "codex";
  if (!codex && !agentSessionId) return;
  const host = hub.host(hostId);
  const password = await passwordFor(hostId);
  // A Codex resumed from its own list has not said which conversation it is.
  const sessions = agentSessionId
    ? [agentSessionId]
    : (await history.list(host, password)).data.slice(0, 3).map((t) => t.id);
  for (const sessionId of sessions) {
    const { items } = codex
      ? await history.read(host, password, sessionId)
      : await files.nativeAgyPage(host, sessionId, cwd);
    const from = items.findIndex(
      (item) =>
        item.kind === "user" &&
        parsePeerPrompt(item.head ?? item.text)?.mark ===
          peerMessageMark(asked),
    );
    if (from < 0) continue;
    const next = items.findIndex((item, i) => i > from && item.kind === "user");
    const said = items.slice(from + 1, next < 0 ? undefined : next);
    if (!codex)
      return said.filter((item) => item.phase === "final_answer").at(-1);
    if (items[from].turnStatus === "completed")
      return (
        said
          .filter(
            (item) => item.kind === "assistant" && item.phase !== "commentary",
          )
          .at(-1) ?? {}
      );
    // A turn that runs elsewhere reads as stopped too, but its screen moves.
    return items[from].turnStatus !== "inProgress" &&
      Date.now() - (terminals.lastOutput(id) ?? 0) > 20_000
      ? {}
      : undefined;
  }
}
function readAnswer(id: string, tries = 0) {
  clearTimeout(answerReads.get(id));
  answerReads.delete(id);
  const asked = bridge.talk.answering(id);
  const terminal = terminals.list().find((t) => t.id === id && !t.exited);
  if (
    !asked ||
    (terminal?.agentKind !== "antigravity" && terminal?.agentKind !== "codex")
  )
    return;
  void savedAnswer(terminal, asked)
    .then((answer) => {
      if (answer && bridge.talk.answering(id) === asked)
        bridge.talk.answered(id, answer.text, terminal.agentSessionId);
    })
    .catch(() => {})
    .finally(() => {
      if (bridge.talk.answering(id) === asked && !answerReads.has(id))
        answerReads.set(
          id,
          setTimeout(
            () => readAnswer(id, tries + 1),
            tries < 4 ? 700 : 15_000,
          ).unref(),
        );
    });
}
const peerKnocks = new PeerKnocks({
  next: (id) => {
    const terminal = terminals.list().find((t) => t.id === id);
    if (
      !terminal ||
      terminal.exited ||
      terminal.connectionState !== "connected"
    )
      return;
    if (terminal.agentKind === "claude") {
      const runtime = bridge.peers.runtime(id);
      return runtime?.kind === "claude" &&
        (runtime.delivery === "hook" || runtime.delivery === "automatic") &&
        runtime.state === "idle"
        ? bridge.peers.undelivered(id, runtime.sessionId)[0]
        : undefined;
    }
    // A Codex with a server of Harbor's own is told there. One that was
    // resumed has none: it runs by itself or on Codex's shared server.
    if (terminal.agentKind === "codex")
      return bridge.peers.runtime(id)?.delivery === "automatic"
        ? undefined
        : bridge.peers.undelivered(id, terminal.agentSessionId)[0];
    // Its spinner draws all the time while it works.
    return terminal.agentKind === "antigravity" &&
      terminal.program !== "antigravity" &&
      !(
        agyWorks.has(id) &&
        Date.now() - (terminals.lastOutput(id) ?? 0) < 5_000
      )
      ? bridge.peers.undelivered(id, terminal.agentSessionId)[0]
      : undefined;
  },
  enter: (id, message, begin) => {
    const kind = terminals.list().find((t) => t.id === id)?.agentKind;
    return terminals.enter(
      id,
      (kind === "codex" && bridge.codexPrompt(id, message)) ||
        peerMessagePrompt(message, kind === "claude" ? "short" : "whole"),
      begin,
    );
  },
  entered: (id, message) => {
    const terminal = terminals.list().find((t) => t.id === id);
    // Claude's own hook tells the same, and Codex's where it runs.
    if (!terminal || terminal.agentKind === "claude") return;
    bridge.talk.prompted(
      id,
      peerMessagePrompt(message),
      terminal.agentSessionId,
    );
    clearTimeout(answerReads.get(id));
    answerReads.set(
      id,
      setTimeout(() => readAnswer(id, 4), 15_000).unref(),
    );
  },
  reserve: (id, message) =>
    mailbox.reserveQueue(id, message.id, message.recipient.sessionId),
  held: (id, reason) => {
    if (bridge.peers.hold(id, reason)) broadcastState();
  },
});
const bridge: AgentBridge = new AgentBridge(mailbox, {
  openPeer: (id, input) => peerOpener.open(id, input),
  onAntigravityTurn: (id, working) => {
    if (working) agyWorks.add(id);
    else agyWorks.delete(id);
  },
  onAntigravityStop: (id, conversationId, finished) => {
    if (!finished) terminals.markTurnEnding(id, conversationId, "stopped");
    readAnswer(id);
    peerKnocks.look(id);
  },
  notes: () => notes,
  day: () => dayLog,
  works: (id) => terminals.works(id),
  dialogOpen: async (id) => (await terminals.promptInput(id)) === "unknown",
  manager: () => researchManager,
  teams: () => terminalTeams,
  annotations: terminalAnnotations,
  onRichRequest: (id, input) => richTerminals.request(id, input),
  onLiveRequest: (id, input) => liveAnswers.append(id, input),
  research: () => research,
  requests,
  onChange: () => broadcastState(),
  terminals: () => terminals.list(),
  host: (id) => store.data.hosts.find((item) => item.id === id),
  onConnected: (id, kind) => terminals.markAgentConnected(id, kind),
  onState: (id, status) => terminals.markAgentState(id, status),
  acceptCodexSession: (id, sessionId) => {
    const primary = codexPeers.currentSession(id);
    return !primary || primary === sessionId;
  },
  approveAntigravityTool: (id, sessionId, tool) =>
    autoApproval.approveTool(id, sessionId, tool),
  onPeerRuntime: (id, runtime) => {
    terminals.markPeerRuntime(id, runtime);
    if (runtime.state === "offline") {
      terminalUsage.clear(id);
      peerGenerations.set(id, (peerGenerations.get(id) || 0) + 1);
      codexPeers.dispose(id);
    } else if (runtime.kind === "codex") {
      if (runtime.delivery === "shared") {
        peerGenerations.set(id, (peerGenerations.get(id) || 0) + 1);
        codexPeers.dispose(id);
      } else if (runtime.endpoint) {
        const generation = (peerGenerations.get(id) || 0) + 1;
        peerGenerations.set(id, generation);
        void codexPeers.attach(id, runtime.endpoint).catch(() => {
          const previous = bridge.peers.runtime(id);
          if (
            peerGenerations.get(id) !== generation ||
            previous?.state === "offline" ||
            !terminals.list().some((t) => t.id === id && !t.exited)
          )
            return;
          bridge.setPeerRuntime(id, {
            kind: "codex",
            sessionId: previous?.sessionId,
            state: previous?.state ?? "idle",
            delivery: "poll",
            detail:
              "자동 수신 연결을 사용할 수 없습니다. 받은 메시지 확인을 요청하세요.",
          });
        });
      } else if (runtime.sessionId)
        codexPeers.setSession(id, runtime.sessionId);
      void flushPeerMessages(id);
    }
  },
  onClaudeContinuation: (id, sessionId) => {
    terminals.markClaudeContinuation(id, sessionId);
    mobile.completions.continued(id);
  },
  onAntigravityCompleted: async (id, sessionId, turnId) => {
    const terminal = terminals
      .list()
      .find(
        (t) =>
          t.id === id &&
          !t.exited &&
          t.program === "antigravity" &&
          t.agentSessionId === sessionId,
      );
    if (!terminal) return;
    const detail = await antigravityHistory.read(
      hub.host(terminal.hostId),
      undefined,
      sessionId,
    );
    const answer = detail.items.find(
      (m) =>
        m.turnId === turnId &&
        m.kind === "assistant" &&
        m.turnStatus === "completed",
    );
    bridge.talk.answered(id, answer?.text, sessionId);
    if (
      !answer?.text ||
      !terminals
        .list()
        .some((t) => t.id === id && !t.exited && t.agentSessionId === sessionId)
    )
      return;
    if (
      answer.text.length <= 128000 &&
      Buffer.byteLength(answer.text) <= 256000
    )
      richTerminals.publishCard(id, {
        sessionId,
        requestId: answer.id,
        text: answer.text,
        cwd: terminal.cwd,
        columns: 80,
        viewportRows: 30,
      });
    if (!bridge.talk.quiet(id, sessionId))
      mobile.completions.completed(id, sessionId, turnId);
  },
  onClaudeEvent: (id, event) => {
    if (
      event.hook_event_name === "SessionStart" ||
      event.hook_event_name === "SessionEnd"
    )
      terminalUsage.clear(id);
    terminals.markClaudeEvent(id, event);
    if (event.transcript_path) {
      const terminal = terminals.list().find((t) => t.id === id);
      if (terminal)
        claudeHistory.noteTranscript(
          terminal.hostId,
          event.session_id,
          event.transcript_path,
        );
    }
    mobile.completions.claudeEvent(id, event);
    if (event.hook_event_name === "Notification") {
      const title =
        terminals.list().find((t) => t.id === id)?.title || "Claude";
      notices.append(
        id,
        title,
        `\x1b]9;${String(event.message || "Claude 입력을 확인하세요.").replace(/[\x00-\x1f\x7f]/g, " ")}\x07`,
      );
    }
  },
  onUsage: (id, usage) => {
    terminalUsage.put(id, usage);
    const terminal = terminals.list().find((t) => t.id === id);
    if (terminal) hostInsights?.observe(terminal.hostId, usage);
  },
});
terminals.on("peer-runtime-restored", (id, runtime) =>
  bridge.setPeerRuntime(id, runtime),
);
terminals.on("rest", (id, sessionId) => bridge.claudeRests(id, sessionId));
research = new ResearchLabs(store.directory, mailbox, {
  terminal: (id) => terminals.list().find((t) => t.id === id),
  host: (id) => store.data.hosts.find((h) => h.id === id),
  runtime: (id) => bridge.peers.runtime(id),
  artifact: async (hostId, root, cwd, filename) => {
    const host = hub.host(hostId);
    await passwordFor(host.id);
    return files.researchArtifact(host, root, cwd, filename);
  },
});
research.on("change", () => broadcastState());
/** A finished lab leaves its result on the board of its project. */
const shareLabResults = () =>
  withNotes(() =>
    notes.shareLabs(
      research
        .list()
        .filter((lab) => lab.status === "completed")
        .map(({ id, hostId, cwd, title, bestResult }) => ({
          id,
          hostId,
          cwd,
          title,
          text: bestResult,
        })),
    ),
  );
research.on("change", shareLabResults);
const notesSync = new NotesSync({
  notes,
  terminals: () => terminals.list(),
  scope: (id) => bridge.processScope(id),
  exchange: async (hostId, command, input) => {
    const host = hub.host(hostId);
    await passwordFor(hostId);
    return files.remoteExchange(host, command, input);
  },
});
/** One answer without tools from an AI on this PC, for the work at night. */
const askAtNight = async (provider: AgentProvider, prompt: string, signal: AbortSignal) => {
  // An empty folder: no project's own instructions join the prompt.
  const cwd = join(store.directory, "notes", "tidy");
  mkdirSync(cwd, { recursive: true });
  const reply = await cliTextReply(
    hub.host("local"),
    undefined,
    { provider, cwd },
    {},
    prompt,
    AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]),
  );
  return reply.text;
};
const notesTidy = new NotesTidy({
  notes,
  hostName: (id) => store.data.hosts.find((item) => item.id === id)?.name || "서버",
  read: async ({ hostId, provider, sessionId }) =>
    (
      await historyReader(provider).read(
        hub.host(hostId),
        await passwordFor(hostId),
        sessionId,
      )
    ).items,
  ask: askAtNight,
});
// The journal: a page a day and one a week, kept for good (journal.ts).
const PICTURE_BYTES = 4 * 1024 * 1024;
const journalDependencies: JournalDependencies = {
  settings: () => notes.settings,
  recordedDays: () => dayLog.dates(),
  brief: (date) => dayLog.brief(date),
  recorded: (date) => (dayLog.dates().at(-1) ?? date) < date,
  tasks: (from, to) => dayLog.between(dayKey(from), from, to),
  hostName: (id) => store.data.hosts.find((item) => item.id === id)?.name || "",
  project: dayDependencies.project,
  projectName: (id) => notes.store.find(id)?.name,
  goal: (id) => {
    const project = notes.store.find(id);
    return [
      ...(project?.goal ? [`사용자가 적은 목표: ${project.goal.slice(0, 800)}`] : []),
      ...(project?.constraints
        ? [`사용자가 적은 고정 조건: ${project.constraints.slice(0, 800)}`]
        : []),
    ];
  },
  notes: (id, from, to) =>
    (notes.store.find(id)?.entries || [])
      .filter((entry) => !entry.archived && entry.kind !== "post" && entry.at >= from && entry.at < to)
      .slice(-12)
      .map((entry) => noteLine(entry, 400)),
  exists: (...input) => noteDependencies.exists(...input),
  ask: askAtNight,
  changed: () => {
    broadcastState();
    mobile.changed();
  },
  conversations: async (from, to, all) => {
    const found = new Map<string, JournalConversation>();
    for (const chat of notes.heard(from)) found.set(`${chat.hostId}\n${chat.sessionId}`, chat);
    for (const { id, title, hostId, cwd, createdAt, updatedAt } of teams.list().teams)
      if (updatedAt >= from && createdAt < to)
        found.set(teamChatId(id), {
          hostId,
          provider: teams.get(id).members[0]?.provider ?? "claude",
          sessionId: teamChatId(id),
          title: `팀 · ${title}`,
          cwd,
        });
    let missed = 0;
    if (all) {
      const hosts = new Set([
        "local",
        ...terminals.list().filter((t) => !t.exited).map((t) => t.hostId),
      ]);
      for (const hostId of hosts)
        for (const provider of ["claude", "codex"] as const)
          try {
            const password = await passwordFor(hostId);
            let cursor: string | undefined;
            for (let page = 0; page < 6; page++) {
              const list = await historyReader(provider).list(hub.host(hostId), password, { cursor });
              const recent = list.data.filter((thread) => thread.updatedAt >= from);
              for (const { id, title, cwd } of recent)
                if (!found.has(`${hostId}\n${id}`) && !teams.ownsSession(hostId, provider, id))
                  found.set(`${hostId}\n${id}`, { hostId, provider, sessionId: id, title, cwd });
              if (!list.nextCursor || recent.length < list.data.length) break;
              cursor = list.nextCursor;
            }
          } catch {
            // A CLI that is not on this server has no conversations there.
            if (hostId !== "local") missed++;
          }
    }
    return { found: [...found.values()], missed: Math.ceil(missed / 2) };
  },
  read: async (chat, cursor, activity, to) => {
    const team = teamOfChat(chat.sessionId);
    if (team) return readTeamChat(teams, team, cursor, to);
    const host = hub.host(chat.hostId);
    const password = await passwordFor(chat.hostId);
    const options = { includeActivity: activity, times: true };
    const detail =
      chat.provider === "antigravity"
        ? await files
            .nativeAgyPage(host, chat.sessionId, chat.cwd, cursor)
            .catch(() => antigravityHistory.read(host, password, chat.sessionId, cursor, options))
        : await historyReader(chat.provider).read(host, password, chat.sessionId, cursor, options);
    return { items: (activity && detail.timeline) || detail.items, nextCursor: detail.nextCursor };
  },
  picture: async (hostId, path, cwd) => {
    const host = hub.host(hostId);
    await passwordFor(hostId);
    const file = await files.image(host, await files.resolvePath(host, path, cwd));
    if (file.size > PICTURE_BYTES || !/^image\/(?:png|jpeg|gif)$/.test(file.mime)) return;
    const chunks: Buffer[] = [];
    for await (const chunk of file.read()) chunks.push(Buffer.from(chunk));
    return { bytes: Buffer.concat(chunks), modifiedAt: file.modifiedAt };
  },
};
const openJournal = () => {
  try {
    return new Journal(join(store.directory, "journal"), journalDependencies);
  } catch (error) {
    console.warn("The journal could not be opened; no page is written:", error);
    return new Journal(undefined, journalDependencies);
  }
};
const journal = openJournal();
const nightWork = new NightWork(journal, notesTidy);
researchManager = new ResearchLabManager({
  labs: research,
  terminals: () => terminals.list(),
  runtime: (id) => bridge.peers.runtime(id),
  hosts: () => store.data.hosts,
  close: (id) => terminals.close(id),
  startTeam: (terminalId, input) => terminalTeams.start(terminalId, input),
});
const researchTick = setInterval(() => research.tick(), 5000);
researchTick.unref();
// SSH forwards only this listener. Never expose bootstrap/UI routes through it.
const bridgeApp = createBridgeRouter(bridge);
const bridgeServer = createServer(bridgeApp);
await new Promise<void>((resolve, reject) => {
  bridgeServer.once("error", reject);
  bridgeServer.listen(0, "127.0.0.1", resolve);
});
const bridgePort = (bridgeServer.address() as import("node:net").AddressInfo)
  .port;
terminals.configureBridge({
  port: bridgePort,
  issue: (id) => bridge.issue(id),
  revoke: (id) => bridge.revoke(id),
  restore: (id, issued) => bridge.restore(id, issued),
});
terminals.configureRecovery({
  hosts: () => store.data.hosts,
  password: (host) => passwordFor(host.id),
});
// Nightly updates of this PC's Codex, Claude Code and agy: idle conversations
// that run an older version reopen in their tabs on the new one.
const localCodexPath = () => {
  try {
    return hub.host("local").codexPath;
  } catch {
    return undefined;
  }
};
const cliUpdates = new CliUpdates(
  join(store.directory, "cli-updates.json"),
  {
    sessions: () => terminals.agentSessions(),
    promptInput: (id) => terminals.promptInput(id),
    suspend: (id, note) => terminals.suspendLocal(id, note),
    resume: (id, plan, note) => {
      let host;
      try {
        host = hub.host(plan.hostId);
      } catch {
        host = undefined;
      }
      return terminals.resumeLocal(id, host, plan, note);
    },
    busy: (id) =>
      research
        .list()
        .some(
          (lab) =>
            lab.status !== "completed" &&
            (lab.manager?.terminalId === id ||
              lab.participants.some(
                (participant) => participant.terminalId === id,
              )),
        ),
    notify: (report) => {
      const tabs = report.events.filter(
        (event) =>
          event.terminalId &&
          terminals.list().some((t) => t.id === event.terminalId),
      );
      const terminalId =
        tabs.at(-1)?.terminalId ||
        terminals.list().find((t) => !t.exited && t.hostId === "local")?.id;
      if (terminalId)
        notices.cliUpdate(report.night, terminalId, reportSummary(report));
    },
    teamTurns: (kind) => turnPrograms(kind),
  },
  windowsCliSystem(localCodexPath),
);
terminals.configureLocalEnvironment(() => cliUpdates.environment());
bridge.peers.on("change", () => {
  queueMicrotask(() => research.tick());
  for (const terminal of terminals.list()) {
    if (terminal.exited) continue;
    if (terminal.agentKind === "codex") void flushPeerMessages(terminal.id);
    if (terminal.agentKind) peerKnocks.look(terminal.id);
  }
});
// The user steps in while their AI waits for another session's answer. What
// they typed is on its way to the CLI first.
terminals.on("entered", (id) => {
  if (bridge.peers.isWaiting(id))
    setTimeout(() => bridge.peers.release(id), 300).unref();
});
const files = new Files((id) => hub.passwords.get(id));
const workMonitor = new TerminalWorkMonitor(files);
hostInsights = new HostInsights(files, history, passwordFor);
const htmlPreviews = new HtmlPreviews(files, (id) => hub.host(id));
hub.on("host-closed", (id) => files.close(id));
const app = express();
let desktopWorkspace: DesktopWorkspace | undefined;
const desktop: DesktopAccess = new DesktopAccess(
  () => mobile.access,
  () => mobile.controls,
);
const server = createServer(app);
app.disable("x-powered-by");
app.use((req, res, next) => {
  if (desktop.device(req)) {
    res.setHeader("Cache-Control", "no-store");
    next();
    return;
  }
  if (
    !allowedHost(req.headers.host, port) ||
    (!req.path.startsWith("/html-preview/") &&
      !allowedOrigin(req.headers.origin, port))
  ) {
    res.status(403).json({ error: "허용되지 않은 요청 출처입니다." });
    return;
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (req.path.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
    if (
      !["GET", "HEAD"].includes(req.method) &&
      !validToken(req.headers["x-harbor-token"], token)
    ) {
      res
        .status(403)
        .json({ error: "앱 연결이 만료되었습니다. 화면을 새로고침하세요." });
      return;
    }
  }
  next();
});
app.use("/html-preview", htmlPreviews.router);
app.use(express.json({ limit: "30mb" }));
/** A terminal whose AI waits for another session's answer is not at rest, also
 * when it has ended its turn: Harbor starts it again with the answer. */
const withTalks = (opened: TerminalInfo[], messages = mailbox.latest()) => {
  const awaiting = bridge.peers.awaiting(messages, (id) =>
    opened.some(
      (t) => t.id === id && !t.exited && t.connectionState === "connected",
    ),
  );
  return opened.map((terminal) => ({
    ...terminal,
    autoApproval: autoApproval.state(terminal.id),
    ...(awaiting.has(terminal.id) ? { awaitsPeer: true } : {}),
  }));
};
const state = () => {
  const current = hub.state();
  const opened = terminals.activityList();
  const messages = mailbox.latest();
  return {
    ...current,
    hosts: current.hosts.map((host) => ({
      ...host,
      hasSavedPassword: credentials.has(host),
      terminalConnected: opened.some(
        (terminal) => terminal.hostId === host.id && !terminal.exited,
      ),
    })),
    terminals: withTalks(opened, messages),
    mailbox: messages,
    requests: requests.list(),
    connections: bridge.connections(),
    notices: notices.list(),
    researchLabs: research.list(),
    notes: withNotes(() => notes.summary()),
    day: dayLog.summary(),
    journal: journal.summary(),
    teams: teams.list(),
  };
};
const stateMessages = new StateMessages(state);
const mobileRuntimeId = randomUUID();
const mobileConversations = new MobileConversations(
  (id) => terminals.list().find((item) => item.id === id),
  async (hostId, provider, sessionId, cursor, options) =>
    historyReader(provider).read(
      hub.host(hostId),
      await passwordFor(hostId),
      sessionId,
      cursor,
      options,
    ),
);
const liveIdeChats = new IdeLiveChats({
  terminals: () => terminals.list(),
  terminal: (id) => terminals.list().find((terminal) => terminal.id === id),
  cacheScope: (id) => {
    const host = hub.host(id);
    return JSON.stringify([
      host.id,
      host.kind,
      host.address,
      host.username,
      host.port,
      host.identityFile,
      host.codexPath,
    ]);
  },
  readHistory: async (id, provider, nativeId, cursor) =>
    historyReader(provider).read(
      hub.host(id),
      await passwordFor(id),
      nativeId,
      cursor,
      { times: true },
    ),
  codex: codexPeers,
  claude: {
    available: (id, nativeId) => {
      const runtime = bridge.peers.runtime(id);
      return (
        (runtime?.kind === "claude" || runtime?.kind === "antigravity") &&
        runtime.sessionId === nativeId &&
        runtime.delivery === "automatic" &&
        runtime.userInputVersion === 1 &&
        runtime.state !== "offline"
      );
    },
    send: async (id, input, beforeDispatch) => {
      await beforeDispatch();
      const runtime = bridge.peers.runtime(id);
      if (
        (runtime?.kind !== "claude" && runtime?.kind !== "antigravity") ||
        runtime.sessionId !== input.sessionId ||
        runtime.delivery !== "automatic" ||
        runtime.userInputVersion !== 1 ||
        runtime.state === "offline"
      )
        throw Object.assign(
          new IdeChatError(
            "현재 세션의 IDE 입력 연결을 확인하세요. 같은 터미널에서 입력할 수 있습니다.",
            409,
          ),
          { definiteRejection: true },
        );
      mailbox.sendIdeUser({
        toTerminalId: id,
        sessionId: input.sessionId,
        requestId: input.requestId,
        text: input.text,
      });
      return "queued";
    },
  },
});
const ideChats = new IdeChats({
  runtimeId: mobileRuntimeId,
  hub,
  live: liveIdeChats,
  openAntigravity: async (hostId, cwd, resumeId, guard) => {
    const host = hub.host(hostId);
    if (host.kind !== "local")
      throw new Error("Antigravity는 이 컴퓨터에서 실행할 수 있습니다.");
    const folder = resumeId
      ? (await antigravityHistory.summary(host, undefined, resumeId)).cwd
      : cwd;
    await guard();
    const terminal = resumeId
      ? await historyResumer.resume(host, resumeId, { provider: "antigravity" })
      : await terminals.create(host, folder || "", undefined, {
          program: "antigravity",
          resumeCwd: folder,
        });
    for (let i = 0; i < 200; i++) {
      await guard();
      const current = terminals.list().find((t) => t.id === terminal.id);
      if (!current || current.exited) break;
      if (current.agentSessionId && current.agentConnected)
        return current.agentSessionId;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error("Antigravity 터미널에서 로그인 및 연결 상태를 확인하세요.");
  },
  host: (id) => hub.host(id),
  password: passwordFor,
  resolveCwd: async (id, cwd) => {
    await passwordFor(id);
    const host = hub.host(id);
    const path = await files.resolvePath(host, cwd || "~", "~");
    return (await files.list(host, path)).path;
  },
  historyList: async (id, provider, options) => {
    const password = await passwordFor(id);
    return withoutMembers(id, provider, options.cursor, (cursor) =>
      historyReader(provider).list(hub.host(id), password, {
        ...options,
        cursor,
        includeAutomation: true,
      }),
    );
  },
  historyRead: async (id, provider, nativeId, cursor) =>
    historyReader(provider).read(
      hub.host(id),
      await passwordFor(id),
      nativeId,
      cursor,
      { times: true },
    ),
  nativeActive: (hostId, provider, nativeId) =>
    teams.ownsSession(hostId, provider, nativeId) ||
    terminals
      .list()
      .some(
        (terminal) =>
          !terminal.exited &&
          terminal.hostId === hostId &&
          terminal.agentKind === provider &&
          (terminal.agentSessionId || terminal.resumeThreadId) === nativeId,
      ),
});
const sideQuestions = createSideQuestions({
  terminal:id=>terminals.list().find(t=>t.id===id), screen:id=>terminals.sideContext(id),
  host:id=>hub.host(id), password:passwordFor,
  history:(b,host,password)=>historyReader(b.provider).read(host,password,b.sessionId,undefined,{includeActivity:true}),
  settings:async(b,host,password)=>{
    if(b.provider==="antigravity")return {model:(await antigravityHistory.usage(host,b.sessionId))?.model};
    if(b.provider==="claude")return {model:(await claudeHistory.usage(host,password,b.sessionId,b.cwd))?.model};
    const file=await history.usagePath(host,password,b.sessionId);
    if (!file) return {};
    for(const line of (await files.usageTail(host,file)).split("\n").reverse()){
      if(!line.includes('"turn_context"')) continue;
      try{
        const row=JSON.parse(line);
        if(row.type!=="turn_context" || typeof row.payload?.model!=="string") continue;
        const effort=row.payload.effort ?? row.payload.collaboration_mode?.settings?.reasoning_effort;
        return {model:row.payload.model,effort:typeof effort==="string" && /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(effort)?effort:undefined};
      }catch{ /* truncated or unrelated record */ }
    }
    return {model:(await codexUsageHistory.read(host.id,b.sessionId,file,
      start=>files.usageChunk(host,file,start),()=>files.usageTail(host,file)))?.model};
  },
});
const sideChats = new SideChats(store.directory, {
  binding: (id) => {
    const terminal = terminals.list().find((t) => t.id === id);
    return terminal && sideBinding(terminal);
  },
  ask: sideQuestions,
});
// The shell beside an AI terminal. Opening or closing it needs control of
// that terminal (the /api/terminals/:id guard); typing in it too.
app.get("/api/terminals/:id/shell", (req, res) => {
  const id = String(req.params.id);
  desktop.authorize(req, id, false);
  res.set("Cache-Control", "no-store").json({ shell: sideShells.get(id) ?? null });
});
app.post("/api/terminals/:id/shell", async (req, res) => {
  const { colors } = z
    .object({ colors: terminalColorsInput.optional() })
    .strict()
    .parse(req.body || {});
  res.json({ shell: await sideShells.open(String(req.params.id), colors) });
});
app.delete("/api/terminals/:id/shell", async (req, res) => {
  await sideShells.close(String(req.params.id));
  res.json({ ok: true });
});
app.get("/api/terminals/:id/side-chats", (req, res) => {
  const id = String(req.params.id);
  desktop.authorize(req, id, false);
  res.set("Cache-Control", "no-store").json({ chats: sideChats.list(id) });
});
app.post("/api/terminals/:id/side-chats", (req, res) => {
  const id = String(req.params.id);
  res.json({
    chat: sideChats.send(id, sideChatSend.parse(req.body), () =>
      desktop.authorize(req, id, true),
    ),
  });
});
app.post("/api/terminals/:id/side-chats/:chat/cancel", (req, res) => {
  const id = String(req.params.id);
  res.json({
    chat: sideChats.cancel(id, String(req.params.chat), () =>
      desktop.authorize(req, id, true),
    ),
  });
});
app.delete("/api/terminals/:id/side-chats/:chat", (req, res) => {
  const id = String(req.params.id);
  sideChats.remove(id, String(req.params.chat), () =>
    desktop.authorize(req, id, true),
  );
  res.json({ ok: true });
});
// Roundtable debates run one non-interactive CLI answer per turn, the same
// way side chats do, and never type into a user's terminal.
const gpuLooks = new Map<string, { at: number; look: Promise<string> }>();
const debates = new Debates(store.directory, {
  // Which server and GPU a debater's jobs use: only servers Harbor already
  // knows and has a saved password for, read-only (nvidia-smi and /proc).
  gpu: {
    hosts: (command) => hostsInCommand(command, [...hub.hosts.values()]),
    probe: async (hostId) => {
      const host = hub.hosts.get(hostId);
      if (!host || host.kind !== "ssh") return undefined;
      let cached = gpuLooks.get(hostId);
      if (!cached || Date.now() - cached.at > 8000) {
        cached = {
          at: Date.now(),
          look: files.researchCommand(
            host,
            `python3 -c ${shellQuote(`exec(${JSON.stringify(gpuProbeScript)})`)}`,
          ),
        };
        gpuLooks.set(hostId, cached);
        cached.look.catch(() => gpuLooks.delete(hostId));
      }
      const probe = parseGpuProbe(await cached.look);
      return probe && { host: host.name, probe };
    },
  },
  resolve: async (hostId, cwd) => {
    const host = hub.host(hostId);
    await passwordFor(hostId);
    const path = await files.resolvePath(host, cwd || "~", "~");
    return (await files.list(host, path)).path;
  },
  run: async ({ hostId, cwd, agent, access, system, prompt, job }, signal, progress) => {
    const host = hub.host(hostId);
    const reply = await cliTextReply(
      host,
      await passwordFor(hostId),
      { provider: agent.provider, cwd },
      { model: agent.model, effort: agent.effort, instructions: system },
      // Debaters and the moderator know what the project already knows. The
      // scribe (no role card) only writes the record.
      [system && withNotes(() => notes.discussion(hostId, cwd)), prompt]
        .filter(Boolean)
        .join("\n\n---\n\n"),
      signal,
      access,
      progress,
      // Claude and Codex answers keep running when Harbor stops.
      { id: job, root: join(store.directory, "debate-turns") },
      // An answer ends with its position line and the moderator's note with
      // its call; a note Claude adds after a background task ends does not.
      (text) =>
        debatePosition(text).position !== undefined ||
        debateDecision(text).decision !== undefined,
    );
    return { text: reply.text, model: reply.model };
  },
  concluded: (d, text) => {
    withNotes(() =>
      notes.conclude(d.hostId, d.cwd, {
        title: `토론 결론: ${d.title}`,
        text,
        record: d.scribe?.file,
        source: "토론",
      }),
    );
  },
});
// Teams: several AIs that work together for minutes or days. teams.ts is
// their conductor; their turns run apart from Harbor (team-turn.ts).
const teamPlace = {
  data: store.directory,
  host: (id: string) => hub.hosts.get(id),
  remote: async (
    hostId: string,
    command: string,
    input: string,
    options?: { timeoutMs?: number; limit?: number },
  ) => {
    // The connection takes the password from memory only.
    await passwordFor(hostId);
    return files.remoteExchange(hub.host(hostId), command, input, options);
  },
};
const turnsFolder = join(store.directory, "team-turns");
const turns = new Turns({ ...teamPlace, root: turnsFolder, password: passwordFor });
const teamDependencies: TeamsDependencies = {
  turns,
  git: createTeamGit(teamPlace),
  shell: createTeamShell(teamPlace),
  usage: createTeamUsage({
    quota: (hostId) => hostInsights!.quota(hub.host(hostId)),
    agy: (hostId) => hostInsights!.antigravityQuota.read(hub.host(hostId)),
  }),
  notes: createTeamNotes(notes, (id) => hub.hosts.get(id)?.name),
  resolve: async (hostId, cwd) => {
    const host = hub.host(hostId);
    await passwordFor(hostId);
    try {
      return await files.researchDirectory(host, cwd);
    } catch (error) {
      // 2 is what SFTP says for the same.
      if (["ENOENT", "ENOTDIR", 2].includes((error as { code: string | number }).code))
        throw Object.assign(new Error("이 폴더를 찾을 수 없습니다."), { status: 404 });
      throw error;
    }
  },
  host: (id) => hub.hosts.get(id),
  providers: createTeamProviders(teamPlace),
  updating: (hostId, provider) => cliUpdates.replacing === provider && hub.hosts.get(hostId)?.kind === "local",
  changed: () => {
    notices.followTeams(teams.list().teams);
    broadcastState();
    mobile.changed();
    tellDesktop();
  },
  notify: (team, kind, id) => {
    notices.team(team.id, team.title, kind);
    mobile.teamNotice(team.id, kind, id);
  },
  record: (entry) => {
    try {
      const { members, code, goal, createdAt } = teams.get(entry.teamId);
      const copies = [...members.map((member) => member.cwd), code?.shared];
      dayLog.record(
        { ...entry, files: entry.files.map((file) => projectFile(file, copies)) },
        teams
          .turns(entry.teamId)
          .filter((turn) => turn.task === entry.taskId)
          .map((turn) => [turn.startedAt, turn.endedAt ?? entry.endedAt]),
        { text: goal, at: createdAt },
      );
    } catch (error) {
      console.warn("The day's record misses the work of a team:", error);
    }
  },
};
const teams: Teams = new Teams(join(store.directory, "teams"), teamDependencies);
const terminalTeams = createTerminalTeams({
  teams,
  terminal: (id) => terminals.list().find((t) => t.id === id && !t.exited),
  project: (hostId, cwd) => withNotes(() => notes.projectOf(hostId, cwd)),
});
const teamAt = (hostId: string) =>
  teams
    .list()
    .teams.some((team) => team.hostId === hostId && team.status !== "done" && team.status !== "stopped");
/** The programs that carry the members' turns of one CLI on this computer. */
const turnPrograms = (kind: CliKind): number[] =>
  teams
    .list()
    .teams.filter((team) => team.working && hub.hosts.get(team.hostId)?.kind === "local")
    .flatMap((team) => teams.get(team.id).members)
    .flatMap(({ provider, turn }) => {
      if (!turn || provider !== kind) return [];
      try {
        return [Number(JSON.parse(readFileSync(join(turnsFolder, turn, "state.json"), "utf8")).runner.pid)];
      } catch {
        return [process.pid]; // It begins or ends right now, still below Harbor itself.
      }
    });
/** The app around this backend, which can be gone already. */
function toDesktop(message: { type: string }) {
  if (process.connected) process.send?.(message, undefined, undefined, () => {});
}
/** The desktop app stays in the background while a team works. */
function tellDesktop() {
  toDesktop({ type: "harbor:background", ...teams.background() });
}
app.get("/api/debates", (_req, res) => {
  res.json({ debates: debates.list() });
});
app.post("/api/debates", async (req, res) => {
  res.json({ debate: await debates.create(debateCreate.parse(req.body)) });
});
app.get("/api/debates/:id", (req, res) => {
  res.json({ debate: debates.get(String(req.params.id)) });
});
app.patch("/api/debates/:id", async (req, res) => {
  res.json({
    debate: await debates.update(
      String(req.params.id),
      debateUpdate.parse(req.body),
    ),
  });
});
app.post("/api/debates/:id/messages", (req, res) => {
  res.json({
    debate: debates.post(String(req.params.id), debateSend.parse(req.body).text),
  });
});
app.post("/api/debates/:id/aside", (req, res) => {
  res.json({
    debate: debates.aside(String(req.params.id), debateSend.parse(req.body).text),
  });
});
app.post("/api/debates/:id/frame", (req, res) => {
  res.json({
    debate: debates.frame(String(req.params.id), debateSend.parse(req.body).text),
  });
});
app.post("/api/debates/:id/begin", (req, res) => {
  res.json({
    debate: debates.begin(String(req.params.id), debateBegin.parse(req.body).brief),
  });
});
app.post("/api/debates/:id/next", (req, res) => {
  res.json({ debate: debates.next(String(req.params.id)) });
});
app.post("/api/debates/:id/summary", (req, res) => {
  res.json({ debate: debates.summarize(String(req.params.id)) });
});
app.post("/api/debates/:id/stop", (req, res) => {
  res.json({ debate: debates.stop(String(req.params.id)) });
});
app.post("/api/debates/:id/participants/:participant/skip", (req, res) => {
  res.json({
    debate: debates.skip(String(req.params.id), String(req.params.participant)),
  });
});
app.post("/api/debates/:id/scribe", (req, res) => {
  res.json({ debate: debates.record(String(req.params.id)) });
});
app.post("/api/debates/:id/scribe/skip", (req, res) => {
  res.json({ debate: debates.skipScribe(String(req.params.id)) });
});
app.delete("/api/debates/:id", (req, res) => {
  debates.remove(String(req.params.id));
  res.json({ ok: true });
});
const debateCatalogs = new Map<string, { at: number; catalog: DebateCatalog }>();
app.get("/api/hosts/:id/debate-models", async (req, res) => {
  const host = hub.host(String(req.params.id));
  const provider = z.enum(debateProviders).parse(req.query.provider);
  const key = host.id + "\0" + provider;
  const cached = debateCatalogs.get(key);
  if (cached && req.query.refresh !== "1" && Date.now() - cached.at < 600000) {
    res.json({ catalog: cached.catalog });
    return;
  }
  let catalog: DebateCatalog;
  if (provider === "claude")
    catalog = {
      provider,
      verified: false,
      efforts: claudeDebateEfforts,
      models: ["opus", "sonnet", "haiku", "fable"].map((id) => ({
        id,
        name: id[0].toUpperCase() + id.slice(1),
      })),
      note: "모델 ID를 직접 입력할 수도 있습니다.",
    };
  else if (provider === "codex") {
    const models = (
      await history.models(host, await passwordFor(host.id))
    ).map((m) => ({
      id: m.id,
      name: m.name,
      isDefault: m.isDefault,
      ...(m.efforts
        ? { efforts: m.efforts.filter((e) => e !== "default") }
        : {}),
      ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
    }));
    const listed = [...new Set(models.flatMap((m) => m.efforts || []))];
    catalog = {
      provider,
      verified: true,
      efforts: listed.length ? listed : codexDebateEfforts,
      models,
    };
  } else
    catalog = {
      provider,
      verified: true,
      ...(await antigravityCatalog(
        host,
        await passwordFor(host.id),
        AbortSignal.timeout(45000),
      )),
    };
  debateCatalogs.set(key, { at: Date.now(), catalog });
  res.json({ catalog });
});
const editorFiles = new EditorFiles({
  files,
  terminal: (id) => terminals.list().find((t) => t.id === id),
  host: (id) => hub.host(id),
  prepareHost: (id) => passwordFor(id),
});
app.use(
  "/api/editor",
  createEditorRouter(editorFiles, {
    authorize: (req, id, write) => {
      try {
        desktop.authorize(req, id, write);
      } catch {
        throw new EditorError(
          403,
          "CONTROL_REQUIRED",
          "다른 기기에서 제어 중입니다. ‘여기서 제어’를 누른 뒤 다시 저장하세요.",
        );
      }
    },
  }),
);
const mobile: MobileGateway = new MobileGateway(
  new MobileAccess(store.directory),
  {
    desktop: {
      http: desktop.http(app),
      upgrade: (request, socket, head) => {
        try {
          desktop.upgrade(request);
          upgradeWorkbench(request, socket, head);
        } catch {
          socket.destroy();
        }
      },
      revoke: (id) => desktop.revoke(id),
    },
    editor: editorFiles,
    controlChanged: () => broadcastTerminalControls(),
    ideChat: ideChats,
    resize: (id, cols, rows) => terminals.resize(id, cols, rows),
    annotate: (id, text, comment) => {
      const terminal = annotationTerminal(id);
      const capture = bridge.annotations.capture(id, {
        text,
        source: {
          hostName: hub.host(terminal.hostId).name,
          title: terminal.title,
          ...(terminal.cwd ? { cwd: terminal.cwd } : {}),
        },
      });
      bridge.annotations.attach(id, [
        { number: capture.number, annotation: comment },
      ]);
      return { reference: capture.reference };
    },
    state: () => ({
      runtimeId: mobileRuntimeId,
      hosts: store.data.hosts.map(({ id, name, kind }) => ({ id, name, kind })),
      terminals: withTalks(terminals.mobileList()),
      requests: requests.list(),
      day: dayLog.summary(),
      journal: journal.summary(),
      teams: teams.list(),
      labs: [],
    }),
    snapshot: (id) => terminals.bufferSnapshot(id),
    writing: (id) => liveAnswers.list(id),
    write: (id, data) => terminals.write(id, data),
    messageScreen: (id) => terminals.messageScreen(id),
    answer: (id, answer) => requests.respond(id, answer),
    day: (date) => dayLog.view(date),
    journal: () => journal,
    teams,
    answers: (id) => richTerminals.list(id),
    quota: async (kind, refresh) => {
      if (!hostInsights) return [];
      const local = hub.host("local");
      return kind === "accounts"
        ? hostInsights.quota(local, refresh)
        : [await hostInsights.antigravityQuota.read(local, refresh)];
    },
    conversation: (id, sessionId, cursor, options) =>
      mobileConversations.read(id, sessionId, cursor, options),
    upload: async (id, name, input) => {
      const target = await attachmentTarget(id);
      return files.upload(target.host, target.path, name, input, 0o600);
    },
    startUpload: async (id, name, size, owner) => {
      const target = await attachmentTarget(id);
      return files.startUpload(target.host, target.path, name, size, {
        owner,
        mode: 0o600,
        hosts: knownHost,
      });
    },
    uploadStatus: async (upload, owner) =>
      files.uploadStatus(await uploadHost(upload), upload, owner),
    writeUpload: async (upload, owner, offset, input) =>
      files.writeUpload(await uploadHost(upload), upload, owner, offset, input),
    finishUpload: async (upload, owner) =>
      files.finishUpload(await uploadHost(upload), upload, owner),
    cancelUpload: async (upload, owner) => {
      const hostId = files.uploadHost(upload);
      if (hostId) await files.cancelUpload(hub.host(hostId), upload, owner);
    },
  },
);
app.use(
  "/api/ide-chat",
  createIdeChatRouter(ideChats, {
    authorize: (request, { hostId, terminalId, write }) => {
      desktop.device(request);
      hub.host(hostId);
      if (write && terminalId) {
        try {
          desktop.authorize(request, terminalId, true);
        } catch (error) {
          throw new IdeChatError(
            error instanceof Error
              ? error.message
              : "터미널 제어권을 확인하세요.",
            409,
          );
        }
      }
    },
    actor: (request) => desktop.device(request)?.id || "local",
  }),
);
terminals.on("data", (id, data) => mobile.output(id, data));
terminals.on("resize", (id, cols, rows) => mobile.resize(id, cols, rows));
terminals.on("change", () => mobile.changed());
terminals.on("mobileActivity", () => mobile.changed());
requests.on("change", () => mobile.changed());
research.on("change", () => mobile.changed());
app.get("/api/mobile", (_req, res) => res.json(mobile.view()));
const mobileNetwork = new MobileNetwork();
const tailscaleSetup = new TailscaleSetup();
app.get("/api/mobile/setup", async (_req, res) =>
  res.json(await tailscaleSetup.status()),
);
app.post("/api/mobile/setup", (req, res) => {
  const { action } = z
    .object({ action: z.enum(["install", "login"]) })
    .strict()
    .parse(req.body);
  res.json(tailscaleSetup.start(action));
});
let mobileSetupBusy = false;
app.get("/api/mobile/network", async (_req, res) =>
  res.json(await mobileNetwork.status(mobile.access.config.port)),
);
app.post("/api/mobile/network", async (_req, res) => {
  if (mobileSetupBusy)
    throw new Error("모바일 연결 설정 중입니다. 잠시 기다려주세요.");
  if (!mobile.view().listening)
    throw new Error("먼저 모바일 연결 설정을 저장하세요.");
  mobileSetupBusy = true;
  try {
    res.json(await mobileNetwork.connect(mobile.access.config));
  } finally {
    mobileSetupBusy = false;
  }
});
app.put("/api/mobile", async (req, res) => {
  if (mobileSetupBusy)
    throw new Error("모바일 연결 설정 중입니다. 잠시 기다려주세요.");
  const config = z
    .object({
      enabled: z.boolean(),
      origin: z.string().max(250),
      port: z.number().int().min(1024).max(65535),
      mode: z.enum(["private", "funnel"]).optional(),
    })
    .strict()
    .parse(req.body);
  if (config.port === port)
    throw new Error("PC와 모바일 포트는 달라야 합니다.");
  mobileSetupBusy = true;
  try {
    res.json(
      await mobile.configure(
        config.enabled,
        config.origin,
        config.port,
        config.mode,
      ),
    );
  } finally {
    mobileSetupBusy = false;
  }
});
app.post("/api/mobile/pair", (req, res) => {
  if (!mobile.view().listening)
    throw new Error(
      "모바일 접속 창구가 실행되지 않았습니다. 설정을 확인하세요.",
    );
  const { kind } = z
    .object({ kind: z.enum(["mobile", "desktop"]).default("mobile") })
    .parse(req.body || {});
  res.json(mobile.access.pairing(kind));
});
app.get("/api/terminals/:id/control", (req, res) =>
  res.json({ control: mobile.controls.view(req.params.id) }),
);
app.use("/api/terminals/:id", (req, _res, next) => {
  if (
    desktop.device(req) &&
    !["GET", "HEAD"].includes(req.method) &&
    !["/control", "/rename", "/close", "/reconnect"].includes(req.path) &&
    !/^\/rich\/[^/]+\/layout$/.test(req.path)
  )
    desktop.authorize(req, String(req.params.id), true);
  next();
});
app.post("/api/terminals/:id/control", (req, res) => {
  const device = desktop.device(req);
  if (device) {
    const input = z
      .object({
        action: z.enum(["claim", "renew", "release"]),
        clientId: z.string().uuid(),
        token: z.string().uuid().optional(),
        takeover: z.boolean().optional(),
      })
      .strict()
      .parse(req.body);
    res.json(
      mobile.controls.change(req.params.id, device.id, device.name, input),
    );
    return;
  }
  z.object({ action: z.literal("claim") })
    .strict()
    .parse(req.body);
  res.json(
    mobile.controls.change(req.params.id, "local", "호스트 PC", {
      clientId: "local",
      action: "claim",
      takeover: true,
    }),
  );
});
app.delete("/api/mobile/devices/:id", (req, res) => {
  mobile.revoke(z.string().uuid().parse(req.params.id));
  res.json(mobile.view());
});
async function passwordFor(id: string, supplied?: string) {
  if (supplied) return supplied;
  const cached = hub.passwords.get(id);
  if (cached) return cached;
  const saved = await credentials.get(hub.host(id));
  if (saved) hub.passwords.set(id, saved);
  return saved;
}
const wsServer = new WebSocketServer({
  noServer: true,
  maxPayload: 128 * 1024,
});
const viewConnections = new ViewConnections(store.directory);
const pongReceived = new WeakSet<WebSocket>();
const subscriptions = new Map<
  WebSocket,
  {
    sessions: Set<string>;
    terminals: Set<string>;
    pending: Map<string, { events: ServerEvent[]; bytes: number }>;
    state: boolean;
    /** The version of the state it has (StateMessages). */
    shown?: number;
  }
>();
function send(socket: WebSocket, event: ServerEvent | string) {
  if (socket.readyState !== WebSocket.OPEN || !desktop.validSocket(socket))
    return;
  if (socket.bufferedAmount > 4 * 1024 * 1024) {
    viewConnections.trace({ reason: "slow-client" });
    socket.close(1013, "Client too slow; reconnect");
    return;
  }
  socket.send(typeof event === "string" ? event : JSON.stringify(event));
}
let stateBroadcast: ReturnType<typeof setTimeout> | undefined;
function broadcastState() {
  if (stateBroadcast) return;
  stateBroadcast = setTimeout(() => {
    stateBroadcast = undefined;
    const recipients = [...subscriptions].filter(
      ([socket, sub]) => sub.state && socket.readyState === WebSocket.OPEN,
    );
    if (!recipients.length) return;
    const { text, version } = stateMessages.next();
    for (const [socket, sub] of recipients) {
      if (sub.shown === version) continue;
      sub.shown = version;
      send(socket, text);
    }
  }, 20);
}
function sendTerminal(socket: WebSocket, id: string, event: ServerEvent) {
  const sub = subscriptions.get(socket);
  if (!sub?.terminals.has(id)) return;
  const pending = sub.pending.get(id);
  if (!pending) return send(socket, event);
  pending.bytes += event.type === "terminal-data" ? event.data.length : 1;
  if (pending.bytes > 4 * 1024 * 1024) {
    viewConnections.trace({ terminalId: id, reason: "slow-replay" });
    socket.close(1013, "Replay client too slow; reconnect");
    sub.pending.delete(id);
    return;
  }
  pending.events.push(event);
}
function broadcastTerminalControls() {
  for (const [socket, sub] of subscriptions)
    for (const id of sub.terminals)
      sendTerminal(socket, id, {
        type: "terminal-control",
        id,
        control: mobile.controls.view(id),
      });
}
hub.on("state", broadcastState);
hub.on("session", (session) => {
  for (const [socket, sub] of subscriptions)
    if (sub.sessions.has(session.id))
      send(socket, { type: "session", session });
});
terminals.on("change", broadcastState);
// Codex started or stopped working on screen: the tabs show it.
terminals.on("mobileActivity", broadcastState);
terminals.on("mobileActivity", () => {
  // AgY's own hook tells when it ends.
  for (const { id, agentKind } of terminals.list())
    if (agentKind === "codex" && answerReads.has(id)) readAnswer(id);
});
terminals.on("change", autoApproval.refresh);
for (const event of ["change", "mobileActivity"])
  terminals.on(event, () => dayLog.watch());
requests.on("change", () => dayLog.watch());
dayLog.start();
mailbox.on("change", broadcastState);
mailbox.on("change", () => mobile.changed());
requests.on("change", broadcastState);
notices.on("change", broadcastState);
terminals.on("host-reboot", (hostId,hostName,boot,id,resumed) => notices.reboot(hostId,hostName,boot,id,resumed));
terminals.on("data", (id, data) => {
  const terminal = terminals.list().find((item) => item.id === id);
  if (terminal) notices.append(id, terminal.title, data);
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, { type: "terminal-data", id, data });
});
terminals.on("resize", (id, cols, rows) => {
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, { type: "terminal-resize", id, cols, rows });
});
sideShells.terminals.on("data", (id, data) => {
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, { type: "terminal-data", id, data });
});
sideShells.terminals.on("resize", (id, cols, rows) => {
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, { type: "terminal-resize", id, cols, rows });
});
sideShells.terminals.on("exit", (id, exitCode) => {
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, { type: "terminal-exit", id, exitCode });
});
terminals.on("change", () => sideShells.retain(terminals.list()));
terminals.on("exit", (id, exitCode) => {
  notices.close(id);
  const terminal = terminals.list().find((item) => item.id === id);
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, {
      type: "terminal-exit",
      id,
      exitCode,
      connectionIssue: terminal?.connectionIssue,
      disconnectReason: terminal?.disconnectReason,
      persistent: terminal?.persistent,
    });
});
function upgradeWorkbench(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) {
  const url = new URL(request.url || "/", `http://127.0.0.1:${port}`);
  if (url.pathname !== "/ws") return; // Vite handles its own HMR upgrade in development.
  if (
    !desktop.device(request) &&
    (!allowedHost(request.headers.host, port) ||
      !allowedOrigin(request.headers.origin, port) ||
      !validToken(url.searchParams.get("token"), token))
  ) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wsServer.handleUpgrade(request, socket, head, (ws) =>
    wsServer.emit("connection", ws, request),
  );
}
server.on("upgrade", upgradeWorkbench);
const terminalColorsInput = z.object({
  foreground: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  background: z.string().regex(/^#[a-fA-F0-9]{6}$/),
});
const clientMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("subscribe"),
    sessions: z.array(z.string()).max(64),
    terminals: z.array(z.string()).max(16),
    state: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("terminal-input"),
    id: z.string(),
    data: z.string().max(64000),
    clientId: z.string().uuid().optional(),
    controlToken: z.string().uuid().optional(),
  }),
  z.object({
    type: z.literal("terminal-resize"),
    id: z.string(),
    cols: z.number().int().min(10).max(500),
    rows: z.number().int().min(3).max(200),
    clientId: z.string().uuid().optional(),
    controlToken: z.string().uuid().optional(),
  }),
  z.object({
    type: z.literal("terminal-colors"),
    id: z.string().uuid(),
    colors: terminalColorsInput,
    clientId: z.string().uuid().optional(),
    controlToken: z.string().uuid().optional(),
  }),
]);
wsServer.on("connection", (socket: WebSocket, request: IncomingMessage) => {
  desktop.socket(request, socket);
  const { text, version } = stateMessages.next();
  subscriptions.set(socket, {
    sessions: new Set(),
    terminals: new Set(),
    pending: new Map(),
    state: true,
    shown: version,
  });
  pongReceived.add(socket);
  socket.on("pong", () => pongReceived.add(socket));
  send(socket, text);
  socket.on("message", (data) => {
    try {
      if (!desktop.validSocket(socket)) return;
      const message = clientMessage.parse(JSON.parse(data.toString()));
      if (message.type === "subscribe") {
        const prev = subscriptions.get(socket)!;
        const next = {
          sessions: new Set(message.sessions),
          terminals: new Set(message.terminals),
          state: message.state !== false,
          shown: prev.shown,
          pending: new Map(
            [...prev.pending].filter(([id]) => message.terminals.includes(id)),
          ),
        };
        subscriptions.set(socket, next);
        if (next.state && !prev.state) broadcastState();
        for (const id of next.sessions) {
          const s = hub.sessions.get(id);
          if (s) send(socket, { type: "session", session: s });
        }
        for (const id of next.terminals) {
          if (prev.terminals.has(id)) continue;
          send(socket, {
            type: "terminal-control",
            id,
            control: mobile.controls.view(id),
          });
          const pending = { events: [] as ServerEvent[], bytes: 0 };
          next.pending.set(id, pending);
          const replayDeadline = setTimeout(() => {
            if (subscriptions.get(socket)?.pending.get(id) !== pending) return;
            viewConnections.trace({
              terminalId: id,
              reason: "snapshot-timeout",
            });
            socket.terminate();
          }, 25000);
          replayDeadline.unref();
          // Freeze the snapshot at this output boundary. Later process output
          // waits until its complete screen has been delivered, in FIFO order.
          void ptyOf(id)
            .bufferSnapshot(id)
            .then((snapshot) => {
              const current = subscriptions.get(socket);
              if (current?.pending.get(id) !== pending) return;
              send(socket, { type: "terminal-data", id, ...snapshot });
              current.pending.delete(id);
              for (const event of pending.events) send(socket, event);
              const live = liveAnswers.list(id);
              for (const piece of live?.pieces ?? [])
                send(socket, { type: "terminal-live", id, sessionId: live!.sessionId, ...piece });
            })
            .catch((error) => {
              if (subscriptions.get(socket)?.pending.get(id) !== pending)
                return;
              viewConnections.trace({
                terminalId: id,
                reason: "snapshot-failed",
              });
              send(socket, { type: "error", message: errorText(error) });
              socket.close(1011, "Terminal snapshot failed");
            })
            .finally(() => clearTimeout(replayDeadline));
        }
      } else if (message.type === "terminal-input") {
        if (isTerminalProtocolResponse(message.data)) {
          if (
            desktop.canResize(
              request,
              authorityOf(message.id),
              message.clientId,
              message.controlToken,
            )
          )
            ptyOf(message.id).write(message.id, message.data);
          return;
        }
        desktop.assert(
          request,
          authorityOf(message.id),
          message.clientId,
          message.controlToken,
        );
        ptyOf(message.id).write(message.id, message.data);
      } else if (message.type === "terminal-colors") {
        if (
          desktop.canResize(
            request,
            authorityOf(message.id),
            message.clientId,
            message.controlToken,
          )
        )
          ptyOf(message.id).setColors(message.id, message.colors);
      } else if (
        desktop.canResize(
          request,
          authorityOf(message.id),
          message.clientId,
          message.controlToken,
        )
      )
        ptyOf(message.id).resize(message.id, message.cols, message.rows);
    } catch (error) {
      send(socket, { type: "error", message: errorText(error) });
    }
  });
  socket.on("close", (code) => {
    viewConnections.trace({ reason: "socket-close", code });
    subscriptions.delete(socket);
  });
  socket.on("error", () => subscriptions.delete(socket));
});
let lastHeartbeatAt = Date.now();
const heartbeat = setInterval(() => {
  const delayed = Date.now() - lastHeartbeatAt > 30000;
  lastHeartbeatAt = Date.now();
  for (const socket of subscriptions.keys()) {
    if (socket.readyState !== WebSocket.OPEN) {
      socket.terminate();
      continue;
    }
    // A stalled server event loop may not have dispatched queued pong events yet.
    if (!delayed && !pongReceived.has(socket)) {
      viewConnections.trace({ reason: "pong-timeout" });
      socket.terminate();
      continue;
    }
    pongReceived.delete(socket);
    socket.ping();
    send(socket, { type: "connection-heartbeat" });
  }
}, 15000);
heartbeat.unref();

const name = z.string().trim().min(1).max(100);
const cleanPath = z
  .string()
  .max(2000)
  .refine((s) => !/[\0\r\n]/.test(s), "경로에 줄바꿈은 사용할 수 없습니다.");
const hostInput = z.object({
  name,
  kind: z.enum(["local", "ssh"]),
  address: z.string().trim().max(253).default(""),
  username: z.string().trim().max(100).default(""),
  port: z.number().int().min(1).max(65535).default(22),
  identityFile: cleanPath.default(""),
  codexPath: cleanPath.min(1).default("codex"),
  defaultCwd: cleanPath.default(""),
  mode: z.enum(["auto", "shared", "isolated"]).default("auto"),
  color: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .default("#93baf0"),
});
app.get("/api/health", (_req, res) =>
  res.json({ ok: true, name: "codex-harbor", version: "2.13.1" }),
);
// The desktop window broker only needs IDs to validate tab ownership.
app.get("/api/terminals/ids", (_req, res) =>
  res.json(terminals.list().map((terminal) => terminal.id)),
);
app.get("/api/bootstrap", (req, res) =>
  res.json({
    token: desktop.device(req) ? "desktop" : token,
    viewer: desktop.device(req)
      ? { name: desktop.device(req)!.name, kind: "desktop" }
      : undefined,
    workspace: desktop.device(req) ? desktopWorkspace : undefined,
    state: state(),
    sshAliases: sshAliases(),
    localCwd: process.cwd(),
    credentialStorageAvailable: credentials.available,
    capabilities: {
      terminalColors: true,
      terminalInputOptimized: true,
      terminalReplayState: true,
      claudeIntegration: true,
      antigravityIntegration: !!findAntigravity(),
      connectionMonitoring: !desktop.device(req),
    },
  }),
);
app.put("/api/desktop/workspace", (req, res) => {
  if (desktop.device(req)) {
    res
      .status(403)
      .json({ error: "호스트의 화면 선택은 호스트 PC에서 변경하세요." });
    return;
  }
  desktopWorkspace = z
    .object({
      activeId: z.string().max(128),
      page: z.preprocess(currentWorkspaceName, z.enum(workspacePages)),
      workspaceView: z.enum(["terminal", "ide"]),
      sidebar: z.preprocess(currentWorkspaceName, z.enum(workspaceSidebars)),
      sidebarVisible: z.boolean(),
      preferences: z.partialRecord(
        z.enum(desktopPreferenceKeys),
        z.string().max(4096),
      ),
    })
    .strict()
    .parse(req.body);
  res.json({ ok: true });
});
app.post("/api/diagnostics/view-connection", (req, res) => {
  viewConnections.trace(viewConnectionEvent.parse(req.body));
  res.json({ ok: true });
});
app.get("/api/mailbox", (_req, res) => res.json(mailbox.list()));
app.use("/api/requests/:id", (req, _res, next) => {
  if (desktop.device(req) && !["GET", "HEAD"].includes(req.method)) {
    const record = requests.list().find((item) => item.id === req.params.id);
    if (record?.terminal.terminalId)
      desktop.authorize(req, record.terminal.terminalId, true);
  }
  next();
});
app.post("/api/requests/:id/respond", (req, res) =>
  res.json(
    requests.respond(
      z.string().uuid().parse(req.params.id),
      answerSchema.parse(req.body),
    ),
  ),
);
app.post("/api/requests/:id/cancel", (req, res) =>
  res.json(requests.cancel(z.string().uuid().parse(req.params.id))),
);
app.post("/api/notices/read", (req, res) => {
  const { terminalId, teamId } = z
    .object({
      terminalId: z.string().uuid().optional(),
      teamId: z.string().max(64).optional(),
    })
    .parse(req.body);
  notices.read(terminalId || teamId);
  res.json({ ok: true });
});
app.post("/api/mailbox", (req, res) => res.json(mailbox.send(req.body)));
app.post("/api/mailbox/:id/read", (req, res) =>
  res.json(mailbox.mark(String(req.params.id), "read")),
);
app.post("/api/hosts", (req, res) => {
  const input = hostInput.parse(req.body);
  if (
    input.kind === "ssh" &&
    !/^[a-zA-Z0-9][a-zA-Z0-9._:@%+-]*$/.test(input.address)
  )
    throw new Error("올바른 SSH 별칭 또는 주소를 입력하세요.");
  res.json(hub.addHost(input));
});
app.patch("/api/hosts/:id", (req, res) => {
  const id = String(req.params.id);
  if (
    terminals
      .list()
      .some((terminal) => terminal.hostId === id && !terminal.exited)
  )
    throw new Error(
      "서버 설정을 변경하려면 이 서버의 열린 터미널을 먼저 닫으세요.",
    );
  if (teamAt(id))
    throw new Error("서버 설정을 변경하려면 이 서버의 팀을 먼저 끝내세요.");
  const host = hub.updateHost(id, hostInput.parse(req.body));
  history.close(id);
  codexUsageHistory.clear(id);
  codexAgentTelemetry.clear(id);
  claudeHistory.close(id);
  hub.passwords.delete(id);
  files.close(id);
  res.json({ ...host, hasSavedPassword: credentials.has(host) });
});
app.delete("/api/hosts/:id", async (req, res) => {
  const id = hub.host(String(req.params.id)).id;
  // Exited tabs count too: they still name this server.
  if (terminals.list().some((terminal) => terminal.hostId === id))
    throw new Error("이 서버의 터미널 탭을 모두 닫은 뒤 삭제하세요.");
  if (teamAt(id)) throw new Error("이 서버의 팀을 끝낸 뒤 삭제하세요.");
  hub.removeHost(id);
  history.close(id);
  codexUsageHistory.clear(id);
  codexAgentTelemetry.clear(id);
  claudeHistory.close(id);
  files.close(id);
  await credentials.remove(id);
  broadcastState();
  res.json({ ok: true });
});
// UI-authenticated preference only. No peer/MCP route can change approvals.
// Unlike connection settings, this affects future launches and closes nothing.
app.patch("/api/hosts/:id/cli-approval", (req, res) => {
  const { mode } = z
    .object({ mode: z.enum(["native", "full-access"]) })
    .strict()
    .parse(req.body);
  res.json(hub.setCliApprovalMode(String(req.params.id), mode));
});
app.use(
  "/api/hosts",
  createSkillRouter(
    new SkillLibrary({ files }),
    (id) => hub.host(id),
    passwordFor,
  ),
);
app.use(
  [
    "/api/hosts/:id/account-usage",
    "/api/hosts/:id/codex-context",
    "/api/terminals/:id/work",
    // Tab titles in the report; reading it runs each CLI's --version.
    "/api/cli-updates",
    // What the user typed.
    "/api/day",
    "/api/journal",
    "/api/teams",
  ],
  (req, res, next) => {
    if (
      !desktop.device(req) &&
      !validToken(req.headers["x-harbor-token"], token)
    ) {
      res.status(403).json({ error: "화면을 새로고침해 주세요." });
      return;
    }
    next();
  },
);
app.use(
  "/api/notes",
  createNotesRouter(
    notes,
    notesTidy,
    (id) => store.data.hosts.find((item) => item.id === id)?.name,
  ),
);
app.use("/api/teams", createTeamsRouter(teams, createTeamLook(teamDependencies)));
app.use("/api/day", createDayRouter(dayLog));
const journalRoutes = createJournalRouter(journal, {
  remote: (req) => !!desktop.device(req),
  address: () => `http://127.0.0.1:${port}/journal`,
});
app.use("/api/journal", journalRoutes.router);
app.use("/api/journal-files", journalRoutes.files);
// Addresses one can remember, for a browser. Today was a page of its own.
app.get(["/journal", "/today"], (_req, res) => res.redirect("/?preview=1&page=journal"));
app.get("/api/cli-updates", async (_req, res) => {
  res.json(await cliUpdates.refresh());
});
app.put("/api/cli-updates", (req, res) => {
  res.json(cliUpdates.update(req.body));
});
app.post("/api/cli-updates/:kind/rollback", async (req, res) => {
  const kind = String(req.params.kind) as CliKind;
  if (!cliKinds.includes(kind)) {
    res.status(404).json({ error: "알 수 없는 CLI입니다." });
    return;
  }
  try {
    res.json(await cliUpdates.rollback(kind));
  } catch (error) {
    res.status(409).json({ error: (error as Error).message });
  }
});
app.use(
  "/api/hosts",
  createInsightsRouter(hostInsights, (id) => hub.host(id)),
);
app.get("/api/terminals/:id/work", async (req, res) => {
  const terminal = terminals
    .list()
    .find((t) => t.id === req.params.id && !t.exited);
  if (!terminal) {
    res.json({ jobs: [], updatedAt: Date.now() });
    return;
  }
  const host = hub.host(terminal.hostId);
  await passwordFor(host.id);
  res.json(
    await workMonitor.read(
      host,
      terminal.id,
      bridge.processScope(terminal.id),
      terminals.monitorPid(terminal.id),
    ),
  );
});
app.post("/api/hosts/:id/credentials", async (req, res) => {
  const host = hub.host(String(req.params.id));
  const { password } = z
    .object({ password: z.string().min(1).max(2000) })
    .parse(req.body);
  await credentials.set(host, password);
  hub.passwords.set(host.id, password);
  files.close(host.id);
  broadcastState();
  res.json({ hasSavedPassword: true });
});
app.delete("/api/hosts/:id/credentials", async (req, res) => {
  const id = hub.host(String(req.params.id)).id;
  await credentials.remove(id);
  history.close(id);
  codexUsageHistory.clear(id);
  codexAgentTelemetry.clear(id);
  claudeHistory.close(id);
  hub.passwords.delete(id);
  files.close(id);
  broadcastState();
  res.json({ hasSavedPassword: false });
});
app.post("/api/hosts/:id/test-connection", async (req, res) => {
  const host = hub.host(String(req.params.id));
  const body = z
    .object({
      password: z.string().max(2000).optional(),
      savePassword: z.boolean().optional(),
    })
    .parse(req.body || {});
  const password = await passwordFor(host.id, body.password);
  if (host.kind === "ssh") {
    const connection = await passwordConnection(host, password);
    connection.end();
    if (body.savePassword && password) await credentials.set(host, password);
    if (password) hub.passwords.set(host.id, password);
  }
  broadcastState();
  res.json({ ok: true, hasSavedPassword: credentials.has(host) });
});
app.post("/api/hosts/:id/connect", async (req, res) => {
  const body = z
    .object({ password: z.string().max(2000).optional() })
    .parse(req.body || {});
  const id = String(req.params.id);
  res.json(await hub.connect(id, await passwordFor(id, body.password)));
});
app.post("/api/hosts/:id/disconnect", (req, res) => {
  history.close(String(req.params.id));
  codexUsageHistory.clear(String(req.params.id));
  codexAgentTelemetry.clear(String(req.params.id));
  claudeHistory.close(String(req.params.id));
  hub.disconnect(String(req.params.id));
  res.json({ ok: true });
});
app.get("/api/hosts/:id/threads", async (req, res) => {
  const id = String(req.params.id);
  const { cursor, search } = req.query;
  res.json(
    await withoutMembers(
      id,
      "codex",
      typeof cursor === "string" ? cursor : undefined,
      (cursor) =>
        hub.discover(
          id,
          cursor,
          typeof search === "string" ? search.slice(0, 100) : undefined,
        ),
    ),
  );
});
app.post("/api/hosts/:id/sessions", async (req, res) => {
  const input = z
    .object({
      title: name,
      cwd: cleanPath.min(1),
      model: z.string().max(150).optional(),
      permission: z
        .enum(["read-only", "workspace-write"])
        .default("workspace-write"),
    })
    .parse(req.body);
  res.json(await hub.createSession(String(req.params.id), input));
});
app.post("/api/hosts/:id/import", async (req, res) =>
  res.json(
    await hub.importSession(
      String(req.params.id),
      z.object({ threadId: z.string().min(1).max(150) }).parse(req.body)
        .threadId,
    ),
  ),
);
app.post("/api/sessions/:id/open", async (req, res) =>
  res.json(await hub.openSession(String(req.params.id))),
);
app.post("/api/sessions/:id/history", async (req, res) =>
  res.json(await hub.olderHistory(String(req.params.id))),
);
app.post("/api/sessions/:id/message", async (req, res) => {
  const body = z
    .object({
      text: z.string().trim().max(60000).default(""),
      images: z
        .array(z.string().max(7 * 1024 * 1024))
        .max(4)
        .optional(),
      mode: z.enum(["send", "steer"]).default("send"),
      readOnly: z.boolean().optional(),
    })
    .parse(req.body);
  res.json(await hub.send(String(req.params.id), body.text, body));
});
app.post("/api/sessions/:id/interrupt", async (req, res) => {
  await hub.interrupt(String(req.params.id));
  res.json({ ok: true });
});
app.post("/api/sessions/:id/rename", async (req, res) =>
  res.json(
    await hub.rename(
      String(req.params.id),
      z.object({ title: name }).parse(req.body).title,
    ),
  ),
);
app.post("/api/sessions/:id/fork", async (req, res) =>
  res.json(
    await hub.fork(
      String(req.params.id),
      z.object({ title: name }).parse(req.body).title,
    ),
  ),
);
app.post("/api/sessions/:id/approval", (req, res) => {
  const body = z
    .object({
      approvalId: z.string().max(250),
      approved: z.boolean().optional(),
      answers: z.record(z.string(), z.string().max(6000)).optional(),
    })
    .parse(req.body);
  hub.answer(String(req.params.id), body.approvalId, body);
  res.json({ ok: true });
});
app.post("/api/sessions/:id/context", async (req, res) =>
  res.json({ text: await hub.context(String(req.params.id)) }),
);
app.post("/api/transfers", async (req, res) => {
  const body = z
    .object({
      fromId: z.string(),
      toId: z.string(),
      kind: z.enum(["context", "review"]),
      text: z.string().trim().min(1).max(60000),
    })
    .parse(req.body);
  await hub.transfer(body.fromId, body.toId, body.kind, body.text);
  res.json({ ok: true });
});
app.post("/api/discussions", async (req, res) => {
  const body = z
    .object({
      sessionIds: z.tuple([z.string(), z.string()]),
      topic: z.string().trim().min(1).max(4000),
    })
    .parse(req.body);
  res.json(await hub.startDiscussion(body.sessionIds, body.topic));
});
app.post("/api/discussions/:id/cancel", (req, res) => {
  hub.cancelDiscussion(String(req.params.id));
  res.json({ ok: true });
});
app.get("/api/hosts/:id/research-models", async (req, res) => {
  if (
    !desktop.device(req) &&
    !validToken(req.headers["x-harbor-token"], token)
  ) {
    res
      .status(403)
      .json({ error: "화면을 새로고침한 뒤 모델 목록을 다시 불러오세요." });
    return;
  }
  const host = hub.host(String(req.params.id));
  res.json({ data: await history.models(host, await passwordFor(host.id)) });
});
// Work together is done by teams now. Labs that exist go on below. This one
// began with a talk and had no goal yet, so there is nothing to start from.
app.post("/api/research/prepare", () => {
  throw Object.assign(
    new Error("새 공동 작업은 팀으로 시작하세요. 화면을 새로고침하면 팀 탭이 있습니다."),
    { status: 410 },
  );
});

async function preparationConversation(labId: string) {
  const lab = research.preparing(labId),
    lead = lab.participants[0];
  const host = hub.host(lead.hostId || lab.hostId),
    password = await passwordFor(host.id);
  const detail = await (lead.kind === "claude" ? claudeHistory : history).read(
    host,
    password,
    lead.sessionId!,
  );
  const snapshot = researchConversation(detail);
  if (!snapshot.text.trim())
    throw new Error(
      "아직 읽을 수 있는 대화가 없습니다. 주 대화에서 이야기를 나눈 뒤 다시 시도하세요.",
    );
  return snapshot;
}
app.get("/api/research/:id/preparation-context", async (req, res) => {
  res.json(await preparationConversation(String(req.params.id)));
});
app.post("/api/research/:id/proposal", (req, res) => {
  const { revision, ...proposal } = researchProposalSchema
    .extend({ revision: z.number().int().min(1) })
    .parse(req.body);
  res.json(
    research.proposal(String(req.params.id), proposal, "user", revision),
  );
});
app.post("/api/research/:id/plan-request", (req, res) => {
  res.json(research.requestPlan(String(req.params.id)));
});
app.delete("/api/research/:id/preparation", (req, res) => {
  res.json(research.removePreparation(String(req.params.id)));
});
app.delete("/api/research/:id", (req, res) => {
  res.json(research.remove([String(req.params.id)]));
});
app.delete("/api/research", (req, res) => {
  const body = z
    .object({ ids: z.array(z.string().min(1).max(256)).min(1).max(100) })
    .strict()
    .parse(req.body);
  res.json(research.remove(body.ids));
});
const startingResearch = new Set<string>();
app.post("/api/research/:id/start", async (req, res) => {
  const id = String(req.params.id),
    body = researchStartSchema.parse(req.body);
  if (startingResearch.has(id))
    throw new Error("공동 작업을 준비 중입니다. 잠시 기다리세요.");
  startingResearch.add(id);
  let ownedId: string | undefined;
  try {
    const lab = research.preparing(id),
      lead = lab.participants[0];
    if (bridge.peers.runtime(lead.terminalId)?.state === "working")
      throw new Error("주 대화의 답변이 끝난 뒤 공동 작업을 시작하세요.");
    if (body.revision !== lab.revision)
      throw new Error("계획이 변경되었습니다. 최신 내용을 확인하세요.");
    if (body.manualContext && !body.context.trim())
      throw new Error("대화 기록 대신 공유할 배경을 입력하세요.");
    const conversation = body.manualContext
      ? undefined
      : await preparationConversation(id);
    const existing = body.partnerTerminalId
      ? terminals
          .list()
          .find((t) => t.id === body.partnerTerminalId && !t.exited)
      : undefined;
    if (body.partnerTerminalId && !existing?.agentKind)
      throw new Error("실행 중인 추가 AI 대화를 선택하세요.");
    if (existing && body.partnerSettings)
      throw new Error("기존 대화의 모델·effort는 해당 CLI에서 변경하세요.");
    let settings = existing
      ? existing.researchSettings
      : researchSettings(body.partnerKind, body.partnerSettings, lab.effort);
    const host = hub.host(existing?.hostId || body.partnerHostId || lab.hostId);
    if (
      !existing &&
      body.partnerKind === "antigravity" &&
      (host.kind !== "local" || !findAntigravity())
    )
      throw new Error("Antigravity가 설치된 이 컴퓨터를 선택하세요.");
    const password = await passwordFor(host.id);
    if (!existing)
      settings = await validateResearchSettings(
        body.partnerKind,
        settings!,
        () => history.models(host, password),
      );
    let workspace: import("../shared/research.js").ResearchLab["workspace"];
    let partner: import("../shared/research.js").ResearchParticipant;
    if (existing) {
      if (
        body.kind === "code" &&
        existing.hostId === lead.hostId &&
        (host.kind === "ssh"
          ? posix.normalize(existing.cwd) === posix.normalize(lead.cwd)
          : resolve(existing.cwd).toLowerCase() ===
            resolve(lead.cwd).toLowerCase())
      )
        throw new Error(
          "코드 수정에는 서로 다른 작업 폴더의 대화를 선택하세요.",
        );
      partner = {
        terminalId: existing.id,
        hostId: host.id,
        sessionId: existing.agentSessionId,
        kind: existing.agentKind!,
        name: existing.title,
        cwd: existing.cwd,
        owned: false,
        ...(settings ? { settings } : {}),
      };
    } else {
      if (host.id !== lab.hostId && !body.partnerCwd)
        throw new Error("추가 AI 서버의 프로젝트 폴더를 입력하세요.");
      const cwd = await files.researchDirectory(
        host,
        body.partnerCwd || lab.cwd,
      );
      const prepared =
        host.kind === "ssh"
          ? await prepareRemoteResearchWorkspaces(host, cwd, body.kind, files, [
              body.partnerKind,
            ])
          : await prepareResearchWorkspaces(store.directory, cwd, body.kind, [
              body.partnerKind,
            ]);
      workspace = prepared.workspace;
      const terminal = await terminals.create(host, "", password, {
        program: body.partnerKind,
        title: `${lab.title.slice(0, 65)} · ${body.partnerKind === "antigravity" ? "Antigravity" : body.partnerKind === "claude" ? "Claude" : "Codex"}`,
        researchLaunch: { cwd: prepared.folders[0], ...settings! },
      });
      ownedId = terminal.id;
      partner = {
        terminalId: terminal.id,
        hostId: host.id,
        kind: body.partnerKind,
        name: terminal.title,
        cwd: prepared.folders[0],
        owned: true,
        settings,
      };
    }
    res.json(research.start(id, body, partner, conversation, workspace));
  } catch (error) {
    if (ownedId) await terminals.close(ownedId).catch(() => {});
    throw error;
  } finally {
    startingResearch.delete(id);
  }
});

app.post("/api/research", async (req, res) => {
  const { hostId, terminalIds, cwd, ...lab } = researchCreateSchema.parse(req.body);
  const chosen = terminals.list().find((t) => t.id === terminalIds?.[0])?.hostId;
  res.json({
    team: await teams.create({
      ...labAsTeam(lab),
      hostId: hostId || chosen || "local",
      cwd,
    }),
  });
});
app.post("/api/research/:id/control", (req, res) => {
  const body = z
    .object({
      action: z.enum(["pause", "resume", "retry", "answer"]),
      directive: z.string().max(4000).optional(),
      decisionAssignmentId: z.string().min(1).max(256).optional(),
    })
    .strict()
    .parse(req.body);
  res.json(
    research.control(
      String(req.params.id),
      body.action,
      body.directive,
      body.decisionAssignmentId,
    ),
  );
});
app.post("/api/research/:id/rebind", (req, res) => {
  const body = z
    .object({ terminalIds: z.array(z.string()).min(1).max(2) })
    .strict()
    .parse(req.body);
  res.json(research.rebind(String(req.params.id), body.terminalIds));
});
app.post("/api/research/:id/export", (req, res) => {
  const lab = research.get(String(req.params.id));
  if (!lab.bestResult.trim())
    throw new Error("아직 저장된 연구 결과가 없습니다.");
  const directory = join(store.directory, "research-results");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${lab.id}.md`);
  writeFileSync(
    path,
    `# ${lab.title}\n\n${lab.status === "completed" ? "최종 검토를 마친 결과" : "현재까지의 결과 · 검토 진행 중"}\n\n${lab.bestResult}\n`,
    { mode: 0o600 },
  );
  const local = store.data.hosts.find((h) => h.kind === "local");
  if (!local) throw new Error("결과 문서를 볼 로컬 서버가 없습니다.");
  res.json({ path, hostId: local.id });
});
const resumingThreads = new Map<
  string,
  Promise<import("../shared/types.js").TerminalInfo>
>();
app.post("/api/research/:id/reopen", async (req, res) => {
  const lab = research.get(String(req.params.id));
  if (!["preparing", "paused", "needs-input"].includes(lab.status))
    throw new Error("과제를 일시정지한 뒤 원래 대화를 다시 연결하세요.");
  if (lab.participants.some((p) => !p.sessionId))
    throw new Error(
      "아직 원래 대화 ID가 없습니다. CLI 연결을 먼저 확인하세요.",
    );
  const ids: string[] = [];
  for (const participant of lab.participants) {
    const host = hub.host(participant.hostId || lab.hostId);
    const existing = terminals
      .list()
      .find(
        (t) =>
          !t.exited &&
          t.hostId === host.id &&
          (t.agentSessionId
            ? t.agentSessionId === participant.sessionId
            : t.resumeThreadId === participant.sessionId) &&
          (t.agentKind ||
            (t.program?.startsWith("claude") ? "claude" : "codex")) ===
            participant.kind,
      );
    if (existing) ids.push(existing.id);
    else {
      const key = `research:${host.id}:${participant.kind}:${participant.sessionId}`;
      let opening = resumingThreads.get(key);
      if (!opening) {
        opening = (async () => {
          const password = await passwordFor(host.id);
          const settings = participant.owned
            ? await validateResearchSettings(
                participant.kind,
                participant.settings || { effort: lab.effort },
                () => history.models(host, password),
              )
            : undefined;
          return terminals.create(host, "", password, {
            program:
              participant.kind === "antigravity"
                ? "antigravity"
                : participant.kind === "claude"
                  ? "claude-resume"
                  : "resume",
            resumeThreadId: participant.sessionId,
            title: participant.name,
            ...researchReconnectOptions(participant, settings),
          });
        })();
        resumingThreads.set(key, opening);
        void opening.finally(() => resumingThreads.delete(key)).catch(() => {});
      }
      const terminal = await opening;
      ids.push(terminal.id);
    }
  }
  res.json({
    terminalIds: ids,
    labId: lab.id,
    note: "원래 대화가 연결되면 재연결을 누르세요.",
  });
});
app.post("/api/terminals", async (req, res) => {
  const body = z
    .object({
      hostId: z.string(),
      cwd: cleanPath.default(""),
      program: z
        .enum([
          "shell",
          "codex",
          "resume",
          "claude",
          "claude-resume",
          "antigravity",
          "antigravity-cli",
        ])
        .default("shell"),
      title: name.optional(),
      startupPlaceholder: z.boolean().optional(),
      autoApprove: z.boolean().default(false),
      claudePeerChannel: z.boolean().optional(),
      sshSessionMode: z.enum(["direct", "tmux"]).optional(),
      password: z.string().max(2000).optional(),
      savePassword: z.boolean().optional(),
      colors: terminalColorsInput.optional(),
    })
    .parse(req.body);
  const host = hub.host(body.hostId);
  const password = await passwordFor(host.id, body.password);
  const terminal = await terminals.create(
    host,
    body.cwd || host.defaultCwd,
    password,
    {
      program: body.program,
      title: body.title,
      colors: body.colors,
      startupPlaceholder: body.startupPlaceholder,
      claudePeerChannel: body.claudePeerChannel,
      sshSessionMode:
        body.sshSessionMode ?? (host.kind === "ssh" ? "tmux" : "direct"),
    },
  );
  try {
    if (body.autoApprove) autoApproval.set(terminal.id, true);
    if (host.kind === "ssh" && password) {
      if (body.savePassword) await credentials.set(host, password);
      hub.passwords.set(host.id, password);
    }
  } catch (error) {
    await terminals.close(terminal.id).catch(() => {});
    throw error;
  }
  broadcastState();
  res.set("X-Harbor-New-Terminal", terminal.id);
  res.json({ ...terminal, autoApproval: autoApproval.state(terminal.id) });
});
app.patch("/api/terminals/:id/auto-approval", (req, res) => {
  const { enabled } = z
    .object({ enabled: z.boolean() })
    .strict()
    .parse(req.body);
  res.json(autoApproval.set(String(req.params.id), enabled));
});
app.post("/api/terminals/:id/rename", (req, res) => {
  res.json(
    terminals.rename(
      String(req.params.id),
      z.object({ title: name }).parse(req.body).title,
    ),
  );
});
const historyThreadId = z.string().uuid();
app.use("/api/hosts/:id/history", (req, res, next) => {
  if (
    !desktop.device(req) &&
    !validToken(req.headers["x-harbor-token"], token)
  ) {
    res
      .status(403)
      .json({ error: "화면을 새로고침한 뒤 대화 기록을 다시 열어주세요." });
    return;
  }
  next();
});
app.get("/api/hosts/:id/history", async (req, res) => {
  const host = hub.host(String(req.params.id));
  const input = z
    .object({
      cursor: z.string().max(4000).optional(),
      search: z.string().max(200).optional(),
      includeAutomation: z.enum(["true", "false"]).optional(),
      archived: z.enum(["true", "false"]).optional(),
      provider: historyProvider,
    })
    .parse(req.query);
  const password = await passwordFor(host.id);
  res.json(
    await withoutMembers(host.id, input.provider, input.cursor, (cursor) =>
      historyReader(input.provider).list(host, password, {
        ...input,
        cursor,
        includeAutomation: input.includeAutomation === "true",
        archived: input.archived === "true",
      }),
    ),
  );
});
app.get("/api/hosts/:id/history/:threadId/activity/:ref", (req, res) => {
  const host = hub.host(String(req.params.id));
  const provider = historyProvider.parse(req.query.provider);
  if (provider === "antigravity") {
    res.status(404).json({ error: "추가 도구 출력이 없습니다." });
    return;
  }
  const sessionId = historyThreadId.parse(req.params.threadId);
  const ref = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(req.params.ref);
  const offset = z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .default(0)
    .parse(req.query.offset);
  res.json(historyActivities.read(host, provider, sessionId, ref, offset));
});
app.get("/api/hosts/:id/history/:threadId", async (req, res) => {
  const host = hub.host(String(req.params.id));
  const provider = historyProvider.parse(req.query.provider);
  const sessionId = historyThreadId.parse(req.params.threadId);
  const cursor = z.string().max(4000).optional().parse(req.query.cursor);
  const includeActivity =
    z.enum(["0", "1"]).optional().parse(req.query.includeActivity) === "1";
  const terminal =
    !desktop.device(req) &&
    !cursor &&
    includeActivity &&
    typeof req.query.terminalView === "string"
      ? terminals
          .list()
          .find(
            (t) =>
              t.id === req.query.terminalView &&
              !t.exited &&
              t.hostId === host.id &&
              (t.agentKind ||
                (t.program?.startsWith("claude") ? "claude" : "codex")) ===
                provider &&
              (t.agentSessionId || t.resumeThreadId) === sessionId,
          )
      : undefined;
  const key = terminal
    ? JSON.stringify([host, provider, sessionId, terminal.id])
    : undefined;
  if (key && req.query.reopen === "1") {
    const previous = historySnapshots.take(key);
    if (previous !== undefined) {
      res.set("X-Harbor-History-Snapshot", "1").type("json").send(previous);
      return;
    }
  }
  const started = performance.now();
  const detail = serializeHistoryDetailForRead(
    await historyReader(provider).read(
      host,
      await passwordFor(host.id),
      sessionId,
      cursor,
      { includeActivity, times: true },
    ),
  );
  if (!key) {
    res.json(detail);
    return;
  }
  const body = JSON.stringify(detail);
  historySnapshots.remember(key, body, started);
  res.type("json").send(body);
});
const historyResumer = new HistoryResumer(
  terminals,
  passwordFor,
  (provider, host, password, threadId) => {
    // Two programs must not go on with one conversation.
    if (teams.ownsSession(host.id, provider, threadId))
      throw Object.assign(
        new Error("팀원이 쓰는 대화입니다. 팀 화면에서 그 팀원에게 말하세요."),
        { status: 409 },
      );
    return historyReader(provider).summary(host, password, threadId);
  },
  (cwd) => cleanPath.min(1).parse(cwd),
);
app.post("/api/hosts/:id/history/:threadId/resume", async (req, res) => {
  const body = z
    .object({
      colors: terminalColorsInput.optional(),
      provider: historyProvider,
      sshSessionMode: z.enum(["direct", "tmux"]).optional(),
    })
    .parse(req.body || {});
  const host = hub.host(String(req.params.id));
  const threadId = historyThreadId.parse(req.params.threadId);
  const alreadyOpen = new Set(terminals.list().map((t) => t.id));
  const terminal = await historyResumer.resume(host, threadId, body);
  if (!alreadyOpen.has(terminal.id))
    res.set("X-Harbor-New-Terminal", terminal.id);
  res.json(terminal);
});
app.post("/api/terminals/:id/close", async (req, res) => {
  const { abandon } = z
    .object({ abandon: z.boolean().optional() })
    .parse(req.body ?? {});
  await terminals.close(String(req.params.id), { abandon });
  richTerminals.clear(String(req.params.id));
  liveAnswers.clear(String(req.params.id));
  res.json({ ok: true });
});
app.post("/api/terminals/:id/reconnect", async (req, res) => {
  const { password } = z
    .object({ password: z.string().max(4096).optional() })
    .parse(req.body || {});
  try {
    res.json(await terminals.reconnect(String(req.params.id), password));
  } catch (error) {
    res
      .status(409)
      .json({ error: errorText(error), code: disconnectCategory(error) });
  }
});
app.get("/api/terminals/:id/usage", async (req, res) => {
  if (
    !desktop.device(req) &&
    !validToken(req.headers["x-harbor-token"], token)
  ) {
    res.status(403).json({ error: "화면을 새로고침해 주세요." });
    return;
  }
  const terminal = terminals
    .activityList()
    .find((t) => t.id === req.params.id && !t.exited);
  // A Codex seen only on screen reads the conversation the page found there.
  const kind = terminal?.agentKind ?? terminal?.screenAgent;
  if (!terminal || !kind) {
    res.json({ usage: null });
    return;
  }
  const sessionId = z.string().uuid().parse(req.query.sessionId);
  const bound = terminal.agentSessionId || terminal.resumeThreadId;
  if (bound && bound !== sessionId) {
    res.json({ usage: null });
    return;
  }
  const host = hub.host(terminal.hostId);
  if (kind === "antigravity") {
    if (terminal.nativeAgySessionId === sessionId) {
      const settings=await terminals.agyModelSettings(terminal.id);
      const current=terminals.list().find(t=>t.id===terminal.id);
      res.json({usage:settings && current?.nativeAgySessionId===sessionId && !current.exited ?
        {provider:"antigravity",sessionId,...settings,usedTokens:null,usedPercent:null,contextWindow:null,costUsd:null,source:"native",updatedAt:Date.now()} : null});
      return;
    }
    res.json({ usage: await antigravityHistory.usage(host, sessionId) });
    return;
  }
  const usage = await terminalUsage.read(
    terminal.id,
    kind,
    sessionId,
    async () => {
      const password = await passwordFor(host.id);
      if (kind === "claude") {
        const native = await files
          .usageSnapshot(host, `~/.cache/harbor/usage/claude-${sessionId}.json`)
          .then((text) => claudeUsageSnapshot(text, sessionId))
          .catch(() => null);
        const saved = await claudeHistory
          .usage(host, password, sessionId, terminal.cwd)
          .catch((error) => {
            if (native) return null;
            throw error;
          });
        return mergeClaudeUsage(saved, native);
      }
      const file = await history.usagePath(host, password, sessionId);
      return file
        ? codexUsageHistory.read(
            host.id,
            sessionId,
            file,
            (start) => files.usageChunk(host, file, start),
            () => files.usageTail(host, file),
          )
        : null;
    },
  );
  const enriched =
    usage?.provider === "codex" && usage.crew
      ? {
          ...usage,
          crew: codexAgentTelemetry.read(
            host.id,
            sessionId,
            usage.crew,
            async (id) =>
              history.agentTelemetryPath(host, await passwordFor(host.id), id),
            (path) => files.usageTail(host, path),
          ),
        }
      : usage;
  res.json({ usage: enriched });
});
app.get("/api/terminals/:id/rich", (req, res) => {
  res.json({
    enabled: richTerminals.enabled(String(req.params.id)),
    blocks: richTerminals.list(String(req.params.id)),
  });
});
app.post("/api/terminals/:id/rich/:blockId/layout", (req, res) => {
  const terminal = terminals.list().find((t) => t.id === String(req.params.id));
  if (!terminal || terminal.agentSessionId !== req.body?.sessionId)
    throw new Error("현재 대화의 조판 요청이 아닙니다.");
  richTerminals.acknowledge(terminal.id, String(req.params.blockId), req.body);
  res.json({ ok: true });
});
app.post("/api/terminals/:id/dismiss-startup", (req, res) => {
  res.json({ dismissed: terminals.dismissStartup(String(req.params.id)) });
});
function annotationTerminal(id: string) {
  const terminal = terminals
    .list()
    .find((item) => item.id === id && !item.exited);
  if (!terminal || !terminal.agentConnected)
    throw new Error("인용을 추가할 실행 중인 AI 터미널을 찾을 수 없습니다.");
  if (!bridge.annotations.isReady(id))
    throw new Error(
      "번호 인용 연결이 준비되지 않았습니다. Harbor 업데이트 후 Codex를 다시 실행하세요.",
    );
  return terminal;
}
app.post("/api/terminals/:id/annotations", (req, res) => {
  const terminal = annotationTerminal(String(req.params.id));
  const { snapshot } = z
    .object({
      snapshot: z.object({
        text: annotationCaptureSchema.shape.text,
        source: z.object({
          terminalId: z.string().min(1).max(256),
          threadId: z.string().max(256).optional(),
        }),
      }),
    })
    .parse(req.body);
  if (snapshot.source.terminalId !== terminal.id)
    throw new Error("인용한 터미널과 입력 대상이 다릅니다.");
  const threadId = terminal.agentSessionId || terminal.resumeThreadId;
  if (
    threadId &&
    snapshot.source.threadId &&
    threadId !== snapshot.source.threadId
  )
    throw new Error(
      "인용한 뒤 대화가 바뀌었습니다. 지금 대화에서 다시 선택하세요.",
    );
  res.json(
    bridge.annotations.capture(terminal.id, {
      text: snapshot.text,
      source: {
        hostName: hub.host(terminal.hostId).name,
        title: terminal.title,
        ...(terminal.cwd ? { cwd: terminal.cwd } : {}),
      },
    }),
  );
});
app.post("/api/terminals/:id/annotations/validate", (req, res) => {
  const terminal = annotationTerminal(String(req.params.id));
  const { numbers } = z
    .object({ numbers: annotationNumbersSchema })
    .parse(req.body);
  bridge.annotations.validate(terminal.id, numbers);
  res.json({ ready: true });
});
app.post("/api/terminals/:id/annotations/attach", (req, res) => {
  const terminal = annotationTerminal(String(req.params.id));
  const { annotations } = z
    .object({ annotations: annotationCommentsSchema })
    .strict()
    .parse(req.body);
  bridge.annotations.attach(terminal.id, annotations);
  res.json({ ready: true });
});
app.post("/api/terminals/:id/annotations/remove", (req, res) => {
  const { numbers } = z
    .object({ numbers: annotationNumbersSchema })
    .parse(req.body);
  bridge.annotations.remove(String(req.params.id), numbers);
  res.json({ ok: true });
});
async function attachmentTarget(id: string) {
  const terminal = terminals
    .list()
    .find((item) => item.id === id && !item.exited);
  if (!terminal)
    throw new Error("첨부파일을 올릴 실행 중인 터미널을 찾을 수 없습니다.");
  await passwordFor(terminal.hostId);
  const host = hub.host(terminal.hostId);
  return {
    terminal,
    host,
    path: await files.prepareAttachments(host, terminal.id),
  };
}
app.post("/api/terminals/:id/attachments/prepare", async (req, res) => {
  const target = await attachmentTarget(z.string().uuid().parse(req.params.id));
  res.json({
    path: target.path,
    terminalId: target.terminal.id,
    hostId: target.host.id,
  });
});
app.put("/api/terminals/:id/attachments", async (req, res) => {
  const target = await attachmentTarget(z.string().uuid().parse(req.params.id));
  const result = await files.upload(
    target.host,
    target.path,
    z.string().min(1).max(255).parse(req.query.name),
    req,
    0o600,
  );
  res.json(result);
});

/*
 * Chunked uploads (files.ts): start one with the destination and size,
 * send chunks of at most UPLOAD_CHUNK_BYTES at the confirmed offset, then
 * complete it. Files of any size; a dropped chunk is sent again.
 */
const uploadSize = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const uploadName = z.string().min(1).max(255);
/** An upload continues only from where it started: this PC, or the same
 * paired PC. */
const uploadOwner = (req: express.Request) =>
  `app:${desktop.device(req)?.id ?? "host"}`;
const knownHost = (id: string) => {
  try {
    return hub.host(id);
  } catch {
    return undefined;
  }
};
app.post("/api/terminals/:id/attachments/uploads", async (req, res) => {
  const body = z.object({ name: uploadName, size: uploadSize }).parse(req.body);
  const target = await attachmentTarget(z.string().uuid().parse(req.params.id));
  const started = await files.startUpload(
    target.host,
    target.path,
    body.name,
    body.size,
    { owner: uploadOwner(req), mode: 0o600, hosts: knownHost },
  );
  res.json({ ...started, hostId: target.host.id });
});
async function uploadHost(id: string) {
  const hostId = files.uploadHost(id);
  if (!hostId)
    throw Object.assign(
      new Error(
        "이어 올릴 업로드가 없습니다. 오래 멈춰 있었거나 Harbor가 다시 시작됐습니다. 처음부터 다시 올리세요.",
      ),
      { status: 404 },
    );
  await passwordFor(hostId);
  return hub.host(hostId);
}
const uploadId = z.string().uuid();
app.get("/api/uploads/:upload", async (req, res) => {
  const id = uploadId.parse(req.params.upload);
  res.json(files.uploadStatus(await uploadHost(id), id, uploadOwner(req)));
});
app.put("/api/uploads/:upload", async (req, res) => {
  const id = uploadId.parse(req.params.upload);
  const offset = z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .parse(req.query.offset);
  if (Number(req.headers["content-length"]) > UPLOAD_CHUNK_BYTES) {
    res.status(413).json({ error: "업로드 조각이 너무 큽니다." });
    return;
  }
  res.json(
    await files.writeUpload(await uploadHost(id), id, uploadOwner(req), offset, req),
  );
});
app.post("/api/uploads/:upload/complete", async (req, res) => {
  const id = uploadId.parse(req.params.upload);
  const host = await uploadHost(id);
  const logged = files.uploadLogged(id);
  const result = await files.finishUpload(host, id, uploadOwner(req));
  if (logged)
    hub.activity("transfer", `${host.name} · 파일 업로드: ${result.path}`);
  res.json(result);
});
app.delete("/api/uploads/:upload", async (req, res) => {
  const id = uploadId.parse(req.params.upload);
  const hostId = files.uploadHost(id);
  if (hostId) await files.cancelUpload(hub.host(hostId), id, uploadOwner(req));
  res.json({ ok: true });
});
app.use("/api/hosts/:id/files", async (req, _res, next) => {
  await passwordFor(String(req.params.id));
  next();
});
app.get("/api/hosts/:id/files", async (req, res) => {
  res.json(
    await files.list(
      hub.host(String(req.params.id)),
      cleanPath.parse(req.query.path || ""),
    ),
  );
});
/** Downloads go straight to the desktop's download manager, which would
 * save an error body as if it were the file: the reason also travels in a
 * header the desktop shell reads before anything is saved. */
const downloadRoute =
  /^\/api\/hosts\/[^/]+\/files\/(?:download|download-folder)$/;
function refuseDownload(
  res: express.Response,
  status: number,
  message: string,
) {
  if (!res.headersSent)
    res.setHeader("X-Harbor-Error", encodeURIComponent(message.slice(0, 500)));
  res.status(status).json({ error: message });
}
app.get("/api/hosts/:id/files/download", async (req, res) => {
  if (
    !desktop.device(req) &&
    !validToken(req.query.token, token) &&
    !validToken(req.headers["x-harbor-token"], token)
  ) {
    refuseDownload(
      res,
      403,
      "다운로드 연결이 만료되었습니다. 화면을 새로고침하세요.",
    );
    return;
  }
  await sendDownloadFile(
    req,
    res,
    await files.download(
      hub.host(String(req.params.id)),
      cleanPath.min(1).parse(req.query.path),
    ),
  );
});
app.get("/api/hosts/:id/files/preview", async (req, res) => {
  if (
    !desktop.device(req) &&
    !validToken(req.headers["x-harbor-token"], token)
  ) {
    res
      .status(403)
      .json({ error: "화면을 새로고침한 뒤 파일을 다시 열어주세요." });
    return;
  }
  res.json(
    await files.preview(
      hub.host(String(req.params.id)),
      cleanPath.min(1).parse(req.query.path),
      cleanPath.parse(req.query.cwd || ""),
    ),
  );
});
app.post("/api/hosts/:id/files/html", async (req, res) => {
  res.json(
    await htmlPreviews.open(
      String(req.params.id),
      cleanPath.min(1).parse(req.body.path),
    ),
  );
});
app.get("/api/hosts/:id/files/image", async (req, res) => {
  if (!desktop.device(req) && !validToken(req.query.token, token)) {
    res.status(403).json({ error: "이미지 연결이 만료되었습니다." });
    return;
  }
  const image = await files.image(
    hub.host(String(req.params.id)),
    cleanPath.min(1).parse(req.query.path),
  );
  await sendMediaFile(req, res, image);
});
app.get("/api/hosts/:id/files/pdf", async (req, res) => {
  if (!desktop.device(req) && !validToken(req.query.token, token)) {
    res.status(403).json({ error: "PDF 연결이 만료되었습니다." });
    return;
  }
  const filename = cleanPath.min(1).parse(req.query.path);
  await sendMediaFile(
    req,
    res,
    await files.pdf(hub.host(String(req.params.id)), filename),
  );
});
app.put("/api/hosts/:id/files/upload", async (req, res) => {
  const host = hub.host(String(req.params.id));
  const result = await files.upload(
    host,
    cleanPath.min(1).parse(req.query.path),
    z.string().min(1).max(255).parse(req.query.name),
    req,
  );
  hub.activity("transfer", `${host.name} · 파일 업로드: ${result.path}`);
  res.json(result);
});
app.post("/api/hosts/:id/files/uploads", async (req, res) => {
  const body = z
    .object({ path: cleanPath.min(1), name: uploadName, size: uploadSize })
    .parse(req.body);
  res.json(
    await files.startUpload(
      hub.host(String(req.params.id)),
      body.path,
      body.name,
      body.size,
      { owner: uploadOwner(req), logged: true, hosts: knownHost },
    ),
  );
});
app.post("/api/hosts/:id/files/upload-plan", async (req, res) => {
  const body = z
    .object({
      path: cleanPath.min(1),
      directories: z.array(cleanPath.min(1)).max(UPLOAD_ENTRY_LIMIT),
      files: z
        .array(
          z.object({
            relativePath: cleanPath.min(1),
            size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
          }),
        )
        .max(UPLOAD_ENTRY_LIMIT),
    })
    .parse(req.body);
  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  res.json(
    await files.prepareUpload(
      hub.host(String(req.params.id)),
      body.path,
      body,
      controller.signal,
    ),
  );
});
app.post("/api/hosts/:id/files/mkdir", async (req, res) => {
  const body = z.object({ path: cleanPath.min(1), name: name }).parse(req.body);
  res.json(
    await files.mkdir(hub.host(String(req.params.id)), body.path, body.name),
  );
});
app.get("/api/hosts/:id/files/download-folder", async (req, res) => {
  if (
    !desktop.device(req) &&
    !validToken(req.query.token, token) &&
    !validToken(req.headers["x-harbor-token"], token)
  ) {
    refuseDownload(
      res,
      403,
      "다운로드 연결이 만료되었습니다. 화면을 새로고침하세요.",
    );
    return;
  }
  const host = hub.host(String(req.params.id));
  const archive = await files.downloadFolder(
    host,
    cleanPath.min(1).parse(req.query.path),
  );
  res.once("close", () => {
    if (!res.writableFinished) archive.stop();
  });
  res.attachment(archive.name);
  res.setHeader("Content-Type", archive.type);
  hub.activity("transfer", `${host.name} · 폴더 다운로드: ${archive.name}`);
  await pipeline(archive.stream, res).catch((error) => {
    if (!res.headersSent && !res.destroyed) throw error;
  });
});
app.post("/api/hosts/:id/files/delete", async (req, res) => {
  const body = z.object({ path: cleanPath.min(1) }).parse(req.body);
  const host = hub.host(String(req.params.id));
  const result = await files.remove(host, body.path);
  hub.activity("transfer", `${host.name} · 삭제: ${result.path}`);
  res.json(result);
});
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "요청한 기능을 찾을 수 없습니다." }),
);
app.use(
  (
    error: any,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (error instanceof z.ZodError) {
      const message = error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("\n");
      if (downloadRoute.test(req.path)) refuseDownload(res, 400, message);
      else res.status(400).json({ error: message });
      return;
    }
    if (downloadRoute.test(req.path)) {
      refuseDownload(res, error.status || 400, errorText(error).slice(0, 5000));
      return;
    }
    res.status(error.status || 400).json({
      error: errorText(error).slice(0, 5000),
      ...(error?.level === "client-authentication"
        ? { code: "SSH_AUTH_REQUIRED" }
        : {}),
    });
  },
);

const development = process.argv[1]?.endsWith(".ts");
if (development) {
  const { createServer: createVite } = await import("vite");
  const vite = await createVite({
    server: { middlewareMode: true, hmr: { server } },
    appType: "spa",
  });
  app.use(vite.middlewares);
} else {
  const clientDirectory = resolve("dist/client");
  if (!existsSync(join(clientDirectory, "index.html")))
    throw new Error("먼저 npm run build를 실행하세요.");
  // Vite content-hashes generated assets. Keep HTML and API responses on
  // their existing cache policy so a new build always selects its own assets.
  app.use(
    "/assets",
    express.static(join(clientDirectory, "assets"), {
      setHeaders(res, file) {
        if (/-[\w-]{8,}\.[\w]+$/.test(file))
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );
  // The pictures of the characters: asked for again and again, seldom changed.
  app.use(
    "/crew",
    express.static(join(clientDirectory, "crew"), {
      setHeaders: (res) => res.setHeader("Cache-Control", "public, max-age=86400"),
    }),
  );
  app.use(express.static(clientDirectory));
  app.get("/{*path}", (_req, res) =>
    res.sendFile(join(clientDirectory, "index.html")),
  );
}
await mobile.start();
// Terminals reopened below must already get the updater's environment
// (Claude Code's own updater off); the nightly schedule starts after them.
if (process.env.HARBOR_CLI_UPDATES === "1") cliUpdates.activate();
await terminals.restore();
// Local terminals end with the backend. Reopen the ones open before this
// start (an update, a quit, a crash) under their ids, resuming each AI
// conversation in its folder. Only a user close removes one from the list.
const localSessions = new LocalSessions(store.directory);
const isLocalHost = (id: string) => {
  try {
    return hub.host(id).kind === "local";
  } catch {
    return false;
  }
};
for (const saved of localSessions.load()) {
  if (!isLocalHost(saved.hostId) || terminals.list().some((t) => t.id === saved.id))
    continue;
  try {
    await terminals.create(hub.host(saved.hostId), saved.cwd, undefined, {
      id: saved.id,
      title: saved.title,
      program: saved.program,
      resumeThreadId: saved.resumeThreadId,
      resumeCwd: saved.cwd,
      claudePeerChannel: saved.claudePeerChannel,
    });
  } catch {
    // A missing CLI or folder leaves that one closed; the others still open.
  }
}
const rememberLocal = () => localSessions.schedule(() => terminals.list(), isLocalHost);
terminals.on("change", rememberLocal);
rememberLocal();
terminalAnnotations.retain(new Set(terminals.list().map((t) => t.id)));
sideChats.retain(new Set(terminals.list().map((t) => t.id)));
terminals.on("closed", (id) => {
  sideChats.forget(id);
  clearTimeout(answerReads.get(id));
  answerReads.delete(id);
  agyWorks.delete(id);
  codexAnswers.delete(id);
});
richTerminals.on("block", (id, block) => {
  mobile.answersChanged(id);
  for (const [socket, subscription] of subscriptions)
    if (subscription.terminals.has(id))
      send(socket, { type: "terminal-rich", id, block });
});
liveAnswers.on("piece", (id: string, sessionId: string, piece: LiveAnswerPiece) => {
  mobile.writing(id, sessionId, piece);
  for (const socket of subscriptions.keys())
    sendTerminal(socket, id, { type: "terminal-live", id, sessionId, ...piece });
});
// After the terminals are back: work of a tab that is not there has ended.
shareLabResults();
if (notesKept) notesSync.start();
// The same switch: only the desktop app on its own data runs an AI at night.
if (process.env.HARBOR_CLI_UPDATES === "1") {
  cliUpdates.start();
  if (notesKept) nightWork.start();
}
server.listen(port, "127.0.0.1", () => {
  writeFileSync(
    join(store.directory, "server.json"),
    JSON.stringify({ pid: process.pid, port, url: `http://127.0.0.1:${port}` }),
  );
  console.log(`Harbor is ready at http://127.0.0.1:${port}`);
  // Only the backend that got the port conducts teams.
  teams.start();
  tellDesktop();
  if (process.env.HARBOR_AUTO_CONNECT === "1")
    void hub
      .connect("local")
      .catch((error) => console.warn("Local Codex:", errorText(error)));
});
server.on("error", (error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
let shuttingDown = false;
function shutdown(reason: "signal-int" | "signal-term" | "desktop-request") {
  if (shuttingDown) return;
  shuttingDown = true;
  // Terminals ending with the backend are not user closes; keep the list.
  localSessions.stop();
  // Turns that run go on without Harbor and are followed again.
  teams.close();
  turns.close();
  cliUpdates.stop();
  notesSync.stop();
  nightWork.stop();
  runtimeDiagnostics.shutdown(reason);
  void mobile.stop();
  tailscaleSetup.close();
  clearTimeout(stateBroadcast);
  clearInterval(researchTick);
  research.shutdown();
  clearInterval(heartbeat);
  peerKnocks.dispose();
  codexPeers.disposeAll();
  ideChats.close();
  hub.shutdown();
  history.shutdown();
  codexUsageHistory.shutdown();
  codexAgentTelemetry.shutdown();
  claudeHistory.shutdown();
  requests.shutdown();
  autoApproval.dispose();
  terminals.shutdown();
  void sideShells.shutdown();
  richTerminals.dispose();
  files.shutdown();
  wsServer.close();
  server.close();
  bridgeServer.close();
  bridgeServer.closeAllConnections();
  notes.close();
  dayLog.close();
  // What a team made is on its way into the user's folder: whole, if it takes
  // no longer than the window waits. The next start goes on with the rest.
  const patience = new Promise((done) => setTimeout(done, 1500));
  void Promise.race([teams.written(), patience]).then(() => setTimeout(() => process.exit(0), 1000).unref());
}
process.on("SIGINT", () => shutdown("signal-int"));
process.on("SIGTERM", () => shutdown("signal-term"));
process.on("message", (message: unknown) => {
  if (
    message &&
    typeof message === "object" &&
    "type" in message &&
    message.type === "harbor:power" &&
    "event" in message &&
    (message.event === "suspend" || message.event === "resume")
  ) {
    terminals.powerEvent(message.event);
    teams.power(message.event);
    return;
  }
  if (
    message &&
    typeof message === "object" &&
    "type" in message &&
    message.type === "harbor:shutdown"
  )
    shutdown("desktop-request");
  const type = (message as { type?: unknown } | null)?.type;
  // Around a restart no turn may start that the next backend would have to pick up.
  if (type === "harbor:teams-hold") teams.hold();
  if (type === "harbor:teams-release") teams.release();
  if (type === "harbor:teams-stop")
    void teams
      .stopAll()
      .catch((error) => console.warn("The teams could not be stopped:", error))
      .finally(() => toDesktop({ type: "harbor:teams-stopped" }));
});

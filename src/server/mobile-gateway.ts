import express from "express";
import compression from "compression";
import { constants as zlibConstants } from "node:zlib";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { Duplex } from "node:stream";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import { MobileAccess } from "./mobile-access.js";
import { MobileCompletions } from "./mobile-completion.js";
import { TerminalControl } from "./terminal-control.js";
import {
  createEditorRouter,
  EditorError,
  type EditorFiles,
} from "./editor-files.js";
import type { DayView } from "../shared/day.js";
import { dayQuery } from "./day-router.js";
import type { Journal } from "./journal.js";
import { journalPlace, journalWeek, sendJournalImage } from "./journal-router.js";
import { createMobileTeamsRouter, listForPhone } from "./mobile-teams.js";
import type { Teams } from "./teams.js";
import { answerSchema } from "./requests.js";
import { submitMessage, type MessageScreen } from "./submit-message.js";
import {
  createIdeChatRouter,
  IdeChatError,
  type IdeChats,
} from "./ide-chat.js";
import {
  createIdeConversationRouter,
  type IdeConversations,
} from "./ide-conversation.js";
import {
  ANNOTATION_TEXT_LIMIT,
  ANNOTATION_COMMENT_LIMIT,
} from "../shared/annotations.js";
import type { MobileState, MobileConversationPage } from "../shared/mobile.js";
import type { AccountQuota } from "../shared/host-insights.js";
import { HARBOR_VERSION } from "../shared/version.js";
import type { TerminalReplayMetadata } from "../shared/types.js";
import type { LiveAnswerPiece } from "../shared/live-answer.js";

export interface MobileOperations {
  controlChanged?(): void;
  desktop?: {
    http: express.RequestHandler;
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
    revoke(id?: string): void;
  };
  editor?: EditorFiles;
  ide?: IdeConversations;
  ideChat?: IdeChats;
  resize?(id: string, cols: number, rows: number): void;
  annotate?(id: string, text: string, comment: string): { reference: string };
  state(): MobileState;
  snapshot(
    id: string,
  ): Promise<{ data: string; replay: TerminalReplayMetadata }>;
  /** The texts an AI is writing now, for a phone that joins in the middle. */
  writing?(id: string): { sessionId: string; pieces: LiveAnswerPiece[] } | undefined;
  write(id: string, data: string): void;
  /** The CLI's input box and paste mode as the backend sees them. */
  messageScreen?(id: string): Promise<MessageScreen | undefined>;
  answer(id: string, answer: z.infer<typeof answerSchema>): unknown;
  upload(id: string, name: string, input: Readable): Promise<unknown>;
  /** Chunked attachments of any size (files.ts startUpload…). `owner`
   * ties an upload to the phone and terminal that started it. */
  startUpload?(
    id: string,
    name: string,
    size: number,
    owner: string,
  ): Promise<{ id: string; path: string; size: number; received: number }>;
  uploadStatus?(
    upload: string,
    owner: string,
  ): Promise<{ id: string; size: number; received: number }>;
  writeUpload?(
    upload: string,
    owner: string,
    offset: number,
    input: Readable,
  ): Promise<{ id: string; size: number; received: number }>;
  finishUpload?(
    upload: string,
    owner: string,
  ): Promise<{ path: string; size: number }>;
  cancelUpload?(upload: string, owner: string): Promise<void>;
  answers(id: string): unknown;
  /** The page of the day. */
  day?(date?: string): DayView;
  journal?(): Journal;
  teams?: Pick<Teams, "changes" | "log" | "say" | "answer" | "control" | "seen">;
  /** Subscription limits of this PC's own CLI logins. */
  quota?(
    kind: "accounts" | "antigravity",
    refresh: boolean,
  ): Promise<AccountQuota[]>;
  conversation?(
    id: string,
    sessionId: string,
    cursor?: string,
    options?: { includeActivity?: boolean },
  ): Promise<MobileConversationPage>;
}
type View = {
  deviceId: string;
  terminalId?: string;
  generation: number;
  subscriptionId?: string;
  pending?: string[];
  bytes: number;
  lastPong: number;
  /** The last state that was sent after a change. */
  told?: string;
};
const uuid = z.string().uuid();
/** A CLI paints its screen in small pieces, up to hundreds in a second. Those
 * of so many ms go to the phones as one message. */
const gatherMs = 30;
const teamNotices = {
  question: ["팀", "답을 기다립니다."],
  done: ["팀", "끝났습니다."],
  stopped: ["팀", "멈췄습니다."],
} as const;
/** The largest chunk of a phone attachment; a whole chunk is held in
 * memory to check access while it is written. */
const MOBILE_CHUNK = 16 * 1024 * 1024;
const keyValues = {
  Enter: "\r",
  Escape: "\x1b",
  Tab: "\t",
  "Ctrl+C": "\x03",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Left: "\x1b[D",
  Right: "\x1b[C",
};
export class MobileGateway {
  private server?: Server;
  private sockets?: WebSocketServer;
  private views = new Map<WebSocket, View>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private broadcastTimer?: ReturnType<typeof setTimeout>;
  /** Output of the last moment, by its terminal. */
  private gathered = new Map<
    string,
    { parts: string[]; timer: ReturnType<typeof setTimeout> }
  >();
  private receipts = new Map<
    string,
    {
      body: string;
      at: number;
      written: boolean;
      /** The text is still in the CLI's input box. */
      left?: boolean;
      settled?: Promise<void>;
    }
  >();
  private pendingInputs = new Set<string>();
  /** The requests there were at the last change. */
  private knownRequests = new Set<string>();
  /** How many questions each terminal's CLI showed as open then. */
  private knownQuestions = new Map<string, number>();
  private changing = false;
  private uploads = 0;
  private previews = new Set<string>();
  readonly completions: MobileCompletions;
  readonly controls: TerminalControl;
  error = "";
  constructor(
    readonly access: MobileAccess,
    private operations: MobileOperations,
    private assets = resolve("dist/client"),
  ) {
    this.controls = new TerminalControl(
      (id) => {
        const s = this.operations.state(),
          t = s.terminals.find(
            (t) =>
              t.id === id && !t.exited && t.connectionState === "connected",
          );
        return t
          ? JSON.stringify([
              s.runtimeId,
              t.id,
              t.hostId,
              t.agentKind,
              t.agentSessionId,
              t.resumeThreadId,
            ])
          : undefined;
      },
      () => {
        this.changed();
        this.operations.controlChanged?.();
      },
    );
    this.completions = new MobileCompletions(
      () => this.operations.state(),
      (id, key) => {
        if (this.server?.listening)
          void this.access.notify(
            "세션",
            "답변이 완료되었습니다.",
            id,
            undefined,
            key,
          );
      },
    );
  }
  view() {
    return {
      ...this.access.view(),
      listening: !!this.server?.listening,
      error: this.error || this.access.loadError || undefined,
    };
  }
  async configure(
    enabled: boolean,
    origin: string,
    port: number,
    mode = this.access.config.mode,
  ) {
    if (this.changing)
      throw new Error("설정 변경 중입니다. 잠시 후 다시 시도하세요.");
    this.changing = true;
    try {
      this.access.configure(enabled, origin, port, mode);
      await this.stop();
      await this.start();
    } finally {
      this.changing = false;
    }
    return this.view();
  }
  revoke(id: string) {
    this.controls.revoke(id);
    this.access.revoke(id);
    this.operations.desktop?.revoke(id);
    for (const [socket, v] of this.views)
      if (v.deviceId === id) socket.close(4001, "Device revoked");
  }
  private stateFor(deviceId: string): MobileState {
    const state = this.operations.state(),
      device = this.access.config.devices.find((d) => d.id === deviceId);
    const terminals = state.terminals.filter((t) => !t.exited),
      ids = new Set(terminals.map((t) => t.id));
    return {
      version: HARBOR_VERSION,
      ...state,
      terminals,
      hosts:
        device?.kind === "desktop"
          ? state.hosts
          : state.hosts.filter((h) => terminals.some((t) => t.hostId === h.id)),
      labs: [],
      ...(state.teams && device?.kind !== "desktop"
        ? { teams: listForPhone(state.teams) }
        : {}),
      requests: state.requests.filter(
        (r) => !!r.terminal.terminalId && ids.has(r.terminal.terminalId),
      ),
      controls: this.controls.views(),
      viewer: device
        ? { deviceId, name: device.name, kind: device.kind }
        : undefined,
    };
  }
  private checkIdentity(
    id: string,
    input: { runtimeId: string; sessionId?: string },
  ) {
    const state = this.operations.state(),
      t = state.terminals.find(
        (t) => t.id === id && !t.exited && t.connectionState === "connected",
      );
    if (
      !t ||
      input.runtimeId !== state.runtimeId ||
      input.sessionId !== t.agentSessionId
    )
      throw Object.assign(
        new Error("세션이 변경되었습니다. 화면을 다시 연결하세요."),
        { status: 409 },
      );
  }
  private validHost(host?: string) {
    return host === new URL(this.access.config.origin).host;
  }
  private readerBinding(id: string) {
    const state = this.operations.state();
    const terminal = state.terminals.find((t) => t.id === id && !t.exited);
    if (!terminal)
      throw Object.assign(new Error("열려 있는 세션만 사용할 수 있습니다."), {
        status: 404,
      });
    return JSON.stringify([
      state.runtimeId,
      terminal.id,
      terminal.hostId,
      terminal.agentKind,
      terminal.agentSessionId,
      terminal.resumeThreadId,
    ]);
  }
  private authenticated(
    request: express.Request,
    expectedId?: string,
    desktop = false,
  ) {
    const device = this.access.authenticate(request.headers.cookie);
    if (!device || (expectedId && device.id !== expectedId))
      throw new EditorError(
        401,
        "DEVICE_REVOKED",
        "기기 연결이 해제되었습니다. 다시 등록하세요.",
      );
    if (desktop && device.kind !== "desktop")
      throw new EditorError(
        403,
        "DESKTOP_REQUIRED",
        "PC용 연결 링크로 등록하세요.",
      );
    return device;
  }
  private deviceActive(deviceId: string) {
    return (
      this.access.config.enabled &&
      this.access.config.devices.some(
        (device) => device.id === deviceId && device.expiresAt > Date.now(),
      )
    );
  }
  private send(socket: WebSocket, event: unknown) {
    if (socket.readyState !== WebSocket.OPEN) return;
    const view = this.views.get(socket);
    if (view && !this.deviceActive(view.deviceId)) {
      socket.close(4001, "Device revoked");
      return;
    }
    if (socket.bufferedAmount > 8 * 1024 * 1024) {
      socket.close(1013, "Reconnect for snapshot");
      return;
    }
    socket.send(typeof event === "string" ? event : JSON.stringify(event));
  }
  output(id: string, data: string) {
    const gathered = this.gathered.get(id);
    if (gathered) gathered.parts.push(data);
    else if ([...this.views.values()].some((view) => view.terminalId === id))
      this.gathered.set(id, {
        parts: [data],
        timer: setTimeout(() => this.flush(id), gatherMs),
      });
  }
  /** Sends the gathered output, before anything that must not overtake it. */
  private flush(id: string) {
    const gathered = this.gathered.get(id);
    if (!gathered) return;
    clearTimeout(gathered.timer);
    this.gathered.delete(id);
    this.terminalEvent(id, { type: "data", id, data: gathered.parts.join("") });
  }
  /** A piece of a text the AI is writing, which neither the screen nor the
   * saved record has yet. */
  writing(id: string, sessionId: string, piece: LiveAnswerPiece) {
    this.terminalEvent(id, { type: "writing", id, sessionId, ...piece });
  }
  answersChanged(id: string) {
    // Only invalidate. The authenticated answers endpoint checks the binding
    // again before releasing any answer text.
    this.terminalEvent(id, { type: "answers-changed", id });
  }
  resize(id: string, cols: number, rows: number) {
    this.flush(id);
    this.terminalEvent(id, { type: "resize", id, cols, rows });
  }
  private terminalEvent(id: string, event: unknown) {
    for (const [socket, v] of this.views) {
      if (v.terminalId !== id) continue;
      if (!this.deviceActive(v.deviceId)) {
        socket.close(4001, "Device revoked");
        continue;
      }
      const encoded = JSON.stringify({
        ...(event as object),
        subscriptionId: v.subscriptionId,
      });
      if (v.pending) {
        v.bytes += encoded.length;
        if (v.bytes > 8 * 1024 * 1024) {
          socket.close(1013, "Snapshot overflow");
          continue;
        }
        v.pending.push(encoded);
      } else this.send(socket, encoded);
    }
  }
  changed() {
    if (!this.server?.listening || this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = undefined;
      const state = this.operations.state();
      for (const [socket, view] of this.views) {
        const told = JSON.stringify({
          type: "state",
          state: this.stateFor(view.deviceId),
          protocol: 5,
        });
        // A team at work changes all the time, mostly in ways no phone shows.
        if (told === view.told) continue;
        view.told = told;
        this.send(socket, told);
      }
      for (const r of state.requests)
        if (r.status === "pending" && !this.knownRequests.has(r.id))
          void this.access.notify(
            "세션",
            "승인 또는 답변을 기다립니다.",
            r.terminal.terminalId,
          );
      this.knownRequests = new Set(state.requests.map((r) => r.id));
      for (const { id, questions = 0 } of state.terminals)
        if (questions > (this.knownQuestions.get(id) ?? 0))
          void this.access.notify(
            "세션",
            "AI의 질문이 있습니다.",
            id,
          );
      this.knownQuestions = this.openQuestions(state);
    }, 100);
  }
  private openQuestions({ terminals }: Pick<MobileState, "terminals">) {
    return new Map(
      terminals.flatMap(({ id, questions }) =>
        questions ? [[id, questions] as const] : [],
      ),
    );
  }
  /** Tells the phones that a team needs the user or is over. The lock screen
   * shows it, so it says neither which team nor what about. `id` is the
   * question's, or anything that is the same for the same news. */
  teamNotice(teamId: string, kind: keyof typeof teamNotices, id: string) {
    if (!this.server?.listening) return;
    const [title, body] = teamNotices[kind];
    void this.access.notify(
      title,
      body,
      undefined,
      undefined,
      `team:${teamId}:${kind}:${id}`,
      teamId,
    );
  }
  async start() {
    if (!this.access.config.enabled || this.server) return;
    this.error = "";
    const known = this.operations.state();
    this.knownRequests = new Set(known.requests.map((r) => r.id));
    this.knownQuestions = this.openQuestions(known);
    const app = express();
    app.disable("x-powered-by");
    app.use((req, res, next) => {
      if (
        req.headers["tailscale-funnel-request"] &&
        this.access.config.mode !== "funnel"
      ) {
        res.sendStatus(403);
        return;
      }
      if (
        !this.validHost(req.headers.host) ||
        (req.headers.origin &&
          req.headers.origin !== this.access.config.origin &&
          !(
            req.path.startsWith("/html-preview/") &&
            req.headers.origin === "null" &&
            ["GET", "HEAD"].includes(req.method)
          ))
      ) {
        res.sendStatus(403);
        return;
      }
      res.set({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data: blob:; img-src 'self' https: data: blob:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; connect-src 'self' ${this.access.config.origin.replace("https:", "wss:")}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
      });
      if (
        !["GET", "HEAD"].includes(req.method) &&
        (req.headers.origin !== this.access.config.origin ||
          (req.path.startsWith("/api/")
            ? req.headers["x-harbor-token"] !== "desktop"
            : req.headers["x-harbor-mobile"] !== "1"))
      ) {
        res.sendStatus(403);
        return;
      }
      next();
    });
    // Use the very same workbench APIs as the host, behind desktop-only pairing.
    // Do this before the smaller mobile JSON parser (uploads must remain streams).
    app.use((req, res, next) => {
      if (
        !req.path.startsWith("/api/") &&
        !req.path.startsWith("/html-preview/")
      )
        return next();
      if (!this.operations.desktop) {
        res
          .status(404)
          .json({ error: "호스트 PC의 Harbor를 업데이트한 뒤 다시 실행하세요." });
        return;
      }
      this.operations.desktop.http(req, res, next);
    });
    app.use((req, res, next) =>
      express.json({
        limit: req.path.startsWith("/desktop-api/editor/") ? "12mb" : "96kb",
        strict: false,
      })(req, res, next),
    );
    app.post("/mobile-api/pair", (req, res) => {
      const { code, name } = z
        .object({
          code: z.string().min(20).max(100),
          name: z.string().min(1).max(80),
        })
        .parse(req.body);
      const { token } = this.access.pair(code, name);
      res.setHeader(
        "Set-Cookie",
        `harbor_mobile=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=7776000`,
      );
      res.json({ ok: true });
    });
    app.use(["/mobile-api", "/desktop-api"], (req, res, next) => {
      const device = this.access.authenticate(req.headers.cookie);
      if (!device) {
        res
          .status(401)
          .json({ error: "PC에서 기기 연결 링크를 만들어 등록하세요." });
        return;
      }
      res.locals.deviceId = device.id;
      res.locals.device = device;
      next();
    });
    app.use("/desktop-api", (_req, res, next) => {
      if (res.locals.device.kind !== "desktop") {
        res.status(403).json({ error: "PC용 연결 링크로 등록하세요." });
        return;
      }
      next();
    });
    if (this.operations.ideChat)
      app.use(
        "/desktop-api/ide-chat",
        createIdeChatRouter(this.operations.ideChat, {
          authorize: (req, { hostId, terminalId, write }) => {
            try {
              const device = this.authenticated(req, undefined, true);
              if (write && terminalId) {
                if (req.get("X-Harbor-Terminal") !== terminalId)
                  throw new IdeChatError(
                    "대화의 터미널 연결이 바뀌었습니다.",
                    409,
                  );
                this.controls.assert(
                  terminalId,
                  device.id,
                  req.get("X-Harbor-Client"),
                  req.get("X-Harbor-Control"),
                );
              }
            } catch (error) {
              if (error instanceof EditorError)
                throw new IdeChatError(error.message, error.status);
              if (
                error instanceof Error &&
                "status" in error &&
                error.status === 409
              )
                throw new IdeChatError(error.message, 409);
              throw error;
            }
            if (
              !this.operations.state().hosts.some((host) => host.id === hostId)
            )
              throw new IdeChatError("서버를 찾을 수 없습니다.", 404);
          },
          actor: (req) => this.authenticated(req, undefined, true).id,
        }),
      );
    if (this.operations.ide)
      app.use(
        "/desktop-api/ide",
        createIdeConversationRouter(this.operations.ide, {
          authorize: (req, id, write) => {
            const device = this.authenticated(req, undefined, true);
            if (write)
              this.controls.assert(
                id,
                device.id,
                req.get("X-Harbor-Client"),
                req.get("X-Harbor-Control"),
              );
          },
          actor: (req) => this.authenticated(req, undefined, true).id,
        }),
      );
    if (this.operations.editor)
      app.use(
        "/desktop-api/editor",
        createEditorRouter(this.operations.editor, {
          authorize: (req, id, write) => {
            const device = this.authenticated(req, undefined, true);
            if (
              !this.operations
                .state()
                .terminals.some((t) => t.id === id && !t.exited)
            )
              throw new EditorError(
                404,
                "EDITOR_TERMINAL_MISSING",
                "열려 있는 세션만 사용할 수 있습니다.",
              );
            if (write) {
              try {
                this.controls.assert(
                  id,
                  device.id,
                  req.get("X-Harbor-Client"),
                  req.get("X-Harbor-Control"),
                );
              } catch {
                throw new EditorError(
                  403,
                  "CONTROL_REQUIRED",
                  "제어권을 가져온 뒤 다시 저장하세요. 편집 내용은 유지됩니다.",
                );
              }
            }
          },
        }),
      );
    app.get("/mobile-api/state", (_req, res) =>
      res.json(this.stateFor(res.locals.deviceId)),
    );
    app.post("/mobile-api/terminals/:id/control", (req, res) => {
      const id = uuid.parse(req.params.id);
      const input = z
        .object({
          action: z.enum(["claim", "renew", "release"]),
          clientId: uuid,
          token: uuid.optional(),
          fresh: z.boolean().optional(),
          runtimeId: uuid,
          sessionId: z.string().optional(),
          takeover: z.boolean().optional(),
        })
        .strict()
        .parse(req.body);
      this.checkIdentity(id, input);
      res.json(
        this.controls.change(
          id,
          res.locals.deviceId,
          res.locals.device.name,
          input,
        ),
      );
    });
    app.post("/desktop-api/terminals/:id/resize", (req, res) => {
      const id = uuid.parse(req.params.id),
        input = z
          .object({
            runtimeId: uuid,
            sessionId: z.string().optional(),
            clientId: uuid,
            controlToken: uuid,
            cols: z.number().int().min(10).max(500),
            rows: z.number().int().min(3).max(200),
          })
          .strict()
          .parse(req.body);
      this.checkIdentity(id, input);
      this.controls.assert(
        id,
        res.locals.deviceId,
        input.clientId,
        input.controlToken,
      );
      if (!this.operations.resize)
        throw new Error("크기 변경을 지원하지 않습니다.");
      this.operations.resize(id, input.cols, input.rows);
      res.json({ ok: true });
    });
    app.post("/desktop-api/terminals/:id/annotation", (req, res) => {
      const id = uuid.parse(req.params.id);
      const input = z
        .object({
          runtimeId: uuid,
          sessionId: z.string().max(256).optional(),
          clientId: uuid,
          controlToken: uuid,
          text: z.string().trim().min(1).max(ANNOTATION_TEXT_LIMIT),
          comment: z.string().trim().min(1).max(ANNOTATION_COMMENT_LIMIT),
        })
        .strict()
        .parse(req.body);
      this.checkIdentity(id, input);
      this.controls.assert(
        id,
        res.locals.deviceId,
        input.clientId,
        input.controlToken,
      );
      if (!this.operations.annotate)
        throw Object.assign(
          new Error("번호 인용 연결이 준비되지 않았습니다."),
          { status: 409 },
        );
      res.json(this.operations.annotate(id, input.text, input.comment));
    });
    app.get("/mobile-api/terminals/:id/preview", async (req, res) => {
      const id = uuid.parse(req.params.id),
        deviceId = res.locals.deviceId as string;
      const input = z
        .object({ runtimeId: uuid, sessionId: z.string().max(256) })
        .parse(req.query);
      const matches = () => {
        const state = this.operations.state();
        return (
          state.runtimeId === input.runtimeId &&
          state.terminals.some(
            (t) =>
              t.id === id &&
              !t.exited &&
              t.connectionState === "connected" &&
              (t.agentSessionId || t.resumeThreadId || "") === input.sessionId,
          )
        );
      };
      if (!matches()) {
        res.status(409).json({ error: "세션이 변경되었습니다." });
        return;
      }
      if (this.previews.has(deviceId) || this.previews.size >= 2) {
        res.status(429).json({ error: "화면 준비 중입니다." });
        return;
      }
      this.previews.add(deviceId);
      // Keep the slot until the underlying read settles, even if the phone cancels.
      const read = Promise.resolve()
        .then(() => this.operations.snapshot(id))
        .finally(() => this.previews.delete(deviceId));
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const snapshot = await Promise.race([
          read,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("화면 준비 시간 초과")),
              8000,
            );
            timer.unref();
          }),
        ]);
        if (res.destroyed) return;
        if (!this.access.authenticate(req.headers.cookie)) {
          res.sendStatus(401);
          return;
        }
        if (!matches()) {
          res.status(409).json({ error: "세션이 변경되었습니다." });
          return;
        }
        if (snapshot.data.length > 2_000_000) {
          res.status(413).json({ error: "실시간 연결에서 화면을 불러옵니다." });
          return;
        }
        res.json({
          ...snapshot,
          runtimeId: input.runtimeId,
          terminalId: id,
          sessionId: input.sessionId,
        });
      } finally {
        clearTimeout(timer);
      }
    });
    app.post("/mobile-api/input", async (req, res) => {
      const input = z
        .object({
          requestId: uuid,
          runtimeId: uuid,
          terminalId: uuid,
          sessionId: z.string().optional(),
          clientId: uuid.optional(),
          controlToken: uuid.optional(),
          raw: z.string().min(1).max(16000).optional(),
          text: z.string().max(32000).optional(),
          key: z
            .enum([
              "Enter",
              "Escape",
              "Tab",
              "Ctrl+C",
              "Up",
              "Down",
              "Left",
              "Right",
            ])
            .optional(),
          submit: z.boolean().default(false),
          bracketed: z.boolean().default(true),
        })
        .strict()
        .parse(req.body);
      const state = this.operations.state();
      if (input.runtimeId !== state.runtimeId)
        throw new Error(
          "Harbor가 다시 시작됐습니다. 화면을 다시 연결하고 입력을 확인하세요.",
        );
      const receiptKey = `${res.locals.deviceId}:${input.requestId}`,
        body = JSON.stringify(input);
      for (const [key, value] of this.receipts)
        if (Date.now() - value.at > 86400000) this.receipts.delete(key);
      const receipt = this.receipts.get(receiptKey);
      if (receipt) {
        if (receipt.body !== body)
          throw new Error("같은 요청 번호에 다른 입력을 보낼 수 없습니다.");
        // A duplicate may arrive between a native paste and its submit key.
        // It observes the original result; it must never send either part again.
        if (receipt.settled) await receipt.settled;
        if (!receipt.written)
          throw new Error(
            "이 입력의 전송 결과가 불확실합니다. 터미널에서 확인하세요.",
          );
        res.json({
          ok: true,
          duplicate: true,
          ...(receipt.left ? { left: true } : {}),
        });
        return;
      }
      if (this.receipts.size >= 10000)
        throw new Error("오늘의 모바일 입력 한도에 도달했습니다.");
      const terminal = state.terminals.find(
        (t) => t.id === input.terminalId && !t.exited,
      );
      if (!terminal || terminal.connectionState !== "connected")
        throw new Error("연결된 터미널을 선택하세요.");
      if (terminal.agentSessionId !== input.sessionId)
        throw new Error("대화가 변경됐습니다. 현재 세션을 확인하세요.");
      this.controls.assert(
        input.terminalId,
        res.locals.deviceId,
        input.clientId,
        input.controlToken,
        res.locals.device.kind === "mobile",
      );
      if (
        input.raw !== undefined &&
        (res.locals.device.kind !== "desktop" ||
          !input.clientId ||
          !input.controlToken)
      )
        throw new Error("PC 제어권이 필요합니다.");
      if (
        [input.text, input.key, input.raw].filter((v) => v !== undefined)
          .length !== 1
      )
        throw new Error("텍스트 또는 특수키 하나를 보내세요.");
      if (this.pendingInputs.has(input.terminalId))
        throw Object.assign(
          new Error(
            "이전 메시지를 전송 중입니다. 전송 결과를 확인한 뒤 다시 입력하세요.",
          ),
          { status: 409 },
        );
      // Do not allow paste text to break out of bracketed paste into terminal control sequences.
      const text = (input.text || "")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
        .replace(/\r\n?/g, "\n");
      // A sent message is a paste followed by its own Enter, on every host,
      // and the Enter is confirmed on the screen: see submit-message.ts.
      const message = input.text !== undefined && input.submit && !!text;
      const binding = this.readerBinding(input.terminalId);
      const server = this.server;
      // Reserve before writing: an uncertain acknowledgement is never replayed automatically.
      let settle!: () => void;
      const reserved = {
        body,
        at: Date.now(),
        written: false,
        left: false,
        settled: new Promise<void>((resolve) => {
          settle = resolve;
        }),
      };
      this.receipts.set(receiptKey, reserved);
      this.pendingInputs.add(input.terminalId);
      const pin = message ? this.controls.pin(input.terminalId) : undefined;
      const screen = () =>
        this.operations.messageScreen?.(input.terminalId) ??
        Promise.resolve(undefined);
      try {
        if (message)
          reserved.left =
            (await submitMessage({
              text,
              cli: !!terminal.agentKind,
              bracketed: input.bracketed,
              screen,
              write: (data) => this.operations.write(input.terminalId, data),
              // Revalidated before the paste and before every Enter.
              check: () => {
                if (
                  this.server !== server ||
                  !server?.listening ||
                  !this.deviceActive(res.locals.deviceId)
                )
                  throw new Error(
                    "기기 연결이 변경되어 제출을 중단했습니다. 터미널의 입력 내용을 확인하세요.",
                  );
                this.checkIdentity(input.terminalId, input);
                if (this.readerBinding(input.terminalId) !== binding)
                  throw new Error(
                    "세션이 변경되어 제출을 중단했습니다. 터미널의 입력 내용을 확인하세요.",
                  );
                pin!.assert();
              },
            })) === "left";
        else if (input.raw !== undefined || input.key)
          this.operations.write(
            input.terminalId,
            input.raw ?? keyValues[input.key!],
          );
        else {
          const bracketed =
            input.bracketed || !!(await screen())?.bracketedPaste;
          if (!bracketed && text.includes("\n"))
            throw new Error(
              "현재 프로그램이 여러 줄 붙여넣기를 지원하지 않습니다. 한 줄씩 보내세요.",
            );
          this.operations.write(
            input.terminalId,
            `${bracketed ? `\x1b[200~${text}\x1b[201~` : text}${input.submit ? "\r" : ""}`,
          );
        }
        reserved.written = true;
      } finally {
        this.pendingInputs.delete(input.terminalId);
        pin?.done();
        settle();
      }
      res.json({ ok: true, ...(reserved.left ? { left: true } : {}) });
    });
    app.get("/mobile-api/day", (req, res) => {
      if (!this.operations.day) throw new Error("일지를 지원하지 않습니다.");
      res.json(this.operations.day(dayQuery.parse(req.query).date));
    });
    // The journal is only read on the phone.
    const journal = () => {
      const found = this.operations.journal?.();
      if (!found) throw new Error("일지를 지원하지 않습니다.");
      return found;
    };
    app.get("/mobile-api/journal", (_req, res) => {
      const found = journal();
      found.seen();
      res.json(found.index());
    });
    app.get("/mobile-api/journal/places", (req, res) => {
      res.json(journal().place(journalPlace.parse(req.query.name)));
    });
    app.get("/mobile-api/journal/weeks/:monday", (req, res) => {
      res.json(journal().week(journalWeek.parse(req.params.monday)));
    });
    app.get("/mobile-api/journal/images/:name", (req, res) => {
      sendJournalImage(journal(), req.params.name, res);
    });
    app.use(
      "/mobile-api/teams",
      createMobileTeamsRouter(() => this.operations.teams),
    );
    app.post("/mobile-api/requests/:id/answer", (req, res) => {
      const request = this.stateFor(res.locals.deviceId).requests.find(
        (r) => r.id === req.params.id,
      );
      if (!request || request.status !== "pending")
        throw new Error("현재 세션의 요청을 확인하세요.");
      this.controls.assert(
        request.terminal.terminalId!,
        res.locals.deviceId,
        req.body.clientId,
        req.body.controlToken,
        res.locals.device.kind === "mobile",
      );
      res.json(
        this.operations.answer(
          uuid.parse(req.params.id),
          answerSchema.parse({
            text: req.body.text,
            optionId: req.body.optionId,
          }),
        ),
      );
    });
    app.get("/mobile-api/terminals/:id/answers", async (req, res) => {
      const id = uuid.parse(req.params.id);
      const binding = this.readerBinding(id);
      const result = await this.operations.answers(id);
      this.authenticated(req, res.locals.deviceId);
      if (this.readerBinding(id) !== binding)
        throw Object.assign(new Error("조회 중 세션이 변경되었습니다."), {
          status: 409,
        });
      res.json(result);
    });
    app.get("/mobile-api/terminals/:id/conversation", async (req, res) => {
      if (!this.operations.conversation) {
        res.sendStatus(404);
        return;
      }
      const { sessionId, cursor, includeActivity } = z
        .object({
          sessionId: z.string().min(1).max(150),
          cursor: z.string().min(1).max(4096).optional(),
          includeActivity: z.enum(["0", "1"]).optional(),
        })
        .strict()
        .parse(req.query);
      const id = uuid.parse(req.params.id);
      const binding = this.readerBinding(id);
      const terminal = this.operations
        .state()
        .terminals.find((t) => t.id === id)!;
      if ((terminal.agentSessionId || terminal.resumeThreadId) !== sessionId)
        throw Object.assign(new Error("현재 열린 대화만 조회할 수 있습니다."), {
          status: 409,
        });
      const result = await this.operations.conversation(id, sessionId, cursor, {
        includeActivity: includeActivity === "1",
      });
      this.authenticated(req, res.locals.deviceId);
      if (this.readerBinding(id) !== binding)
        throw Object.assign(new Error("조회 중 세션이 변경되었습니다."), {
          status: 409,
        });
      res.json(result);
    });
    const uploadSlot: express.RequestHandler = (_req, res, next) => {
      if (this.uploads >= 2) {
        res
          .status(429)
          .json({ error: "다른 첨부 전송이 끝난 뒤 다시 시도하세요." });
        return;
      }
      this.uploads++;
      res.once("close", () => this.uploads--);
      next();
    };
    /** The phone may attach to this terminal: checked when a request
     * starts and again while its body is written. */
    const attachmentAccess = (req: express.Request, res: express.Response) => {
      const id = uuid.parse(req.params.id),
        binding = this.readerBinding(id);
      const authorize = () => {
        const device = this.authenticated(req, res.locals.deviceId);
        if (this.readerBinding(id) !== binding)
          throw Object.assign(new Error("첨부 중 세션이 변경되었습니다."), {
            status: 409,
          });
        this.controls.assert(
          id,
          device.id,
          req.get("X-Harbor-Client"),
          req.get("X-Harbor-Control"),
          device.kind === "mobile",
        );
        return device;
      };
      const device = authorize();
      return { id, authorize, owner: `mobile:${device.id}:${id}` };
    };
    const attachmentName = z
      .string()
      .min(1)
      .max(150)
      .regex(/^[^/\\\x00-\x1f]+$/);
    const checkedBody = (buffer: Buffer, authorize: () => unknown) =>
      Readable.from(
        (async function* () {
          for (let offset = 0; offset < buffer.length; offset += 64 * 1024) {
            authorize();
            yield buffer.subarray(offset, offset + 64 * 1024);
          }
          authorize();
        })(),
      );
    /** Older phone pages send the whole file at once. */
    app.put(
      "/mobile-api/terminals/:id/attachment",
      uploadSlot,
      express.raw({ type: "application/octet-stream", limit: "32mb" }),
      async (req, res) => {
        const { id, authorize } = attachmentAccess(req, res);
        if (!Buffer.isBuffer(req.body))
          throw new Error("파일 데이터를 확인하세요.");
        const name = attachmentName.parse(req.query.name);
        const result = await this.operations.upload(
          id,
          `${randomUUID()}-${name}`,
          checkedBody(req.body, authorize),
        );
        authorize();
        res.json(result);
      },
    );
    /* Attachments of any size, in chunks of at most MOBILE_CHUNK. */
    const chunked = () => {
      const { startUpload, uploadStatus, writeUpload, finishUpload, cancelUpload } =
        this.operations;
      if (!startUpload || !uploadStatus || !writeUpload || !finishUpload || !cancelUpload)
        throw Object.assign(
          new Error("PC Harbor를 업데이트하고 다시 실행하세요."),
          { status: 404 },
        );
      return { startUpload, uploadStatus, writeUpload, finishUpload, cancelUpload };
    };
    app.post("/mobile-api/terminals/:id/attachment/uploads", async (req, res) => {
      const { id, authorize, owner } = attachmentAccess(req, res);
      const body = z
        .object({
          name: attachmentName,
          size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        })
        .parse(req.body);
      const result = await chunked().startUpload(
        id,
        `${randomUUID()}-${body.name}`,
        body.size,
        owner,
      );
      authorize();
      res.json(result);
    });
    app.get(
      "/mobile-api/terminals/:id/attachment/uploads/:upload",
      async (req, res) => {
        const { owner } = attachmentAccess(req, res);
        res.json(
          await chunked().uploadStatus(uuid.parse(req.params.upload), owner),
        );
      },
    );
    app.put(
      "/mobile-api/terminals/:id/attachment/uploads/:upload",
      uploadSlot,
      express.raw({ type: "application/octet-stream", limit: MOBILE_CHUNK }),
      async (req, res) => {
        const { authorize, owner } = attachmentAccess(req, res);
        if (!Buffer.isBuffer(req.body))
          throw new Error("파일 데이터를 확인하세요.");
        const offset = z.coerce
          .number()
          .int()
          .min(0)
          .max(Number.MAX_SAFE_INTEGER)
          .parse(req.query.offset);
        const result = await chunked().writeUpload(
          uuid.parse(req.params.upload),
          owner,
          offset,
          checkedBody(req.body, authorize),
        );
        res.json(result);
      },
    );
    app.post(
      "/mobile-api/terminals/:id/attachment/uploads/:upload/complete",
      async (req, res) => {
        const { authorize, owner } = attachmentAccess(req, res);
        const result = await chunked().finishUpload(
          uuid.parse(req.params.upload),
          owner,
        );
        authorize();
        res.json(result);
      },
    );
    app.delete(
      "/mobile-api/terminals/:id/attachment/uploads/:upload",
      async (req, res) => {
        // Cancelling needs only the phone that started it, even after the
        // terminal or its control has changed.
        const device = this.authenticated(req, res.locals.deviceId);
        await chunked().cancelUpload(
          uuid.parse(req.params.upload),
          `mobile:${device.id}:${uuid.parse(req.params.id)}`,
        );
        res.json({ ok: true });
      },
    );
    // This PC's own CLI subscription limits; another server's are not read here.
    app.get("/mobile-api/quota/:kind", async (req, res) => {
      const kind = z.enum(["accounts", "antigravity"]).parse(req.params.kind);
      if (!this.operations.quota) {
        res.status(404).json({ error: "PC Harbor를 업데이트하고 다시 실행하세요." });
        return;
      }
      const accounts = await this.operations.quota(
        kind,
        req.query.refresh === "1",
      );
      this.authenticated(req, res.locals.deviceId);
      res.json({
        accounts: accounts.map(({ account: _account, ...quota }) => quota),
      });
    });
    app.get("/mobile-api/push", (_req, res) =>
      res.json(this.access.pushView(res.locals.deviceId)),
    );
    app.post("/mobile-api/push", (req, res) => {
      this.access.setPush(res.locals.deviceId, req.body);
      res.json({ ok: true });
    });
    app.post("/mobile-api/push/test", async (_req, res) =>
      res.json(
        await this.access.notify(
          "Harbor",
          "테스트 알림입니다.",
          undefined,
          res.locals.deviceId,
        ),
      ),
    );
    app.post("/mobile-api/logout", (_req, res) => {
      this.revoke(res.locals.deviceId);
      res.setHeader(
        "Set-Cookie",
        "harbor_mobile=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
      );
      res.json({ ok: true });
    });
    app.use(
      "/desktop",
      express.static(resolve(this.assets, "remote-desktop"), {
        redirect: true,
      }),
    );
    app.get("/", (_req, res) => res.redirect("/desktop/"));
    app.get("/harbor.svg", (_req, res) =>
      res.sendFile(resolve(this.assets, "harbor.svg")),
    );
    app.use(
      "/mobile",
      express.static(resolve(this.assets, "mobile"), { redirect: true }),
    );
    // Cache/compress public application files only; all API data stays no-store.
    app.use(
      "/assets",
      compression({
        threshold: 1024,
        brotli: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } },
      }),
      express.static(resolve(this.assets, "assets"), {
        setHeaders: (res) =>
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable"),
      }),
    );
    for (const folder of ["fonts", "crew"])
      app.use(
        `/${folder}`,
        express.static(resolve(this.assets, folder), {
          setHeaders: (res) =>
            res.setHeader("Cache-Control", "public, max-age=86400"),
        }),
      );
    app.use("/pdfjs", express.static(resolve(this.assets, "pdfjs")));
    app.use((_req, res) => res.sendStatus(404));
    app.use(
      (
        error: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        if (!res.headersSent)
          res
            .status((error as Error & { status?: number }).status || 400)
            .json({
              error:
                error instanceof z.ZodError
                  ? "입력 형식을 확인하세요."
                  : error.message,
            });
      },
    );
    const server = createServer(app),
      sockets = new WebSocketServer({
        noServer: true,
        maxPayload: 4096,
        perMessageDeflate: {
          serverNoContextTakeover: true,
          clientNoContextTakeover: true,
          threshold: 1024,
          concurrencyLimit: 2,
          zlibDeflateOptions: { level: 3, memLevel: 7 },
        },
      });
    server.requestTimeout = 45000;
    server.headersTimeout = 10000;
    server.on("upgrade", (req, socket, head) => {
      const device = this.access.authenticate(req.headers.cookie);
      if (
        new URL(req.url || "/", this.access.config.origin).pathname === "/ws" &&
        this.operations.desktop &&
        device?.kind === "desktop" &&
        this.validHost(req.headers.host) &&
        req.headers.origin === this.access.config.origin &&
        (!req.headers["tailscale-funnel-request"] ||
          this.access.config.mode === "funnel")
      ) {
        this.operations.desktop.upgrade(req, socket, head);
        return;
      }
      if (
        (req.headers["tailscale-funnel-request"] &&
          this.access.config.mode !== "funnel") ||
        req.url !== "/mobile-ws" ||
        !this.validHost(req.headers.host) ||
        req.headers.origin !== this.access.config.origin ||
        !device
      ) {
        socket.destroy();
        return;
      }
      if (
        [...this.views.values()].filter((v) => v.deviceId === device.id)
          .length >= 3
      ) {
        socket.destroy();
        return;
      }
      sockets.handleUpgrade(req, socket, head, (ws) => {
        const view: View = {
          deviceId: device.id,
          generation: 0,
          bytes: 0,
          lastPong: Date.now(),
        };
        this.views.set(ws, view);
        this.send(ws, {
          type: "state",
          state: this.stateFor(view.deviceId),
          protocol: 5,
        });
        ws.on("close", () => this.views.delete(ws));
        ws.on("pong", () => {
          view.lastPong = Date.now();
        });
        ws.on("error", () => ws.close());
        ws.on("message", async (raw) => {
          let generation = view.generation;
          let restoring = false;
          try {
            if (!this.access.authenticate(req.headers.cookie)) {
              ws.close(4001);
              return;
            }
            const message = z
              .object({
                type: z.literal("subscribe"),
                id: uuid,
                subscriptionId: uuid.optional(),
              })
              .strict()
              .parse(JSON.parse(raw.toString()));
            const binding = this.readerBinding(message.id);
            // The snapshot has this output already.
            this.flush(message.id);
            generation = ++view.generation;
            restoring = true;
            view.subscriptionId = message.subscriptionId;
            view.terminalId = message.id;
            view.pending = [];
            view.bytes = 0;
            let timer: ReturnType<typeof setTimeout>;
            const snapshot = await Promise.race([
              this.operations.snapshot(message.id),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error("화면 복원 시간 초과")),
                  25000,
                );
                timer.unref();
              }),
            ]).finally(() => clearTimeout(timer));
            if (
              view.generation !== generation ||
              ws.readyState !== WebSocket.OPEN
            )
              return;
            if (
              !this.access.authenticate(req.headers.cookie) ||
              !this.deviceActive(view.deviceId)
            ) {
              ws.close(4001, "Device revoked");
              return;
            }
            if (this.readerBinding(message.id) !== binding) {
              view.pending = undefined;
              view.terminalId = undefined;
              view.bytes = 0;
              throw new Error(
                "복원 중 세션이 변경되었습니다. 다시 연결하세요.",
              );
            }
            this.send(ws, {
              type: "snapshot",
              id: message.id,
              ...snapshot,
              subscriptionId: view.subscriptionId,
            });
            this.flush(message.id);
            for (const event of view.pending || []) this.send(ws, event);
            view.pending = undefined;
            view.bytes = 0;
            const writing = this.operations.writing?.(message.id);
            for (const piece of writing?.pieces ?? [])
              this.send(ws, {
                type: "writing",
                id: message.id,
                sessionId: writing!.sessionId,
                ...piece,
                subscriptionId: view.subscriptionId,
              });
          } catch (error) {
            if (view.generation === generation) {
              if (restoring) {
                view.pending = undefined;
                view.terminalId = undefined;
                view.bytes = 0;
              }
              this.send(ws, {
                type: "error",
                error: (error as Error).message,
                subscriptionId: view.subscriptionId,
              });
            }
          }
        });
      });
    });
    try {
      await new Promise<void>((ok, fail) => {
        server.once("error", fail);
        server.listen(this.access.config.port, "127.0.0.1", ok);
      });
    } catch (error) {
      sockets.close();
      server.close();
      this.error = (error as Error).message;
      return;
    }
    this.server = server;
    this.sockets = sockets;
    this.heartbeat = setInterval(() => {
      for (const [socket, v] of this.views) {
        if (
          !this.access.config.devices.some(
            (d) => d.id === v.deviceId && d.expiresAt > Date.now(),
          )
        )
          socket.close(4001);
        else if (Date.now() - v.lastPong > 60000) socket.terminate();
        else {
          socket.ping();
          this.send(socket, { type: "heartbeat" });
        }
      }
    }, 15000);
    this.heartbeat.unref();
  }
  async stop() {
    this.operations.desktop?.revoke();
    this.controls.clear();
    this.completions.dispose();
    clearInterval(this.heartbeat);
    clearTimeout(this.broadcastTimer);
    this.broadcastTimer = undefined;
    for (const { timer } of this.gathered.values()) clearTimeout(timer);
    this.gathered.clear();
    for (const socket of this.views.keys()) socket.terminate();
    this.views.clear();
    this.sockets?.close();
    const server = this.server;
    this.server = undefined;
    this.sockets = undefined;
    if (server)
      await new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      });
  }
}

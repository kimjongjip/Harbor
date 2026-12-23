import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { build, type Plugin } from "esbuild";
import express from "express";
import { _electron, type Page } from "playwright";
import { WebSocketServer } from "ws";
import type { DesktopWorkspace } from "../shared/desktop-workspace";
import type { TeamAsk, TeamInput, TeamLook, TeamSummary } from "../shared/team";
import type { AppState, TerminalInfo } from "../shared/types";

/** A whole Harbor window in a hidden Electron, over a small server with
 * made-up terminals and teams. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const teamId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const people: [string, string, number][] = [
  ["하람", "fox", 0],
  ["마루", "cat", 0],
  ["가온", "robot", 0],
  ["나래", "penguin", 0],
  ["다온", "dog", 0],
  ["보람", "frog", 0],
  ["소라", "fox", 1],
  ["아라", "cat", 1],
];
const crew = (states: string) =>
  [...states].map((state, n) => ({
    id: `M${n + 1}`,
    name: people[n][0],
    animal: people[n][1],
    outfit: people[n][2],
    state: ({ w: "working", q: "queued", a: "asleep", f: "failed" } as const)[
      state as "w" | "q" | "a" | "f"
    ],
    ...(n ? {} : { leader: true }),
  }));

export function sampleTeam(n: number, more: Partial<TeamSummary> & { states?: string } = {}) {
  const { states = "waaa", ...rest } = more;
  const faces = crew(states);
  return {
    id: teamId(n),
    title: `팀 ${n}`,
    status: "working",
    phase: "work",
    hostId: "local",
    cwd: "C:/work/reader",
    createdAt: Date.now() - n * HOUR,
    updatedAt: Date.now() - MINUTE,
    members: faces.length,
    working: faces.filter((f) => f.state === "working").length,
    tasksDone: 0,
    tasks: 0,
    asking: [],
    crew: faces,
    unseen: 0,
    ...rest,
  } satisfies TeamSummary;
}
export const sampleAsk = (more: Partial<TeamAsk> = {}): TeamAsk => ({
  id: "Q1",
  who: "하람",
  kind: "question",
  text: "예전 형식의 파일도 계속 읽을 수 있어야 하나요?",
  options: ["계속 읽는다", "새 형식만 읽는다"],
  at: Date.now() - 4 * MINUTE,
  ...more,
});

export const sampleTerminal = (id: string, title: string): TerminalInfo => ({
  id,
  hostId: "local",
  cwd: "C:/work/reader",
  title,
  program: "shell",
  exited: false,
  integration: "unavailable",
  connectionState: "connected",
});

/** What stands for the open team while a test is about everything around it. */
const standIn = `import React from "react";
export const TeamRoom = ({ id, visible, onClosed }) => {
  const [broken, setBroken] = React.useState(false);
  if (broken) throw new Error("고장");
  return (
    <div data-room={id} data-shown={visible}>
      <textarea aria-label="팀에게 말하기" />
      <button onClick={onClosed}>팀 지우기</button>
      <button onClick={() => setBroken(true)}>고장 내기</button>
    </div>
  );
};`;

export async function teamWindow({
  directory,
  teams = [],
  state: more = {},
  workspace,
  saved = {},
  room,
}: {
  directory: string;
  teams?: TeamSummary[];
  state?: Partial<AppState>;
  workspace?: Partial<DesktopWorkspace>;
  /** What this PC's browser storage holds before Harbor starts. */
  saved?: Record<string, string>;
  /** Where the news of an open team come from: its real page is shown then. */
  room?: string;
}) {
  await mkdir(directory, { recursive: true });
  const host = (id: string, name: string, kind: "local" | "ssh", color: string) => ({
    ...{ id, name, kind, color, address: "", username: "", port: 22, identityFile: "" },
    ...{ codexPath: "codex", mode: "auto", createdAt: 1, status: "connected", models: [] },
    ...{ defaultCwd: kind === "local" ? "C:/work" : "/work", terminalConnected: true },
  });
  const state = {
    hosts: [
      host("local", "이 컴퓨터", "local", "#3867d6"),
      host("gpu", "GPU 서버", "ssh", "#2f8f6b"),
    ],
    terminals: [sampleTerminal("t1", "build"), sampleTerminal("t2", "logs")],
    sessions: [],
    activities: [],
    transfers: [],
    discussions: [],
    notices: [],
    mailbox: [],
    requests: [],
    researchLabs: [],
    connections: [],
    teams: { revision: 1, teams },
    ...more,
  } as unknown as AppState;
  const calls: { path: string; body: any }[] = [];
  const typed: { id: string; data: string }[] = [];
  const look: TeamLook = {
    cwd: "C:/work/reader",
    exists: true,
    code: { repository: "C:/work/reader" },
    providers: ["claude", "codex", "antigravity"],
    shell: "powershell",
    usage: [
      { provider: "claude", left: 62, at: Date.now() },
      { provider: "codex", left: 81, at: Date.now() },
    ],
  };
  let debates: { id: string; title: string; [key: string]: unknown }[] = [];

  const errors: string[] = [];
  const app = express();
  app.use(express.json());
  app.use("/api", (req, res, next) => {
    // Harbor lets nobody in before the window knows its token.
    if (req.path === "/bootstrap" || req.get("x-harbor-token") === "fixture") return next();
    errors.push(`No token: ${req.method} ${req.originalUrl}`);
    res.status(403).json({ error: "No token" });
  });
  app.use((req, _res, next) => {
    if (req.method !== "GET") calls.push({ path: req.path.slice(4), body: req.body });
    next();
  });
  app.get("/api/bootstrap", (_req, res) => {
    res.json({
      token: "fixture",
      state,
      workspace: workspace && {
        activeId: "t1",
        page: "terminals",
        workspaceView: "terminal",
        sidebar: "servers",
        sidebarVisible: true,
        ...workspace,
      },
      sshAliases: [],
      localCwd: "C:/work",
      credentialStorageAvailable: false,
      capabilities: { terminalReplayState: true },
    });
  });
  app.post("/api/teams/look", (_req, res) => void res.json(look));
  app.post("/api/teams", (req, res) => {
    const input = req.body as TeamInput;
    const team = sampleTeam(900 + state.teams!.teams.length, {
      title: input.goal.slice(0, 40),
      status: "starting",
      phase: "plan",
      hostId: input.hostId,
      cwd: input.cwd,
      createdAt: Date.now(),
      states: "w",
    });
    state.teams = { revision: 2, teams: [team, ...state.teams!.teams] };
    res.status(201).json({ team });
    push();
  });
  if (room)
    app.use("/api/teams/:id", async (req, res) => {
      const answer = await fetch(room + req.originalUrl, {
        method: req.method,
        headers: { "Content-Type": "application/json" },
        body: req.method === "GET" ? undefined : JSON.stringify(req.body),
      });
      res.status(answer.status).json(await answer.json());
    });
  app.post("/api/teams/:id/questions/:question", (req, res) => {
    const team = state.teams!.teams.find((t) => t.id === req.params.id)!;
    team.asking = team.asking.filter((ask) => ask.id !== req.params.question);
    res.json({ team });
    push();
  });
  app.get("/api/debates", (_req, res) => void res.json({ debates }));
  app.post("/api/terminals", (req, res) => {
    const terminal = sampleTerminal("t3", req.body.title || "새 터미널");
    state.terminals = [...state.terminals, terminal];
    res.status(201).json(terminal);
    push();
  });
  app.get("/api/hosts/:id/debate-models", (req, res) => {
    const codex = req.query.provider === "codex";
    const models = codex
      ? [
          { id: "gpt-6-astra", name: "GPT-6 Astra", isDefault: true, efforts: ["low", "high"] },
          { id: "gpt-6-mini", name: "GPT-6 mini", efforts: ["low", "medium"] },
        ]
      : [
          { id: "claude-opus-5-6", name: "Opus 5.6", isDefault: true, efforts: ["high", "max"] },
          { id: "claude-haiku-5", name: "Haiku 5", efforts: [] },
        ];
    res.json({ catalog: { provider: req.query.provider, verified: true, efforts: [], models } });
  });
  app.get("/api/hosts/:id/files", (req, res) => {
    const path = String(req.query.path);
    const entries = ["reader", "reader-old", "site"].map((name) => ({
      name,
      path: `C:/work/${name}`,
      kind: "directory",
    }));
    res.json({ path, entries });
  });
  // Everything else a window asks for by itself has nothing to tell.
  app.use("/api", (_req, res) => {
    res.json({ data: [], items: [], blocks: [], timeline: [], messages: [], reports: [] });
  });
  app.use(express.static(resolve("public")));
  app.use(express.static(directory));
  app.get("/", (_req, res) => {
    res
      .type("html")
      .send(
        '<!doctype html><html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="/main.css"><div id="root"></div><script type="module" src="/main.js"></script>',
      );
  });
  const server = createServer(app);
  const sockets = new WebSocketServer({ server, path: "/ws" });
  const push = () => {
    for (const socket of sockets.clients) socket.send(JSON.stringify({ type: "state", state }));
  };
  sockets.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "state", state }));
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === "subscribe")
        for (const id of message.terminals || [])
          socket.send(JSON.stringify({ type: "terminal-data", id, data: "PS C:\\work\\reader> " }));
      if (message.type === "terminal-input") typed.push({ id: message.id, data: message.data });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  const small: Plugin = {
    name: "small",
    setup(builder) {
      const instead = (filter: RegExp, contents: string) => {
        builder.onResolve({ filter }, ({ path }) => ({ path, namespace: "instead" }));
        builder.onLoad({ filter, namespace: "instead" }, () => ({
          contents,
          loader: "tsx",
          resolveDir: process.cwd(),
        }));
      };
      instead(/\/DesktopIdeView$/, `import React from "react"; export default () => <p>IDE</p>;`);
      if (!room) instead(/\/TeamRoom$/, standIn);
    },
  };
  await build({
    entryPoints: [resolve("src/client/main.tsx")],
    bundle: true,
    outdir: directory,
    format: "esm",
    external: ["/fonts/*"],
    loader: { ".svg": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file" },
    plugins: [small],
    logLevel: "silent",
  });
  // A hidden window draws once a second, and every click waits for two
  // pictures; one that draws offscreen has the usual sixty.
  const main = join(directory, "main.cjs");
  await writeFile(
    main,
    `const{app,BrowserWindow}=require('electron');app.commandLine.appendSwitch('force-device-scale-factor','1');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1360,height:900,useContentSize:true,webPreferences:{offscreen:true,contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL('about:blank'));app.on('window-all-closed',()=>app.quit());`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
    ),
  ) as Record<string, string>;
  const desktop = await _electron.launch({ args: [main], env });
  const page: Page = await desktop.firstWindow();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.addInitScript((values) => {
    if (sessionStorage.getItem("fixture")) return;
    sessionStorage.setItem("fixture", "1");
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, saved);
  await page.goto(base);
  return {
    page,
    state,
    look,
    calls,
    typed,
    errors,
    push,
    setDebates(next: typeof debates) {
      debates = next;
    },
    async size(width: number, height: number) {
      await desktop.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [width, height],
      );
      await page.waitForFunction((w) => innerWidth === w, width);
    },
    async close() {
      await desktop.close();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.closeAllConnections();
      server.close();
    },
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { WebSocketServer } from "ws";
import { _electron } from "playwright";
import { TerminalControl } from "../server/terminal-control";
import { TerminalScreen } from "../server/terminal-screen";

test(
  "an alert lies over the terminal: the CLI keeps its size and has nothing to paint again",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/terminal-attention-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    // Synthetic terminal only; no shell, AI or real session is involved.
    const id = "synthetic-alert-terminal",
      nativeSession = "synthetic-alert-session";
    const control = new TerminalControl(() => nativeSession);
    const screen = new TerminalScreen();
    screen.resize(100, 30);
    const rule = "─".repeat(100);
    screen.append(
      `❯ SYNTHETIC QUESTION\r\n\r\n● SYNTHETIC ANSWER\r\n\r\n✻ Churned for 3s · done\r\n\r\n${rule}\r\n❯ UNSENT DRAFT\r\n${rule}\r\n  ? for shortcuts`,
    );
    const sizes: { cols: number; rows: number }[] = [],
      reads: unknown[] = [];
    await build({
      stdin: {
        contents: `import React,{useEffect}from'react';import{createRoot}from'react-dom/client';import{Terminal}from'@xterm/xterm';
import TerminalWorkspace from'./src/client/TerminalWorkspace';import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';
import{NotificationsProvider,useNotifications}from'./src/client/Notifications';
import'./src/client/styles.css';import'./src/client/rich-content.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/typography.css';
import'./src/client/harbor.css';import'./src/client/workspace-layout.css';import'./src/client/ide/layout.css';
localStorage.clear();Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'});
const open=Terminal.prototype.open;Terminal.prototype.open=function(...args){window.term=this;return open.apply(this,args);};
const terminals=[{id:'${id}',hostId:'local',title:'Synthetic alert terminal',cwd:'/fixture',program:'shell',exited:false,integration:'unavailable',connectionState:'connected',agentKind:'claude',agentConnected:true,agentState:'idle',agentSessionId:'${nativeSession}'}];
function Fixture(){const{sync}=useNotifications();useEffect(()=>{window.sync=sync;},[sync]);
return <TerminalWorkspace terminals={terminals} hosts={[{id:'local',name:'fixture',kind:'local',defaultCwd:'/fixture',connected:true}]} activeId="${id}" visible popoutId={null} ready onFocus={()=>{}} onCloseTerminal={()=>{}} onNew={()=>{}} onFiles={()=>{}} onError={m=>{window.lastError=m;}} onMessages={()=>{}}/>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><NotificationsProvider><div className="harbor-app terminal-view"><div className="harbor-main"><div className="harbor-content"><div className="harbor-workbench"><div className="harbor-terminal-dock"><Fixture/></div></div></div></div></div></NotificationsProvider></TypographyProvider></ThemeProvider>);`,
        resolveDir: process.cwd(),
        sourcefile: "terminal-attention-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.use(express.json());
    app.post("/api/notices/read", (req, res) => {
      reads.push(req.body);
      res.json({});
    });
    app.get(`/api/terminals/${id}/control`, (_req, res) => res.json({ control: control.view(id) }));
    app.post(`/api/terminals/${id}/control`, (_req, res) =>
      res.json(control.change(id, "local", "Host PC", { clientId: "local", action: "claim", takeover: true })),
    );
    app.get(`/api/hosts/local/history/${nativeSession}`, (_req, res) => {
      const timeline = [
        { id: "q1", kind: "user", turnId: "one", text: "SYNTHETIC QUESTION" },
        {
          id: "a1",
          kind: "assistant",
          turnId: "one",
          text: "SYNTHETIC ANSWER",
          phase: "final_answer",
          turnStatus: "completed",
        },
      ];
      res.json({
        thread: { id: nativeSession, hostId: "local", title: "Synthetic conversation", cwd: "/fixture" },
        items: timeline,
        timeline,
        nextCursor: null,
      });
    });
    app.use("/api", (_req, res) => res.json({ blocks: [], items: [], notices: [], reports: [] }));
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script>',
        ),
    );
    const server = createServer(app);
    const sockets = new WebSocketServer({ server, path: "/ws" });
    sockets.on("connection", (socket) =>
      socket.on("message", async (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "subscribe")
          socket.send(JSON.stringify({ type: "terminal-data", id, ...(await screen.snapshot()) }));
        else if (message.type === "terminal-resize") sizes.push({ cols: message.cols, rows: message.rows });
      }),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1200,height:700,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}'));app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined),
    ) as Record<string, string>;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.locator('[data-rich-block="conversation-assistant-a1"]').waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      assert.ok(sizes.length > 0, "the test sees the sizes the CLI is given");
      const look = () =>
        page.evaluate(() => {
          const [mount, answer, composer] = [
            ".terminal-mount",
            '[data-rich-block="conversation-assistant-a1"]',
            ".terminal-flow-composer",
          ].map((selector) => {
            const { left, top, right, bottom } = [...document.querySelectorAll<HTMLElement>(selector)]
              .find((node) => node.checkVisibility())!
              .getBoundingClientRect();
            return { left, top, right, bottom };
          });
          const { term } = window as any,
            body = document.querySelector(".terminal-conversation-body")!;
          return {
            size: [term.cols, term.rows],
            mount,
            answer,
            composer,
            view: [body.clientHeight, body.scrollHeight, body.scrollTop],
          };
        });
      const before = await look(),
        sent = sizes.length;
      const alert = page.locator(".terminal-attention");
      assert.equal(await alert.count(), 0);
      await page.evaluate(
        (terminalId) =>
          (window as any).sync([
            { id: "n1", terminalId, title: "Synthetic", body: "SYNTHETIC ALERT", at: Date.now(), read: false },
          ]),
        id,
      );
      await alert.getByText("SYNTHETIC ALERT", { exact: true }).waitFor();
      await page.waitForTimeout(400);
      assert.deepEqual(await look(), before, "nothing on the page moves");
      assert.equal(sizes.length, sent, "the CLI is not resized");
      const strip = (await alert.boundingBox())!;
      assert.ok(Math.abs(strip.y - before.mount.top) < 1 && Math.abs(strip.x - before.mount.left) < 1);
      assert.ok(strip.width <= before.mount.right - before.mount.left + 1, "a panel beside the terminal stays free");
      assert.ok(strip.y + strip.height < before.composer.top, "the prompt stays free");
      await page.screenshot({ path: join(root, "alert.png") });
      await alert.getByRole("button", { name: "읽음" }).click();
      await alert.waitFor({ state: "detached" });
      await page.waitForTimeout(400);
      assert.deepEqual(reads, [{ terminalId: id }]);
      assert.deepEqual(await look(), before);
      assert.equal(sizes.length, sent);
      assert.equal(await page.evaluate(() => (window as any).lastError), undefined);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      for (const socket of sockets.clients) socket.terminate();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      assert.ok(resolve(directory).startsWith(root + sep));
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  },
);

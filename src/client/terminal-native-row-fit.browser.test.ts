import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { WebSocketServer } from "ws";
import { build } from "esbuild";
import { _electron } from "playwright";
import { TerminalScreen } from "../server/terminal-screen";

const cells = (text: string) =>
  [...text.replace(/\x1b\[[0-9;]*m/g, "")].reduce(
    (n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/.test(ch) ? 2 : 1),
    0,
  );
/** A Codex-like screen at the terminal's width: composer, then a footer whose
 * right-hand hint ends in the last column. */
function paint(cols: number, rows: number) {
  const at = (row: number, text: string) => `\x1b[${row};1H${text}`;
  const band = (text: string) =>
    `\x1b[48;5;255m${text}${" ".repeat(Math.max(0, cols - cells(text)))}\x1b[0m`;
  const left = "  ← for agents · ? for shortcuts";
  const right = "⚠ 1 warning · f2 to view";
  return (
    "\x1b[2J\x1b[H" +
    at(1, "• 검토를 마쳤습니다. Fixture answer.") +
    at(rows - 5, band("")) +
    at(rows - 4, band("\x1b[1m›\x1b[22m Ask Codex to do anything")) +
    at(rows - 3, band("")) +
    at(rows - 1, "  \x1b[33mGPT-Fixture max fast\x1b[0m · ~/project · \x1b[36m프로젝트를 정리해줘\x1b[0m") +
    at(rows, left + " ".repeat(Math.max(1, cols - cells(left) - cells(right))) + right) +
    `\x1b[${rows - 4};3H`
  );
}

test(
  "a Codex row filled to the terminal's last column stays one line in the conversation view",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/terminal-native-row-fit-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const id = "fit-terminal";
    const screen = new TerminalScreen();
    screen.resize(120, 30);
    screen.append(paint(120, 30));
    await build({
      stdin: {
        contents: `
import React from'react';import{createRoot}from'react-dom/client';import{Terminal}from'@xterm/xterm';import TerminalPane from'./src/client/TerminalPane';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/terminal-layout.css';import'./src/client/workspace.css';
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});
window.harborDesktop={writeClipboardText:async()=>true};
const open=Terminal.prototype.open;Terminal.prototype.open=function(...args){window.term=this;return open.apply(this,args);};
createRoot(document.getElementById('root')).render(<div style={{height:'100vh',display:'flex',flexDirection:'column'}}><TerminalPane info={{id:'${id}',hostId:'fixture',title:'Fit',cwd:'/fixture',connectionState:'connected',exited:false,agentKind:'codex',program:'codex',agentState:'idle',agentConnected:true,agentSessionId:'0199aaaa-1111-7111-8111-111111111111'}} active={true}/></div>);`,
        resolveDir: process.cwd(),
        sourcefile: "native-row-fit-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.get(`/api/terminals/:tid/rich`, (_req, res) => res.json({ blocks: [] }));
    app.use("/api", (_req, res) => res.json({}));
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    const sockets = new WebSocketServer({ server, path: "/ws" });
    sockets.on("connection", (socket) => {
      socket.on("message", async (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "subscribe")
          for (const tid of message.terminals || [])
            socket.send(JSON.stringify({ type: "terminal-data", id: tid, ...(await screen.snapshot()) }));
        else if (message.type === "terminal-resize") {
          // Like Codex: a resize repaints the screen at the new width.
          screen.resize(message.cols, message.rows);
          const data = paint(message.cols, message.rows);
          screen.append(data);
          socket.send(JSON.stringify({ type: "terminal-data", id: message.id, data }));
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>{new BrowserWindow({show:false,width:1400,height:700,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    delete env.ELECTRON_RUN_AS_NODE;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll(".terminal-native-row")].some((row) =>
            row.textContent?.includes("f2 to view"),
          ),
        undefined,
        { timeout: 30000 },
      );
      await page.waitForTimeout(1000);
      const result = await page.evaluate(() => {
        const term = (window as any).term;
        const flow = document.querySelector<HTMLElement>(".terminal-native-flow")!;
        const xterm = document.querySelector<HTMLElement>(".xterm-screen")!;
        const rows = [...document.querySelectorAll<HTMLElement>(".terminal-native-row")];
        const footer = rows.find((row) => row.textContent?.includes("f2 to view"))!;
        // No named helpers here: tsx would wrap them in a helper the page lacks.
        const heights = rows.map((row) =>
          Math.round(row.getBoundingClientRect().height / parseFloat(row.style.lineHeight)),
        );
        return {
          cols: term.cols,
          // The premise: the CLI's row is wider than the view's box.
          terminalWidth: xterm.getBoundingClientRect().width,
          boxWidth: flow.clientWidth,
          footerLines: heights[rows.indexOf(footer)],
          wrapped: rows.filter((_, i) => heights[i] > 1).map((row) => row.textContent),
          spacing: getComputedStyle(footer).letterSpacing,
        };
      });
      assert.deepEqual(errors, []);
      assert.ok(result.terminalWidth > result.boxWidth, JSON.stringify(result));
      assert.equal(result.footerLines, 1, JSON.stringify(result));
      assert.deepEqual(result.wrapped, []);
      assert.match(result.spacing, /^-0\.\d+px$/);
    } finally {
      await desktop?.close();
      await new Promise<void>((done) => server.close(() => done()));
      const rel = relative(root, directory);
      if (!rel || rel.startsWith("..")) throw new Error("unsafe cleanup");
      await rm(directory, { recursive: true, force: true });
    }
  },
);

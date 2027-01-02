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
/** Codex's idle screen as the real CLI lays it out: the saved answer, a blank
 * row, then the composer block (padding row, prompt, padding row), its status
 * line and footer. */
function paint(cols: number, rows: number) {
  const at = (row: number, text: string) => `\x1b[${row};1H${text}`;
  const band = (text: string) =>
    `\x1b[48;5;255m${text}${" ".repeat(Math.max(0, cols - cells(text)))}\x1b[0m`;
  return (
    "\x1b[2J\x1b[H" +
    at(1, "› 프로젝트를 정리해줘") +
    at(3, "• 검토를 마쳤습니다. Fixture answer.") +
    at(rows - 4, band("")) +
    at(rows - 3, band("\x1b[1m›\x1b[22m Ask Codex to do anything")) +
    at(rows - 2, band("")) +
    at(rows - 1, "  \x1b[33mGPT-Fixture max fast\x1b[0m · ~/project") +
    at(rows, "  ← for agents · ? for shortcuts") +
    `\x1b[${rows - 3};3H`
  );
}

test(
  "an idle Codex composer keeps its top padding row and the blank row above it in the conversation view",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/codex-composer-spacing-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const id = "composer-terminal",
      session = "0199aaaa-1111-7111-8111-111111111111";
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
createRoot(document.getElementById('root')).render(<div style={{height:'100vh',display:'flex',flexDirection:'column'}}><TerminalPane info={{id:'${id}',hostId:'fixture',title:'Composer',cwd:'/fixture',connectionState:'connected',exited:false,agentKind:'codex',program:'codex',agentState:'idle',agentConnected:true,agentSessionId:'${session}'}} active={true}/></div>);`,
        resolveDir: process.cwd(),
        sourcefile: "codex-composer-spacing-fixture.tsx",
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
    app.get(`/api/hosts/fixture/history/${session}`, (_req, res) => {
      const timeline = [
        { id: "q1", kind: "user", turnId: "one", text: "프로젝트를 정리해줘" },
        {
          id: "a1",
          kind: "assistant",
          turnId: "one",
          text: "검토를 마쳤습니다. Fixture answer.",
          phase: "final_answer",
          turnStatus: "completed",
        },
      ];
      res.json({
        thread: { id: session, hostId: "fixture", title: "Fixture", cwd: "/fixture" },
        items: timeline,
        timeline,
        nextCursor: null,
      });
    });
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
      await page.locator('[data-history-message="a1"]').waitFor({ timeout: 30000 });
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll(".terminal-native-row")].some((row) =>
            row.textContent?.includes("Ask Codex"),
          ),
        undefined,
        { timeout: 30000 },
      );
      await page.waitForTimeout(500);
      const result = await page.evaluate(() => {
        // No named helpers here: tsx would wrap them in a helper the page lacks.
        const rows = [...document.querySelectorAll<HTMLElement>(".terminal-native-row")];
        const prompt = rows.findIndex((row) => row.textContent?.includes("Ask Codex"));
        const shown = rows.map((row) => {
          const fill = row.querySelector<HTMLElement>(".terminal-native-row-fill > span:last-child");
          const box = row.getBoundingClientRect();
          return {
            text: row.textContent?.trimEnd() ?? "",
            color: fill ? getComputedStyle(fill).backgroundColor : "none",
            top: box.top,
            height: box.height,
          };
        });
        return {
          prompt,
          rows: shown,
          answerBottom: document.querySelector('[data-history-message="a1"]')!.getBoundingClientRect().bottom,
        };
      });
      await page.screenshot({ path: join(root, "codex-composer-spacing.png") });
      assert.deepEqual(errors, []);
      const detail = JSON.stringify(result);
      const { prompt, rows } = result;
      // The saved answer comes from history; the screen's copy is not repeated.
      assert.ok(!rows.some((row) => row.text.includes("Fixture answer")), detail);
      assert.ok(prompt >= 2, detail);
      const [gap, edge, input] = rows.slice(prompt - 2, prompt + 1);
      // The composer block keeps its top padding row, filled like the prompt row.
      assert.equal(edge.text, "", detail);
      assert.equal(edge.color, input.color, detail);
      assert.equal(rows[prompt + 1].color, input.color, detail);
      // Above the block, Codex's blank row: unfilled space between answer and block.
      assert.equal(gap.text, "", detail);
      assert.notEqual(gap.color, input.color, detail);
      assert.ok(edge.top - result.answerBottom >= input.height * 0.9, detail);

      // A server's tmux can pass a repaint on in two pieces. Until the second
      // one comes the block would end at the prompt, as if it was cut off.
      const halves = await page.evaluate(async () => {
        const term = (window as any).term, row = term.buffer.active.cursorY + 1;
        const seen = { cut: 0, frames: 0 };
        for (let word = 1; word <= 5; word++) {
          term.write(`\x1b[1;1H\x1b[K› ${word}\x1b[${row + 1};1H\x1b[J\x1b[${row};3H`);
          for (const end = performance.now() + 100; performance.now() < end; ) {
            await new Promise(requestAnimationFrame);
            seen.frames++;
            if (!document.querySelector("#root")!.textContent!.includes("for agents")) seen.cut++;
          }
          term.write(`\x1b[${row + 1};1H\x1b[48;5;255m\x1b[K\x1b[0m\x1b[${row + 3};1H  ← for agents\x1b[${row};3H`);
          await new Promise((done) => setTimeout(done, 60));
        }
        term.write(`\x1b[${row + 1};1H\x1b[J\x1b[${row};3H`);
        await new Promise((done) => setTimeout(done, 500));
        return { ...seen, held: document.querySelector("#root")!.textContent!.includes("for agents") };
      });
      assert.ok(halves.frames > 5, JSON.stringify(halves));
      assert.equal(halves.cut, 0, JSON.stringify(halves));
      assert.equal(halves.held, false, "a screen that stays like this is shown as it is");
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      await new Promise<void>((done) => server.close(() => done()));
      const rel = relative(root, directory);
      if (!rel || rel.startsWith("..")) throw new Error("unsafe cleanup");
      await rm(directory, { recursive: true, force: true });
    }
  },
);

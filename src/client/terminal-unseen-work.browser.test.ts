import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { WebSocketServer } from "ws";
import { build } from "esbuild";
import { _electron } from "playwright";
import { TerminalScreen } from "../server/terminal-screen";

const sessionId = "synthetic-unseen-session";
/** Claude Code at work, with its status and an empty prompt. */
const claude = (text: string) =>
  "\x1b[2J\x1b[H" +
  [
    `● ${text}`,
    "",
    "✻ Baking… (3s · esc to interrupt)",
    "",
    "─".repeat(80),
    "❯ ",
    "─".repeat(80),
    "  ? for shortcuts",
  ].join("\r\n") +
  "\x1b[6;3H";

test(
  "what has no news or cannot be seen is not drawn again",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/terminal-unseen-work-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const turns = 30;
    const items = Array.from({ length: turns }, (_, i) => [
      { id: `q${i}`, kind: "user", turnId: `t${i}`, text: `Question ${i}`, turnStatus: "completed" },
      { id: `w${i}`, kind: "command", turnId: `t${i}`, text: "Bash", detail: "command: npm test", status: "started", toolUseId: `u${i}`, turnStatus: "completed" },
      { id: `r${i}`, kind: "tool", turnId: `t${i}`, text: "ok", toolUseId: `u${i}`, turnStatus: "completed" },
      { id: `a${i}`, kind: "assistant", turnId: `t${i}`, text: `**Answer** ${i}`, phase: "final_answer", turnStatus: "completed", at: 1_700_000_000_000 + i },
    ]).flat() as Record<string, unknown>[];
    items.push({ id: "q", kind: "user", turnId: "now", text: "The question at work", turnStatus: "inProgress" });
    await build({
      stdin: {
        contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{Terminal}from'@xterm/xterm';import TerminalPane from'./src/client/TerminalPane';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/terminal-layout.css';import'./src/client/workspace.css';
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});
window.drawn=[];window.terms={};
const open=Terminal.prototype.open;Terminal.prototype.open=function(parent){window.terms[parent.dataset.testid.slice(9)]=this;return open.call(this,parent);};
const common={hostId:'fixture',cwd:'/fixture',connectionState:'connected',exited:false};
const panes=[{...common,id:'talk',title:'Talk',agentKind:'claude',program:'claude',agentConnected:true,agentSessionId:'${sessionId}',agentState:'working'},{...common,id:'shell',title:'Shell',program:'shell'}];
const read=()=>{};
function App(){const[state,setState]=useState({shown:'talk',beat:0});window.change=(next)=>flushSync(()=>setState((old)=>({...old,...next})));
return panes.map((info)=><div key={info.id} style={{height:state.height||'100vh',flexDirection:'column',display:state.shown===info.id?'flex':'none'}}><TerminalPane info={info} active={state.shown===info.id} onNoticeRead={read}/></div>);}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "terminal-unseen-work-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      define: { "process.env.NODE_ENV": '"production"' },
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
      plugins: [
        {
          name: "count-renders",
          setup(plugin) {
            plugin.onLoad({ filter: /[\\/]Terminal(Conversation|Pane)\.tsx$/ }, async ({ path }) => {
              const source = await readFile(path, "utf8");
              const [target, name] = path.endsWith("Pane.tsx")
                ? ["  const open = usePreview();", '"pane " + info.id']
                : ['  const state = turn.complete ? "done" : live ? "live" : "saved";', "turn.id"];
              assert.ok(source.includes(target));
              return {
                contents: source.replace(target, `  (window as any).drawn.push(${name});\n${target}`),
                loader: "tsx",
                resolveDir: dirname(path),
              };
            });
          },
        },
      ],
    });
    const app = express();
    app.use(express.json());
    app.get("/api/terminals/:id/rich", (_req, res) => res.json({ blocks: [] }));
    app.get(`/api/hosts/fixture/history/${sessionId}`, (_req, res) =>
      res.json({
        thread: { id: sessionId, hostId: "fixture", title: "Synthetic", cwd: "/fixture" },
        items: items.filter(({ kind }) => kind === "user" || kind === "assistant"),
        timeline: items,
        nextCursor: null,
      }),
    );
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
    const screens = { talk: new TerminalScreen(), shell: new TerminalScreen() };
    screens.talk.append(claude("First report"));
    screens.shell.append("PS C:\\fixture> ");
    const server = createServer(app);
    const sockets = new WebSocketServer({ server, path: "/ws" });
    sockets.on("connection", (socket) =>
      socket.on("message", async (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "subscribe")
          for (const id of (message.terminals || []) as (keyof typeof screens)[])
            socket.send(JSON.stringify({ type: "terminal-data", id, ...(await screens[id].snapshot()) }));
      }),
    );
    const print = (id: keyof typeof screens, data: string) => {
      screens[id].append(data);
      for (const socket of sockets.clients) socket.send(JSON.stringify({ type: "terminal-data", id, data }));
    };
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    // Off screen it paints: without frames nothing would be drawn anywhere.
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:1200,height:800,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true,offscreen:true}});w.webContents.on('paint',()=>{});w.loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    delete env.ELECTRON_RUN_AS_NODE;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const buffer = (id: string) =>
        page.evaluate((id) => {
          const { active } = (window as any).terms[id].buffer;
          return Array.from({ length: active.length }, (_, row) => active.getLine(row).translateToString(true)).join("\n");
        }, id);
      const until = async (id: string, text: string) => {
        for (const end = Date.now() + 10000; Date.now() < end; await page.waitForTimeout(20))
          if ((await buffer(id)).includes(text)) return;
        assert.fail(`${id} never got ${text}`);
      };
      const drawn = () => page.evaluate(() => (window as any).drawn.splice(0) as string[]);
      const drawnTurns = async () => [...new Set(await drawn())].filter((name) => !name.startsWith("pane "));
      const rows = (id: string) => `[data-testid="terminal-${id}"] .xterm-rows`;
      await page.locator(".conversation-turn").nth(turns).waitFor();
      await until("shell", "PS C:");
      await page.waitForTimeout(600);

      // Turns. Another render of the page, a read without news and the CLI's
      // own output concern none of them.
      await drawn();
      await page.evaluate(() => (window as any).change({ beat: 1 }));
      assert.deepEqual(await drawn(), [], "a render of the page around them draws no pane");
      print("talk", claude("Second report"));
      await until("talk", "Second report");
      await page.waitForTimeout(2300);
      const calm = await drawnTurns();
      assert.ok(calm.every((id) => id === "now"), `only the turn at work: ${calm}`);
      items.push({ id: "w", kind: "command", turnId: "now", text: "Bash", detail: "command: npm run build", status: "started", toolUseId: "u", turnStatus: "inProgress" });
      await page.locator('[data-turn-id="now"] .conversation-work').waitFor();
      assert.deepEqual(await drawnTurns(), ["now"], "new work is drawn in its own turn");
      assert.equal(await page.locator(".conversation-turn").count(), turns + 1);
      assert.ok(
        await page.evaluate(() =>
          [...document.querySelectorAll(".conversation-turn")].every((turn) => getComputedStyle(turn).isolation === "isolate"),
        ),
        "a change at the end does not send the browser through the boxes of every turn",
      );

      // The terminal's own rows under the conversation.
      const inSight = (id: string) =>
        page.evaluate((rows) => document.querySelector(rows)!.firstElementChild!.checkVisibility(), rows(id));
      const raw = page.locator('button:has-text("터미널 원문"), button:has-text("기본 표시로")').first();
      assert.equal(await inSight("talk"), false);
      await raw.evaluate((button: HTMLElement) => button.click());
      await page.locator(".terminal-conversation[hidden]").waitFor({ state: "attached" });
      assert.equal(await inSight("talk"), true);
      assert.match((await page.locator(rows("talk")).textContent()) || "", /Second report/);
      await raw.evaluate((button: HTMLElement) => button.click());
      await page.locator(".terminal-conversation:not([hidden])").waitFor();
      assert.equal(await inSight("talk"), false);

      // A shell that prints in a hidden tab. It was seen before and has its size.
      const paused = (paused: boolean) =>
        page.waitForFunction((paused) => (window as any).terms.shell._core._renderService._isPaused === paused, paused);
      await page.evaluate(() => (window as any).change({ shown: "shell" }));
      await paused(false);
      await page.waitForTimeout(400);
      await page.evaluate(() => (window as any).change({ shown: "talk" }));
      await paused(true);
      await page.evaluate((rows) => {
        const state = window as any;
        state.changes = 0;
        new MutationObserver((records) => (state.changes += records.length)).observe(document.querySelector(rows)!, {
          childList: true, subtree: true, characterData: true, attributes: true,
        });
        state.frame = () => document.querySelector('[data-testid="terminal-shell"] .terminal-rich-layer')?.getAttribute("data-frame");
        state.before = state.frame();
      }, rows("shell"));
      for (let i = 0; i < 80; i++) print("shell", `hidden line ${i}\r\n`);
      await until("shell", "hidden line 79");
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => (window as any).changes), 0, "no rows are drawn where nobody sees them");
      assert.equal(await page.evaluate(() => (window as any).frame() === (window as any).before), true);
      // Its first frame already has all of it.
      const first = await page.evaluate((rows) => {
        (window as any).change({ shown: "shell" });
        return document.querySelector(rows)!.textContent || "";
      }, rows("shell"));
      assert.match(first, /hidden line 79/);
      assert.doesNotMatch(first, /hidden line 3\D/);
      print("shell", "seen line\r\n");
      await page.waitForFunction((rows) => document.querySelector(rows)!.textContent!.includes("seen line"), rows("shell"));
      // A selection made before the tab was left is still drawn after it.
      await page.evaluate(() => (window as any).terms.shell.selectAll());
      await page.waitForFunction(() => !!document.querySelector('[data-testid="terminal-shell"] .xterm-selection')?.childElementCount);
      await page.evaluate(() => (window as any).change({ shown: "talk" }));
      await paused(true);
      print("shell", "one more\r\n");
      await until("shell", "one more");
      await page.waitForTimeout(100);
      await page.evaluate(() => (window as any).change({ shown: "shell" }));
      await page.waitForFunction((rows) => document.querySelector(rows)!.textContent!.includes("one more"), rows("shell"));
      assert.ok(await page.evaluate(() => (window as any).terms.shell.hasSelection()));
      assert.ok(await page.locator('[data-testid="terminal-shell"] .xterm-selection > *').count());
      // Also what a program drew over its old rows while nobody saw it, and rows
      // from which the conversation goes away in that same moment.
      const drawOver = async (id: keyof typeof screens, text: string) => {
        await page.evaluate((id) => (window as any).change({ shown: id }), id === "talk" ? "shell" : "talk");
        await page.waitForFunction((id) => (window as any).terms[id]._core._renderService._isPaused, id);
        print(id, text);
      };
      await drawOver("shell", "\x1b[2J\x1b[Hdrawn over");
      await until("shell", "drawn over");
      const over = await page.evaluate((rows) => {
        (window as any).change({ shown: "shell" });
        return document.querySelector(rows)!.textContent || "";
      }, rows("shell"));
      assert.match(over, /drawn over/);
      await paused(false);
      await drawOver("talk", claude("Third report"));
      await until("talk", "Third report");
      const uncovered = await page.evaluate(async (rows) => {
        (window as any).change({ shown: "talk" });
        const before = document.querySelector(rows)!.textContent || "";
        for (const button of document.querySelectorAll("button"))
          if (/터미널 원문/.test(button.textContent || "") && button.offsetParent) button.click();
        await Promise.resolve();
        return [before, document.querySelector(rows)!.textContent || ""];
      }, rows("talk"));
      assert.match(uncovered[0], /Second report/, "covered rows can wait");
      assert.match(uncovered[1], /Third report/);

      // The place has become lower since the shell was seen, and it prints in the
      // moment in which it is shown. It still follows its end.
      for (let i = 0; i < 200; i++) print("shell", `before ${i}\r\n`);
      await until("shell", "before 199");
      await page.evaluate(() => {
        const term = (window as any).terms.shell,
          resize = term.resize.bind(term);
        term.resize = (cols: number, rows: number) => {
          resize(cols, rows);
          queueMicrotask(() => term._core.writeSync("at once\r\nat once\r\n"));
        };
        (window as any).change({ shown: "shell", height: "500px" });
      });
      await until("shell", "at once");
      await paused(false);
      print("shell", "later\r\n");
      await until("shell", "later");
      await page.waitForTimeout(100);
      assert.equal(
        await page.evaluate(() => {
          const { baseY, viewportY } = (window as any).terms.shell.buffer.active;
          return baseY - viewportY;
        }),
        0,
        "rows above its end",
      );
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      await new Promise<void>((done) => server.close(() => done()));
      for (const screen of Object.values(screens)) screen.dispose();
      assert.ok(resolve(directory).startsWith(root + sep));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

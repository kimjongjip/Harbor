import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { build } from "esbuild";
import { _electron } from "playwright";
import { TerminalScreen } from "../server/terminal-screen";

const answer = (n: number) => [
  `• 답변 ${n}: 확인했습니다.`,
  "",
  ...Array.from({ length: 10 }, (_, i) => `  - 항목 ${n}.${i} 내용을 정리한 줄입니다.`),
];
/** A Codex turn at work: its timer row, composer, status line and footer,
 * repainted in place the way the CLI redraws its live area every second. */
function live(cols: number, rows: number, label: string, seconds: number) {
  const at = (row: number, text: string) => `\x1b[${row};1H\x1b[2K${text}`;
  const band = (text: string) =>
    `\x1b[48;5;255m${text}${" ".repeat(Math.max(0, cols - [...text].length))}\x1b[0m`;
  const top = rows - 8;
  return (
    "\x1b[?2026h" +
    at(top, "") +
    at(top + 1, `• ${label} (0m ${seconds}s • esc to interrupt)`) +
    at(top + 2, "  └ Making room to continue.") +
    at(top + 3, "") +
    at(rows - 4, band("")) +
    at(rows - 3, band("› Ask Codex to do anything")) +
    at(rows - 2, band("")) +
    at(rows - 1, "  GPT-Fixture max · ~/project") +
    at(rows, "  ← for agents · ? for shortcuts") +
    `\x1b[${rows - 3};3H\x1b[?2026l`
  );
}

test(
  "the conversation view follows again at the end however the reader got there, says when output waits, and keeps live rows going beside a selection",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/conversation-follow-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const id = "follow-terminal",
      session = "0199cccc-1111-7111-8111-111111111111";
    let cols = 140,
      rows = 36,
      seconds = 1;
    const screen = new TerminalScreen();
    screen.resize(cols, rows);
    let transcript = "\x1b[2J\x1b[H";
    for (let n = 1; n <= 8; n++)
      transcript += `› 질문 ${n}\r\n\r\n${answer(n).join("\r\n")}\r\n\r\n`;
    transcript += "› 핵심을 정리해 줘\r\n\r\n";
    screen.append(transcript + live(cols, rows, "Compacting context", seconds));
    const sockets = new Set<WebSocket>();
    const tick = () => {
      seconds++;
      const data = live(cols, rows, "Compacting context", seconds);
      screen.append(data);
      for (const socket of sockets)
        socket.send(JSON.stringify({ type: "terminal-data", id, data }));
    };
    const history = [
      ...Array.from({ length: 8 }, (_, i) => [
        { id: `q${i + 1}`, kind: "user", turnId: `t${i + 1}`, text: `질문 ${i + 1}` },
        {
          id: `a${i + 1}`,
          kind: "assistant",
          turnId: `t${i + 1}`,
          text: answer(i + 1).join("\n").replace(/^• /, ""),
          phase: "final_answer",
          turnStatus: "completed",
        },
      ]).flat(),
      { id: "q-live", kind: "user", turnId: "live", text: "핵심을 정리해 줘" },
    ];
    await build({
      stdin: {
        contents: `
import React from'react';import{createRoot}from'react-dom/client';import TerminalPane from'./src/client/TerminalPane';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/terminal-layout.css';import'./src/client/workspace.css';
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});
window.harborDesktop={writeClipboardText:async()=>true};
createRoot(document.getElementById('root')).render(<div style={{height:'100vh',display:'flex',flexDirection:'column'}}><TerminalPane info={{id:'${id}',hostId:'fixture',title:'Follow',cwd:'/fixture',connectionState:'connected',exited:false,agentKind:'codex',program:'codex',agentState:'working',agentConnected:true,agentSessionId:'${session}'}} active={true}/></div>);`,
        resolveDir: process.cwd(),
        sourcefile: "conversation-follow-fixture.tsx",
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
    app.get(`/api/hosts/fixture/history/${session}`, (_req, res) =>
      res.json({
        thread: { id: session, hostId: "fixture", title: "Fixture", cwd: "/fixture" },
        items: history,
        timeline: history,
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
    const server = createServer(app);
    const wss = new WebSocketServer({ server, path: "/ws" });
    wss.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("message", async (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "subscribe")
          for (const tid of message.terminals || [])
            socket.send(JSON.stringify({ type: "terminal-data", id: tid, ...(await screen.snapshot()) }));
        else if (message.type === "terminal-resize") {
          cols = message.cols;
          rows = message.rows;
          screen.resize(cols, rows);
          const data = live(cols, rows, "Compacting context", seconds);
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
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>{new BrowserWindow({show:false,width:1300,height:760,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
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
      const section = page.locator(".terminal-conversation");
      const reader = page.locator(".terminal-conversation-body");
      const latest = page.locator(".conversation-bottom");
      const timer = () =>
        page.evaluate(
          () =>
            [...document.querySelectorAll(".terminal-native-row")]
              .map((row) => row.textContent || "")
              .find((text) => text.includes("esc to interrupt"))
              ?.trim() ?? "",
        );
      const showsSecond = (value: number) =>
        page.waitForFunction(
          (text) =>
            [...document.querySelectorAll(".terminal-native-row")].some((row) =>
              row.textContent?.includes(text),
            ),
          `(0m ${value}s `,
          { timeout: 10000 },
        );
      await page.locator('[data-history-message="a8"]').waitFor({ timeout: 30000 });
      tick();
      await showsSecond(seconds);
      assert.equal(await section.getAttribute("data-following"), "true");

      // Reading above holds the view; output that arrives meanwhile is named.
      await reader.evaluate((el) => {
        el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 }));
        el.scrollTop = el.scrollHeight - el.clientHeight - 300;
      });
      await latest.waitFor();
      assert.equal(await section.getAttribute("data-following"), "false");
      const held = await timer();
      tick();
      await page.waitForFunction(
        () => document.querySelector(".conversation-bottom")?.textContent?.includes("새 출력"),
        undefined,
        { timeout: 10000 },
      );
      assert.equal(await timer(), held, "the held view keeps its rows while the reader reads");
      await page.screenshot({ path: join(root, "held.png") });

      // Back at the end without a wheel (a scrollbar drag): follow again.
      await reader.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await page.waitForFunction(
        () => document.querySelector(".terminal-conversation")?.getAttribute("data-following") === "true",
        undefined,
        { timeout: 10000 },
      );
      assert.equal(await latest.count(), 0);
      tick();
      await showsSecond(seconds);

      // A selection in an earlier saved answer leaves the live rows running.
      await page.evaluate(() => {
        const answer = document.querySelector('[data-history-message="a8"]')!;
        const range = document.createRange();
        range.selectNodeContents(answer);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
      await page.waitForFunction(
        () => document.querySelector(".terminal-conversation")?.getAttribute("data-selected") === "true",
      );
      tick();
      await showsSecond(seconds);
      tick();
      await showsSecond(seconds);
      assert.equal(await page.evaluate(() => !getSelection()!.isCollapsed), true);
      assert.equal(await section.getAttribute("data-following"), "true");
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

import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import type { Debate, DebateMessage } from "../shared/debate";

const answer = (id: string, round: number, participantId: string, n: number): DebateMessage => ({
  id,
  kind: "answer",
  topic: 1,
  round,
  at: n,
  participantId,
  position: "open",
  text: `## ${participantId} ${round}라운드\n\n| 안 | 근거 |\n|---|---|\n| ${n} | **굵게** \`code\` |\n\n- 하나\n- 둘\n\n$x^${n}$`,
});

function finished(): Debate {
  const messages: DebateMessage[] = [
    { id: "q", kind: "user", topic: 1, round: 0, at: 1, text: "탭 상태를 어떻게 보여줄까요?" },
    { id: "open", kind: "moderator", topic: 1, round: 0, at: 2, participantId: "m", text: "쟁점: **눈에 띄는가**" },
  ];
  for (let round = 1; round <= 3; round++)
    for (const p of ["a", "b", "c"]) messages.push(answer(`${p}${round}`, round, p, messages.length));
  messages.push({ id: "sum", kind: "summary", topic: 1, round: 3, at: 99, participantId: "m", text: "# 정리\n\n1. 결론\n2. 이견" });
  return {
    id: "d1",
    title: "렌더 확인",
    hostId: "local",
    cwd: "C:/work/project",
    createdAt: 1,
    updatedAt: 2,
    participants: [
      { id: "a", provider: "claude", name: "Claude" },
      { id: "b", provider: "codex", name: "Codex" },
      { id: "c", provider: "antigravity", name: "Gemini" },
    ],
    moderator: { id: "m", provider: "claude" },
    status: "done",
    topic: 1,
    round: 3,
    settings: { maxRounds: 3, progress: "auto", order: "turns", files: "none" },
    messages,
    participantStatus: {
      a: { state: "done", turns: 3, workedMs: 10, characters: 5 },
      b: { state: "done", turns: 3, workedMs: 10, characters: 5 },
      c: { state: "done", turns: 3, workedMs: 10, characters: 5 },
      m: { state: "done", turns: 2, workedMs: 10, characters: 5 },
    },
  };
}

test(
  "a debate room typesets each message once while the window, its polls and its clock re-render it",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/debate-room-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "render-"));
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{DebateRoom}from'./src/client/DebateRoom';
const hosts=[{id:'local',name:'이 PC',kind:'local',defaultCwd:'C:/work/project'}];
function App(){const[tick,setTick]=useState(0);const[visible,setVisible]=useState(true);
window.__tick=()=>setTick(t=>t+1);window.__show=setVisible;
return <div style={{display:'flex',height:'100vh'}} data-tick={tick}><main style={{flex:1,display:'flex',flexDirection:'column',minWidth:0}} hidden={!visible}><DebateRoom id="d1" hosts={hosts} visible={visible} creating={false} onError={(m)=>{window.__error=m}} onNew={()=>{}} onDeleted={()=>{}}/></main></div>}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "debate-render-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(directory, "fixture.js"),
      loader: { ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
      plugins: [
        {
          // Count every react-markdown parse the room asks for.
          name: "count-markdown",
          setup(builder) {
            builder.onResolve({ filter: /^react-markdown$/ }, (args) =>
              args.pluginData === "real" ? undefined : { path: "counted", namespace: "count-markdown" },
            );
            builder.onLoad({ filter: /.*/, namespace: "count-markdown" }, () => ({
              contents: `import Real from "react-markdown";export default function Counted(props){window.__markdown=(window.__markdown||0)+1;return Real(props)}`,
              resolveDir: process.cwd(),
              loader: "js",
              pluginData: "real",
            }));
          },
        },
      ],
    });
    let current = finished();
    let polls = 0;
    const app = express();
    app.get("/api/debates", (_req, res) => {
      res.json({ debates: [] });
    });
    app.get("/api/debates/:id", (_req, res) => {
      polls++;
      res.json({ debate: current });
    });
    app.use("/api", (_req, res) => {
      res.status(404).json({ error: "missing" });
    });
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1200,height:900,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as any).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env: env as Record<string, string> });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const typeset = () => page.evaluate("window.__markdown || 0") as Promise<number>;
      const rerender = async (times: number) => {
        for (let i = 0; i < times; i++) {
          await page.evaluate("window.__tick()");
          await page.waitForTimeout(10);
        }
      };
      await page.waitForFunction(() => document.querySelectorAll(".debate-message").length === 12);
      await page.waitForSelector(".debate-message .katex");
      const first = await typeset();
      // The question is plain text; the moderator's two notes, nine answers and the summary are Markdown.
      assert.ok(first >= 11 && first <= 13, `first render typesets every message once (${first})`);

      await rerender(20);
      assert.equal(await typeset(), first, "the window re-rendering the room typesets nothing again");

      await page.evaluate("window.__show(false)");
      await rerender(20);
      assert.equal(await typeset(), first, "a hidden room typesets nothing again");
      await page.evaluate("window.__show(true)");

      const seen = polls;
      const waitPoll = async (count: number) => {
        const deadline = Date.now() + 12000;
        while (polls < count && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
        assert.ok(polls >= count, "the room polled the debate");
        await page.waitForTimeout(300);
      };
      await waitPoll(seen + 1);
      assert.equal(await typeset(), first, "an unchanged poll typesets nothing again");

      // A running turn: the room polls every second and its clock ticks.
      current = {
        ...current,
        status: "running",
        participantStatus: {
          ...current.participantStatus,
          a: { state: "working", turns: 3, workedMs: 10, characters: 5, startedAt: Date.now(), activity: "파일 읽는 중" },
        },
      };
      await page.waitForSelector(".debate-typing");
      let mark = polls;
      for (const activity of ["명령 실행 중", "검색 중", "정리하는 중"]) {
        current = {
          ...current,
          updatedAt: current.updatedAt + 1,
          participantStatus: { ...current.participantStatus, a: { ...current.participantStatus.a, activity } },
        };
        await waitPoll(++mark + 1);
        mark = polls;
        await page.waitForFunction((text) => document.querySelector(".debate-typing")?.textContent?.includes(text), activity);
      }
      assert.equal(await typeset(), first, "status and clock updates typeset nothing again");

      // A new answer is the only message typeset.
      current = {
        ...current,
        messages: [...current.messages, answer("a4", 4, "a", 100)],
      };
      await page.waitForFunction(() => document.querySelectorAll(".debate-message").length === 13);
      await page.waitForTimeout(300);
      assert.equal(await typeset(), first + 1, "only the new answer is typeset");
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close().catch(() => {});
      server.close();
    }
  },
);

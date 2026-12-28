import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { Debates } from "../server/debates";

test(
  "a running debate turn shows what the CLI is doing, its warnings and quiet time, and can be skipped",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/debate-room-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "progress-"));
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{DebateRoom}from'./src/client/DebateRoom';import'./src/client/themes.css';import'./src/client/styles.css';import'./src/client/harbor.css';
const hosts=[{id:'local',name:'이 PC',kind:'local',defaultCwd:'C:/work/project'}];
function App(){const[error,setError]=useState('');const id=new URLSearchParams(location.search).get('id');
return <div style={{display:'flex',height:'100vh'}}><main style={{flex:1,display:'flex',flexDirection:'column',minWidth:0}}>{error&&<p role="alert">{error}</p>}<DebateRoom id={id} hosts={hosts} visible creating={false} onError={setError} onNew={()=>{}} onDeleted={()=>{}}/></main></div>}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "debate-progress-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(directory, "fixture.js"),
      loader: { ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
    });
    let claudeCalls = 0;
    const debates = new Debates(join(directory, "data"), {
      resolve: async (_host, cwd) => cwd,
      run: async (input, signal, progress) => {
        if (input.agent.name === "Codex") {
          await new Promise((r) => setTimeout(r, 200));
          return { text: "Codex의 의견입니다.\n[입장: 이견]" };
        }
        if (++claudeCalls > 1) return { text: "## 결론\n정리했습니다." };
        progress({ activity: "파일 읽는 중 · notes.md" });
        progress({ warning: "API 재시도 중 (1/10) · 529 overloaded" });
        // A max effort answer that keeps thinking until it is skipped.
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("요청이 취소되었습니다."))),
        );
      },
    });
    const created = await debates.create({
      hostId: "local",
      cwd: "C:/work/project",
      question: "오래 걸리는 차례",
      participants: [{ provider: "claude" }, { provider: "codex" }],
      settings: { maxRounds: 1 },
    });
    const app = express();
    app.use(express.json());
    app.get("/api/debates/:id", (req, res) => {
      res.json({ debate: debates.get(req.params.id) });
    });
    app.post("/api/debates/:id/participants/:participant/skip", (req, res) => {
      res.json({ debate: debates.skip(req.params.id, req.params.participant) });
    });
    app.get("/api/hosts/:id/debate-models", (req, res) => {
      res.json({ catalog: { provider: String(req.query.provider), verified: false, efforts: [], models: [] } });
    });
    app.use("/api", (_req, res) => {
      res.status(404).json({ error: "missing" });
    });
    app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error.status || 400).json({ error: error.message });
    });
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;font-family:Arial,sans-serif}button,input,textarea,select{font:inherit}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1360,height:900,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as any).port}/?id=${created.id}'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env: env as Record<string, string> });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const claude = page.locator('.debate-member[data-participant="Claude"]');
      await claude.locator(".debate-member-status", { hasText: "파일 읽는 중 · notes.md" }).waitFor();
      assert.equal(
        await claude.locator(".debate-member-warning").innerText(),
        "경고: API 재시도 중 (1/10) · 529 overloaded",
      );
      // What it does stands on its card, how long it takes in the talk.
      assert.match(await page.locator(".debate-typing").innerText(), /\nClaude\s*가 답변을 쓰는 중 · \d+초$/);
      assert.equal(await claude.locator(".debate-member-quiet").count(), 0);

      // Codex answers; the round waits for Claude however long it takes.
      await page.locator(".debate-message.kind-answer", { hasText: "Codex의 의견입니다" }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Codex 차례 건너뛰기" }).count(),
        0,
        "only a running turn can be skipped",
      );
      // Two and a half minutes later the card says the CLI has been quiet.
      await page.clock.setFixedTime(Date.now() + 150000);
      await claude
        .locator(".debate-member-quiet", { hasText: /^2분 \d+초째 새 출력 없음$/ })
        .waitFor();
      assert.match(await page.locator(".debate-title .debate-chip").innerText(), /진행 중/);
      await page.screenshot({ path: join(directory, "quiet.png") });

      await page.getByRole("button", { name: "Claude 차례 건너뛰기" }).click();
      await page.locator(".debate-notice", { hasText: "Claude의 이번 차례를 건너뛰었습니다." }).waitFor();
      await page.waitForFunction(
        () => document.querySelector(".debate-title .debate-chip")?.textContent?.includes("정리 완료"),
        undefined,
        { timeout: 30000 },
      );
      assert.equal(await claude.locator(".debate-member-warning").count(), 0);
      assert.equal(await page.locator('.debate-message[data-failed]').count(), 0);
      assert.match(await page.locator(".debate-message.kind-summary").innerText(), /정리했습니다/);
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

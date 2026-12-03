import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { Debates, debateSend, debateUpdate, type DebateRunInput } from "../server/debates";

test(
  "a debate gives every permission by default, and a scribe records it in the background",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/debate-room-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "scribe-"));
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{DebateRoom}from'./src/client/DebateRoom';import'./src/client/themes.css';import'./src/client/styles.css';import'./src/client/harbor.css';
const hosts=[{id:'local',name:'이 PC',kind:'local',defaultCwd:'C:/work/project'}];
function App(){const[error,setError]=useState('');const id=new URLSearchParams(location.search).get('id');
return <div style={{display:'flex',height:'100vh'}}><main style={{flex:1,display:'flex',flexDirection:'column',minWidth:0}}>{error&&<p role="alert">{error}</p>}<DebateRoom id={id} hosts={hosts} visible creating={false} onError={setError} onNew={()=>{}} onDeleted={()=>{}}/></main></div>}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "debate-scribe-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(directory, "fixture.js"),
      loader: { ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
    });
    const calls: DebateRunInput[] = [];
    let scribeCalls = 0;
    const debates = new Debates(join(directory, "data"), {
      resolve: async (_host, cwd) => cwd,
      run: async (input, signal, progress) => {
        calls.push(input);
        if (input.agent.name === "서기") {
          if (++scribeCalls > 1) return { text: "작업 메모\n1라운드와 정리를 기록했습니다." };
          progress({ activity: "파일 쓰는 중 · record.md" });
          // The first update is still writing when it is stopped.
          return new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(new Error("요청이 취소되었습니다."))),
          );
        }
        if (input.prompt.includes("you are the summarizer")) return { text: "## 결론\n정리했습니다." };
        return { text: `${input.agent.name}의 의견입니다.\n[입장: 이견]` };
      },
    });
    const created = await debates.create({
      hostId: "local",
      cwd: "C:/work/project",
      title: "기록 시험",
      participants: [{ provider: "claude" }, { provider: "codex" }],
      settings: { maxRounds: 1 },
    });
    const app = express();
    app.use(express.json());
    app.get("/api/debates/:id", (req, res) => {
      res.json({ debate: debates.get(req.params.id) });
    });
    app.patch("/api/debates/:id", async (req, res, next) => {
      try {
        res.json({ debate: await debates.update(req.params.id, debateUpdate.parse(req.body)) });
      } catch (error) {
        next(error);
      }
    });
    app.post("/api/debates/:id/messages", (req, res) => {
      res.json({ debate: debates.post(req.params.id, debateSend.parse(req.body).text) });
    });
    app.post("/api/debates/:id/scribe", (req, res) => {
      res.json({ debate: debates.record(req.params.id) });
    });
    app.post("/api/debates/:id/scribe/skip", (req, res) => {
      res.json({ debate: debates.skipScribe(req.params.id) });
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
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1360,height:960,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as any).port}/?id=${created.id}'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env: env as Record<string, string> });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));

      // A new debate gives every permission, and the settings say what that means.
      await page.locator(".debate-where-note", { hasText: "모든 권한 · 파일 수정·명령 실행" }).waitFor();
      await page.getByRole("button", { name: "진행 설정" }).click();
      const access = page.getByLabel("참여자 권한");
      assert.equal(await access.inputValue(), "full");
      assert.deepEqual(await access.locator("option").allInnerTexts(), [
        "모든 권한 · 파일 수정·명령 실행",
        "읽기만 · Claude·Codex",
        "대화 내용만",
      ]);
      assert.match(await page.locator(".debate-settings p").innerText(), /명령·시뮬레이터를 실행할 수 있습니다/);
      await page.getByRole("button", { name: "진행 설정" }).click();

      // Add a Codex scribe with the suggested record file.
      await page.getByRole("button", { name: "서기 두기" }).click();
      const editor = page.getByRole("form", { name: "서기 두기" });
      assert.equal(await editor.getByText("이름", { exact: true }).count(), 0, "the scribe has no name to pick");
      assert.equal(await editor.getByText("역할", { exact: true }).count(), 0);
      await editor.getByRole("radio", { name: "Codex" }).click();
      const suggested = await editor.getByLabel("기록 파일").getAttribute("placeholder");
      assert.match(suggested || "", /^debates\/\d{4}-\d{2}-\d{2}-기록-시험\.md$/);
      await editor.getByRole("button", { name: "추가" }).click();
      const card = page.locator(".debate-scribe");
      await card.waitFor();
      assert.match(await card.innerText(), /서기\s*Codex CLI/);
      assert.match(await card.locator(".debate-scribe-file").innerText(), new RegExp(suggested!.replace(/[.]/g, "\\.") + "\\s*· 첫 기록 때 정해짐"));
      assert.equal(await card.locator(".debate-member-status").innerText(), "라운드가 끝나면 기록합니다");
      assert.equal(await page.getByRole("button", { name: "지금 기록" }).isDisabled(), true);

      // The round ends; the scribe writes while the summary goes on.
      await page.getByLabel("토론 입력").fill("기록할 질문");
      await page.getByRole("button", { name: "토론 시작" }).click();
      await card.locator(".debate-member-status", { hasText: /파일 쓰는 중 · record\.md · \d+초/ }).waitFor();
      assert.equal(await card.getAttribute("data-state"), "working");
      await page.waitForFunction(
        () => document.querySelector(".debate-title .debate-chip")?.textContent?.includes("정리 완료"),
        undefined,
        { timeout: 30000 },
      );
      assert.equal(await card.getAttribute("data-state"), "working", "the record update outlives the rounds");
      await page.screenshot({ path: join(directory, "scribe-working.png") });

      // Stopping the update is not a failure, and nothing more runs until
      // the next round or "지금 기록", which records everything missing.
      await page.getByRole("button", { name: "서기 기록 멈추기" }).click();
      await card.locator(".debate-member-status", { hasText: "아직 기록 전 · 새 내용 있음" }).waitFor();
      assert.equal(await card.getAttribute("data-state"), "idle");
      assert.equal(scribeCalls, 1);
      await page.getByRole("button", { name: "지금 기록" }).click();
      await card.locator(".debate-member-status", { hasText: /\d{1,2}:\d{2}에 기록함$/ }).waitFor();
      assert.equal(await card.locator(".debate-member-reported").innerText(), "1라운드와 정리를 기록했습니다.");
      assert.match(await card.locator(".debate-scribe-file").innerText(), /기록-시험\.md$/);
      assert.equal(await page.getByRole("button", { name: "지금 기록" }).isDisabled(), true);
      assert.equal(await page.locator(".debate-notice", { hasText: "서기" }).count(), 0);
      await page.screenshot({ path: join(directory, "scribe-done.png") });

      const record = calls.filter((c) => c.agent.name === "서기");
      assert.equal(record.length, 2);
      assert.deepEqual([record[1].access, record[1].agent.provider], ["edit", "codex"]);
      assert.match(record[1].prompt, new RegExp("Record file: C:/work/project/" + suggested!.replace(/[.]/g, "\\.")));
      assert.ok(calls.filter((c) => c.agent.name !== "서기").every((c) => c.access === "full"));
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

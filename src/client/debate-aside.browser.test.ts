import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { Debates, debateSend, type DebateRunInput } from "../server/debates";

test(
  "while a topic runs the user writes to the moderator alone, and the debaters get only what it relays",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/debate-room-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "aside-"));
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{DebateRoom}from'./src/client/DebateRoom';import'./src/client/themes.css';import'./src/client/styles.css';import'./src/client/harbor.css';
const hosts=[{id:'local',name:'이 PC',kind:'local',defaultCwd:'C:/work/project'}];
function App(){const[error,setError]=useState('');const id=new URLSearchParams(location.search).get('id');
return <div style={{display:'flex',height:'100vh'}}><main style={{flex:1,display:'flex',flexDirection:'column',minWidth:0}}>{error&&<p role="alert">{error}</p>}<DebateRoom id={id} hosts={hosts} visible creating={false} onError={setError} onNew={()=>{}} onDeleted={()=>{}}/></main></div>}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "debate-aside-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(directory, "fixture.js"),
      loader: { ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
    });
    const calls: DebateRunInput[] = [];
    // Claude's opening answer waits until the private talk is checked.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const secret = "쓰기 경로는 다른 팀이 맡았으니 빼고, 읽기 경로만 보게 해 줘";
    const debates = new Debates(join(directory, "data"), {
      resolve: async (_host, cwd) => cwd,
      run: async (input) => {
        calls.push(input);
        const task = input.prompt.split("Your task:")[1] || "";
        const round = /round (\d+)/i.exec(task)?.[1];
        if (input.agent.name === "사회자") {
          if (input.prompt.includes("writes to you privately")) {
            await new Promise((r) => setTimeout(r, 1800));
            return {
              text: "알겠습니다. 쓰기 경로 안은 접고 읽기 경로에 집중하도록 전하겠습니다.\n[참여자에게]\n사용자 결정: 이번 토론은 읽기 경로만 다룹니다.\n@Codex: 쓰기 경로 안은 접어 주세요.\n[/참여자에게]",
            };
          }
          if (/open the discussion/.test(task)) return { text: "쟁점: 1) 무효화 2) 비용" };
          if (/has ended/.test(task)) return { text: "현재 입장: 둘 다 A\n[진행: 계속]" };
          return { text: "## 결론\nA안" };
        }
        if (input.agent.name === "Claude" && round === "1") await gate;
        return { text: `${input.agent.name} ${round}라운드\n현재 제안: A안${round === "1" ? "" : "\n[입장: 합의]"}` };
      },
    });
    const created = await debates.create({
      hostId: "local",
      cwd: "C:/work/project",
      title: "사회자와 따로",
      participants: [
        { provider: "claude", name: "Claude" },
        { provider: "codex", name: "Codex" },
      ],
      moderator: { provider: "codex" },
      question: "캐시를 어떻게 나눌까?",
      settings: { maxRounds: 2, order: "turns", goal: "decide" },
    });
    const app = express();
    app.use(express.json());
    app.get("/api/debates/:id", (req, res) => {
      res.json({ debate: debates.get(req.params.id) });
    });
    app.post("/api/debates/:id/messages", (req, res) => {
      res.json({ debate: debates.post(req.params.id, debateSend.parse(req.body).text) });
    });
    app.post("/api/debates/:id/aside", (req, res) => {
      res.json({ debate: debates.aside(req.params.id, debateSend.parse(req.body).text) });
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
      const composer = page.getByLabel("토론 입력");
      const everyone = page.getByRole("radio", { name: "전체에게" });
      const chair = page.getByRole("radio", { name: "사회자에게" });

      // While the topic runs, the input goes to everyone unless the user
      // picks the moderator.
      await chair.waitFor();
      assert.equal(await everyone.getAttribute("aria-checked"), "true");
      assert.match(await composer.getAttribute("placeholder") || "", /끼어들기 · 모든 참여자에게 보이고/);
      await chair.click();
      assert.equal(await chair.getAttribute("aria-checked"), "true");
      assert.match(await composer.getAttribute("placeholder") || "", /사회자에게만 보냅니다 · 참여자는 보지 못하고/);
      const submit = page.getByRole("button", { name: "사회자에게 보내기" });
      assert.equal(await submit.isDisabled(), true, "nothing to send yet");
      await composer.fill(secret);
      await composer.press("Enter");

      // The user's message, apart from the debate, then the wait.
      const mine = page.locator('.debate-message.is-aside[data-side="right"]');
      await mine.waitFor();
      assert.match(await mine.locator("header").innerText(), /나 → 사회자[\s\S]*사회자에게만 · 참여자는 못 봄/);
      assert.match(await mine.innerText(), /읽기 경로만 보게 해 줘/);
      assert.equal(await composer.inputValue(), "");
      assert.equal(await composer.getAttribute("placeholder"), "사회자가 답하는 중입니다…");
      assert.equal(await submit.isDisabled(), true);
      await page
        .locator('.debate-typing[data-role="moderator"]', { hasText: "사회자가 내 말에 답하는 중" })
        .waitFor({ timeout: 10000 });
      assert.match(await page.locator(".debate-moderator .debate-member-status").innerText(), /내 말에 답하는 중/);

      // The moderator answers the user, and passes on what the debaters need.
      const reply = page.locator('.debate-message.is-aside[data-side="left"]');
      await reply.waitFor({ timeout: 15000 });
      assert.match(await reply.locator("header").innerText(), /사회자[\s\S]*나에게 답/);
      assert.match(await reply.innerText(), /읽기 경로에 집중하도록 전하겠습니다/);
      assert.doesNotMatch(await reply.innerText(), /참여자에게\]|사용자 결정/);
      const relay = page.locator(".debate-message.kind-moderator", { has: page.locator(".debate-tag.is-relay") });
      await relay.waitFor();
      assert.equal(await relay.locator(".debate-tag.is-relay").innerText(), "내 요청 전달");
      assert.match(await relay.innerText(), /사용자 결정: 이번 토론은 읽기 경로만 다룹니다/);
      assert.equal(await relay.getAttribute("data-side"), "center");
      assert.match(await composer.getAttribute("placeholder") || "", /사회자에게만 보냅니다/);
      await page.screenshot({ path: join(directory, "aside.png") });

      // Back to everyone: the usual interjection.
      await everyone.click();
      assert.match(await composer.getAttribute("placeholder") || "", /끼어들기 · 모든 참여자에게/);
      await page.getByRole("button", { name: "끼어들기" }).waitFor();

      release();
      await page.waitForFunction(
        () => document.querySelector(".debate-title .debate-chip")?.textContent?.includes("정리 완료"),
        undefined,
        { timeout: 60000 },
      );
      assert.equal(await chair.count(), 0, "after the topic the moderator talks as before");
      // No debater saw the private message; round 2 got the relay.
      const debaters = calls.filter((c) => c.agent.name !== "사회자");
      for (const c of debaters) assert.ok(!c.prompt.includes(secret));
      const second = debaters.filter((c) => /round 2 of/.test(c.prompt.split("Your task:")[1] || ""));
      assert.equal(second.length, 2);
      for (const c of second) assert.match(c.prompt, /사용자 결정: 이번 토론은 읽기 경로만 다룹니다/);
      assert.ok(calls.some((c) => c.agent.name === "사회자" && c.prompt.includes(secret)));
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

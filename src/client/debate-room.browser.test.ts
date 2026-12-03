import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { z } from "zod";
import {
  Debates,
  debateCreate,
  debateSend,
  debateUpdate,
  type DebateRunInput,
} from "../server/debates";

test(
  "the debate room adds participants with their own model and effort, runs a three-way debate and animates each member",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/debate-room-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{DebateRoom,DebateSidebar,createDebate}from'./src/client/DebateRoom';import'./src/client/themes.css';import'./src/client/styles.css';import'./src/client/harbor.css';
const hosts=[{id:'local',name:'이 PC',kind:'local',defaultCwd:'C:/work/project'}];
function App(){const[id,setId]=useState('');const[creating,setCreating]=useState(false);const[error,setError]=useState('');
const create=async()=>{setCreating(true);try{const d=await createDebate('local','C:/work/project');setId(d.id)}catch(e){setError(e.message)}finally{setCreating(false)}};
return <div style={{display:'flex',height:'100vh'}}><aside style={{width:250,borderRight:'1px solid #ccc',display:'flex',flexDirection:'column'}}><DebateSidebar selectedId={id} creating={creating} onNew={create} onSelect={setId}/></aside><main style={{flex:1,display:'flex',flexDirection:'column',minWidth:0}}>{error&&<p role="alert">{error}</p>}<DebateRoom id={id} hosts={hosts} visible creating={creating} onError={setError} onNew={create} onDeleted={()=>setId('')}/></main></div>}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "debate-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(directory, "fixture.js"),
      loader: { ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
    });
    const calls: DebateRunInput[] = [];
    const debates = new Debates(join(directory, "data"), {
      resolve: async (_host, cwd) => cwd,
      run: async (input) => {
        calls.push(input);
        const name = input.agent.name;
        const task = input.prompt.split("Your task:")[1] || "";
        const round = /round (\d+)/i.exec(task)?.[1];
        await new Promise((r) =>
          setTimeout(r, 450 + 120 * input.agent.name.length),
        );
        if (name === "사회자") {
          if (/open the discussion/.test(task))
            return { text: "질문: 탭 상태를 무엇으로 보일까\n쟁점: 눈에 띄는가, 정보를 담는가" };
          if (/has ended/.test(task))
            return { text: "현재 입장: 모두 첫 의견을 냈습니다\n다음 라운드:\n- @Claude: Codex 의견에 답해 주세요\n[진행: 계속]" };
          return {
            text: "## 결론\n점과 배지를 함께 씁니다.\n\n## 남은 이견\n- 검토자는 배지만 쓰자고 봅니다.",
            model: "claude-fixture",
          };
        }
        if (/you are the summarizer/.test(task))
          return {
            text: "## 결론\n점과 배지를 함께 씁니다.\n\n## 남은 이견\n- 검토자는 배지만 쓰자고 봅니다.",
            model: "claude-fixture",
          };
        if (round === "1")
          return { text: `**${name}**의 첫 의견입니다.\n[입장: 이견]`, model: input.agent.model };
        if (name === "Claude" && round === "2")
          return { text: "Codex 의견을 반박합니다.\n@Gemini: 색 대비 근거가 있나요?\n[입장: 질문]" };
        return { text: `${name}의 ${round}라운드 의견입니다.\n[입장: 합의]` };
      },
    });
    const app = express();
    app.use(express.json());
    app.get("/api/debates", (_req, res) => {
      res.json({ debates: debates.list() });
    });
    app.post("/api/debates", async (req, res) => {
      res.json({ debate: await debates.create(debateCreate.parse(req.body)) });
    });
    app.get("/api/debates/:id", (req, res) => {
      res.json({ debate: debates.get(req.params.id) });
    });
    app.patch("/api/debates/:id", async (req, res) => {
      res.json({ debate: await debates.update(req.params.id, debateUpdate.parse(req.body)) });
    });
    app.post("/api/debates/:id/messages", (req, res) => {
      res.json({ debate: debates.post(req.params.id, debateSend.parse(req.body).text) });
    });
    for (const action of ["next", "summary", "stop"] as const)
      app.post(`/api/debates/:id/${action}`, (req, res) => {
        const id = req.params.id;
        res.json({
          debate:
            action === "next"
              ? debates.next(id)
              : action === "summary"
                ? debates.summarize(id)
                : debates.stop(id),
        });
      });
    app.delete("/api/debates/:id", (req, res) => {
      debates.remove(req.params.id);
      res.json({ ok: true });
    });
    app.get("/api/hosts/:id/debate-models", (req, res) => {
      const provider = String(req.query.provider);
      res.json({
        catalog:
          provider === "codex"
            ? {
                provider,
                verified: true,
                efforts: ["low", "medium", "high"],
                models: [
                  { id: "gpt-a", name: "GPT A", isDefault: true, efforts: ["low", "high"], defaultEffort: "low" },
                  { id: "gpt-b", name: "GPT B", efforts: ["medium"] },
                ],
              }
            : provider === "antigravity"
              ? {
                  provider,
                  verified: true,
                  efforts: ["low", "medium", "high", "xhigh"],
                  models: [
                    { id: "gemini-4-neon", name: "Gemini 4 Neon", isDefault: true, efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
                    { id: "gemini-pro-orchestrator", name: "Orchestrator", efforts: [] },
                  ],
                }
              : { provider, verified: false, efforts: ["low", "high"], models: [{ id: "opus", name: "Opus" }] },
      });
    });
    app.use("/api", (_req, res) => {
      res.status(404).json({ error: "missing" });
    });
    app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error instanceof z.ZodError ? 400 : error.status || 400).json({ error: error.message });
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
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1360,height:900,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as any).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env: env as Record<string, string> });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.getByRole("button", { name: "새 토론방 만들기" }).click();
      await page.waitForSelector(".debate-member");
      assert.deepEqual(
        await page.locator(".debate-member[data-participant]").evaluateAll((items) => items.map((e) => e.getAttribute("data-participant"))),
        ["Claude", "Codex", "Gemini"],
      );
      // A new room has a moderator above the participants, who also summarizes.
      const chair = page.locator(".debate-moderator");
      assert.match(await chair.locator(".debate-member-head").innerText(), /사회자[\s\S]*Claude Code[\s\S]*정리 담당/);
      assert.match(await chair.locator(".debate-member-status").innerText(), /준비됨 · 쟁점을 정리하며 시작합니다/);
      assert.equal(await chair.locator(".crew-human").count(), 1);
      assert.equal(await page.locator(".debate-member[data-participant] .debate-tag", { hasText: "정리 담당" }).count(), 0);
      await page.getByRole("button", { name: "사회자 설정" }).click();
      const chairForm = page.getByRole("form", { name: "사회자 설정" });
      await chairForm.getByRole("radio", { name: "Claude" }).waitFor();
      assert.equal(await chairForm.getByLabel("이름").count(), 0);
      assert.equal(await chairForm.getByLabel("역할").count(), 0);
      await chairForm.getByText(/편을 들지 않고 토론을 이끕니다/).waitFor();
      await chairForm.getByRole("button", { name: "취소" }).click();
      assert.equal(await page.locator(".debate-member .crew-cat").count(), 1);
      assert.equal(await page.locator(".debate-member .crew-robot").count(), 1);
      assert.equal(await page.locator(".debate-member .crew-fox").count(), 1);
      await page.getByText("질문을 던져 토론을 시작하세요").waitFor();
      assert.equal(await page.locator(".debate-list button").count(), 1);

      // Add a fourth participant with its own model, effort and role.
      await page.getByRole("button", { name: "참여자 추가" }).click();
      const editor = page.getByRole("form", { name: "참여자 추가" });
      await editor.getByRole("radio", { name: "Codex" }).click();
      await editor.getByLabel("이름").fill("검토 자");
      assert.equal(await editor.getByLabel("이름").inputValue(), "검토자", "spaces are not allowed in names");
      await editor.getByText(/모델 2개를 확인했습니다/).waitFor();
      await editor.getByLabel("모델").selectOption("gpt-a");
      assert.deepEqual(
        await editor.getByLabel("effort").locator("option").allTextContents(),
        ["CLI 기본 · 낮음", "낮음 · low", "높음 · high"],
      );
      await editor.getByLabel("effort").selectOption("high");
      const later = editor.getByLabel(/1라운드는 쉬고 2라운드부터 참여/);
      assert.equal(await later.isChecked(), false);
      await editor.getByLabel("역할").fill("반대 입장에서 허점을 찾기");
      // A hole-finding role waits for the first answers by default.
      assert.equal(await later.isChecked(), true);
      await editor.getByRole("button", { name: "추가" }).click();
      await page.locator('.debate-member[data-participant="검토자"]').waitFor();
      const reviewer = page.locator('.debate-member[data-participant="검토자"]');
      assert.match(await reviewer.innerText(), /gpt-a · 높음/);
      assert.match(await reviewer.innerText(), /역할 · 반대 입장에서 허점을 찾기/);
      assert.match(await reviewer.locator(".debate-member-head").innerText(), /2라운드부터/);
      assert.match(await reviewer.locator(".debate-member-status").innerText(), /준비됨 · 2라운드부터 발언/);
      assert.match(
        await page.locator(".debate-intro").innerText(),
        /참여자 3명이 서로의 답을 보지 않고 각자 답합니다\. 검토자는 이 첫 답을 읽고 2라운드부터 발언합니다\./,
      );
      assert.equal(await reviewer.locator(".crew-art").count(), 1);

      // Gemini: a model without thinking levels disables effort; Neon takes "low".
      await page.getByRole("button", { name: "Gemini 설정" }).click();
      const gemini = page.getByRole("form", { name: "Gemini 설정" });
      await gemini.getByText(/모델 2개를 확인했습니다/).waitFor();
      await gemini.getByLabel("모델").selectOption("gemini-pro-orchestrator");
      assert.equal(await gemini.getByLabel("effort").isDisabled(), true);
      await gemini.getByText("이 모델은 effort를 고를 수 없습니다.").waitFor();
      await gemini.getByLabel("모델").selectOption("gemini-4-neon");
      await gemini.getByLabel("effort").selectOption("low");
      await gemini.getByRole("button", { name: "저장" }).click();
      await page.getByRole("form", { name: "Gemini 설정" }).waitFor({ state: "detached" });
      assert.match(
        await page.locator('.debate-member[data-participant="Gemini"]').innerText(),
        /gemini-4-neon · 낮음/,
      );

      // Two rounds keep the test short; ask the question with Enter.
      await page.getByRole("button", { name: "진행 설정" }).click();
      await page.getByLabel("라운드 수").selectOption("2");
      await page.waitForFunction(() =>
        document.querySelector(".debate-where-note")?.textContent?.includes("자동 진행"),
      );
      const composer = page.getByLabel("토론 입력");
      // Dragging the bar on top of the input up makes it taller, and the
      // height is kept; a double-click goes back to the default.
      const grip = page.getByRole("separator", { name: "입력칸 높이" });
      const before = (await composer.boundingBox())!.height;
      const bar = (await grip.boundingBox())!;
      await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
      await page.mouse.down();
      await page.mouse.move(bar.x + bar.width / 2, bar.y - 150, { steps: 6 });
      await page.mouse.up();
      const taller = (await composer.boundingBox())!.height;
      assert.ok(taller > before + 120, `taller input: ${before} -> ${taller}`);
      assert.equal(
        await page.evaluate(() => Number(localStorage.getItem("harbor.debateComposerHeight"))),
        Math.round(taller),
      );
      await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
      await page.mouse.down();
      await page.mouse.move(bar.x + bar.width / 2, bar.y - 5000, { steps: 4 });
      await page.mouse.up();
      const room = (await page.locator(".debate-main").boundingBox())!.height;
      assert.ok((await composer.boundingBox())!.height <= room * 0.67, "the conversation keeps a third");
      await grip.dblclick();
      assert.equal(Math.round((await composer.boundingBox())!.height), Math.round(before));
      await grip.focus();
      await page.keyboard.press("ArrowUp");
      assert.equal(Math.round((await composer.boundingBox())!.height), Math.round(before) + 20);
      await page.keyboard.press("Home");
      await composer.fill("탭 상태 표시는 점이 좋을까요, 배지가 좋을까요?");
      await composer.press("Enter");
      await page.waitForSelector('.debate-member[data-state="working"] .crew-art[data-state="working"]');
      await page.waitForSelector(".debate-typing");
      assert.match(await page.locator(".debate-title .debate-chip").innerText(), /진행 중/);
      assert.match(await page.locator(".debate-list .debate-chip").innerText(), /명 답변 중/);
      await page.screenshot({ path: join(directory, "running.png") });
      await page.waitForFunction(
        () => document.querySelector(".debate-title .debate-chip")?.textContent?.includes("정리 완료"),
        undefined,
        { timeout: 60000 },
      );
      await page.screenshot({ path: join(directory, "done.png") });
      const dividers = await page.locator(".debate-divider").allTextContents();
      assert.deepEqual(dividers, [
        "1라운드 · 서로 보지 않고 각자 답변",
        "2라운드 · 서로의 답을 읽고 토론",
        "정리",
      ]);
      // The reviewer sat out the opening: 3 opening answers, then 4.
      assert.equal(await page.locator(".debate-message.kind-answer").count(), 7);
      const claude2 = page.locator(".debate-message.kind-answer", { hasText: "Codex 의견을 반박합니다" });
      assert.match(await claude2.locator(".debate-asks").innerText(), /Gemini에게 질문/);
      assert.equal(await claude2.locator(".debate-position").innerText(), "질문");
      assert.match(await page.locator(".debate-message.kind-summary").innerText(), /사회자[\s\S]*결론[\s\S]*점과 배지를 함께/);
      // The moderator opened with the issues and gave Claude a task after
      // round 1; after the last round it went straight to the summary.
      const notes = page.locator(".debate-message.kind-moderator");
      assert.equal(await notes.count(), 2);
      assert.match(await notes.nth(0).locator("header").innerText(), /사회자[\s\S]*쟁점 정리/);
      assert.match(await notes.nth(0).innerText(), /눈에 띄는가, 정보를 담는가/);
      assert.match(await notes.nth(1).locator("header").innerText(), /1라운드 정리[\s\S]*→ 다음 라운드/);
      assert.match(await notes.nth(1).locator(".debate-asks").innerText(), /Claude에게 과제/);
      assert.doesNotMatch(await notes.nth(1).innerText(), /\[진행/);
      assert.match(await chair.locator(".debate-member-status").innerText(), /최종 정리를 씀/);
      assert.match(await chair.locator(".debate-member-facts").innerText(), /진행\s*3회/);
      assert.equal(await page.locator('.debate-message[data-role="moderator"]').count(), 3);
      await chair.screenshot({ path: join(directory, "moderator.png") });
      await notes.nth(1).scrollIntoViewIfNeeded();
      await page.locator(".debate-transcript").screenshot({ path: join(directory, "notes.png") });
      assert.equal(await page.locator(".debate-message.kind-user").count(), 1);
      assert.match(await page.locator(".debate-list button").first().innerText(), /탭 상태 표시는 점이/);

      // Each participant ran with its own settings, and opening answers stayed independent.
      const debaters = calls.filter((c) => c.agent.name !== "사회자");
      const opening = debaters.filter((c) => /round 1 of/.test(c.prompt.split("Your task:")[1] || ""));
      assert.equal(opening.length, 3);
      assert.ok(!opening.some((c) => c.agent.name === "검토자"));
      const settingsOf = (name: string) => {
        const p = calls.find((c) => c.agent.name === name)!.agent as { provider: string; model?: string; effort?: string; stance?: string };
        return [p.provider, p.model, p.effort, p.stance];
      };
      assert.match(
        calls.find((c) => c.agent.name === "검토자")!.prompt,
        /round 2 of 2\. You sat out the opening round on purpose/,
      );
      assert.deepEqual(settingsOf("검토자"), ["codex", "gpt-a", "high", "반대 입장에서 허점을 찾기"]);
      assert.deepEqual(settingsOf("Gemini"), ["antigravity", "gemini-4-neon", "low", undefined]);
      for (const c of opening) assert.doesNotMatch(c.prompt, /의 첫 의견입니다/);
      const second = debaters.filter((c) => /round 2 of/.test(c.prompt.split("Your task:")[1] || ""));
      assert.equal(second[0].agent.name, "Claude", "the moderator's task comes first");
      assert.match(second[0].prompt, /First do the task the moderator gave you \(@Claude\)/);
      assert.equal(second[1].agent.name, "Gemini", "the participant asked a question answers next");
      // Every turn carried its role card as the system prompt.
      for (const c of calls)
        assert.match(c.system || "", c.agent.name === "사회자" ? /^# Role card: moderator/ : /^# Role card: debater/);

      // Facts on each member card; the moderator, not Claude, summarized.
      const claudeCard = page.locator('.debate-member[data-participant="Claude"]');
      assert.match(await claudeCard.locator(".debate-member-facts").innerText(), /발언\s*2회/);
      assert.match(await page.locator('.debate-member[data-participant="Codex"] .debate-member-facts').innerText(), /발언\s*2회/);

      // One more round, then delete with the two-step button.
      await page.getByRole("button", { name: "한 라운드 더" }).click();
      await page.waitForFunction(
        () => document.querySelectorAll(".debate-message.kind-summary").length === 2,
        undefined,
        { timeout: 60000 },
      );
      await page.getByRole("button", { name: "토론방 삭제" }).click();
      await page.getByRole("button", { name: "정말 삭제" }).click();
      await page.getByRole("button", { name: "새 토론방 만들기" }).waitFor();
      assert.equal(debates.list().length, 0);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

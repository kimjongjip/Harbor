import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

test(
  "the characters of the panel do what the agents do, and their preview changes nothing else",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/crew-demo-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const initial = {
      agents: [
        {
          id: "reviewer",
          name: "general-purpose",
          state: "working",
          task: "키보드 입력과 화면 갱신을 검토해요",
          activity: "Read",
          model: "synthetic-model",
          tokens: {
            total: 12000,
            input: 10000,
            output: 2000,
            cached: 8000,
            scope: "observed",
          },
        },
        {
          id: "waiting",
          name: "general-purpose",
          state: "waiting",
          task: "검토 결과를 기다려요",
        },
      ],
      source: "native",
      updatedAt: Date.now(),
      detailVersion: 1,
    };
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{TerminalCrew}from'./src/client/TerminalCrew';import'./src/client/themes.css';window.renders=0;window.visibility='visible';Object.defineProperty(document,'visibilityState',{get:()=>window.visibility});function Team({state,active}){const[nativeCrew,setNativeCrew]=useState();window.setNativeCrew=setNativeCrew;const[crew,setCrew]=useState(${JSON.stringify(initial)});window.updateAgent=(id,state)=>setCrew(c=>({...c,updatedAt:Date.now(),agents:c.agents.map(a=>a.id===id?{...a,state}:a)}));window.setCrewSource=source=>setCrew(c=>({...c,source}));return <TerminalCrew provider="codex" state={state} active={active} crew={crew} nativeCrew={nativeCrew}/>;}function App(){window.renders++;const[state,setState]=useState('idle'),[active,setActive]=useState(true);window.setState=setState;window.setActive=setActive;return <main style={{display:'flex',gap:32,padding:24}}><section style={{flex:1,minWidth:0}}><h2>Harbor Crew · 테스트 화면</h2><textarea aria-label="작성 중 입력" defaultValue="한글 English 작성 중" style={{width:'95%',height:100}}/></section><aside style={{width:320,maxWidth:'50vw'}}><Team state={state} active={active}/></aside></main>}createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "crew-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(directory, "fixture.js"),
      logLevel: "silent",
    });
    let apiCalls = 0;
    const app = express();
    app.use("/api", (_req, res) => {
      apiCalls++;
      res.sendStatus(403);
    });
    app.use("/crew", express.static(resolve("public/crew")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;font-family:Arial,sans-serif}button,input,textarea{font:inherit}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1180,height:940,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as any).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({
        args: [main],
        env: env as Record<string, string>,
      });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const terminal = page.locator(".crew-main .crew-art");
      const helper = (id: string) => page.locator(`[data-agent-id="${id}"] .crew-art`);
      /** Whether another picture of a figure is shown within a while. */
      const moves = (figure: typeof terminal, ms: number) =>
        figure.locator("image").evaluate(
          (e, ms) =>
            new Promise<boolean>((done) => {
              const watch = new MutationObserver(() => done(true));
              watch.observe(e, { attributes: true, attributeFilter: ["x"] });
              setTimeout(() => done(false), ms);
            }),
          ms,
        );
      const doing = (figure: typeof terminal) =>
        figure.evaluate((e) => [e.dataset.character, e.dataset.pose]);
      await terminal.waitFor();
      assert.deepEqual(await doing(terminal), ["robot", "stretch"], "nobody saw it work yet");
      assert.deepEqual(await doing(helper("reviewer")), ["cat", "read"]);
      assert.deepEqual(await doing(helper("waiting")), ["robot", "call"]);
      assert.deepEqual(
        await page.locator(".crew-agent-title").allTextContents(),
        ["키보드 입력과 화면 갱신을 검토해요", "검토 결과를 기다려요"],
      );
      assert.equal(
        await page.locator(".crew-agent").first().getByText("키보드 입력").count(),
        1,
        "task is the title, not repeated below",
      );
      assert.match(
        (await page.locator(".crew-agent-title").first().getAttribute("title"))!,
        /general-purpose/,
      );
      assert.deepEqual(
        await page.locator(".crew-agent-model").allTextContents(),
        ["synthetic-model"],
      );
      assert.deepEqual(
        await page.locator(".crew-agent .crew-state").allTextContents(),
        ["파일 읽기", "입력 대기"],
        "a helper at work says what it does, once",
      );
      assert.match(
        await page.locator(".crew-agent").first().innerText(),
        /키보드 입력.*화면 갱신/s,
      );
      assert.deepEqual(
        await page.locator(".crew-agent-tokens").allTextContents(),
        ["12k 토큰"],
      );
      assert.equal(
        await page.locator(".crew-agent-tokens").getAttribute("title"),
        "입력 10,000, 출력 2,000, 캐시 8,000",
      );
      assert.equal(
        await page.locator('[data-agent-id="waiting"] .crew-agent-facts').count(),
        0,
        "nothing stands for what is not known",
      );
      const parentRenders = await page.evaluate(() => (window as any).renders);
      assert.ok(await moves(helper("reviewer"), 6000));
      await page.evaluate(() => {
        (window as any).visibility = "hidden";
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForSelector('.terminal-crew[data-motion="off"]');
      await page.waitForTimeout(100);
      assert.equal(await moves(helper("reviewer"), 3000), false, "nobody sees it");
      await page.evaluate(() => {
        (window as any).visibility = "visible";
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.evaluate(
        () => ((window as any).inputNode = document.querySelector("textarea")),
      );
      const demo = page.getByRole("button", { name: "미리보기", exact: true });
      assert.equal(await demo.count(), 0, "the preview is one of the settings");
      await page.getByRole("button", { name: "캐릭터 설정" }).click();
      await demo.click();
      const dialog = page.getByRole("dialog", { name: "캐릭터 미리보기" });
      await dialog.waitFor();
      assert.deepEqual(await dialog.locator("h3").allTextContents(), [
        "일할 때",
        "알릴 때",
        "쉴 때 · 쉰 시간",
        "여럿이 쉴 때",
      ]);
      const alone = dialog.locator(".crew-demo-grid .crew-art");
      assert.equal(await alone.count(), 21);
      assert.equal(
        await dialog.locator('.crew-demo-grid [data-character="robot"]').count(),
        21,
        "the preview shows the character of the panel",
      );
      assert.equal(await dialog.locator(".crew-scene").count(), 2);
      // Every figure has its picture, and each of them can be drawn.
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".crew-demo :is(.crew-art, .crew-player)")].every((one) =>
          one.querySelector("image"),
        ),
      );
      await dialog.locator("image").evaluateAll((images) =>
        Promise.all(
          images.map((one) => {
            const picture = new Image();
            picture.src = (one as SVGImageElement).href.baseVal;
            return picture.decode();
          }),
        ),
      );
      assert.ok(await moves(alone.first(), 6000));
      await dialog.screenshot({ path: join(directory, "crew-demo-light.png") });
      await page.evaluate(() => {
        document.documentElement.style.cssText =
          "--bg:#1d242d;--panel:#272f3a;--text:#e0e7eb;--muted:#a6b0bb;--border:#3e4954;--success:#92c6a2;--warning:#e5c184;--accent:#a3bdd5;--overlay:#060c14aa";
      });
      await dialog.screenshot({ path: join(directory, "crew-demo-dark.png") });
      await page.setViewportSize({ width: 360, height: 740 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await dialog.screenshot({
        path: join(directory, "crew-demo-narrow.png"),
      });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(
        await page.evaluate(
          () =>
            (window as any).inputNode === document.querySelector("textarea"),
        ),
        true,
      );
      assert.equal(
        await page.getByRole("textbox").inputValue(),
        "한글 English 작성 중",
      );
      assert.equal(
        await page.evaluate(() => (window as any).renders),
        parentRenders,
        "the preview never renders the parent",
      );
      assert.equal(
        await demo.evaluate((e) => e === document.activeElement),
        true,
        "focus returns to the button",
      );
      assert.match(
        await page.locator(".crew-agent-tokens").first().innerText(),
        /^12k/,
        "the real counters stand as they were",
      );
      await page.setViewportSize({ width: 1180, height: 940 });
      for (const [label, character] of [
        ["고양이", "cat"],
        ["로봇", "robot"],
        ["여우", "fox"],
        ["사람", "human"],
        ["펭귄", "penguin"],
        ["강아지", "dog"],
        ["개구리", "frog"],
      ]) {
        await page.getByRole("button", { name: label, exact: true }).click();
        assert.equal((await doing(terminal))[0], character);
        assert.equal(
          await page.locator(`.crew-agent [data-character="${character}"]`).count(),
          2,
        );
      }
      await page.getByRole("button", { name: "고양이", exact: true }).click();
      await page.getByRole("button", { name: "캐릭터 설정" }).click();
      await page
        .locator(".terminal-crew")
        .screenshot({ path: join(directory, "cat-team-tasks.png") });
      await page.evaluate(() => (window as any).setState("working"));
      await page.waitForFunction(
        () =>
          document.querySelector(".crew-main")?.getAttribute("data-state") ===
          "working",
      );
      assert.deepEqual(await doing(terminal), ["cat", "think"], "a turn begins with a thought");
      await page.getByRole("button", { name: "캐릭터 설정" }).click();
      await demo.click();
      assert.equal(await dialog.locator('.crew-demo-grid [data-character="cat"]').count(), 21);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(150);
      assert.equal(await moves(alone.first(), 2000), false, "the system asks for calm");
      await page.keyboard.press("Escape");
      assert.equal(
        await page.evaluate(() => (window as any).renders),
        parentRenders + 1,
        "character changes never rerender the parent; only the fixture's work-state change does",
      );
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.clock.install();
      await page.evaluate(() =>
        (window as any).updateAgent("reviewer", "completed"),
      );
      await page.waitForSelector(
        '.terminal-crew > .crew-agent-list > [data-agent-id="reviewer"][data-recent-completion="true"]',
      );
      assert.deepEqual(await doing(helper("reviewer")), ["cat", "cheer"]);
      await page
        .locator(".terminal-crew")
        .screenshot({ path: join(directory, "completed-team.png") });
      await page.clock.fastForward(12050);
      await page.waitForSelector('.crew-finished [data-agent-id="reviewer"]', {
        state: "attached",
      });
      assert.equal(
        await page
          .locator('.crew-finished [data-agent-id="reviewer"]')
          .getAttribute("data-recent-completion"),
        null,
      );
      await page.locator(".crew-finished > summary").click();
      assert.equal(
        await moves(helper("reviewer"), 3000),
        false,
        "one that was done long ago does not cheer again",
      );
      await page.evaluate(() =>
        (window as any).updateAgent("waiting", "failed"),
      );
      await page.waitForSelector('.crew-finished [data-agent-id="waiting"]', {
        state: "attached",
      });
      assert.equal((await doing(helper("waiting")))[1], "oops");
      assert.equal(
        await page
          .locator('[data-agent-id="waiting"]')
          .getAttribute("data-recent-completion"),
        null,
      );
      await page.evaluate(() => (window as any).setCrewSource("history"));
      await page.evaluate(() =>
        (window as any).updateAgent("waiting", "working"),
      );
      await page.waitForSelector(
        '[data-agent-id="waiting"][data-state="working"]',
      );
      await page.evaluate(() =>
        (window as any).updateAgent("waiting", "completed"),
      );
      await page.waitForSelector(
        '.crew-finished [data-agent-id="waiting"][data-state="completed"]',
        { state: "attached" },
      );
      assert.equal(
        await page
          .locator('[data-agent-id="waiting"]')
          .getAttribute("data-recent-completion"),
        null,
        "history snapshots do not invent live completion",
      );
      assert.equal(
        await page.evaluate(() => (window as any).renders),
        parentRenders + 1,
        "agent completion and expiry never rerender the terminal parent",
      );
      assert.equal(
        await page.evaluate(
          () =>
            (window as any).inputNode === document.querySelector("textarea"),
        ),
        true,
      );
      assert.equal(
        await page.getByRole("textbox").inputValue(),
        "한글 English 작성 중",
      );
      const roster = {key:"fixture",start:0,end:4,agents:[
        {name:"reviewer",task:"Read the test plan",elapsed:"2m 10s",tokens:"99.9k"},
        {name:"writer",task:"Write release notes",elapsed:"1m 05s",tokens:"12k"},
        {name:"tester",task:"Run checks",elapsed:"49s",tokens:"8k"},
      ]};
      await page.evaluate(data => {const w=window as any;w.setCrewSource("native");w.updateAgent("reviewer","working");w.setNativeCrew(data);}, roster);
      await page.locator(".crew-native-model").getByText("synthetic-model",{exact:true}).waitFor();
      assert.equal(await page.locator(".crew-main").getAttribute("aria-label"), "Codex 작업 중");
      const desks = page.locator(".crew-native-row .crew-art");
      await desks.first().waitFor();
      assert.deepEqual(await desks.evaluateAll(nodes => nodes.map(n=>(n as SVGElement).dataset.pose)), ["read","write","run"]);
      await desks.first().evaluate(node => (window as any).originalDesk = node);
      roster.agents[0].tokens = "100k";
      await page.evaluate(data => (window as any).setNativeCrew(data), roster);
      await page.locator(".crew-native-metrics").getByText("100k 토큰", {exact:true}).waitFor();
      assert.equal(await desks.first().evaluate(node => node === (window as any).originalDesk), true);
      await page.locator(".terminal-crew").screenshot({path:join(directory,"native-workstations.png")});
      await page.evaluate(() => (window as any).setNativeCrew(undefined));
      // Restore preferences only in this isolated fixture; never reload Harbor.
      await page.reload();
      await page.waitForSelector('.crew-main [data-character="cat"]');
      assert.equal(await page.locator('.crew-agent [data-character="cat"]').count(), 2);
      assert.equal(apiCalls, 0);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);

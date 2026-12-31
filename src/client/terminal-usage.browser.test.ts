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
  "Harbor's right status panel keeps input and parent renders stable, collapses without remounting, and rejects stale usage",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/terminal-usage-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const first = "11111111-2222-4333-8444-555555555555",
      second = "22222222-2222-4333-8444-555555555555";
    await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{TerminalUsageBar}from'./src/client/TerminalUsageBar';import{LiveDrafts}from'./src/client/live-drafts';import'./src/client/terminal-layout.css';
window.renders=0;window.visibility='visible';Object.defineProperty(document,'visibilityState',{get:()=>window.visibility});
/* A terminal that shows the given rows, and tells when they change. */
const told=new Set();let rows=[];const cell={isBgDefault:()=>true};
const terminal={rows:30,buffer:{active:{baseY:0,get length(){return rows.length},getLine:i=>rows[i]===undefined?undefined:{translateToString:()=>rows[i],getCell:()=>cell}}},onWriteParsed:f=>(told.add(f),{dispose:()=>told.delete(f)}),onResize:()=>({dispose(){}})};
window.draw=lines=>{rows=lines;for(const f of told)f()};window.drafts=new LiveDrafts();
function App(){window.renders++;const[session,setSession]=useState('${first}'),[active,setActive]=useState(true),[work,setWork]=useState({working:true});window.setSession=setSession;window.setActive=setActive;window.setWork=setWork;return <main className="terminal-instance terminal-with-footer active" style={{height:'100vh'}}><div className="terminal-surface"><div className="terminal-mount" style={{position:'relative',padding:16}}><h3>Harbor</h3><p>Claude · Codex 공통 상태 표시</p><textarea aria-label="입력" defaultValue="작성 중인 프롬프트" style={{width:'100%',height:90,boxSizing:'border-box'}}/><p>/ 명령 목록을 열어도 오른쪽 패널을 유지합니다.</p></div><TerminalUsageBar terminalId="fixture" hostId="fixture" provider="claude" sessionId={session} active={active} terminal={terminal} drafts={window.drafts} {...work}/></div><div className="terminal-footer">세션 연결됨</div></main>}createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "usage-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      logLevel: "silent",
    });
    let reads = 0,
      used = 42000,
      hold = false,
      partial = false,
      nativeCache = false,
      staleMetadata = false,
      release: (() => void) | undefined;
    const app = express();
    app.get("/api/terminals/fixture/usage", (req, res) => {
      reads++;
      const usage = {
        provider: "claude",
        model: "claude-opus-5-5",
        effort: "xhigh",
        sessionId: req.query.sessionId,
        usedTokens: used,
        contextWindow: partial ? null : 1000000,
        usedPercent: partial ? null : used / 10000,
        costUsd: partial ? null : 3.25,
        updatedAt: Date.now(),
        source: partial ? "history" : "native",
        crew: {
          source: "native",
          updatedAt: Date.now(),
          agents: [
            {
              id: "reviewer",
              name: "코드 검토",
              state: "working",
              model: "synthetic-model",
            },
            { id: "researcher", name: "자료 확인", state: "completed" },
          ],
        },
      };
      if (hold && req.query.sessionId === first) {
        hold = false;
        // Answered once: the clean-up below only lets go of one still held.
        release = () => {
          release = undefined;
          res.json({ usage });
        };
      } else res.json({ usage: req.query.sessionId === first ? usage : null });
    });
    app.get("/api/hosts/fixture/files/preview", (_req, res) =>
      res.json({
        kind: "text",
        text: nativeCache
          ? JSON.stringify({
              session_id: first,
              harbor_updated_at: staleMetadata
                ? Date.now() - 86400000
                : Date.now() + 1,
              model: { id: "claude-opus-5-5" },
              context_window: {
                context_window_size: 1000000,
                current_usage: { input_tokens: 51000 },
              },
              cost: { total_cost_usd: 47.8 },
            })
          : '{"partial":',
      }),
    );
    app.use("/crew", express.static(resolve("public/crew")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"><style>:root{--border:#dce1e9;--muted:#667184;--text:#273247;--panel:#f4f6f9;--ui-font-size:14px}body{margin:0;font-family:Arial,sans-serif;background:white;color:var(--text)}h3{margin-top:0}textarea{font:inherit}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:850,height:800,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as any).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (v): v is [string, string] => v[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.waitForFunction(
        () =>
          document.querySelector(".terminal-usage-tokens")?.textContent ===
          "42k/1M",
      );
      assert.equal(
        await page.locator(".terminal-usage-percent").innerText(),
        "4%",
      );
      assert.match(
        await page.locator(".terminal-usage-cost").innerText(),
        /\$3\.25/,
      );
      assert.ok(
        await page.evaluate(() => {
          const terminal = document
              .querySelector(".terminal-mount")!
              .getBoundingClientRect(),
            panel = document
              .querySelector(".terminal-usage")!
              .getBoundingClientRect();
          return (
            terminal.right <= panel.left + 1 &&
            Math.abs(terminal.top - panel.top) < 16 &&
            panel.bottom > terminal.top + terminal.height / 2
          );
        }),
        "usage is a right column, never a bottom row or an overlay",
      );
      const renders = await page.evaluate(() => (window as any).renders);
      await page.screenshot({ path: join(directory, "crew-cat.png") });
      await page.getByRole("textbox").fill("한글 English 즉시 입력 /");
      await page.evaluate(
        () => ((window as any).inputNode = document.querySelector("textarea")),
      );
      const resize = page.getByRole("separator", {
        name: "Harbor 패널 너비 조절",
      });
      const handle = (await resize.boundingBox())!;
      await page.mouse.move(handle.x + 3, handle.y + 40);
      await page.mouse.down();
      await page.mouse.move(handle.x - 97, handle.y + 40, { steps: 10 });
      await page.mouse.up();
      assert.ok(
        Math.abs(
          (await page.locator(".terminal-usage").boundingBox())!.width - 380,
        ) < 2,
      );
      await resize.press("Shift+ArrowLeft");
      assert.equal(await resize.getAttribute("aria-valuenow"), "420");
      assert.equal(
        await page.evaluate(() =>
          localStorage.getItem("harbor.usagePanelWidth"),
        ),
        "420",
      );
      assert.equal(
        await page.evaluate(() => (window as any).renders),
        renders,
        "dragging does not redraw the parent or transcript",
      );
      await page.getByRole("button", { name: "캐릭터 설정" }).click();
      await page.getByRole("button", { name: "로봇", exact: true }).click();
      await page.screenshot({ path: join(directory, "crew-robot.png") });
      await page.getByRole("button", { name: "여우", exact: true }).click();
      await page.getByRole("slider", { name: "캐릭터 크기" }).press("End");
      assert.equal(
        await page.locator(".crew-scale-label output").innerText(),
        "150%",
      );
      const motion = page.getByRole("checkbox", {
        name: "애니메이션",
        exact: true,
      });
      const picture = page.locator(".crew-main .crew-art image");
      /** Whether another picture is shown within a while. */
      const moves = (ms: number) =>
        picture.evaluate(
          (e, ms) =>
            new Promise<boolean>((done) => {
              const watch = new MutationObserver(() => done(true));
              watch.observe(e, { attributes: true, attributeFilter: ["x"] });
              setTimeout(() => done(false), ms);
            }),
          ms,
        );
      /** It goes back to its first picture, and no other one comes. */
      const stands = async () => {
        await page.waitForSelector('.terminal-crew[data-motion="off"]');
        await page.waitForTimeout(150);
        assert.equal(await moves(1500), false);
      };
      await motion.uncheck();
      await stands();
      await motion.check();
      await page.locator(".crew-main").scrollIntoViewIfNeeded();
      await page.waitForFunction(
        () =>
          document
            .querySelector(".terminal-crew")
            ?.getAttribute("data-motion") === "on",
      );
      assert.ok(await moves(6000), "it moves without usage polling and React");
      assert.equal(
        await page.evaluate(() => document.getAnimations().length),
        0,
        "a timer changes the picture; an animation would draw the window at every frame",
      );
      await page.emulateMedia({ reducedMotion: "reduce" });
      await stands();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => {
        (window as any).visibility = "hidden";
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForFunction(
        () =>
          document
            .querySelector(".terminal-crew")
            ?.getAttribute("data-motion") === "off",
      );
      await page.evaluate(() => {
        (window as any).visibility = "visible";
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.getByRole("button", { name: "캐릭터 설정" }).click();
      assert.equal(await page.locator(".crew-agent").count(), 2);
      assert.equal(
        await page.locator(".crew-finished summary").innerText(),
        "이전 에이전트 1개",
      );
      await page.getByRole("button", { name: "상태 패널 접기" }).click();
      assert.ok(
        (await page.locator(".terminal-usage").boundingBox())!.width <= 36,
      );
      await page.getByRole("button", { name: "상태 패널 펼치기" }).click();
      assert.equal(await resize.getAttribute("aria-valuenow"), "420");
      assert.equal(await page.locator('.crew-main [data-character="fox"]').count(), 1);
      assert.equal(
        await page.evaluate(
          () =>
            (window as any).inputNode === document.querySelector("textarea"),
        ),
        true,
      );
      used = 780000;
      await page.waitForFunction(
        () =>
          document.querySelector(".terminal-usage-percent")?.textContent ===
          "78%",
      );
      assert.equal(
        await page.evaluate(() => (window as any).renders),
        renders,
        "usage ticks do not render the parent/transcript",
      );
      assert.equal(
        await page.getByRole("textbox").inputValue(),
        "한글 English 즉시 입력 /",
      );
      assert.equal(
        await page.locator(".terminal-usage-meter.warning").count(),
        1,
      );
      assert.equal(
        await page.locator(".terminal-usage-remaining").count(),
        0,
        "a word stands under the bar only when there is something to do",
      );
      const warning = await page
        .locator(".terminal-usage-percent")
        .evaluate((e) => getComputedStyle(e).color);
      used = 910000;
      await page.waitForFunction(() =>
        document.querySelector(".terminal-usage-meter.critical"),
      );
      assert.match(
        await page.locator(".terminal-usage-remaining").innerText(),
        /압축 권장/,
      );
      assert.notEqual(
        await page
          .locator(".terminal-usage-percent")
          .evaluate((e) => getComputedStyle(e).color),
        warning,
      );
      used = 42000;
      await page.waitForFunction(
        () =>
          document.querySelector(".terminal-usage-tokens")?.textContent ===
          "42k/1M",
      );
      await page.screenshot({ path: join(directory, "light.png") });
      await page.setViewportSize({ width: 360, height: 500 });
      await page.locator(".terminal-usage").waitFor({ state: "detached" });
      const mobileReads = reads;
      await page.waitForTimeout(2250);
      assert.equal(reads, mobileReads, "mobile layout stops usage polling");
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        "mobile layout has no horizontal overflow",
      );
      assert.ok(
        await page.evaluate(
          () =>
            document.querySelector("textarea")!.getBoundingClientRect().width >=
            innerWidth - 40,
        ),
      );
      await page.evaluate(() => {
        document.documentElement.style.cssText =
          "--border:#343a48;--muted:#a4adbf;--text:#e1e5ee;--panel:#252b36";
        document.body.style.background = "#1c212a";
      });
      await page.screenshot({ path: join(directory, "dark-narrow.png") });
      await page.setViewportSize({ width: 850, height: 800 });
      await page.waitForFunction(
        () =>
          document
            .querySelector(".terminal-usage-resizer")
            ?.getAttribute("aria-valuenow") === "420",
      );
      await page.screenshot({ path: join(directory, "crew-dark.png") });
      partial = true;
      await page
        .locator('.terminal-usage-context[title*="새 값을 받지 못해"]')
        .waitFor();
      assert.equal(
        await page.locator(".terminal-usage-tokens").innerText(),
        "42k/1M",
        "an incomplete cache write never erases a measured denominator",
      );
      nativeCache = true;
      await page.waitForFunction(
        () =>
          document.querySelector(".terminal-usage-tokens")?.textContent ===
          "51k/1M",
      );
      assert.match(
        await page.locator(".terminal-usage-cost").innerText(),
        /\$47\.80/,
      );
      assert.match(
        await page.locator(".terminal-usage-session").innerText(),
        /Claude[^]*Opus 5\.5 · xhigh/,
      );
      staleMetadata = true;
      used = 153000;
      await page.waitForFunction(
        () =>
          document.querySelector(".terminal-usage-tokens")?.textContent ===
          "153k/1M",
      );
      assert.match(
        (await page.locator(".terminal-usage-context").getAttribute("title"))!,
        /한도와 비용은 .+에 잰 값/,
      );
      assert.match(
        (await page.locator(".terminal-usage-cost").getAttribute("title"))!,
        /이전에 잰 값입니다/,
      );
      await page.evaluate(() => (window as any).setActive(false));
      await page.waitForTimeout(100);
      await stands();
      const paused = reads;
      await page.waitForTimeout(2200);
      assert.equal(reads, paused, "inactive panes stop polling");
      hold = true;
      await page.evaluate(() => (window as any).setActive(true));
      for (let i = 0; i < 50 && !release; i++) await page.waitForTimeout(20);
      assert.ok(release);
      await page.evaluate((id) => (window as any).setSession(id), second);
      const figures = page.locator(".terminal-usage-context, .terminal-usage-cost");
      await figures.first().waitFor({ state: "detached" });
      release();
      await page.waitForTimeout(100);
      assert.equal(
        await figures.count(),
        0,
        "missing data is not zero, and nothing stands for it",
      );
      assert.equal(
        await page.locator(".crew-agent").count(),
        0,
        "old-session agents cannot leak into the new conversation",
      );
      const state = page.locator(".terminal-usage-state");
      assert.equal(await state.innerText(), "작업 중");
      await page.setViewportSize({ width: 900, height: 800 });
      assert.equal(
        await state.isVisible(),
        false,
        "a wide window has the state in the title row",
      );
      await page.setViewportSize({ width: 850, height: 800 });
      await page.reload();
      await page.waitForSelector('.crew-main [data-character="fox"]');
      assert.equal(
        await resize.getAttribute("aria-valuenow"),
        "420",
        "width survives a page reload",
      );
      await page.getByRole("button", { name: "캐릭터 설정" }).click();
      assert.equal(
        await page.getByRole("slider", { name: "캐릭터 크기" }).inputValue(),
        "150",
      );
      await resize.dblclick();
      assert.equal(await resize.getAttribute("aria-valuenow"), "280");
      // Its figure does what the terminal shows, and ends as the work ends.
      const figure = page.locator(".crew-main");
      const pose = (wanted: string) =>
        page.waitForSelector(`.crew-main .crew-art[data-pose="${wanted}"]`, { timeout: 6000 });
      const now = () => figure.locator(".crew-art").getAttribute("data-pose");
      const work = (state: object) => page.evaluate((state) => (window as any).setWork(state), state);
      const draw = (lines: string[]) => page.evaluate((lines) => (window as any).draw(lines), lines);
      const rule = "─".repeat(40);
      const claude = (...doing: string[]) => [
        "❯ 표를 고쳐 줘",
        "",
        ...doing,
        "",
        "✻ Baking… (12s · ↓ 340 tokens)",
        "",
        rule,
        "❯ ",
        rule,
        "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
      ];
      assert.equal(await now(), "think", "nothing is drawn yet");
      await draw(claude("● Bash(npm test)", "  ⎿  Running…"));
      await pose("run");
      await draw(["● Update(src/table.ts)"]);
      await page.waitForTimeout(3000);
      assert.equal(await now(), "run", "half of a frame says nothing");
      await draw(claude("● Update(src/table.ts)", "  ⎿  Added 2 lines"));
      await pose("write");
      // On Windows Claude's screen has a text only when all of it is written.
      const tested = claude("● Bash(npm test)", "  ⎿  ok");
      const says = (event: object) =>
        page.evaluate((event) => (window as any).drafts.apply({ sessionId: "s", answer: "a", ...event }), event);
      await says({ from: 0, text: "표에 빠진 값이" });
      await draw(tested);
      await pose("type");
      await page.waitForTimeout(2100);
      await draw(tested);
      await pose("run");
      await says({ from: 8, text: " 두 개 있습니다.", done: true });
      await draw(claude("● Update(src/table.ts)", "  ⎿  Added 2 lines"));
      await pose("write");
      await work({ working: false, waiting: true });
      assert.equal(await now(), "call");
      // The next turn begins anew, also when nothing is drawn after its start.
      await draw(claude("● Read(src/table.ts)", "  ⎿  Read 120 lines"));
      await work({ working: true });
      assert.equal(await now(), "think");
      await pose("read");
      const at = await page.evaluate(() => Date.now());
      await work({ working: false, restsSince: at });
      assert.equal(await now(), "cheer");
      assert.match((await figure.getAttribute("title"))!, /부터 쉬는 중$/);
      for (const [restsAfter, seen] of [
        ["failed", "oops"],
        ["stopped", "stretch"],
      ]) {
        await work({ working: true });
        await work({ working: false, restsSince: at, restsAfter });
        assert.equal(await now(), seen);
      }
      // Nobody saw its last work end.
      await work({ working: true });
      await work({ working: false });
      assert.equal(await now(), "stretch");
      assert.equal(await figure.getAttribute("title"), null);
      await work({ working: false, talking: true, restsSince: at });
      assert.equal(await now(), "talk");
      assert.equal(await figure.getAttribute("aria-label"), "Claude 상대 답 기다리는 중");
      assert.equal(await figure.getAttribute("title"), null);
      // How long it has rested shows, wherever it is looked at first.
      for (const [minutes, poses] of [
        [3, ["coffee"]],
        [10, ["phone", "snack"]],
        [30, ["game", "book", "plant"]],
        [50, ["doze"]],
        [120, ["nap"]],
        [600, ["bed"]],
        [3000, ["holiday"]],
      ] as const) {
        await work({ working: false, restsSince: at - minutes * 60000, restsAfter: "stopped" });
        assert.ok((poses as readonly string[]).includes((await now())!), `${minutes}: ${await now()}`);
      }
      assert.deepEqual(errors, []);
      console.log(`Usage preview: ${directory}`);
    } finally {
      release?.();
      await desktop?.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);

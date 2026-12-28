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
  "while a turn runs, the agent's reports stay in view: reported work folds and the newest steps are one line each",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/terminal-conversation-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "reports-"));
    await build({
      stdin: {
        contents: `
import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{Terminal}from'@xterm/xterm';import'@xterm/xterm/css/xterm.css';
import{TerminalConversation}from'./src/client/TerminalConversation';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/history.css';
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});
const response=value=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
const m=(id,kind,text,extra={})=>({id,kind,text,turnId:'live',...extra});
const tool=(n,cmd)=>[m('c'+n,'command','Bash',{status:'started',detail:'command: '+cmd,toolUseId:'t'+n,turnStatus:'inProgress'}),m('r'+n,'tool','도구 결과',{status:'completed',detail:Array.from({length:14},(_,i)=>'synthetic output '+n+'.'+i).join('\\n'),toolUseId:'t'+n,turnStatus:'inProgress'})];
const stages=[
 [m('q','user','합성 실험을 돌리고 정리해 주세요'),...tool(1,'ls synthetic'),...tool(2,'cat synthetic.json')],
 // Claude's text in a running turn has no phase yet.
 [m('report1','assistant','첫 보고: 1차 합성 실험이 끝났고 A안이 12% 빠릅니다. 이제 2차를 돌립니다.',{turnStatus:'unknown',at:Date.now()-60000}),...tool(3,'python synthetic_bench.py')],
 [...tool(4,'tail synthetic.log'),...tool(6,'wc -l synthetic.log'),...tool(7,'python synthetic_plot.py --title "'+'a very long title '.repeat(12)+'"')],
 // Codex marks its progress messages as commentary.
 [m('report2','assistant','둘째 보고: 큰 입력에서는 차이가 4%로 줄었습니다.',{phase:'commentary',turnStatus:'inProgress'}),...tool(5,'free -m')],
 [m('report3','assistant','셋째 보고: 메모리도 충분합니다.',{turnStatus:'unknown'}),...tool(8,'df -h')],
 // What the user says meanwhile belongs to the same turn.
 [m('added','user','B안의 메모리 사용량도 함께 적어 주세요',{midTurn:true}),...tool(9,'cat synthetic_memory.json')],
 [m('final','assistant','마지막 답: 두 안의 차이는 작습니다.',{phase:'final_answer',turnStatus:'completed',at:Date.now()})],
];
window.stage=0;
window.fetch=async()=>{const timeline=stages.slice(0,window.stage+1).flat();
return response({thread:{id:'native',hostId:'fixture',title:'Synthetic',cwd:'/fixture'},items:timeline.filter(i=>i.kind==='user'||i.kind==='assistant'),timeline,nextCursor:null});};
function Fixture(){const[term,setTerm]=useState(null);const[info,setInfo]=useState({id:'pty',hostId:'fixture',cwd:'/fixture',title:'Synthetic',exited:false,agentKind:'claude',agentSessionId:'native',agentState:'working'});
window.advance=stage=>{window.stage=stage;setInfo(previous=>({...previous,agentState:previous.agentState==='working'?'waiting':'working'}));setTimeout(()=>setInfo(previous=>({...previous,agentState:'working'})),300);};
useEffect(()=>{const native=new Terminal({cols:100,rows:30,fontSize:14,convertEol:true});native.open(document.getElementById('native-terminal'));native.write('\\x1b[2J\\x1b[H✻ Working… (2m 10s · esc to interrupt)\\r\\n\\r\\n────────────────\\r\\n❯ \\r\\n────────────────\\r\\n  ? for shortcuts');setTerm(native);return()=>native.dispose();},[]);
return <><div style={{position:'relative',width:980,height:600,border:'1px solid gray'}}><div id="native-terminal" style={{height:'100%'}}/></div>{term&&<TerminalConversation term={term} info={info} mode="conversation"/>}</>;}
createRoot(document.getElementById('root')).render(<Fixture/>);`,
        resolveDir: process.cwd(),
        sourcefile: "terminal-conversation-reports-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      logLevel: "silent",
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
    });
    const app = express();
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
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{new BrowserWindow({show:false,width:1050,height:900,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const groups = page.locator('[data-turn-id="live"] > .conversation-work');
      const step = (n: number) => page.locator(`.transcript-step[data-work-item="r${n}"]`);
      const opened = (n: number) => step(n).evaluate((node) => (node as HTMLDetailsElement).open);
      const summary = (index: number) => groups.nth(index).locator(":scope > summary").innerText();
      const steps = (index: number) => groups.nth(index).locator(".transcript-step").count();
      const advance = async (stage: number, ready: string) => {
        await page.evaluate((value) => (window as any).advance(value), stage);
        await page.locator(ready).waitFor({ timeout: 10000 });
        await page.waitForTimeout(150);
      };

      // One running group: every step is one line, so that a new one, or its
      // result, does not push the page around.
      await step(2).waitFor({ timeout: 15000 });
      assert.equal(await groups.count(), 1);
      assert.equal(await summary(0), "작업 중");
      assert.equal(await steps(0), 2);
      const lineHeight = (n: number) => step(n).evaluate((node) => Math.round(node.getBoundingClientRect().height));
      const oneLine = await lineHeight(1);
      assert.ok(oneLine > 10 && oneLine < 40, String(oneLine));
      for (const n of [1, 2]) {
        assert.equal(await opened(n), false);
        assert.equal(await lineHeight(n), oneLine);
      }

      // A report after the run: the run is over and folds, the report shows,
      // and the next run begins.
      await advance(1, '.transcript-step[data-work-item="r3"]');
      assert.equal(await groups.count(), 2);
      assert.equal(await summary(0), "작업 과정");
      assert.equal(await groups.nth(0).evaluate((node) => (node as HTMLDetailsElement).open), false);
      assert.equal(await groups.nth(0).locator(".conversation-work-spinner").count(), 0);
      assert.equal(await summary(1), "작업 중");
      assert.equal(await steps(1), 1);
      assert.match(await page.locator('[data-history-message="report1"]').innerText(), /첫 보고: 1차 합성 실험이 끝났고/);
      assert.equal(await opened(3), false);
      // Opened by the reader, a folded run shows every step like a finished
      // one; the reader then closes one of them.
      await groups.nth(0).locator(":scope > summary").click();
      assert.equal(await steps(0), 2);
      assert.equal(await opened(1), true);
      assert.equal(await opened(2), true);
      await step(1).locator(":scope > summary").click();
      assert.equal(await opened(1), false);

      // The reader opens a step of the running group: it stays, however many
      // follow. Of the others the newest three are shown.
      await step(3).locator(":scope > summary").dispatchEvent("click");
      assert.equal(await opened(3), true);
      await advance(2, '.transcript-step[data-work-item="r7"]');
      assert.equal(await summary(1), "작업 중");
      assert.equal(await opened(3), true);
      await step(3).locator(":scope > summary").dispatchEvent("click");
      await step(3).waitFor({ state: "detached" });
      for (const n of [4, 6, 7]) assert.equal(await lineHeight(n), oneLine);
      const earlier = groups.nth(1).getByRole("button", { name: "… 앞의 작업 1개 더 보기" });
      await earlier.dispatchEvent("click");
      await step(3).waitFor();
      assert.equal(await steps(1), 4);
      assert.equal(await earlier.count(), 0);
      assert.equal(await opened(3), false);
      // What the reader chose stays as it was.
      assert.equal(await groups.nth(0).evaluate((node) => (node as HTMLDetailsElement).open), true);
      assert.equal(await opened(1), false);
      assert.equal(await opened(2), true);
      await groups.nth(0).getByRole("button", { name: "작업 과정 접기" }).click();

      // Codex-style commentary also closes the run before it.
      await advance(3, '.transcript-step[data-work-item="r5"]');
      assert.equal(await groups.count(), 3);
      assert.equal(await summary(1), "작업 과정");
      assert.equal(await steps(1), 4);
      // The reader has opened this run and closes it.
      await groups.nth(1).getByRole("button", { name: "작업 과정 접기" }).dispatchEvent("click");
      assert.equal(await groups.nth(1).evaluate((node) => (node as HTMLDetailsElement).open), false);
      assert.equal(await summary(2), "작업 중");
      assert.equal(await steps(2), 1);
      // Following the bottom, both reports are in view above the running work.
      const body = page.locator(".terminal-conversation-body");
      await body.evaluate((node) => (node.scrollTop = node.scrollHeight));
      await page.waitForTimeout(150);
      const inView = (id: string) =>
        page.locator(`[data-history-message="${id}"]`).evaluate((node) => {
          const box = node.getBoundingClientRect();
          const view = node.closest(".terminal-conversation-body")!.getBoundingClientRect();
          return box.top >= view.top && box.bottom <= view.bottom;
        });
      assert.equal(await inView("report1"), true);
      assert.equal(await inView("report2"), true);

      // A step the reader is reading does not fold away with its run.
      await step(5).locator(":scope > summary").dispatchEvent("click");
      assert.equal(await opened(5), true);
      await advance(4, '.transcript-step[data-work-item="r8"]');
      assert.equal(await summary(2), "작업 과정");
      assert.equal(await steps(2), 1);
      assert.equal(
        await step(5).getByText("synthetic output 5.0").evaluate((node) => node.checkVisibility()),
        true,
      );
      assert.equal(await summary(3), "작업 중");
      assert.equal(await steps(3), 1);
      await page.screenshot({ path: join(directory, "reports.png") });

      // Words of the user in the middle of the work are not a step of it: they
      // stay in view, between the run they ended and the one that goes on.
      await advance(5, '.transcript-step[data-work-item="r9"]');
      assert.equal(await groups.count(), 5);
      assert.equal(await summary(3), "작업 과정");
      assert.equal(await groups.nth(3).evaluate((node) => (node as HTMLDetailsElement).open), false);
      assert.equal(await summary(4), "작업 중");
      assert.equal(await steps(4), 1);
      const added = page.locator('[data-history-message="added"]');
      assert.match(await added.innerText(), /B안의 메모리 사용량도 함께 적어 주세요/);
      assert.equal(await added.evaluate((node) => !!node.closest(".conversation-work")), false);
      assert.equal(await page.locator('[data-history-message="q"]').getAttribute("class"), await added.getAttribute("class"));
      await body.evaluate((node) => (node.scrollTop = node.scrollHeight));
      await page.waitForTimeout(150);
      assert.equal(await inView("added"), true);
      await page.screenshot({ path: join(directory, "added.png") });

      // The time comes when the turn is over, once, below its last text.
      assert.equal(await page.locator(".answer-time").count(), 0);
      await advance(6, '[data-history-message="final"]');
      await page.locator(".answer-time").waitFor();
      assert.match(await page.locator(".answer-time").innerText(), /^\d{1,2}:\d\d$/);
      assert.equal(
        await page.locator(".answer-time").evaluate((time) => {
          const said = document.querySelector('[data-history-message="final"]')!.getBoundingClientRect();
          return Math.round(time.getBoundingClientRect().top - said.bottom) >= 0;
        }),
        true,
      );
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

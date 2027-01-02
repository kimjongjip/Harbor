import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

test(
  "terminal tabs show a red dot while the AI works, an orange one when it asks and a green one when it waits for input",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/tab-activity-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    // Synthetic terminals only; no shell, AI or real session is involved.
    const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';
import TerminalWorkspace from'./src/client/TerminalWorkspace';import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/harbor.css';
localStorage.clear();
class QuietSocket{constructor(){this.readyState=0;setTimeout(()=>{this.readyState=3;this.onclose?.({code:1006});},10);}send(){}close(){}addEventListener(){}removeEventListener(){}}
window.WebSocket=QuietSocket;
window.fetch=async()=>new Response(JSON.stringify({blocks:[],items:[],timeline:[],notices:[],reports:[]}),{headers:{'Content-Type':'application/json'}});
const terminal=(id,title,extra)=>({id,hostId:'local',title,cwd:'/fixture',program:'shell',exited:false,integration:'unavailable',connectionState:'connected',...extra});
const initial=[
  terminal('t1','claude 작업',{agentKind:'claude',agentConnected:true,agentState:'working'}),
  terminal('t2','claude 끝남',{agentKind:'claude',agentConnected:true,agentState:'idle'}),
  terminal('t3','승인 요청',{agentKind:'claude',agentConnected:true,agentState:'waiting'}),
  terminal('t4','codex 화면',{agentKind:'codex',agentConnected:true,agentState:'idle',screenWorking:true}),
  terminal('t5','셸',{}),
  terminal('t6','끊김',{agentKind:'codex',connectionState:'reconnecting'}),
  terminal('t7','화면 codex',{screenAgent:'codex',screenWorking:true}),
  terminal('t8','agy 대화',{agentKind:'antigravity',agentConnected:true,awaitsPeer:true}),
];
function Fixture(){const[terminals,setTerminals]=useState(initial);window.setTerminals=setTerminals;
return <TerminalWorkspace terminals={terminals} hosts={[{id:'local',name:'fixture',kind:'local',defaultCwd:'/fixture',connected:true}]} activeId="t1" visible popoutId={null} ready onFocus={()=>{}} onCloseTerminal={()=>{}} onNew={()=>{}} onFiles={()=>{}} onError={m=>{window.lastError=m;}} onMessages={()=>{}}/>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><div className="harbor-app" style={{height:'100vh',display:'flex',flexDirection:'column'}}><Fixture/></div></TypographyProvider></ThemeProvider>);`;
    await build({
      stdin: {
        contents: code,
        resolveDir: process.cwd(),
        sourcefile: "tab-activity-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1400,height:600,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}'));app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
      ),
    ) as Record<string, string>;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.locator('.terminal-tab[data-terminal-tab="t7"]').waitFor();
      const dots = () =>
        page.evaluate(() =>
          Object.fromEntries(
            [...document.querySelectorAll<HTMLElement>(".terminal-tab[data-terminal-tab]")].map((tab) => {
              const dot = tab.querySelector<HTMLElement>(".tab-activity-dot")!;
              const style = getComputedStyle(dot);
              return [
                tab.dataset.terminalTab!,
                {
                  activity: dot.dataset.activity,
                  fill: style.backgroundColor,
                  size: style.width,
                  title: dot.title,
                  shape: `${style.borderRadius} ${style.boxShadow === "none" ? "" : "ring"}`,
                },
              ];
            }),
          ),
        );
      // The theme's colours, resolved the way the dots resolve them.
      const [red, green, orange] = await page.evaluate(() =>
        ["--red", "--success", "--warning"].map((variable) => {
          const probe = document.createElement("span");
          probe.style.background = `var(${variable})`;
          document.body.appendChild(probe);
          const value = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return value;
        }),
      );
      const colors = { red, green, orange };
      assert.notEqual(colors.red, colors.green);
      const before = await dots();
      assert.deepEqual(
        Object.fromEntries(Object.entries(before).map(([id, d]) => [id, d.activity])),
        { t1: "working", t2: "ready", t3: "asking", t4: "working", t5: "shell", t6: "offline", t7: "working", t8: "talking" },
      );
      assert.equal(before.t1.fill, colors.red);
      assert.equal(before.t4.fill, colors.red);
      assert.equal(before.t2.fill, colors.green);
      assert.equal(before.t3.fill, colors.orange);
      assert.equal(before.t3.title, "승인 대기");
      // Red and green look alike to some: each state has its own shape too.
      const shapes = [before.t1, before.t2, before.t3].map((dot) => dot.shape);
      assert.equal(new Set(shapes).size, 3, shapes.join(" / "));
      assert.equal(before.t5.fill, "rgba(0, 0, 0, 0)", "a plain shell is only a ring");
      assert.equal(before.t1.size, "6px");
      assert.equal(before.t1.title, "작업 중");
      assert.equal(before.t8.fill, colors.red);
      assert.equal(before.t8.title, "상대 답 기다리는 중");
      assert.equal(before.t2.title, "입력 대기");

      // The AI finishes: red turns green; another starts: green turns red.
      await page.evaluate(() =>
        (window as any).setTerminals((list: any[]) =>
          list.map((t) =>
            t.id === "t1"
              ? { ...t, agentState: "idle" }
              : t.id === "t2"
                ? { ...t, agentState: "working" }
                : t.id === "t4" || t.id === "t7"
                  ? { ...t, screenWorking: undefined }
                  : t,
          ),
        ),
      );
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>('[data-terminal-tab="t1"] .tab-activity-dot')!.dataset.activity === "ready",
      );
      const after = await dots();
      assert.equal(after.t1.fill, colors.green);
      assert.equal(after.t2.fill, colors.red);
      assert.equal(after.t4.fill, colors.green);
      // A Codex seen only on screen is green when it waits, not a shell ring.
      assert.equal(after.t7.activity, "ready");
      assert.equal(after.t7.fill, colors.green);
      await page.screenshot({ path: join(directory, "tabs.png"), clip: { x: 0, y: 0, width: 1400, height: 120 } });
      assert.equal(await page.evaluate(() => (window as any).lastError), undefined);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

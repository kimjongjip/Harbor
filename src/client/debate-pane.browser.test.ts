import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { Debates, debateCreate, debateUpdate } from "../server/debates";

test(
  "a debate opens as a violet tab and pane beside the terminals, splits by drag, keeps its layout and closes without deleting the debate",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/debate-pane-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const debates = new Debates(join(directory, "data"), {
      resolve: async (_host, cwd) => cwd,
      run: async () => ({ text: "의견입니다." }),
    });
    const debate = await debates.create(debateCreate.parse({
      title: "캐시 설계 토론",
      hostId: "local",
      cwd: "C:/work/project",
    }));
    const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';
import TerminalWorkspace from'./src/client/TerminalWorkspace';import{DebateRoom,useDebateSummaries}from'./src/client/DebateRoom';import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';
import'./src/client/styles.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/harbor.css';
class QuietSocket{constructor(){this.readyState=0;setTimeout(()=>{this.readyState=3;this.onclose?.({code:1006});},10);}send(){}close(){}addEventListener(){}removeEventListener(){}}
window.WebSocket=QuietSocket;
const real=window.fetch.bind(window);
window.fetch=async(input,options)=>String(input).includes('/api/debates')||String(input).includes('/debate-models')?real(input,options):new Response(JSON.stringify({blocks:[],items:[],timeline:[],notices:[],reports:[]}),{headers:{'Content-Type':'application/json'}});
const terminal=(id,title)=>({id,hostId:'local',title,cwd:'/fixture',program:'shell',exited:false,integration:'unavailable',connectionState:'connected'});
const hosts=[{id:'local',name:'compiler',kind:'local',defaultCwd:'/fixture',connected:true}];
const debateId=new URLSearchParams(location.search).get('debate');
window.closedDebates=[];
function Fixture(){const[active,setActive]=useState('t1');const[open,setOpen]=useState([debateId]);const[focus,setFocus]=useState('');
const list=useDebateSummaries(true);
return <TerminalWorkspace terminals={[terminal('t1','build'),terminal('t2','logs')]} hosts={hosts} activeId={active} visible popoutId={null} ready
 onFocus={id=>{setFocus('');setActive(id);}} onCloseTerminal={()=>{}} onNew={()=>{}} onFiles={()=>{}} onError={m=>{window.lastError=m;}} onMessages={()=>{}}
 rooms={open.map(id=>{const s=list?.find(d=>d.id===id);return{key:'debate:'+id,title:s?.title||'토론',working:s?.working||0};})}
 roomFocus={focus} onFocusRoom={setFocus} onCloseRoom={key=>{const id=key.slice(7);window.closedDebates.push(id);setOpen(o=>o.filter(x=>x!==id));setFocus(f=>f===key?'':f);}}
 renderRoom={(key,shown)=><DebateRoom id={key.slice(7)} hosts={hosts} visible={shown} creating={false} onError={m=>{window.lastError=m;}} onNew={()=>{}} onDeleted={()=>{}}/>}/>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><div className="harbor-app" style={{height:'100vh',display:'flex',flexDirection:'column'}}><Fixture/></div></TypographyProvider></ThemeProvider>);`;
    await build({
      stdin: {
        contents: code,
        resolveDir: process.cwd(),
        sourcefile: "debate-pane-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".svg": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.use(express.json());
    app.get("/api/debates", (_req, res) => {
      res.json({ debates: debates.list() });
    });
    app.get("/api/debates/:id", (req, res) => {
      res.json({ debate: debates.get(req.params.id) });
    });
    app.patch("/api/debates/:id", async (req, res) => {
      res.json({
        debate: await debates.update(req.params.id, debateUpdate.parse(req.body)),
      });
    });
    app.get("/api/hosts/:id/debate-models", (req, res) => {
      res.json({
        catalog: { provider: String(req.query.provider), verified: false, efforts: [], models: [] },
      });
    });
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
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/?debate=${debate.id}`;
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1400,height:820,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL(${JSON.stringify(url)}));app.on('window-all-closed',()=>app.quit());`,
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
      const debateTab = page.locator(`.terminal-tab.debate-tab[data-debate-tab="${debate.id}"]`);
      const pane = page.locator(`article.debate-card[data-debate-pane="${debate.id}"]`);
      const shown = (id: string) =>
        page.locator(`[data-terminal-id="${id}"]`).evaluate((e) => getComputedStyle(e).display);

      // The tab sits with the terminal tabs, named after the debate, with a violet sign.
      await debateTab.getByText("캐시 설계 토론").waitFor();
      const tabColors = await debateTab.evaluate((e) => {
        const style = getComputedStyle(e);
        const terminal = getComputedStyle(document.querySelector('.terminal-tab[data-terminal-tab="t1"]')!);
        return {
          tab: getComputedStyle(e.querySelector(".debate-tab-icon")!).color,
          terminal: terminal.color,
          sizes: [style, terminal].map((one) => [one.flex, one.minHeight, one.overflow].join(" / ")),
        };
      });
      assert.notEqual(tabColors.tab, tabColors.terminal);
      // It takes the room of its name, however many tabs there are.
      assert.equal(tabColors.sizes[0], tabColors.sizes[1]);
      assert.equal(await pane.evaluate((e) => getComputedStyle(e).display), "none");

      // Selecting it shows the debate room in the focused pane, like a terminal tab.
      await debateTab.locator("button").first().click();
      await pane.getByLabel("토론 입력").waitFor();
      assert.equal(await pane.evaluate((e) => getComputedStyle(e).display), "flex");
      assert.equal(await shown("t1"), "none");
      assert.equal(await debateTab.getAttribute("class").then((c) => c!.includes("active")), true);
      // Its head is tinted, so that a debate never reads as a shell.
      const head = await pane.evaluate((e) => [e, e.querySelector(".debate-header")!].map((one) => getComputedStyle(one).backgroundColor));
      assert.notEqual(head[0], head[1]);

      // Back to a terminal, then drag the debate tab onto its right half.
      await page.locator('.terminal-tab[data-terminal-tab="t1"] > button').click();
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('[data-terminal-id="t1"]')!).display === "flex",
      );
      assert.equal(await pane.evaluate((e) => getComputedStyle(e).display), "none");
      await page.evaluate((id) => {
        const data = new DataTransfer();
        const tab = document.querySelector(`[data-debate-tab="${id}"]`)!;
        tab.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data }));
        // The fixture has no app shell, so its toolbar covers part of the
        // card; the drop goes to the card itself.
        const target = document.querySelector('[data-terminal-id="t1"]')!;
        const card = target.getBoundingClientRect();
        const at = { clientX: card.right - 30, clientY: card.top + card.height * 0.7 };
        target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data, ...at }));
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data, ...at }));
      }, debate.id);
      await page.waitForFunction(
        (id) =>
          getComputedStyle(document.querySelector(`[data-debate-pane="${id}"]`)!).display === "flex",
        debate.id,
      );
      assert.equal(await shown("t1"), "flex");
      const boxes = {
        terminal: (await page.locator('[data-terminal-id="t1"]').boundingBox())!,
        debate: (await pane.boundingBox())!,
      };
      assert.ok(boxes.debate.x > boxes.terminal.x + boxes.terminal.width - 20, `the debate is on the right: ${JSON.stringify(boxes)}`);
      // The room fits the pane, not the window: half the width narrows the
      // participant column.
      await pane.getByLabel("토론 입력").waitFor();
      const columns = await pane
        .locator(".debate-room")
        .evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").map(parseFloat));
      assert.equal(columns.length, 2);
      assert.ok(columns[1] <= 251, `a narrow participant column, got ${columns}`);
      // Narrower still, the participants go under the conversation and never
      // take the whole pane.
      const stacked = await pane.evaluate((card) => {
        (card as HTMLElement).style.width = "560px";
        const room = card.querySelector(".debate-room")!;
        const rows = getComputedStyle(room).gridTemplateRows.split(" ").map(parseFloat);
        const main = card.querySelector(".debate-main")!.getBoundingClientRect().height;
        return { columns: getComputedStyle(room).gridTemplateColumns.split(" ").length, rows, main, height: room.getBoundingClientRect().height };
      });
      assert.equal(stacked.columns, 1);
      assert.equal(stacked.rows.length, 2);
      assert.ok(stacked.main >= stacked.height * 0.55, `the conversation keeps most of the pane: ${JSON.stringify(stacked)}`);

      // Clicking inside the debate pane focuses it; the terminal keeps its place.
      await pane.getByLabel("토론 입력").click();
      await page.waitForFunction(
        (id) => document.querySelector(`[data-debate-pane="${id}"]`)!.classList.contains("focused"),
        debate.id,
      );
      const saved = await page.evaluate(() => localStorage.getItem("harbor.terminalTree"));
      assert.match(saved!, new RegExp(`debate:${debate.id}`));
      assert.match(saved!, /"t1"/);

      // The layout survives a reload.
      await page.reload();
      await pane.getByLabel("토론 입력").waitFor();
      assert.equal(await shown("t1"), "flex");
      assert.equal(await pane.evaluate((e) => getComputedStyle(e).display), "flex");

      // Closing the tab removes the pane; the debate itself stays.
      await debateTab.getByLabel("캐시 설계 토론 토론 탭 닫기").click();
      await page.waitForFunction(() => !document.querySelector(".debate-card"));
      assert.deepEqual(await page.evaluate(() => (window as any).closedDebates), [debate.id]);
      assert.equal(await shown("t1"), "flex");
      assert.ok(debates.get(debate.id));
      assert.doesNotMatch(
        (await page.evaluate(() => localStorage.getItem("harbor.terminalTree")))!,
        /debate:/,
      );
      assert.equal(await page.evaluate(() => (window as any).lastError), undefined);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);

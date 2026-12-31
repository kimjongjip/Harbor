import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { teamServer, type TeamFixture } from "./team-room-fixture";

/** The room of a made-up team in a hidden window, with the styles of the app in
 * the order the app loads them. */
export async function openTeamRoom(
  fixture: TeamFixture,
  { width = 1360, height = 900, dark = false, code = "", shipped = false } = {},
) {
  const root = resolve(".cache/team-room-tests");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "run-"));
  await build({
    stdin: {
      contents: page(code),
      resolveDir: process.cwd(),
      sourcefile: "team-room-page.tsx",
      loader: "tsx",
    },
    bundle: true,
    outfile: join(directory, "page.js"),
    format: "esm",
    jsx: "automatic",
    external: ["/fonts/*"],
    // The way the app is built, for measuring; else React checks more.
    define: {
      "import.meta.env.DEV": "false",
      ...(shipped ? { "process.env.NODE_ENV": '"production"' } : {}),
    },
    minify: shipped,
    loader: { ".svg": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file" },
    logLevel: "silent",
  });
  const server = await teamServer(fixture, (app) => {
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use("/crew", express.static(resolve("public/crew")));
    app.use(express.static(directory));
    app.get("/api/hosts/:id/debate-models", (_req, res) => void res.json({ catalog: catalog }));
    app.get(
      "/",
      (_req, res) =>
        void res
          .type("html")
          .send(
            `<!doctype html><html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="/page.css"><body><div id="root"></div><script>${watchDrawing}</script><script type="module" src="/page.js"></script></body></html>`,
          ),
    );
  });
  // A hidden window draws once a second; one that draws offscreen as usual.
  const main = join(directory, "electron.cjs");
  await writeFile(
    main,
    `const{app,BrowserWindow}=require('electron');app.commandLine.appendSwitch('force-device-scale-factor','1');app.setPath('userData',${JSON.stringify(join(directory, "user"))});
app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:${width},height:${height},webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}});w.loadURL(${JSON.stringify(`${server.url}/${dark ? "?dark" : ""}`)})})`,
  );
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env as Record<string, string>;
  const desktop = await _electron.launch({ args: [main], env });
  const window = await desktop.firstWindow();
  const errors: string[] = [];
  window.on("pageerror", (error) => errors.push(error.message));
  window.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text()))
      errors.push(message.text());
  });
  await window.waitForLoadState();
  return {
    window,
    server,
    errors,
    resize: (width: number, height: number) =>
      desktop.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [width, height] as const,
      ),
    async close() {
      await desktop.close();
      await server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}

const catalog = {
  provider: "claude",
  verified: true,
  note: "",
  models: [
    {
      id: "sonnet",
      name: "Sonnet",
      isDefault: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
    },
    { id: "opus", name: "Opus", efforts: ["low", "medium", "high"], defaultEffort: "high" },
  ],
  efforts: ["low", "medium", "high"],
};

/** Writes the names of the components that were drawn into `window.drawn`, the
 * way React's own developer tools find them. */
const watchDrawing = `window.drawn=[];
window.__name=(named)=>named; // tsx puts this around the functions a test sends here
const look=(fiber,before)=>{
  if(typeof fiber.type==='function'&&(!before||fiber.flags&1))window.drawn.push(fiber.type.name.replace(/\\d+$/,''));
  if(!before||fiber.child!==before.child)for(let child=fiber.child;child;child=child.sibling)look(child,child.alternate);
};
window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,inject:()=>1,onCommitFiberUnmount(){},onCommitFiberRoot(id,root){look(root.current,root.current.alternate)}};`;

const page = (more: string) =>
  `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';
import{TeamRoom}from'./src/client/TeamRoom';import{ThemeProvider}from'./src/client/Theme';import{PreviewProvider}from'./src/client/ResourcePreview';
import'./src/client/journal.css';import'./src/client/terminal-crew.css';import'./src/client/harbor.css';import'./src/client/workspace-layout.css';
import'./src/client/styles.css';import'./src/client/rich-content.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/typography.css';
const query=new URLSearchParams(location.search);
if(query.has('dark'))localStorage.setItem('harbor.theme','dark');
window.gone=0;window.failed=[];
const hosts=[{id:'pc',name:'작업용 PC',kind:'local'}];
function Fixture(){const[visible,setVisible]=useState(true);const[,again]=useState(0);
useEffect(()=>{window.show=setVisible;window.drawApp=()=>again(n=>n+1)},[]);
return <PreviewProvider hosts={hosts} onFolder={()=>{}}><div style={{height:'100vh',display:'flex'}}><div style={{flex:1,minWidth:0,display:visible?'flex':'none'}}>
<TeamRoom id="${"${id}"}" visible={visible} hosts={[...hosts]} onError={m=>m&&window.failed.push(m)} onClosed={()=>{window.gone++}}/></div></div></PreviewProvider>}
${more}
createRoot(document.getElementById('root')).render(<ThemeProvider><Fixture/></ThemeProvider>);`.replace(
    "${id}",
    "shopsearch",
  );

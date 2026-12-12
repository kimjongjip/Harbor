import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { build } from "vite";
import { createServer } from "node:http";
import express from "express";
import react from "@vitejs/plugin-react";
import { _electron } from "playwright";

test(
  "a server terminal that could not be closed offers removing it from the list only, after saying why",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/close-terminal-ui-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    await writeFile(
      join(directory, "fixture.tsx"),
      `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import CloseTerminalDialog from'/src/client/CloseTerminalDialog';
window.closedKinds=[];window.errors=[];
const terminal=(id,persistent)=>({id,title:'Fixture '+id,persistent});
function Host(){const kind=new URLSearchParams(location.search).get('kind');const[open,setOpen]=useState(true);
return open?<CloseTerminalDialog terminal={terminal(kind,kind==='server')} onClose={()=>{window.closedKinds.push(kind);setOpen(false)}} onError={m=>window.errors.push(m)}/>:<p>closed</p>}
createRoot(document.getElementById('root')).render(<Host/>);`,
    );
    await writeFile(
      join(directory, "index.html"),
      '<html><body><div id="root"></div><script type="module" src="./fixture.tsx"></script></body></html>',
    );
    await build({
      configFile: false,
      root: directory,
      cacheDir: join(directory, "vite"),
      plugins: [react()],
      logLevel: "error",
      resolve: { alias: { "/src": resolve("src") } },
      build: { outDir: join(directory, "compiled") },
    });
    const requests: { id: string; body: unknown }[] = [];
    const serverApp = express();
    serverApp.use(express.json());
    serverApp.post("/api/terminals/:id/close", (req, res) => {
      requests.push({ id: req.params.id, body: req.body });
      if (req.body?.abandon) res.json({ ok: true });
      else
        res.status(500).json({
          error:
            "서버 작업 종료를 확인하지 못했습니다. 목록을 보존했습니다. SSH 연결을 복구한 뒤 다시 닫아 주세요.",
        });
    });
    serverApp.use(express.static(join(directory, "compiled")));
    const server = createServer(serverApp);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:900,height:800,webPreferences:{backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,sandbox:true}});w.loadURL(${JSON.stringify(url + "/?kind=server")});});app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    delete env.ELECTRON_RUN_AS_NODE;
    let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      app = await _electron.launch({ args: [main], env });
      const page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      const only = page.getByRole("button", { name: "목록에서만 지우기" });
      await page.getByRole("button", { name: "터미널 종료" }).waitFor();
      // Never offered before a real close has been tried.
      assert.equal(await only.count(), 0);
      await page.getByRole("button", { name: "터미널 종료" }).click();
      await page.getByRole("alert").getByText("목록을 보존했습니다").waitFor();
      await page.getByText("서버가 꺼져 있다면").waitFor();
      assert.deepEqual(await page.evaluate(() => (window as any).errors), []);
      assert.deepEqual(requests, [{ id: "server", body: {} }]);
      await only.click();
      await page.getByText("closed", { exact: true }).waitFor();
      assert.deepEqual(requests.at(-1), {
        id: "server",
        body: { abandon: true },
      });
      assert.deepEqual(await page.evaluate(() => (window as any).closedKinds), [
        "server",
      ]);

      // A local terminal's failure is reported as before, with no such choice.
      await page.goto(url + "/?kind=local");
      await page.getByRole("button", { name: "터미널 종료" }).click();
      await page.waitForFunction(() => (window as any).errors.length === 1);
      assert.equal(await only.count(), 0);
      assert.deepEqual(requests.at(-1), { id: "local", body: {} });
    } finally {
      await app?.close();
      await new Promise<void>((r) => server.close(() => r()));
      const rel = relative(root, directory);
      if (!rel || rel.startsWith("..")) throw new Error("unsafe cleanup");
      await rm(directory, { recursive: true, force: true });
    }
  },
);

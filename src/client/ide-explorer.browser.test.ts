import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { build } from "vite";
import { createServer } from "node:http";
import express from "express";
import react from "@vitejs/plugin-react";
import { _electron } from "playwright";

test(
  "the IDE path box suggests while typing and the explorer downloads and deletes with confirmation",
  { skip: process.platform !== "win32", timeout: 150000 },
  async () => {
    const root = resolve(".cache/ide-explorer-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    await writeFile(
      join(directory, "fixture.tsx"),
      `
import React from'react';import{createRoot}from'react-dom/client';
import IdeWorkspace from '/src/client/ide/IdeWorkspace';
import'/src/client/styles.css';import'/src/client/themes.css';
const base={terminalId:'fixture-terminal',hostId:'fixture-host',root:'/work',binding:'fixture-binding'};
const folders={'/work':[['lab','directory'],['lab-notes.md','file'],['readme.md','file']],'/work/lab':[['run.py','file'],['data','directory']],'/work/lab/data':[]};
window.downloads=[];window.deletes=[];window.reads=[];
const view=path=>({...base,path,parent:path==='/work'?null:path.slice(0,path.lastIndexOf('/'))||'/',truncated:false,
  entries:(folders[path]||[]).map(([name,kind])=>({name,kind,path:path+'/'+name,size:1,modifiedAt:0,mode:0}))});
const api={tree:async(_id,path='/work')=>{if(!folders[path])throw new Error('폴더가 없습니다.');return view(path)},
  read:async(_id,path)=>{window.reads.push(path);return{...base,path,content:'print(1)\\n',version:'1'}},save:async f=>f};
const remove=async(entry,hostId)=>{window.deletes.push([hostId,entry.path]);const parent=entry.path.slice(0,entry.path.lastIndexOf('/'));
  folders[parent]=folders[parent].filter(([name])=>parent+'/'+name!==entry.path)};
createRoot(document.getElementById('root')).render(<div style={{height:700}}><IdeWorkspace api={api} terminalId="fixture-terminal" hostId="fixture-host" hostLabel="Fixture"
  onDownload={(entry,hostId)=>window.downloads.push([hostId,entry.kind,entry.path])} onDelete={remove}/></div>);`,
    );
    await writeFile(
      join(directory, "index.html"),
      '<html data-theme="light"><body style="margin:0"><div id="root"></div><script type="module" src="./fixture.tsx"></script></body></html>',
    );
    await build({
      configFile: false,
      root: directory,
      cacheDir: join(directory, "vite"),
      plugins: [react()],
      logLevel: "error",
      resolve: { alias: { "/src": resolve("src") } },
      build: { outDir: join(directory, "compiled"), minify: false },
    });
    const fixtureApp = express();
    fixtureApp.use(express.static(join(directory, "compiled")));
    const server = createServer(fixtureApp);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = `http://127.0.0.1:${(server.address() as any).port}/`;
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:1280,height:850,webPreferences:{backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,sandbox:true}});w.loadURL(${JSON.stringify(address)});});app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([, value]) => value !== undefined),
    ) as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      app = await _electron.launch({ args: [main], env });
      const page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const tree = page.getByRole("tree", { name: "작업 폴더 파일" });
      await tree.getByRole("button", { name: "readme.md", exact: true }).waitFor();
      const box = page.getByRole("combobox", { name: "열 파일 경로" });
      const options = page.locator(".path-suggest-list").getByRole("option");
      const names = async () =>
        (await options.allInnerTexts()).map((text) => text.trim());
      // A bare name looks in the workspace root; a folder pick keeps browsing.
      await box.fill("la");
      await options.first().waitFor();
      assert.deepEqual(await names(), ["lab", "lab-notes.md"]);
      await options.getByText("lab", { exact: true }).click();
      assert.equal(await box.inputValue(), "/work/lab/");
      await options.getByText("run.py", { exact: true }).waitFor();
      assert.deepEqual(await names(), ["data", "run.py"]);
      await options.getByText("run.py", { exact: true }).click();
      for (let i = 0; i < 50; i++) {
        if ((await page.evaluate(() => (window as any).reads)).length) break;
        await page.waitForTimeout(100);
      }
      assert.deepEqual(await page.evaluate(() => (window as any).reads), ["/work/lab/run.py"]);
      // The explorer menu downloads files and folders (as an archive).
      await tree.getByRole("button", { name: "lab", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "폴더 압축 다운로드" }).click();
      await tree.getByRole("button", { name: "readme.md", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "다운로드" }).click();
      assert.deepEqual(await page.evaluate(() => (window as any).downloads), [
        ["fixture-host", "directory", "/work/lab"],
        ["fixture-host", "file", "/work/readme.md"],
      ]);
      // Delete needs the confirmation and rereads the folder.
      await tree.getByRole("button", { name: "readme.md", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "삭제" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("되돌릴 수 없습니다", { exact: false }).waitFor();
      await dialog.getByRole("button", { name: "취소" }).click();
      assert.deepEqual(await page.evaluate(() => (window as any).deletes), []);
      await tree.getByRole("button", { name: "readme.md", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "삭제" }).click();
      await dialog.getByRole("button", { name: "삭제" }).click();
      await tree.getByRole("button", { name: "readme.md", exact: true }).waitFor({ state: "detached" });
      assert.deepEqual(await page.evaluate(() => (window as any).deletes), [
        ["fixture-host", "/work/readme.md"],
      ]);
      // A nested delete rereads only its folder and keeps it expanded.
      await tree.getByRole("button", { name: "lab", exact: true }).click();
      await tree.getByRole("button", { name: "data", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "삭제" }).click();
      await dialog.getByText("폴더 안의 모든 파일과 하위 폴더도 함께 삭제됩니다.").waitFor();
      await dialog.getByRole("button", { name: "삭제" }).click();
      await tree.getByRole("button", { name: "data", exact: true }).waitFor({ state: "detached" });
      await tree.getByRole("button", { name: "run.py", exact: true }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      assert.ok(resolve(directory).startsWith(root + sep));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

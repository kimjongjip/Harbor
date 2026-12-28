import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join, posix } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

test(
  "an upload keeps running after its page or sidebar closes, shows in the tray meanwhile, and can be cancelled there",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/upload-jobs-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    // A synthetic server tree; no real host or file is touched.
    const tree: Record<string, string[]> = { "/home/user": ["notes.md"] };
    const started: string[] = [],
      completed: string[] = [],
      cancelled: string[] = [];
    const uploads = new Map<string, { path: string; name: string; size: number; received: number }>();
    // Chunks wait at this gate, so the test decides when an upload ends.
    let held = true;
    const gate = async () => {
      while (held) await new Promise((done) => setTimeout(done, 25));
    };
    await build({
      stdin: {
        contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import FilesBrowser from'./src/client/FilesBrowser';import DirectoryTree from'./src/client/DirectoryTree';import{DownloadTray}from'./src/client/DownloadTray';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/files.css';import'./src/client/workspace.css';
const host={id:'fixture',name:'Fixture',kind:'ssh',address:'example.invalid',port:22,username:'tester',defaultCwd:'/home/user',status:'ready'};
function Fixture(){const[page,setPage]=useState('files');const[side,setSide]=useState('other');
window.show=(p,s)=>{setPage(p);setSide(s);};
return <div style={{display:'flex',height:'100vh'}}>
 <aside style={{width:340,display:'flex',flexDirection:'column'}}>{side==='files'?<DirectoryTree host={host} initialPath="/home/user" onTerminal={()=>{}} onBrowse={()=>{}} onConnect={()=>{}}/>:<p>다른 사이드바</p>}</aside>
 <main style={{flex:1,minWidth:0,overflow:'auto'}}>{page==='files'?<FilesBrowser hosts={[host]} initialHostId="fixture" initialPath="/home/user" onTerminal={()=>{}} onConnect={()=>{}}/>:<p>다른 페이지</p>}</main>
 <DownloadTray/>
</div>;}
createRoot(document.getElementById('root')).render(<Fixture/>);`,
        resolveDir: process.cwd(),
        sourcefile: "upload-jobs-fixture.tsx",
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
    app.get("/api/hosts/fixture/files", (req, res) => {
      const path = String(req.query.path || "/home/user").replace(/(.)\/+$/, "$1");
      const names = tree[path];
      if (!names) {
        res.status(404).json({ error: "폴더가 없습니다." });
        return;
      }
      res.json({
        path,
        parent: posix.dirname(path),
        truncated: false,
        entries: names.map((name) => ({
          name,
          kind: "file",
          path: posix.join(path, name),
          size: 12,
          modifiedAt: 0,
          mode: 0,
        })),
      });
    });
    app.post("/api/hosts/fixture/files/uploads", express.json(), (req, res) => {
      const id = `upload-${uploads.size + 1}`;
      uploads.set(id, { ...req.body, received: 0 });
      started.push(req.body.name);
      res.json({ id, path: posix.join(req.body.path, req.body.name) });
    });
    app.put(
      "/api/uploads/:id",
      express.raw({ type: "application/octet-stream", limit: "16mb" }),
      async (req, res) => {
        const upload = uploads.get(req.params.id);
        if (!upload) {
          res.status(404).json({ error: "없는 업로드입니다." });
          return;
        }
        await gate();
        upload.received = Number(req.query.offset) + (req.body as Buffer).length;
        res.json({ received: upload.received });
      },
    );
    app.get("/api/uploads/:id", (req, res) => {
      const upload = uploads.get(req.params.id);
      if (upload) res.json({ received: upload.received });
      else res.status(404).json({ error: "없는 업로드입니다." });
    });
    app.post("/api/uploads/:id/complete", (req, res) => {
      const upload = uploads.get(req.params.id);
      if (!upload) {
        res.status(404).json({ error: "없는 업로드입니다." });
        return;
      }
      uploads.delete(req.params.id);
      completed.push(upload.name);
      tree[upload.path]?.push(upload.name);
      res.json({ path: posix.join(upload.path, upload.name), size: upload.size });
    });
    app.delete("/api/uploads/:id", (req, res) => {
      const upload = uploads.get(req.params.id);
      if (upload) cancelled.push(upload.name);
      uploads.delete(req.params.id);
      res.json({ ok: true });
    });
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
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{new BrowserWindow({show:false,width:1280,height:860,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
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
      const show = (main: "files" | "other", side: "files" | "other") =>
        page.evaluate(([p, s]) => (window as any).show(p, s), [main, side]);
      const files = (...names: string[]) =>
        names.map((name) => ({
          name,
          mimeType: "application/octet-stream",
          buffer: Buffer.alloc(48 * 1024, name.length),
        }));
      const tray = page.getByRole("region", { name: "파일 전송" });
      const until = async (check: () => boolean, what: string) => {
        const deadline = Date.now() + 10000;
        while (!check()) {
          if (Date.now() > deadline) throw new Error(`기다림 초과: ${what}`);
          await new Promise((done) => setTimeout(done, 25));
        }
      };

      // The files page starts an upload, then the user goes elsewhere.
      await page.locator(".files-page").getByText("notes.md").waitFor();
      await page.getByTestId("file-upload-input").setInputFiles(files("first.bin", "second.bin"));
      await until(() => started.includes("first.bin"), "첫 파일 시작");
      await page.locator(".upload-panel").getByText(/^업로드 중 \d\/2$/).waitFor();
      await show("other", "other");
      await page.getByText("다른 페이지").waitFor();
      // Off screen, the upload goes on and the tray shows it.
      const card = tray.locator(".download-card.is-upload");
      await card.getByText("2개 파일 올리기").waitFor();
      await card.getByText(/^1\/2 · first\.bin/).waitFor();
      // The first file's bytes are sent and wait for the server: half of all.
      await card.locator('[role="progressbar"][aria-valuenow="50"]').waitFor();
      await page.screenshot({ path: join(directory, "tray.png") });
      held = false;
      await until(() => completed.length === 2, "두 파일 완료");
      await card.getByText("2개 파일 업로드 완료").waitFor();
      assert.deepEqual(completed, ["first.bin", "second.bin"]);
      assert.equal(cancelled.length, 0);
      // Back on the page, the page shows the result and the tray card goes.
      await show("files", "other");
      await page
        .locator(".upload-panel")
        .getByText("업로드 완료 2/2", { exact: true })
        .waitFor();
      assert.equal(await tray.count(), 0);
      await page.locator(".file-table").getByText("second.bin").waitFor();
      await page.locator(".upload-panel").getByRole("button", { name: "업로드 결과 닫기" }).click();
      assert.equal(await page.locator(".upload-panel").count(), 0);

      // The sidebar explorer: switching the sidebar does not stop it either.
      held = true;
      await show("other", "files");
      await page.locator(".directory-tree").getByText("first.bin").waitFor();
      await page.getByLabel("탐색기 업로드 파일").setInputFiles(files("third.bin"));
      await until(() => started.includes("third.bin"), "탐색기 파일 시작");
      await show("other", "other");
      await tray.locator(".download-card.is-upload").getByText("third.bin", { exact: true }).waitFor();
      held = false;
      await until(() => completed.includes("third.bin"), "탐색기 파일 완료");
      await tray.getByText("1개 파일 업로드 완료").waitFor();
      await show("other", "files");
      await page.locator(".explorer-upload").getByText(/1개 파일 업로드 완료/).waitFor();
      assert.equal(await tray.count(), 0);
      await page.locator(".directory-tree").getByText("third.bin").waitFor();
      // A finished result stays until it is closed, here or in the tray.
      await page.locator(".explorer-upload").getByRole("button", { name: "업로드 결과 닫기" }).click();
      assert.equal(await page.locator(".explorer-upload").count(), 0);

      // Cancelling from the tray stops the transfer and removes its part file.
      held = true;
      await show("files", "other");
      await page.getByTestId("file-upload-input").setInputFiles(files("fourth.bin", "fifth.bin"));
      await until(() => started.includes("fourth.bin"), "넷째 파일 시작");
      await show("other", "other");
      await tray.getByRole("button", { name: "취소" }).click();
      await until(() => cancelled.includes("fourth.bin"), "넷째 파일 취소");
      await tray.getByText("업로드 취소 · 2개 중 0개 완료", { exact: true }).waitFor();
      assert.equal(started.includes("fifth.bin"), false);
      await tray.getByRole("button", { name: "2개 파일 올리기 알림 닫기" }).click();
      assert.equal(await tray.count(), 0);
      held = false;
      await page.screenshot({ path: join(directory, "uploads.png") });
      assert.deepEqual(errors, []);
    } finally {
      held = false;
      await desktop?.close();
      server.close();
    }
  },
);

import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve, join, sep, posix } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

type Item = { name: string; kind: "directory" | "file" };

test(
  "the address bar suggests matching entries while typing, and the menu downloads folders and deletes after confirmation",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/files-browser-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    // A synthetic server tree; no real host or file is touched.
    const tree: Record<string, Item[]> = {
      "/home/jongjip": [
        { name: "lab", kind: "directory" },
        { name: "lab2", kind: "directory" },
        { name: "my-lab", kind: "directory" },
        { name: ".lab-cache", kind: "directory" },
        { name: "labels.txt", kind: "file" },
        { name: "notes.md", kind: "file" },
      ],
      "/home/jongjip/lab": [
        { name: "data", kind: "directory" },
        { name: "run.py", kind: "file" },
      ],
      "/home/jongjip/lab2": [],
      "/home/jongjip/my-lab": [],
    };
    const listed: string[] = [],
      deleted: string[] = [],
      downloads: string[] = [];
    await build({
      stdin: {
        contents: `
import React from'react';import{createRoot}from'react-dom/client';import FilesBrowser from'./src/client/FilesBrowser';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/files.css';
const host={id:'fixture',name:'Fixture',kind:'ssh',address:'example.invalid',port:22,username:'tester',defaultCwd:'/home/jongjip'};
createRoot(document.getElementById('root')).render(<FilesBrowser hosts={[host]} initialHostId="fixture" initialPath="/home/jongjip" onTerminal={()=>{}} onConnect={()=>{}}/>);`,
        resolveDir: process.cwd(),
        sourcefile: "files-browser-fixture.tsx",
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
      const path = String(req.query.path || "/home/jongjip").replace(/(.)\/+$/, "$1");
      listed.push(path);
      const items = tree[path];
      if (!items) {
        res.status(404).json({ error: "폴더가 없습니다." });
        return;
      }
      res.json({
        path,
        parent: posix.dirname(path),
        truncated: false,
        entries: items.map((item) => ({
          ...item,
          path: posix.join(path, item.name),
          size: 12,
          modifiedAt: 0,
          mode: 0,
        })),
      });
    });
    app.post("/api/hosts/fixture/files/delete", express.json(), (req, res) => {
      const target = String(req.body.path);
      deleted.push(target);
      const parent = posix.dirname(target);
      tree[parent] = (tree[parent] || []).filter(
        (item) => posix.join(parent, item.name) !== target,
      );
      res.json({ path: target });
    });
    app.get("/api/hosts/fixture/files/download-folder", (req, res) => {
      downloads.push(String(req.query.path));
      res.attachment(posix.basename(String(req.query.path)) + ".tar.gz");
      res.end("archive");
    });
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow,session}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{session.defaultSession.on('will-download',(event)=>event.preventDefault());new BrowserWindow({show:false,width:1200,height:850,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const rows = page.locator(".file-row .file-name");
      await rows.getByText("notes.md", { exact: true }).waitFor();
      const address = page.getByRole("combobox", { name: "파일 경로" });
      const options = page.locator(".path-suggest-list").getByRole("option");
      const names = async () =>
        (await options.allInnerTexts()).map((text) => text.trim());
      // Part of a path lists that folder's matches: prefix first, then containing.
      await address.fill("/home/jongjip/la");
      await options.first().waitFor();
      assert.deepEqual(await names(), ["lab", "lab2", "labels.txt", "my-lab"]);
      await options.getByText("lab", { exact: true }).click();
      await rows.getByText("run.py", { exact: true }).waitFor();
      assert.equal(await address.inputValue(), "/home/jongjip/lab");
      assert.equal(await options.count(), 0);
      // A bare name looks in the folder on screen; Enter on a file selects it there.
      await address.fill("ru");
      await options.getByText("run.py", { exact: true }).waitFor();
      await address.press("ArrowDown");
      await address.press("Enter");
      await page
        .locator(".file-row.selected .file-name")
        .getByText("run.py", { exact: true })
        .waitFor();
      // Tab completes into a folder and keeps listing it.
      await address.fill("/home/jongjip/l");
      await options.first().waitFor();
      await address.press("Tab");
      assert.equal(await address.inputValue(), "/home/jongjip/lab/");
      await options.getByText("data", { exact: true }).waitFor();
      assert.deepEqual(await names(), ["data", "run.py"]);
      await address.press("Escape");
      assert.equal(await options.count(), 0);
      // Enter with nothing highlighted keeps the plain "go to path" behavior.
      await address.fill("/home/jongjip");
      await address.press("Enter");
      await rows.getByText("notes.md", { exact: true }).waitFor();
      // Folder download asks the host for one archive.
      await rows.getByText("lab2", { exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "폴더 압축 다운로드" }).click();
      for (let i = 0; i < 50 && !downloads.length; i++)
        await page.waitForTimeout(100);
      assert.deepEqual(downloads, ["/home/jongjip/lab2"]);
      // Delete only after the confirmation; cancel sends nothing.
      await rows.getByText("notes.md", { exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "삭제" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("되돌릴 수 없습니다", { exact: false }).waitFor();
      await dialog.getByRole("button", { name: "취소" }).click();
      await page.waitForTimeout(300);
      assert.deepEqual(deleted, []);
      await rows.getByText("notes.md", { exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "삭제" }).click();
      await dialog.getByRole("button", { name: "삭제" }).click();
      await rows.getByText("notes.md", { exact: true }).waitFor({ state: "detached" });
      assert.deepEqual(deleted, ["/home/jongjip/notes.md"]);
      // The Delete key on a folder row asks too, and names the contents.
      await page.locator(".file-row", { hasText: "my-lab" }).focus();
      await page.keyboard.press("Delete");
      await dialog.getByText("폴더 안의 모든 파일과 하위 폴더도 함께 삭제됩니다.").waitFor();
      await dialog.getByRole("button", { name: "취소" }).click();
      assert.deepEqual(deleted, ["/home/jongjip/notes.md"]);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      assert.ok(resolve(directory).startsWith(root + sep));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

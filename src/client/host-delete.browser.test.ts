import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { build } from "esbuild";
import express from "express";
import { _electron } from "playwright";

test(
  "server settings delete a registered server only after a second press and report a refusal",
  { skip: process.platform !== "win32", timeout: 60000 },
  async () => {
    const root = resolve(".cache/host-delete-browser-tests");
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, "run-"));
    const base = {
      kind: "ssh",
      address: "fixture.invalid",
      port: 22,
      username: "fixture",
      defaultCwd: "",
      codexPath: "codex",
      identityFile: "",
      mode: "auto",
      color: "#719ce0",
      status: "disconnected",
      models: [],
      createdAt: 1,
    };
    let hosts = [
      { ...base, id: "local", name: "이 컴퓨터", kind: "local" },
      { ...base, id: "first", name: "Fixture server" },
      { ...base, id: "second", name: "Fixture server" },
    ];
    const deletes: string[] = [];
    let refuse = true;
    await build({
      stdin: {
        contents: `import React,{useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';import HostManager from './src/client/HostManager';import {setToken} from './src/client/api';import './src/client/styles.css';import './src/client/themes.css';import './src/client/harbor.css';
setToken('fixture-only');
function Fixture(){const [hosts,setHosts]=useState([]);const [editorId,setEditorId]=useState(null);const [selected,setSelected]=useState('second');const [query,setQuery]=useState('');
useEffect(()=>{let live=true;const read=async()=>{const next=await (await fetch('/hosts')).json();if(live)setHosts(next)};read();const timer=setInterval(read,100);return()=>{live=false;clearInterval(timer)}},[]);
return <div data-selected={selected}><HostManager hosts={hosts} selectedId={selected} editorId={editorId} setEditorId={setEditorId} onSelect={setSelected} onConnect={()=>{}} onCreated={()=>{}} ready opening="" credentialStorageAvailable query={query} setQuery={setQuery}/></div>}
createRoot(document.getElementById('root')).render(<Fixture/>);`,
        resolveDir: process.cwd(),
        loader: "tsx",
        sourcefile: "host-delete-fixture.tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(dir, "fixture.js"),
      logLevel: "silent",
      external: ["/fonts/*"],
    });
    const app = express();
    app.use(express.json());
    app.get("/hosts", (_req, res) => res.json(hosts));
    app.delete("/api/hosts/:id", (req, res) => {
      assert.equal(req.headers["x-harbor-token"], "fixture-only");
      deletes.push(req.params.id);
      if (refuse) {
        res
          .status(400)
          .json({ error: "이 서버의 터미널 탭을 모두 닫은 뒤 삭제하세요." });
        return;
      }
      hosts = hosts.filter((host) => host.id !== req.params.id);
      res.json({ ok: true });
    });
    app.use("/api", (req, res) => {
      res.status(500).json({ error: `unexpected ${req.method} ${req.path}` });
    });
    app.use(express.static(dir));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${(server.address() as any).port}`;
    await writeFile(
      join(dir, "main.cjs"),
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(dir, "profile"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});w.loadURL(${JSON.stringify(origin)});});app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
      ),
    ) as Record<string, string>;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({
        args: [join(dir, "main.cjs"), "--force-device-scale-factor=1"],
        env,
      });
      const page = await desktop.firstWindow();
      const cards = page.locator(".host-profile-card");
      await page.waitForFunction(
        () => document.querySelectorAll(".host-profile-card").length === 3,
      );
      const editor = page.getByRole("complementary", { name: "서버 설정" });
      // The default server has no delete button.
      await page.getByRole("button", { name: "이 컴퓨터 설정" }).click();
      await editor.waitFor();
      assert.equal(
        await editor.getByRole("button", { name: /서버 삭제/ }).count(),
        0,
      );
      await editor.getByRole("button", { name: "서버 설정 닫기" }).click();
      await cards.nth(2).getByRole("button", { name: "Fixture server 설정" }).click();
      const remove = editor.getByRole("button", { name: /서버 삭제|한 번 더/ });
      await editor.getByText(/서버의\s*파일과 AI 대화는 그대로/).waitFor();
      // One press only asks; moving away cancels the ask.
      await remove.click();
      await editor.getByRole("button", { name: "한 번 더 누르면 삭제합니다" }).waitFor();
      assert.deepEqual(deletes, []);
      await editor.getByLabel("서버 이름").click();
      await editor.getByRole("button", { name: "서버 삭제" }).waitFor();
      await page.screenshot({ path: join(dir, "editor.png") });
      // A refusal is shown and nothing is removed.
      await remove.click();
      await remove.click();
      await editor
        .getByRole("alert")
        .getByText("이 서버의 터미널 탭을 모두 닫은 뒤 삭제하세요.")
        .waitFor();
      assert.deepEqual(deletes, ["second"]);
      assert.equal(await cards.count(), 3);
      await editor.getByRole("button", { name: "서버 삭제" }).waitFor();
      refuse = false;
      await remove.click();
      await page.screenshot({ path: join(dir, "confirm.png") });
      await remove.click();
      await editor.waitFor({ state: "hidden" });
      await page.waitForFunction(
        () => document.querySelectorAll(".host-profile-card").length === 2,
      );
      assert.deepEqual(deletes, ["second", "second"]);
      assert.deepEqual(
        await cards.locator("h2").allTextContents(),
        ["이 컴퓨터", "Fixture server"],
      );
      // The deleted server was selected; another one is selected instead.
      assert.equal(
        await page.locator("[data-selected]").getAttribute("data-selected"),
        "local",
      );
    } finally {
      await desktop?.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

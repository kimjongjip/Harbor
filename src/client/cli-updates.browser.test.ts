import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { build } from "esbuild";
import express from "express";
import { _electron, type Locator } from "playwright";
import type { CliUpdateView } from "../shared/cli-updates";

const inSight = (locator: Locator) =>
  locator.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const shown = document.elementFromPoint((left + right) / 2, bottom - 4);
    return top >= 0 && element.contains(shown);
  });

test(
  "this PC's card sets the nightly AI CLI updates, shows the last night and rolls back",
  { skip: process.platform !== "win32", timeout: 60000 },
  async () => {
    const root = resolve(".cache/cli-updates-browser-tests");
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
    const hosts = [
      { ...base, id: "local", name: "이 컴퓨터", kind: "local" },
      { ...base, id: "remote", name: "Fixture server" },
    ];
    const at = new Date(2026, 11, 20, 3, 10).getTime();
    let view: CliUpdateView = {
      settings: {
        enabled: true,
        startHour: 2,
        endHour: 6,
        kinds: { codex: true, claude: true, antigravity: true },
      },
      installs: [
        { kind: "codex", found: true, version: "0.179.0", method: "standalone", managed: true, previousVersion: "0.178.0" },
        { kind: "claude", found: true, version: "2.1.352", method: "npm", managed: true },
        { kind: "antigravity", found: true, version: "1.6.1", method: "self", managed: false },
      ],
      report: {
        night: "2026-12-19",
        events: [
          { at, kind: "codex", type: "updated", from: "0.178.0", to: "0.179.0" },
          { at: at + 60000, kind: "codex", type: "restarted", to: "0.179.0", terminalId: "t1", title: "Fixture tab" },
          { at: at + 120000, kind: "claude", type: "deferred", to: "2.1.352", terminalId: "t2", title: "Busy tab", detail: "보내지 않은 입력이라 다음 확인 때 다시 엽니다." },
        ],
      },
      running: false,
      active: true,
    };
    const saved: unknown[] = [];
    const rollbacks: string[] = [];
    const teamAtWork =
      "팀이 일하고 있어, 팀 화면에서 멈춤을 누르고 하던 차례가 끝나야 되돌릴 수 있습니다.";
    await build({
      stdin: {
        contents: `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import HostManager from './src/client/HostManager';import {setToken} from './src/client/api';import './src/client/styles.css';import './src/client/themes.css';import './src/client/harbor.css';
setToken('fixture-only');
const hosts=${JSON.stringify(hosts)};
function Fixture(){const [editorId,setEditorId]=useState(null);const [selected,setSelected]=useState('local');const [query,setQuery]=useState('');
return <HostManager hosts={hosts} selectedId={selected} editorId={editorId} setEditorId={setEditorId} onSelect={setSelected} onConnect={()=>{}} onCreated={()=>{}} ready opening="" credentialStorageAvailable query={query} setQuery={setQuery}/>}
createRoot(document.getElementById('root')).render(<Fixture/>);`,
        resolveDir: process.cwd(),
        loader: "tsx",
        sourcefile: "cli-updates-fixture.tsx",
      },
      bundle: true,
      format: "esm",
      outfile: join(dir, "fixture.js"),
      logLevel: "silent",
      external: ["/fonts/*"],
    });
    const app = express();
    app.use(express.json());
    app.get("/api/cli-updates", (req, res) => {
      assert.equal(req.headers["x-harbor-token"], "fixture-only");
      res.json(view);
    });
    app.put("/api/cli-updates", (req, res) => {
      saved.push(req.body);
      view = { ...view, settings: req.body };
      res.json(view);
    });
    app.post("/api/cli-updates/:kind/rollback", (req, res) => {
      rollbacks.push(req.params.kind);
      if (rollbacks.length === 1) {
        res.status(409).json({ error: teamAtWork });
        return;
      }
      view = {
        ...view,
        installs: view.installs.map((install) =>
          install.kind === "codex"
            ? { ...install, version: "0.178.0", previousVersion: undefined }
            : install,
        ),
      };
      res.json({ version: "0.178.0", view });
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
      await page.waitForFunction(
        () => document.querySelectorAll(".host-profile-card").length === 2,
      );
      // Only this PC's card offers it.
      const open = page.getByRole("button", { name: "AI CLI 자동 업데이트 설정" });
      assert.equal(await open.count(), 1);
      await open.click();
      const dialog = page.getByRole("dialog", { name: "AI CLI 자동 업데이트" });
      await dialog.getByText("0.179.0", { exact: true }).waitFor();
      // How each CLI is installed stands in its tooltip.
      await dialog.getByTitle("공식 설치 프로그램 · Harbor가 설치").waitFor();
      await dialog.getByTitle("npm 전역 설치 · Harbor가 설치").waitFor();
      await dialog.getByTitle("CLI가 스스로 업데이트 · 대화만 다시 열기").waitFor();
      await dialog.getByText("지난 결과 · 2026-12-19").click();
      await dialog.getByText(/"Fixture tab" 대화를 Codex 0\.179\.0 버전으로 다시 열었습니다/).waitFor();
      await dialog.getByText("보내지 않은 입력이라 다음 확인 때 다시 엽니다.").waitFor();
      await page.screenshot({ path: join(dir, "dialog.png") });
      await dialog.getByLabel("업데이트 시작 시각").selectOption("1");
      await dialog.getByRole("checkbox", { name: /Antigravity/ }).uncheck();
      await dialog.getByRole("button", { name: "설정 저장" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(saved, [
        {
          enabled: true,
          startHour: 1,
          endHour: 6,
          kinds: { codex: true, claude: true, antigravity: false },
        },
      ]);
      // Rolling back Codex to the version before Harbor's update.
      await open.click();
      const back = dialog.getByRole("button", { name: "0.178.0 버전으로 되돌리기" });
      await back.click();
      // Refused: the reason is in sight, also in a dialog taller than the window.
      const refused = dialog.getByRole("alert");
      await refused.waitFor();
      assert.equal(await refused.textContent(), teamAtWork);
      await page.screenshot({ path: join(dir, "refused.png") });
      assert.equal(await inSight(refused), true);
      await back.click();
      const done = dialog.getByText("Codex를 0.178.0 버전으로 되돌렸습니다.");
      await done.waitFor();
      assert.equal(await inSight(done), true);
      assert.deepEqual(rollbacks, ["codex", "codex"]);
      assert.equal(
        await dialog.getByRole("button", { name: /되돌리기/ }).count(),
        0,
      );
      assert.equal(await dialog.getByLabel("업데이트 시작 시각").inputValue(), "1");
      // Switched off, the hours and the CLIs wait.
      await dialog.getByRole("checkbox", { name: "밤사이 자동 업데이트 사용" }).uncheck();
      assert.equal(await dialog.getByLabel("업데이트 시작 시각").isDisabled(), true);
      assert.equal(await dialog.getByRole("checkbox", { name: /Codex/ }).isDisabled(), true);
    } finally {
      await desktop?.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

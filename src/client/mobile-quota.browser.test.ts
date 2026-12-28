import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { _electron } from "playwright";
import { mobileFixture, origin } from "../test/mobile-fixture";
import type { AccountQuota } from "../shared/host-insights";

test(
  "the session list shows this PC's Codex, Claude and Antigravity limits as tiles that open into every window",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const f = await mobileFixture();
    const calls: string[] = [];
    let agyReady = false,
      stale = false;
    const hour = 3600000;
    f.operations.quota = async (kind, refresh) => {
      calls.push(kind + (refresh ? ":refresh" : ""));
      const now = Date.now();
      const read = { updatedAt: stale ? now - 2.5 * hour : now, stale };
      if (kind === "accounts")
        return [
          {
            provider: "codex",
            plan: "pro",
            windows: [
              { label: "codex 5시간 한도", remaining: 72, resetsAt: now + 2 * hour + 13 * 60000 },
              { label: "codex 7일 한도", remaining: 41, resetsAt: now + 3 * 24 * hour },
            ],
            ...read,
          },
          {
            provider: "claude",
            windows: [
              { label: "7일 한도", remaining: 88, resetsAt: now + 5 * 24 * hour },
              { label: "7일 Fable 한도", remaining: 8, resetsAt: now + 5 * 24 * hour },
            ],
            ...read,
          },
        ] satisfies AccountQuota[];
      // The Antigravity screen is read slowly and may fail the first time.
      await new Promise((done) => setTimeout(done, 400));
      return [
        agyReady
          ? {
              provider: "antigravity",
              windows: [
                { label: "Gemini · 5시간", remaining: 65, resetsAt: now + 3 * hour },
                { label: "Claude · GPT · 7일", remaining: 20, resetsAt: now + 6 * 24 * hour },
              ],
              updatedAt: now,
            }
          : {
              provider: "antigravity",
              windows: [],
              updatedAt: now,
              error: "CLI의 /usage 한도를 확인할 수 없습니다.",
            },
      ];
    };
    const proxy = createServer((req, res) => {
      const upstream = request(
        f.url + req.url,
        {
          method: req.method,
          headers: {
            ...req.headers,
            host: new URL(origin).host,
            ...(req.headers.origin ? { origin } : {}),
          },
        },
        (response) => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.statusCode = 502;
        res.end();
      });
      req.pipe(upstream);
    });
    const sockets = new WebSocketServer({ noServer: true });
    proxy.on("upgrade", (req, socket, head) =>
      sockets.handleUpgrade(req, socket, head, (client) => {
        const remote = new WebSocket(f.url.replace("http:", "ws:") + "/mobile-ws", {
          headers: { host: new URL(origin).host, origin, cookie: req.headers.cookie || "" },
        });
        const pending: string[] = [];
        client.on("message", (data) => {
          if (remote.readyState === WebSocket.OPEN) remote.send(String(data));
          else pending.push(String(data));
        });
        remote.on("open", () => pending.forEach((data) => remote.send(data)));
        remote.on("message", (data) => {
          if (client.readyState === WebSocket.OPEN) client.send(String(data));
        });
        remote.on("close", (code) => client.close(code === 1006 ? 1011 : code));
        client.on("close", () => remote.close());
        remote.on("error", () => client.close());
        client.on("error", () => remote.close());
      }),
    );
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const port = (proxy.address() as { port: number }).port;
    const code = new URL(f.access.pairing().url).hash;
    const main = join(f.directory, "electron-quota.cjs");
    await writeFile(
      main,
      `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(f.directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:390,height:844,useContentSize:true,webPreferences:{backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});w.loadURL('http://127.0.0.1:${port}/mobile/${code}');});app.on('window-all-closed',()=>app.quit());`,
    );
    let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      app = await _electron.launch({ args: [main], env });
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.getByRole("button", { name: "이 기기 연결", exact: true }).click();
      const card = page.getByRole("region", { name: "AI 남은 한도" });
      const tile = (name: string) => card.locator(`.quota-tile[data-provider="${name}"]`);
      const caption = (name: string) => tile(name).locator(".quota-caption").textContent();
      // The window that runs out first stands for each CLI.
      await tile("codex").locator(".quota-percent").getByText("41").waitFor();
      assert.equal(await tile("codex").getAttribute("data-level"), "ok");
      assert.equal(await caption("codex"), "7일 · 3일 뒤");
      assert.equal(await tile("claude").locator(".quota-percent").textContent(), "8%");
      assert.equal(await tile("claude").getAttribute("data-level"), "critical");
      assert.equal(await caption("claude"), "Fable 5일 뒤");
      await tile("antigravity").locator(".quota-caption").getByText("확인 불가").waitFor();
      assert.equal(await tile("antigravity").getAttribute("data-level"), "unknown");
      // Values of just now say nothing of when they were read.
      assert.equal(await card.locator("header").innerText(), "AI 남은 한도");
      // A tap opens every window of that CLI with its reset time; a second tap closes it.
      await tile("codex").click();
      const detail = page.getByRole("region", { name: "Codex 한도 자세히" });
      const rows = detail.locator(".quota-row");
      assert.equal(await rows.count(), 2);
      assert.match((await rows.nth(0).textContent()) || "", /^5시간72%.*\d+:\d\d 초기화$/);
      assert.match((await rows.nth(1).textContent()) || "", /^7일41%\d+월 \d+일 \d+:\d\d 초기화$/);
      assert.equal(await tile("codex").getAttribute("aria-expanded"), "true");
      await tile("antigravity").click();
      await page
        .getByRole("region", { name: "Antigravity 한도 자세히" })
        .getByText("CLI의 /usage 한도를 확인할 수 없습니다.")
        .waitFor();
      assert.equal(await tile("codex").getAttribute("aria-expanded"), "false");
      // Refresh asks the host to read again, past its short-lived cache.
      agyReady = stale = true;
      await card.getByRole("button", { name: "한도 새로고침" }).click();
      await tile("antigravity").locator(".quota-percent").getByText("20").waitFor();
      assert.equal(await tile("antigravity").getAttribute("data-level"), "low");
      assert.equal(await caption("antigravity"), "Claude·GPT 6일 뒤");
      // What could not be read again says how old it is.
      await card.locator("header").getByText("2시간 전 확인").waitFor();
      assert.ok(calls.includes("accounts:refresh") && calls.includes("antigravity:refresh"), calls.join());
      const agyRows = page.getByRole("region", { name: "Antigravity 한도 자세히" }).locator(".quota-row");
      assert.equal(await agyRows.count(), 2);
      await mkdir(resolve(".cache/mobile-quota-review"), { recursive: true });
      await page.screenshot({ path: resolve(".cache/mobile-quota-review/390.png") });
      // Three tiles share one row and nothing spills, down to a 320px phone.
      for (const width of [390, 320]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 700), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        const layout = await page.evaluate(() => {
          const tiles = [...document.querySelectorAll<HTMLElement>(".quota-tile")];
          const page = document.querySelector<HTMLElement>("main.page")!;
          return {
            tops: tiles.map((t) => Math.round(t.getBoundingClientRect().top)),
            spill: tiles.flatMap((t) =>
              [...t.querySelectorAll<HTMLElement>(".quota-name,.quota-percent,.quota-caption")]
                .filter((e) => e.scrollWidth > e.clientWidth + 1)
                .map((e) => e.textContent),
            ),
            lines: tiles.map((t) =>
              Math.round(t.querySelector(".quota-caption")!.getBoundingClientRect().height / 16.2),
            ),
            overflow: page.scrollWidth - page.clientWidth,
            search: document.querySelector(".session-search")!.getBoundingClientRect().top,
            card: document.querySelector(".quota-card")!.getBoundingClientRect().bottom,
          };
        });
        assert.equal(new Set(layout.tops).size, 1, `${width}: one row ${layout.tops}`);
        assert.deepEqual(layout.spill, [], `${width}: clipped text`);
        assert.deepEqual(layout.lines, [1, 1, 1], `${width}: one line under each limit`);
        assert.ok(layout.overflow <= 0, `${width}: horizontal scroll ${layout.overflow}`);
        assert.ok(layout.search >= layout.card, `${width}: the search stays below the card`);
        await page.screenshot({ path: resolve(`.cache/mobile-quota-review/${width}-detail.png`) });
      }
      // Hidden while a session is open: no reads are made for the list.
      await page.getByRole("button", { name: /테스트 Codex/ }).click();
      await page.locator(".terminal-page").waitFor();
      assert.equal(await card.isVisible(), false);
      assert.deepEqual(errors, []);
    } finally {
      await app?.close().catch(() => undefined);
      await new Promise<void>((done) => proxy.close(() => done()));
      await f.close();
    }
  },
);

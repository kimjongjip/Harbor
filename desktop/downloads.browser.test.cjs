const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const net = require("node:net");
const { fork, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { _electron: electron } = require("playwright");

test(
  "the desktop app downloads a folder archive and a file, shows when each is done or why it failed, and uploads a file over 512MB in chunks",
  { skip: process.platform !== "win32", timeout: 240000 },
  async () => {
    const parent = path.resolve(".cache/download-tests");
    await fs.mkdir(parent, { recursive: true });
    const dir = await fs.mkdtemp(path.join(parent, "run-"));
    const work = path.join(dir, "work");
    const saved = path.join(dir, "saved");
    await fs.mkdir(path.join(work, "lab", "sub"), { recursive: true });
    await fs.mkdir(saved);
    await fs.writeFile(path.join(work, "lab", "a.txt"), "alpha\n");
    await fs.writeFile(path.join(work, "lab", "sub", "b.txt"), "beta\n");
    await fs.writeFile(path.join(work, "notes.txt"), "합성 메모\n".repeat(2000));
    const listener = net.createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = listener.address().port;
    await new Promise((resolve) => listener.close(resolve));
    const base = "http://127.0.0.1:" + port;
    const env = {
      ...process.env,
      HARBOR_PORT: String(port),
      HARBOR_AUTO_CONNECT: "0",
      HARBOR_DATA_DIR: path.join(dir, "data"),
      HARBOR_DESKTOP_PROFILE: path.join(dir, "profile"),
      HARBOR_DESKTOP_HIDDEN: "1",
      HARBOR_NODE: process.execPath,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    let app, backend, passed = false;
    const big = path.join(dir, "source", "big.bin");
    const sha = async (file) => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      return hash.digest("hex");
    };
    try {
      backend = fork(path.resolve("dist/server.mjs"), [], {
        env,
        windowsHide: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      let healthy = false;
      for (let i = 0; i < 80 && !healthy; i++) {
        healthy = await fetch(base + "/api/health")
          .then((r) => r.ok)
          .catch(() => false);
        if (!healthy) await new Promise((r) => setTimeout(r, 125));
      }
      assert.equal(healthy, true);
      app = await electron.launch({ args: [process.cwd()], env });
      // Save without the native dialog, into the test folder, and keep
      // "show in folder" from opening Explorer.
      await app.evaluate(({ session, shell }, folder) => {
        session.defaultSession.on("will-download", (_event, item) =>
          item.setSavePath(folder + "\\" + item.getFilename()),
        );
        globalThis.__shown = [];
        shell.showItemInFolder = (file) => globalThis.__shown.push(file);
      }, saved);
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.locator(".terminal-tabs").waitFor();
      // Startup selects the first terminal, which switches the sidebar
      // back to servers and resets the explorer; the local host's status
      // also resets it. Open the explorer again until the test folder stays.
      const explorer = page.getByLabel("탐색할 서버");
      const settled = () =>
        page.waitForFunction(
          () =>
            document.querySelector('[aria-label="탐색할 서버"]')?.value === "local" &&
            !document.querySelector('[aria-label="탐색기 새로고침"] .spin'),
        );
      const address = page.getByLabel("탐색기 폴더 경로");
      const row = (name) =>
        page.locator(".directory-row", { hasText: new RegExp(`^\\s*${name}\\s*$`) }).first();
      for (let attempt = 0; ; attempt++) {
        assert.ok(attempt < 5, "the explorer keeps leaving the test folder");
        if (!(await explorer.count()))
          await page.getByRole("button", { name: "파일", exact: true }).click();
        await settled();
        await address.fill(work);
        await address.press("Escape");
        await page.locator("form.explorer-path").evaluate((form) => form.requestSubmit());
        if (!(await row("lab").waitFor({ timeout: 5000 }).then(() => true, () => false))) continue;
        await page.waitForTimeout(1500);
        if (await row("lab").count()) break;
      }
      await settled();

      // A folder: an archive made by this computer's tar, saved as .zip.
      await row("lab").click({ button: "right" });
      await page.getByRole("menuitem", { name: "폴더 압축 다운로드" }).click();
      const tray = page.getByRole("region", { name: "파일 전송" });
      const folderCard = tray.locator(".download-card").first();
      await tray.locator('.download-card[data-state="completed"]').first().waitFor();
      assert.match(await folderCard.innerText(), /lab\.zip[\s\S]*다운로드 완료/);
      assert.match(await folderCard.locator(".download-card-path").innerText(), /saved\\lab\.zip$/);
      const listing = execFileSync(
        path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"),
        ["-tf", path.join(saved, "lab.zip")],
        { encoding: "utf8" },
      );
      assert.match(listing, /lab\/a\.txt/);
      assert.match(listing, /lab\/sub\/b\.txt/);
      await folderCard.getByRole("button", { name: "폴더에서 보기" }).click();
      await page.waitForFunction(() => true);
      assert.deepEqual(await app.evaluate(() => globalThis.__shown), [path.join(saved, "lab.zip")]);

      // A file from the same menu.
      await row("notes.txt").click({ button: "right" });
      await page.getByRole("menuitem", { name: "다운로드", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll('.download-card[data-state="completed"]').length === 2,
      );
      const fileCard = tray.locator(".download-card").nth(1);
      assert.match(await fileCard.innerText(), /notes\.txt[\s\S]*다운로드 완료/);
      assert.equal(
        await fs.readFile(path.join(saved, "notes.txt"), "utf8"),
        "합성 메모\n".repeat(2000),
      );

      // A refused request is not saved as a file: the card says why and
      // offers to try again.
      const { token } = await (await fetch(base + "/api/bootstrap")).json();
      await page.evaluate(([file, token]) => {
        const link = document.createElement("a");
        link.href = `/api/hosts/local/files/download-folder?${new URLSearchParams({ path: file, token })}`;
        link.download = "";
        document.body.appendChild(link);
        link.click();
        link.remove();
      }, [path.join(work, "notes.txt"), token]);
      const failed = tray.locator('.download-card[data-state="failed"]');
      await failed.waitFor();
      assert.match(await failed.innerText(), /^notes\.txt\n폴더를 선택해 내려받으세요/);
      assert.deepEqual((await fs.readdir(saved)).sort(), ["lab.zip", "notes.txt"]);

      // Cards stay until closed.
      await fileCard.getByRole("button", { name: "notes.txt 알림 닫기" }).click();
      assert.equal(await tray.locator(".download-card").count(), 2);
      await page.screenshot({ path: path.join(dir, "tray.png") });

      // A file over the old 512MB limit, uploaded from the explorer. One
      // chunk's connection is dropped; the upload resumes from what the
      // server confirmed.
      await fs.mkdir(path.dirname(big));
      const size = 600 * 1024 * 1024 + 123;
      const handle = await fs.open(big, "w");
      await handle.truncate(size);
      for (const at of [0, 5 * 1024 * 1024, 300 * 1024 * 1024, size - 4096])
        await handle.write(Buffer.from(`synthetic marker at ${at}`), 0, undefined, at);
      await handle.close();
      const chunks = [];
      const chunkUrl = /\/api\/uploads\/[^/?]+\?offset=/;
      const drop = async (route) => {
        chunks.push(new URL(route.request().url()).searchParams.get("offset"));
        if (chunks.length === 2) {
          await route.abort("connectionreset");
          await page.unroute(chunkUrl, drop);
        } else await route.continue();
      };
      await page.route(chunkUrl, drop);
      await page.getByLabel("탐색기 업로드 파일").setInputFiles(big);
      await page.getByText(/1개 파일 업로드 완료/).waitFor({ timeout: 180000 });
      assert.equal(chunks.length, 2, "the dropped chunk was sent again without interception");
      const uploaded = path.join(work, "big.bin");
      assert.equal((await fs.stat(uploaded)).size, size);
      assert.equal(await sha(uploaded), await sha(big));
      assert.ok(!(await fs.readdir(work)).some((name) => name.endsWith(".part")));
      await row("big.bin").waitFor();
      assert.deepEqual(errors, []);
      passed = true;
    } finally {
      await app?.close().catch(() => {});
      backend?.kill();
      // Do not keep 1.2GB of synthetic data; keep the rest (screenshots,
      // profile) only when the test failed.
      await fs.rm(big, { force: true }).catch(() => {});
      await fs.rm(path.join(work, "big.bin"), { force: true }).catch(() => {});
      if (passed)
        await fs
          .rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
          .catch(() => {});
    }
  },
);

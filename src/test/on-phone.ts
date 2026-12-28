import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { _electron, type Page } from "playwright";
import { mobileFixture, origin } from "./mobile-fixture";

export type PhoneFixture = Awaited<ReturnType<typeof mobileFixture>>;

/** The phone's app at the size of a phone, paired and in a session of Codex. */
export async function onPhone(
  prepare: (f: PhoneFixture) => void,
  run: (page: Page, f: PhoneFixture) => Promise<void>,
) {
  const f = await mobileFixture();
  const [own] = f.state.requests;
  prepare(f);
  // The fixture's own question is there only for a test that takes it over.
  if (f.state.requests[0] === own) f.state.requests = [];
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
  const main = join(f.directory, "electron-phone.cjs");
  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(f.directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:390,height:844,useContentSize:true,webPreferences:{offscreen:true,backgroundThrottling:false,spellcheck:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});w.loadURL('http://127.0.0.1:${port}/mobile/${code}');});app.on('window-all-closed',()=>app.quit());`,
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
    await page.getByRole("button", { name: /테스트 Codex/ }).click();
    await page.waitForFunction(
      () => document.querySelector("[role=status]")?.textContent === "연결됨",
    );
    await run(page, f);
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    sockets.close();
    proxy.closeAllConnections();
    await new Promise<void>((done) => proxy.close(() => done()));
    await f.close();
  }
}

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { DesktopDownloads } = require("./downloads.cjs");

const origin = "http://127.0.0.1:4100";
const page = origin + "/";
const folderUrl = `${origin}/api/hosts/local/files/download-folder?path=C%3A%2Flab&token=t`;
const wordUrl = `${origin}/api/journal-files/documents/6f0c?token=t`;

function fixture() {
  let now = 1000;
  const sent = [];
  const timers = [];
  const bars = [];
  const contents = {
    id: 7,
    url: page,
    getURL() {
      return this.url;
    },
    isDestroyed: () => false,
    send: (channel, value) => sent.push({ channel, ...value }),
  };
  const downloads = new DesktopDownloads({
    origin,
    isAppPage: (value) => value === page,
    directory: () => "C:\\Users\\me\\Downloads",
    progress: (_contents, value) => bars.push(value),
    now: () => now,
    later: (fn, ms) => timers.push({ fn, ms }),
  });
  const item = (url, name, total = 0) => {
    const it = new EventEmitter();
    Object.assign(it, {
      received: 0,
      savePath: "",
      cancelled: false,
      resumable: false,
      state: "progressing",
      resumed: 0,
      canResume: () => it.resumable,
      getState: () => it.state,
      resume() {
        it.resumed++;
        it.state = "progressing";
      },
      getURL: () => url,
      getURLChain: () => [url],
      getFilename: () => name,
      getTotalBytes: () => total,
      getReceivedBytes: () => it.received,
      getSavePath: () => it.savePath,
      setSaveDialogOptions: (options) => (it.dialog = options),
      cancel() {
        it.cancelled = true;
        it.emit("done", {}, "cancelled");
      },
    });
    return it;
  };
  const event = () => ({
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  });
  return {
    downloads,
    contents,
    sent,
    bars,
    timers,
    item,
    event,
    tick: (ms) => (now += ms),
  };
}

test("a folder archive is followed from the save dialog to the saved file", () => {
  const f = fixture();
  const it = f.item(folderUrl, "lab.zip");
  const e = f.event();
  const entry = f.downloads.start(e, it, f.contents);
  assert.equal(e.prevented, false, "the folder route is one of the app's downloads");
  assert.equal(it.dialog.defaultPath, "C:\\Users\\me\\Downloads\\lab.zip");
  assert.deepEqual(f.sent.at(-1), {
    channel: "harbor:download",
    id: entry.id,
    url: folderUrl,
    name: "lab.zip",
    state: "choosing",
    received: 0,
    total: 0,
  });
  // Saving: the size is unknown while the server streams the archive.
  it.savePath = "D:\\받은 파일\\lab (1).zip";
  it.received = 4096;
  f.tick(300);
  it.emit("updated", {}, "progressing");
  assert.equal(f.sent.at(-1).state, "progressing");
  assert.equal(f.sent.at(-1).name, "lab (1).zip");
  assert.equal(f.bars.at(-1), 2, "an unknown size shows an indeterminate taskbar bar");
  // Updates closer than the interval are not sent.
  const count = f.sent.length;
  it.received = 8192;
  f.tick(50);
  it.emit("updated", {}, "progressing");
  assert.equal(f.sent.length, count);
  it.received = 9000;
  it.emit("done", {}, "completed");
  assert.deepEqual(f.sent.at(-1), {
    channel: "harbor:download",
    id: entry.id,
    url: folderUrl,
    name: "lab (1).zip",
    state: "completed",
    received: 9000,
    total: 0,
    savePath: "D:\\받은 파일\\lab (1).zip",
  });
  assert.equal(f.bars.at(-1), -1, "the taskbar bar goes away when nothing runs");
  assert.equal(f.downloads.saved(7, entry.id), "D:\\받은 파일\\lab (1).zip");
  assert.equal(f.downloads.saved(8, entry.id), undefined, "only the page that started it");
  assert.equal(f.downloads.cancel(7, entry.id), false, "a finished download cannot be cancelled");
});

test("a page of the journal is saved as a Word document like a file", () => {
  const f = fixture();
  const it = f.item(wordUrl, "2026-12-22 일지.docx", 80);
  f.downloads.start(f.event(), it, f.contents);
  assert.match(it.dialog?.defaultPath || it.savePath, /2026-12-22 일지\.docx$/);
  assert.equal(it.cancelled, false);
  const other = f.item(`${origin}/api/journal-files/images/a.png`, "a.png", 80);
  f.downloads.start(f.event(), other, f.contents);
  assert.equal(other.dialog, undefined, "only the documents are the app's downloads");
});

test("a refused download is not saved and reports the server's reason", () => {
  const f = fixture();
  f.downloads.headers({
    url: folderUrl,
    statusCode: 400,
    responseHeaders: {
      "X-Harbor-Error": [encodeURIComponent("최상위 폴더와 홈 폴더는 삭제하거나 내려받을 수 없습니다.")],
    },
  });
  // Another app request's error is not a download.
  f.downloads.headers({ url: origin + "/api/terminals", statusCode: 500, responseHeaders: {} });
  const it = f.item(folderUrl, "download-folder.json", 80);
  const e = f.event();
  f.downloads.start(e, it, f.contents);
  assert.equal(e.prevented, true);
  assert.equal(it.dialog, undefined, "no save dialog for an error");
  assert.equal(f.sent.at(-1).state, "failed");
  assert.equal(f.sent.at(-1).error, "최상위 폴더와 홈 폴더는 삭제하거나 내려받을 수 없습니다.");
  // Without the header the status still explains it; the refusal is used once.
  f.downloads.headers({ url: folderUrl + "&x=1", statusCode: 403, responseHeaders: {} });
  f.downloads.start(f.event(), f.item(folderUrl + "&x=1", "x.json"), f.contents);
  assert.match(f.sent.at(-1).error, /HTTP 403/);
  const again = f.event();
  f.downloads.start(again, f.item(folderUrl, "lab.zip"), f.contents);
  assert.equal(again.prevented, false);
  assert.equal(f.sent.at(-1).state, "choosing");
});

test("a cut connection fails the download instead of leaving it pending", () => {
  const f = fixture();
  const it = f.item(folderUrl, "lab.tar.gz");
  const entry = f.downloads.start(f.event(), it, f.contents);
  it.savePath = "C:\\Users\\me\\Downloads\\lab.tar.gz";
  it.received = 100;
  it.emit("updated", {}, "interrupted");
  assert.equal(it.cancelled, true, "Chromium keeps an interrupted download open until cancelled");
  assert.equal(f.sent.at(-1).state, "failed");
  assert.match(f.sent.at(-1).error, /연결이 끊겨/);
  assert.equal(f.downloads.saved(7, entry.id), undefined);
});

test("the user can cancel a running download, and other pages and addresses are left alone", () => {
  const f = fixture();
  const it = f.item(folderUrl, "lab.zip", 100);
  const entry = f.downloads.start(f.event(), it, f.contents);
  assert.equal(f.downloads.cancel(8, entry.id), false);
  assert.equal(f.downloads.cancel(7, entry.id), true);
  assert.equal(f.sent.at(-1).state, "cancelled");
  for (const [url, contents] of [
    ["https://example.com/a.zip", f.contents],
    [`${origin}/api/terminals`, f.contents],
    [folderUrl, { ...f.contents, getURL: () => origin + "/elsewhere" }],
    [folderUrl, undefined],
  ]) {
    const e = f.event();
    assert.equal(f.downloads.start(e, f.item(url, "x"), contents), undefined);
    assert.equal(e.prevented, true, url);
  }
});

test("the taskbar bar covers every running download of the window", () => {
  const f = fixture();
  const a = f.item(folderUrl, "a.bin", 100);
  const b = f.item(folderUrl + "&b=1", "b.bin", 300);
  f.downloads.start(f.event(), a, f.contents);
  f.downloads.start(f.event(), b, f.contents);
  a.savePath = "C:\\a.bin";
  b.savePath = "C:\\b.bin";
  a.received = 100;
  b.received = 100;
  f.tick(500);
  a.emit("updated", {}, "progressing");
  f.tick(500);
  b.emit("updated", {}, "progressing");
  assert.equal(f.bars.at(-1), 0.5);
});

const fileUrl = `${origin}/api/hosts/local/files/download?path=C%3A%2Flab%2Fbig.bin&token=t`;

test("a dropped file download continues where it stopped, and fails after repeated drops", () => {
  const f = fixture();
  const it = f.item(fileUrl, "big.bin", 1000);
  const entry = f.downloads.start(f.event(), it, f.contents);
  it.savePath = "C:\\Users\\me\\Downloads\\big.bin";
  it.received = 400;
  it.resumable = true;
  const drop = () => {
    it.state = "interrupted";
    it.emit("updated", {}, "interrupted");
  };
  drop();
  assert.equal(it.cancelled, false);
  assert.deepEqual(
    [f.sent.at(-1).state, f.sent.at(-1).resuming, f.sent.at(-1).received],
    ["progressing", 1, 400],
  );
  assert.equal(f.timers.at(-1).ms, 1000);
  f.timers.at(-1).fn();
  assert.equal(it.resumed, 1);
  // Bytes arrive again: the next drop starts counting from one.
  it.received = 600;
  f.tick(1000);
  it.emit("updated", {}, "progressing");
  assert.equal(f.sent.at(-1).resuming, undefined);
  drop();
  assert.equal(f.sent.at(-1).resuming, 1);
  f.timers.at(-1).fn();
  // Five drops in a row without progress end it.
  for (let i = 2; i <= 5; i++) {
    drop();
    assert.equal(f.sent.at(-1).resuming, i);
    assert.equal(f.timers.at(-1).ms, 1000 * 2 ** (i - 1));
    f.timers.at(-1).fn();
  }
  assert.equal(it.resumed, 6);
  drop();
  assert.equal(it.cancelled, true);
  assert.equal(f.sent.at(-1).state, "failed");
  assert.match(f.sent.at(-1).error, /연결이 끊겨/);
  // A resume that the user cancelled meanwhile is not started.
  const g = fixture();
  const other = g.item(fileUrl, "big.bin", 1000);
  g.downloads.start(g.event(), other, g.contents);
  other.resumable = true;
  other.state = "interrupted";
  other.emit("updated", {}, "interrupted");
  other.state = "cancelled";
  g.timers.at(-1).fn();
  assert.equal(other.resumed, 0);
  assert.ok(entry);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { Readable } from "node:stream";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import ssh2, { type Connection } from "ssh2";
import { Files, UPLOAD_CHUNK_BYTES } from "./files.js";
import type { HostConfig } from "../shared/types.js";
const { Server, Client, utils } = ssh2;

async function folder(t: any, name: string) {
  const parent = resolve(".cache/file-tests");
  await fs.mkdir(parent, { recursive: true });
  const dir = await fs.mkdtemp(join(parent, `${name}-`));
  t.after(async () => {
    if (resolve(dir).startsWith(parent + sep))
      await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

const body = (bytes: Buffer) => Readable.from([bytes]);
/** A request whose connection drops after `after` bytes. */
const dropped = (bytes: Buffer, after: number) =>
  Readable.from(
    (async function* () {
      yield bytes.subarray(0, after);
      throw new Error("connection reset");
    })(),
  );
const status = (error: unknown) => (error as { status?: number }).status;

test("a chunked upload of any size resumes after a dropped chunk and never overwrites", async (t) => {
  const dir = await folder(t, "chunked");
  const host = { id: "local", kind: "local", defaultCwd: dir } as HostConfig;
  const files = new Files(() => undefined);
  t.after(() => files.shutdown());
  const data = randomBytes(3 * 1024 * 1024 + 17);
  const owner = "app:host";

  const started = await files.startUpload(host, dir, "자료 big.bin", data.length, {
    owner,
  });
  assert.equal(started.path, join(dir, "자료 big.bin"));
  assert.equal(started.received, 0);
  // Only a hidden partial file exists until the upload completes.
  assert.deepEqual(await fs.readdir(dir), [`.harbor-upload-${started.id}.part`]);

  const mb = 1024 * 1024;
  assert.deepEqual(
    await files.writeUpload(host, started.id, owner, 0, body(data.subarray(0, mb))),
    { id: started.id, size: data.length, received: mb },
  );
  // A chunk at the wrong offset is refused with the confirmed one.
  await assert.rejects(
    files.writeUpload(host, started.id, owner, 0, body(data.subarray(0, mb))),
    (e) => status(e) === 409 && /1048576바이트까지/.test((e as Error).message),
  );
  // Another device, or another phone terminal, cannot continue it.
  await assert.rejects(
    files.writeUpload(host, started.id, "app:other", mb, body(data.subarray(mb))),
    (e) => status(e) === 404,
  );
  // The connection drops in the middle of a chunk: nothing is confirmed.
  await assert.rejects(
    files.writeUpload(host, started.id, owner, mb, dropped(data.subarray(mb, 2 * mb), 4096)),
    /connection reset/,
  );
  assert.equal(files.uploadStatus(host, started.id, owner).received, mb);
  // Completing early is refused.
  await assert.rejects(files.finishUpload(host, started.id, owner), (e) => status(e) === 409);
  // The same chunk is sent again, then the rest.
  await files.writeUpload(host, started.id, owner, mb, body(data.subarray(mb, 2 * mb)));
  // More than the declared size is refused and does not move the offset.
  await assert.rejects(
    files.writeUpload(
      host,
      started.id,
      owner,
      2 * mb,
      body(Buffer.concat([data.subarray(2 * mb), Buffer.alloc(1)])),
    ),
    (e) => status(e) === 413,
  );
  assert.equal(files.uploadStatus(host, started.id, owner).received, 2 * mb);
  await files.writeUpload(host, started.id, owner, 2 * mb, body(data.subarray(2 * mb)));
  assert.deepEqual(await files.finishUpload(host, started.id, owner), {
    path: join(dir, "자료 big.bin"),
    size: data.length,
  });
  assert.deepEqual(await fs.readFile(join(dir, "자료 big.bin")), data);
  assert.deepEqual(await fs.readdir(dir), ["자료 big.bin"]);
  // The upload is gone once complete.
  assert.throws(() => files.uploadStatus(host, started.id, owner), (e) => status(e) === 404);

  // An existing name is refused before anything is sent…
  await assert.rejects(
    files.startUpload(host, dir, "자료 big.bin", 1, { owner }),
    /같은 이름/,
  );
  // …and a file that appears during the upload is not overwritten.
  const late = await files.startUpload(host, dir, "late.txt", 3, { owner });
  await files.writeUpload(host, late.id, owner, 0, body(Buffer.from("new")));
  await fs.writeFile(join(dir, "late.txt"), "theirs");
  await assert.rejects(files.finishUpload(host, late.id, owner), /올리는 동안/);
  assert.equal(await fs.readFile(join(dir, "late.txt"), "utf8"), "theirs");
  assert.deepEqual((await fs.readdir(dir)).sort(), ["late.txt", "자료 big.bin"]);

  // An empty file needs no chunks.
  const empty = await files.startUpload(host, dir, "empty.txt", 0, { owner });
  await files.finishUpload(host, empty.id, owner);
  assert.equal((await fs.stat(join(dir, "empty.txt"))).size, 0);

  // Cancelling removes only the partial file, and only for its owner.
  const cancelled = await files.startUpload(host, dir, "cancel.bin", 10, { owner });
  await files.writeUpload(host, cancelled.id, owner, 0, body(Buffer.alloc(4)));
  await files.cancelUpload(host, cancelled.id, "app:other");
  assert.ok((await fs.readdir(dir)).includes(`.harbor-upload-${cancelled.id}.part`));
  await files.cancelUpload(host, cancelled.id, owner);
  assert.deepEqual((await fs.readdir(dir)).sort(), ["empty.txt", "late.txt", "자료 big.bin"]);

  // An abandoned upload is dropped with its partial file.
  const idle = await files.startUpload(host, dir, "idle.bin", 10, { owner });
  files.sweepUploads(() => host, Date.now() + 5 * 60 * 60 * 1000);
  assert.equal(files.uploadStatus(host, idle.id, owner).received, 0);
  files.sweepUploads(() => host, Date.now() + 7 * 60 * 60 * 1000);
  await new Promise((r) => setTimeout(r, 50));
  assert.throws(() => files.uploadStatus(host, idle.id, owner), (e) => status(e) === 404);
  assert.ok(!(await fs.readdir(dir)).some((name) => name.endsWith(".part")));

  // One request may not carry more than a chunk.
  const size = UPLOAD_CHUNK_BYTES + 1;
  const huge = await files.startUpload(host, dir, "huge.bin", size, { owner });
  await assert.rejects(
    files.writeUpload(
      host,
      huge.id,
      owner,
      0,
      Readable.from(
        (function* () {
          for (let sent = 0; sent < size; sent += 1024 * 1024)
            yield Buffer.alloc(Math.min(1024 * 1024, size - sent));
        })(),
      ),
    ),
    (e) => status(e) === 413,
  );
  await files.cancelUpload(host, huge.id, owner);
});

test("chunked uploads over SFTP write at the confirmed offset and rename without overwriting", { timeout: 60000 }, async (t) => {
  const directory = await folder(t, "chunked-sftp");
  const local = (remote: string) => {
    const value = resolve(directory, ...remote.split("/").filter(Boolean));
    assert.ok(value === directory || value.startsWith(directory + sep));
    return value;
  };
  await fs.mkdir(local("/home/tester/up"), { recursive: true });
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs1", format: "pem" });
  const handles = new Map<string, fs.FileHandle>(),
    peers = new Set<Connection>(),
    opened: string[] = [];
  let next = 0;
  const server = new Server({ hostKeys: [privateKey] }, (peer) => {
    peers.add(peer);
    peer.on("error", () => {});
    peer.on("close", () => peers.delete(peer));
    peer.on("authentication", (context) => context.accept());
    peer.on("session", (accept) => {
      accept().on("sftp", (accept) => {
        const sftp = accept();
        const code = utils.sftp.STATUS_CODE;
        const wrap = (id: number, fn: () => Promise<void>) =>
          void fn().catch((e) =>
            sftp.status(id, e.code === "ENOENT" ? code.NO_SUCH_FILE : code.FAILURE),
          );
        const attrs = (stat: Awaited<ReturnType<typeof fs.stat>>) => ({
          mode: Number(stat.mode),
          uid: 1000,
          gid: 1000,
          size: Number(stat.size),
          atime: Math.floor(Number(stat.atimeMs) / 1000),
          mtime: Math.floor(Number(stat.mtimeMs) / 1000),
        });
        sftp.on("LSTAT", (id, name) =>
          wrap(id, async () => void sftp.attrs(id, attrs(await fs.lstat(local(name))))),
        );
        sftp.on("STAT", (id, name) =>
          wrap(id, async () => void sftp.attrs(id, attrs(await fs.stat(local(name))))),
        );
        sftp.on("OPEN", (id, name, flags) =>
          wrap(id, async () => {
            const mode = utils.sftp.flagsToString(flags)!;
            opened.push(`${mode} ${name}`);
            const handle = Buffer.from(String(++next));
            handles.set(handle.toString(), await fs.open(local(name), mode));
            sftp.handle(id, handle);
          }),
        );
        sftp.on("WRITE", (id, handle, offset, data) =>
          wrap(id, async () => {
            await handles.get(handle.toString())!.write(data, 0, data.length, offset);
            sftp.status(id, code.OK);
          }),
        );
        sftp.on("CLOSE", (id, handle) =>
          wrap(id, async () => {
            await handles.get(handle.toString())!.close();
            handles.delete(handle.toString());
            sftp.status(id, code.OK);
          }),
        );
        // Like OpenSSH: link, then unlink, so a rename never replaces a file.
        sftp.on("RENAME", (id, from, to) =>
          wrap(id, async () => {
            await fs.link(local(from), local(to));
            await fs.unlink(local(from));
            sftp.status(id, code.OK);
          }),
        );
        sftp.on("REMOVE", (id, name) =>
          wrap(id, async () => {
            await fs.unlink(local(name));
            sftp.status(id, code.OK);
          }),
        );
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const connection = new Client();
  connection.on("error", () => {});
  const files = new Files(() => undefined);
  t.after(async () => {
    files.shutdown();
    connection.end();
    for (const peer of peers) peer.end();
    for (const handle of handles.values()) await handle.close().catch(() => {});
    await new Promise<void>((done) => server.close(() => done()));
  });
  connection.connect({
    host: "127.0.0.1",
    port: (server.address() as any).port,
    username: "fixture",
  });
  await once(connection, "ready");
  const sftp = await new Promise<any>((done, fail) =>
    connection.sftp((e, value) => (e ? fail(e) : done(value))),
  );
  (files as any).connections.set("fixture", { connection, sftp });
  const host = { id: "fixture", kind: "ssh" } as HostConfig;
  const owner = "mobile:phone:terminal";
  const data = randomBytes(700 * 1024 + 3);

  const started = await files.startUpload(host, "/home/tester/up", "report.pdf", data.length, {
    owner,
    mode: 0o600,
  });
  assert.equal(started.path, "/home/tester/up/report.pdf");
  await files.writeUpload(host, started.id, owner, 0, body(data.subarray(0, 300 * 1024)));
  await assert.rejects(
    files.writeUpload(host, started.id, owner, 300 * 1024, dropped(data.subarray(300 * 1024), 1000)),
  );
  assert.equal(files.uploadStatus(host, started.id, owner).received, 300 * 1024);
  await files.writeUpload(host, started.id, owner, 300 * 1024, body(data.subarray(300 * 1024)));
  await files.finishUpload(host, started.id, owner);
  assert.deepEqual(await fs.readFile(local("/home/tester/up/report.pdf")), data);
  assert.deepEqual(await fs.readdir(local("/home/tester/up")), ["report.pdf"]);
  const part = `/home/tester/up/.harbor-upload-${started.id}.part`;
  // Created exclusively, then only reopened for writing at an offset.
  assert.deepEqual(opened, [`wx ${part}`, `r+ ${part}`, `r+ ${part}`, `r+ ${part}`]);

  // A file that appears meanwhile is kept; the partial file is removed.
  const late = await files.startUpload(host, "/home/tester/up", "late.txt", 2, { owner });
  await files.writeUpload(host, late.id, owner, 0, body(Buffer.from("ok")));
  await fs.writeFile(local("/home/tester/up/late.txt"), "theirs");
  await assert.rejects(files.finishUpload(host, late.id, owner), /올리는 동안/);
  assert.equal(await fs.readFile(local("/home/tester/up/late.txt"), "utf8"), "theirs");
  assert.deepEqual((await fs.readdir(local("/home/tester/up"))).sort(), ["late.txt", "report.pdf"]);
  assert.equal(peers.size, 1, "uploads keep the SSH connection");
  assert.equal(handles.size, 0, "every handle is closed");
});

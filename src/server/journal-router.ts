import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import { z } from "zod";
import type { Journal } from "./journal.js";

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const IMAGE = /^[\w-]+\.(?:png|jpg|gif)$/;
export const journalWeek = DATE;
export const journalPlace = z.string().min(1).max(400);
const exported = z
  .object({
    /** Without it, all days of the project. */
    monday: DATE.optional(),
    date: DATE.optional(),
    place: z.string().max(400).optional(),
    /** PNG pictures of the drawings, by their key. */
    drawings: z.record(z.string().max(80), z.string().max(4_000_000)).default({}),
  })
  .strict();
const KEEP_MS = 10 * 60_000;
/** A server that does not answer keeps nobody waiting longer. */
const SEARCH_MS = 30_000;

/** Sends one of the journal's own pictures. */
export function sendJournalImage(journal: Journal, name: string, res: express.Response) {
  const picture = IMAGE.test(name) ? journal.picture({ file: name }) : undefined;
  if (!picture) {
    res.sendStatus(404);
    return;
  }
  res
    .type(picture.type)
    // A picture never changes: a new page gets a new name.
    .set("Cache-Control", "private, max-age=31536000, immutable")
    .set("X-Content-Type-Options", "nosniff")
    .send(picture.bytes);
}

export function createJournalRouter(
  journal: Journal,
  {
    remote = () => false,
    open = openOutside,
    address = () => undefined,
  }: {
    /** The page is shown on another computer. */
    remote?(req: express.Request): boolean;
    open?(target: string): void;
    /** Where this PC's browser finds the journal. */
    address?(): string | undefined;
  } = {},
) {
  const router = express.Router();
  const documents = new Map<string, { name: string; bytes: Buffer }>();
  const route =
    (handler: (req: express.Request) => unknown): RequestHandler =>
    async (req, res, next) => {
      try {
        res.json((await handler(req)) ?? { ok: true });
      } catch (error) {
        next(error);
      }
    };
  const key = (req: express.Request) => DATE.parse(req.params.key);
  router.get("/", route(() => {
    journal.seen();
    return journal.index();
  }));
  router.get("/places", route((req) => journal.place(journalPlace.parse(req.query.name))));
  router.get("/weeks/:key", route((req) => journal.week(key(req))));
  // Writing takes minutes: the page follows it by the journal's revision.
  const write = (req: express.Request, what: string) => {
    if (journal.summary().writing)
      throw Object.assign(new Error("다른 일지를 쓰는 중입니다. 끝난 뒤 다시 누르세요."), {
        status: 409,
      });
    return new Promise<void>((resolve, reject) => {
      // Whether there is anything to write from is known after the search.
      journal.write(what, false, resolve, true).then(resolve, reject);
      setTimeout(resolve, SEARCH_MS).unref();
    });
  };
  router.post("/days/:key", route((req) => write(req, key(req))));
  router.post("/weeks/:key", route((req) => write(req, `week:${key(req)}`)));
  router.post(
    "/open",
    route((req) => {
      const folder = journal.readable();
      if (!folder || remote(req))
        throw Object.assign(new Error("폴더는 Harbor가 있는 컴퓨터에서 엽니다."), { status: 409 });
      open(folder);
    }),
  );
  router.post(
    "/browser",
    route((req) => {
      const target = address();
      if (!target || remote(req))
        throw Object.assign(new Error("브라우저는 Harbor가 있는 컴퓨터에서 엽니다."), { status: 409 });
      open(target);
    }),
  );
  router.post(
    "/document",
    route((req) => {
      const { monday, date, place, drawings } = exported.parse(req.body);
      const made = journal.document(
        monday,
        { ...(date ? { date } : {}), ...(place ? { place } : {}) },
        Object.fromEntries(
          Object.entries(drawings).map(([name, data]) => [
            name,
            Buffer.from(data.replace(/^data:image\/png;base64,/, ""), "base64"),
          ]),
        ),
      );
      const id = randomUUID();
      documents.set(id, made);
      setTimeout(() => documents.delete(id), KEEP_MS).unref();
      return { id, name: made.name };
    }),
  );
  /** An address of its own for <img> and downloads, which carry no token; the
   * names are random. */
  const files = express.Router();
  files.get("/images/:name", (req, res) =>
    sendJournalImage(journal, String(req.params.name), res),
  );
  files.get("/documents/:id", (req, res) => {
    const made = documents.get(String(req.params.id));
    if (!made) {
      res.status(404).json({ error: "다시 저장해 주세요." });
      return;
    }
    res
      .type("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
      .set("Cache-Control", "no-store")
      .attachment(made.name)
      .send(made.bytes);
  });
  return { router, files };
}

/** A folder in the file manager, or an address in the default browser. */
function openOutside(target: string) {
  const command =
    process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  spawn(command, [target], { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();
}

import express, { type RequestHandler } from "express";
import { z } from "zod";
import type { Notes } from "./notes.js";
import type { NotesTidy } from "./notes-tidy.js";
import { noteError, noteInputSchema, notePatchSchema } from "./note-store.js";

const user = { by: "user" } as const;
const folder = z
  .object({
    hostId: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
    exact: z.boolean().optional(),
  })
  .strict();
const answer = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link"), notebookId: z.string().max(20) }).strict(),
  z.object({ action: z.literal("create"), name: z.string().max(200) }).strict(),
  z
    .object({ action: z.literal("session"), notebookId: z.string().max(20).nullable() })
    .strict(),
  z.object({ action: z.literal("ignore") }).strict(),
  z.object({ action: z.literal("folder") }).strict(),
]);
const entryActions = {
  archive: (notes: Notes, id: string, entry: string) =>
    notes.store.archive(id, [entry], user),
  restore: (notes: Notes, id: string, entry: string) =>
    notes.store.restore(id, entry, user),
  pin: (notes: Notes, id: string, entry: string) => notes.store.pin(id, entry, true),
  unpin: (notes: Notes, id: string, entry: string) => notes.store.pin(id, entry, false),
  keep: (notes: Notes, id: string, entry: string) => notes.store.settle(id, entry, true),
  agree: (notes: Notes, id: string, entry: string) =>
    notes.store.settle(id, entry, false),
};

/** What the user does in the notes page and the terminal's project menu. */
export function createNotesRouter(
  notes: Notes,
  tidy: Pick<NotesTidy, "run">,
  hostName: (id: string) => string | undefined,
) {
  const router = express.Router();
  const route =
    (handler: (req: express.Request) => unknown): RequestHandler =>
    async (req, res, next) => {
      try {
        res.json((await handler(req)) ?? { ok: true });
      } catch (error) {
        next(error);
      }
    };
  const id = (req: express.Request) => String(req.params.id);
  router.get("/", route(() => notes.view()));
  router.post(
    "/",
    route((req) => notes.store.createProject(z.object({ name: z.string() }).parse(req.body).name)),
  );
  router.put("/settings", route((req) => notes.configure(req.body)));
  router.post("/common", route(() => notes.store.common()));
  router.post(
    "/hosts/:id",
    route((req) => {
      const name = hostName(id(req));
      if (!name) throw noteError("등록된 서버를 고르세요.", 404);
      return notes.store.host(id(req), name);
    }),
  );
  router.get("/terminals/:id", route((req) => notes.place(id(req))));
  router.post(
    "/terminals/:id",
    route(async (req) => {
      await notes.answer(id(req), answer.parse(req.body));
      return notes.summary();
    }),
  );
  router.post("/unignore", route((req) => notes.unignore(folder.parse(req.body))));
  router.delete("/problems/:id", route((req) => notes.dismissProblem(id(req))));
  router.delete("/rejected", route(() => notes.dismissAll()));
  router.delete("/rejected/:id", route((req) => notes.dismiss(id(req))));
  router.get("/:id", route((req) => notes.store.get(id(req))));
  router.patch(
    "/:id",
    route((req) =>
      notes.store.rename(id(req), z.object({ name: z.string() }).parse(req.body).name),
    ),
  );
  router.delete("/:id", route((req) => notes.store.remove(id(req))));
  router.put(
    "/:id/goal",
    route((req) => {
      const input = z
        .object({ goal: z.string(), constraints: z.string() })
        .strict()
        .parse(req.body);
      return notes.store.describe(id(req), input.goal, input.constraints);
    }),
  );
  router.post(
    "/:id/entries",
    route((req) => {
      notes.store.add(id(req), noteInputSchema.parse(req.body), user);
      return notes.store.get(id(req));
    }),
  );
  router.patch(
    "/:id/entries/:entry",
    route((req) => {
      notes.store.edit(
        id(req),
        String(req.params.entry),
        notePatchSchema.parse(req.body),
        user,
      );
      return notes.store.get(id(req));
    }),
  );
  router.post(
    "/:id/entries/:entry/:action",
    route((req) => {
      const action = entryActions[String(req.params.action) as keyof typeof entryActions];
      if (!action || !Object.hasOwn(entryActions, String(req.params.action)))
        throw noteError("알 수 없는 동작입니다.", 404);
      action(notes, id(req), String(req.params.entry));
      return notes.store.get(id(req));
    }),
  );
  router.delete(
    "/:id/work/:work",
    route((req) => {
      notes.store.endWork(id(req), (w) => w.id === req.params.work);
      return notes.store.get(id(req));
    }),
  );
  router.post(
    "/:id/undo",
    route((req) =>
      notes.store.undo(
        id(req),
        z.object({ revision: z.number().int() }).parse(req.body).revision,
      ),
    ),
  );
  router.post(
    "/:id/unlink",
    route((req) => notes.store.unlink(id(req), folder.parse(req.body))),
  );
  router.post("/:id/tidy", route((req) => tidy.run(id(req))));
  return router;
}

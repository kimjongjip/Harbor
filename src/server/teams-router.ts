import express, { type RequestHandler } from "express";
import { z } from "zod";
import {
  TEAM_AT_ONCE_MAX,
  TEAM_DUTY_SIZE,
  TEAM_GOAL_SIZE,
  TEAM_JOB_SIZE,
  TEAM_MEMBERS_MAX,
  TEAM_TEXT_SIZE,
  TEAM_TITLE_SIZE,
  teamAccesses,
  teamRoles,
  type TeamLook,
  type TeamUsageLeft,
} from "../shared/team.js";
import type { LimitReading, TeamsDependencies } from "./team-ports.js";
import { tightest } from "./team-rules.js";
import type { Teams } from "./teams.js";

const provider = z.enum(["claude", "codex", "antigravity"]);
const model = z
  .string()
  .trim()
  .max(150)
  .refine(
    (value) => !value || /^[a-zA-Z0-9][a-zA-Z0-9._:/@+\-[\]]*$/.test(value),
    "모델 이름에는 빈칸이나 특수 문자를 쓸 수 없습니다.",
  );
const effort = z.string().trim().max(20).regex(/^[a-z]*$/, "모르는 effort입니다.");
const title = z.string().trim().max(TEAM_TITLE_SIZE, `이름은 ${TEAM_TITLE_SIZE}자까지 쓸 수 있습니다.`);
const rules = z.string().trim().max(TEAM_TEXT_SIZE, `조건은 ${TEAM_TEXT_SIZE}자까지 쓸 수 있습니다.`);
const check = z.string().trim().max(1000, "검사 명령은 1000자까지 쓸 수 있습니다.");
const text = z
  .string()
  .trim()
  .min(1, "내용을 입력하세요.")
  .max(TEAM_TEXT_SIZE, `한 번에 ${TEAM_TEXT_SIZE}자까지 보낼 수 있습니다.`);
const ref = z.string().trim().min(1).max(64);
const percent = z.number().int().min(0).max(100);
const limits = z.strictObject({
  members: z.number().int().min(1).max(TEAM_MEMBERS_MAX).optional(),
  atOnce: z.number().int().min(1).max(TEAM_AT_ONCE_MAX).optional(),
  keep: z.strictObject({ claude: percent.optional(), codex: percent.optional() }).optional(),
  /** null takes the end time away. */
  until: z
    .number()
    .int()
    .positive()
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
});

/** What the window, another computer and the phone may send about a team. */
export const teamMemberInput = z.strictObject({
  name: z.string().trim().max(24).optional(),
  role: z.enum(teamRoles),
  job: z.string().trim().max(TEAM_JOB_SIZE).optional(),
  duty: z.string().trim().max(TEAM_DUTY_SIZE).optional(),
  provider,
  model: model.optional(),
  effort: effort.optional(),
});
export const teamInput = z.strictObject({
  goal: z
    .string()
    .trim()
    .min(1, "무엇을 함께 할지 적어 주세요.")
    .max(TEAM_GOAL_SIZE, `할 일은 ${TEAM_GOAL_SIZE}자까지 쓸 수 있습니다. 긴 글은 파일로 두고 이름을 적어 주세요.`),
  title: title.optional(),
  rules: rules.optional(),
  hostId: z.string().min(1).max(128),
  cwd: z.string().trim().max(4096),
  check: check.optional(),
  access: z.enum(teamAccesses).optional(),
  copies: z.boolean().optional(),
  limits: limits.optional(),
  leader: z.strictObject({ provider, model: model.optional(), effort: effort.optional() }).optional(),
  members: z.array(teamMemberInput).max(TEAM_MEMBERS_MAX).optional(),
  context: z.string().trim().max(TEAM_GOAL_SIZE).optional(),
});
export const teamLookInput = z.strictObject({
  hostId: z.string().min(1).max(128),
  cwd: z.string().trim().max(4096),
});
export const teamChangeInput = z.strictObject({
  title: title.min(1, "이름을 입력하세요.").optional(),
  rules: rules.optional(),
  limits: limits.optional(),
  check: check.optional(),
  access: z.enum(teamAccesses).optional(),
});
export const teamControlInput = z.strictObject({ action: z.enum(["pause", "resume", "stop", "finish"]) });
export const teamSayInput = z.strictObject({ to: ref, text, key: z.string().min(1).max(100).optional() });
export const teamAnswerInput = z.strictObject({ answer: text });
export const teamMemberChange = z.strictObject({
  name: z.string().trim().min(1, "이름을 입력하세요.").max(24).optional(),
  job: z.string().trim().max(TEAM_JOB_SIZE).optional(),
  duty: z.string().trim().max(TEAM_DUTY_SIZE).optional(),
  provider: provider.optional(),
  model: model.optional(),
  effort: effort.optional(),
});
export const teamMemberAction = z.enum(["stop", "wake", "dismiss"]);
export const teamTaskInput = z.strictObject({
  title: title.min(1, "할 일을 입력하세요."),
  detail: z.string().trim().max(4000).optional(),
  owner: ref.optional(),
});
export const teamTaskChange = z.strictObject({
  state: z.enum(["open", "dropped"]).optional(),
  owner: ref.optional(),
});
export const teamDecisionInput = z.strictObject({ keep: z.boolean(), why: z.string().trim().max(1500).optional() });
export const teamSeenInput = z.strictObject({ seq: z.number().int().min(0) });
export const teamChangesQuery = z.object({
  after: z.coerce.number().int().min(-1).default(-1),
  rev: z.coerce.number().int().min(-1).default(-1),
});
export const teamLogQuery = z.object({
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  member: ref.optional(),
  task: ref.optional(),
});
const stepsQuery = z.object({ after: z.coerce.number().int().min(-1).default(-1) });

const leftOf = (reading: LimitReading): TeamUsageLeft | undefined => {
  if (reading.provider === "antigravity") return;
  const window = tightest(reading, Date.now());
  return {
    provider: reading.provider,
    ...(window && { left: window.left }),
    ...(window?.resetsAt && { resetsAt: window.resetsAt }),
    at: reading.at,
  };
};
/** What a team would find in a folder, before it is started. */
export function createTeamLook(
  deps: Pick<TeamsDependencies, "host" | "resolve" | "git" | "shell" | "usage" | "providers">,
) {
  return async ({ hostId, cwd: typed }: { hostId: string; cwd: string }): Promise<TeamLook> => {
    if (!deps.host(hostId)) throw Object.assign(new Error("서버를 고르세요."), { status: 404 });
    let cwd = typed,
      exists = true;
    try {
      cwd = await deps.resolve(hostId, typed);
    } catch (error) {
      // A server that does not answer is no missing folder.
      if ((error as { status?: unknown }).status !== 404) throw error;
      exists = false;
    }
    const providers = await deps.providers(hostId);
    const [code, shell, usage] = await Promise.all([
      exists ? deps.git.look(hostId, cwd).catch(() => undefined) : undefined,
      deps.shell.name(hostId).catch(() => ""),
      Promise.all(
        providers.filter((one) => one !== "antigravity").map((one) => deps.usage.read(hostId, one)),
      ),
    ]);
    return { cwd, exists, code: code ? { repository: code.repository } : null, providers, shell, usage: usage.flatMap((one) => leftOf(one) || []) };
  };
}

/** The user reads this: what we worded ourselves needs no name of a field. */
const inWords = (error: z.ZodError) =>
  error.issues
    .map(({ path, message }) => (/[가-힣]/.test(message) ? message : `${path.join(".")}: ${message}`))
    .join("\n");

export function createTeamsRouter(
  teams: Teams,
  look: (input: z.output<typeof teamLookInput>) => Promise<TeamLook>,
) {
  const router = express.Router();
  const route =
    (handler: (req: express.Request) => unknown, status = 200): RequestHandler =>
    async (req, res, next) => {
      try {
        const body = (await handler(req)) ?? { ok: true };
        res.status(status).json(body);
      } catch (error) {
        next(error instanceof z.ZodError ? Object.assign(new Error(inWords(error)), { status: 400 }) : error);
      }
    };
  const id = (req: express.Request) => String(req.params.id);
  const param = (req: express.Request, name: string) => String(req.params[name]);

  router.get("/", route(() => teams.list()));
  router.post(
    "/",
    route(async (req) => ({ team: await teams.create(teamInput.parse(req.body)) }), 201),
  );
  router.post("/look", route((req) => look(teamLookInput.parse(req.body))));
  router.get("/:id", route((req) => ({ team: teams.get(id(req)) })));
  router.get(
    "/:id/changes",
    route((req) => {
      const { after, rev } = teamChangesQuery.parse(req.query);
      return teams.changes(id(req), after, rev);
    }),
  );
  router.get("/:id/log", route((req) => teams.log(id(req), teamLogQuery.parse(req.query))));
  router.get(
    "/:id/turns",
    route((req) => ({
      turns: teams.turns(id(req), z.object({ member: ref.optional() }).parse(req.query).member),
    })),
  );
  router.get(
    "/:id/turns/:turn",
    route((req) => teams.turn(id(req), param(req, "turn"), stepsQuery.parse(req.query).after)),
  );
  router.get("/:id/away", route((req) => teams.away(id(req))));
  router.patch("/:id", route((req) => ({ team: teams.change(id(req), teamChangeInput.parse(req.body)) })));
  router.post(
    "/:id/control",
    route((req) => ({ team: teams.control(id(req), teamControlInput.parse(req.body).action) })),
  );
  router.post("/:id/say", route((req) => ({ team: teams.say(id(req), teamSayInput.parse(req.body)) })));
  router.post(
    "/:id/questions/:q",
    route((req) => ({
      team: teams.answer(id(req), param(req, "q"), teamAnswerInput.parse(req.body).answer),
    })),
  );
  router.post(
    "/:id/members",
    route((req) => ({ team: teams.addMember(id(req), teamMemberInput.parse(req.body)) })),
  );
  router.patch(
    "/:id/members/:m",
    route((req) => ({ team: teams.changeMember(id(req), param(req, "m"), teamMemberChange.parse(req.body)) })),
  );
  router.post(
    "/:id/members/:m/:action",
    route((req) => ({
      team: teams.memberControl(id(req), param(req, "m"), teamMemberAction.parse(req.params.action)),
    })),
  );
  router.post(
    "/:id/tasks",
    route((req) => ({ team: teams.addTask(id(req), teamTaskInput.parse(req.body)) })),
  );
  router.patch(
    "/:id/tasks/:t",
    route((req) => ({ team: teams.changeTask(id(req), param(req, "t"), teamTaskChange.parse(req.body)) })),
  );
  router.post(
    "/:id/opinions/:o",
    route((req) => ({ team: teams.decide(id(req), param(req, "o"), teamDecisionInput.parse(req.body)) })),
  );
  router.get("/:id/code", route((req) => teams.code(id(req))));
  router.get(
    "/:id/code/diff",
    route(async (req) => {
      const { path } = z.object({ path: z.string().min(1).max(4096) }).parse(req.query);
      return { diff: await teams.difference(id(req), path) };
    }),
  );
  router.post("/:id/apply", route((req) => teams.apply(id(req))));
  router.get(
    "/:id/files",
    route(async (req) => ({ folder: teams.get(id(req)).files ?? "", files: await teams.files(id(req)) })),
  );
  router.post(
    "/:id/seen",
    route((req) => {
      teams.seen(id(req), teamSeenInput.parse(req.body).seq);
    }),
  );
  router.delete(
    "/:id",
    route(async (req) => {
      const { left } = await teams.remove(id(req));
      return { ok: true, ...(left.length ? { left } : {}) };
    }),
  );
  return router;
}

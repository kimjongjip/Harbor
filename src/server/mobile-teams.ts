import { createHash } from "node:crypto";
import compression from "compression";
import express from "express";
import { z } from "zod";
import { mobileTeamLists, type MobileTeamChanges } from "../shared/mobile-team.js";
import { teamEventKinds, type Team, type TeamChanges, type TeamsState } from "../shared/team.js";
import type { MobileOperations } from "./mobile-gateway.js";
import {
  teamAnswerInput,
  teamChangesQuery,
  teamControlInput,
  teamLogQuery,
  teamSayInput,
  teamSeenInput,
} from "./teams-router.js";

/** A finished team stays on the phone's list for a day. */
const LISTED_MS = 24 * 3_600_000;
/** Log entries the phone gets at once. Older ones come page by page. */
const PAGE = 60;
/** The end of every single turn would bury what was said. */
const kinds = teamEventKinds.filter((kind) => kind !== "turn");

const cut = <T extends string | undefined>(text: T, size: number) =>
  text && text.length > size ? `${text.slice(0, size - 1).trimEnd()}…` : text;

/** A line without the marks of Markdown. */
const line = (text: string | undefined) => cut(text?.replace(/\*\*|`/g, ""), 160);

/** The teams a phone lists: those that are not over, and those of the last day.
 * What it does not show stays the same, so that a phone hears only of news. */
export const listForPhone = (state: TeamsState, now = Date.now()): TeamsState => ({
  revision: 0,
  teams: state.teams
    .map((t) => ({ ...t, over: t.status === "done" || t.status === "stopped" }))
    .filter((t) => !t.over || (t.endedAt ?? t.updatedAt) > now - LISTED_MS)
    .map(({ over, ...t }) => ({
      ...t,
      updatedAt: t.endedAt ?? t.createdAt,
      unseen: over ? t.unseen : 0,
      crew: [],
      line: line(t.line),
      result: line(t.result),
      // The whole question, with the command it is about, is on the team's page.
      asking: t.asking.map(({ id, who, kind, text, at }) => ({ id, who, kind, text: line(text)!, at })),
    })),
});

/** The team as the phone's page shows it. A phone pays for every byte, so what
 * the page has no place for stays on the PC. */
function slim({ rules: _rules, code, files: _files, ...team }: Team): Team {
  return {
    ...team,
    goal: "",
    cwd: "",
    usage: [],
    // Only whether it is still to be taken over, which is done on the PC.
    ...(code ? { code: { repository: "", base: "", branch: "", shared: "", mergedAt: code.mergedAt, appliedAt: code.appliedAt } } : {}),
    // What each one does right now is in `live`.
    members: team.members.map(({ doing: _doing, doingAt: _at, branch: _branch, ...m }) => ({
      ...m,
      duty: "",
      cwd: "",
      last: cut(m.last, 200),
      error: cut(m.error, 200),
    })),
    tasks: team.tasks.map((t) => ({ ...t, detail: "", result: cut(t.result, 600), why: cut(t.why, 600) })),
    // The held command has to be there in full while the user decides on it;
    // afterwards what was held back is enough.
    questions: team.questions.map((q) => (q.state === "open" ? q : { ...q, detail: q.part ? undefined : cut(q.detail, 300) })),
    checks: team.checks.map(({ tail: _tail, ...check }) => check),
  };
}
const mark = (part: unknown) => createHash("sha1").update(JSON.stringify(part) ?? "").digest("base64url").slice(0, 8);

function teamForPhone(whole: Team, had: string): Pick<MobileTeamChanges, "team" | "have"> {
  const team: MobileTeamChanges["team"] = slim(whole);
  const known = had.split("."),
    marks = mobileTeamLists.map((name) => mark(team[name]));
  mobileTeamLists.forEach((name, n) => {
    if (marks[n] === known[n]) delete team[name];
  });
  return { team, have: marks.join(".") };
}

/** `after` and `had` are what the phone already has. */
export function changesForPhone(found: TeamChanges, after: number, had = ""): MobileTeamChanges {
  const { team, log: all, seq, rev, live } = found;
  const shown = all.filter((e) => e.kind !== "turn"),
    log = shown.slice(-PAGE);
  // The log counts by one: a step means that entries in between are missing.
  const next = Math.max(after, 0) + 1;
  const more = log.length < shown.length || (all[0]?.seq ?? next) > next;
  return { seq, rev, live, log, ...(more ? { more } : {}), ...(team ? teamForPhone(team, had) : {}) };
}

const reading = teamChangesQuery.extend({ have: z.string().max(100).optional() });

/** The phone looks at teams, speaks to them, answers and pauses. A team is
 * started and set up, and its code looked at, on the PC. */
export function createMobileTeamsRouter(teams: () => MobileOperations["teams"]) {
  const router = express.Router();
  const known = () => {
    const found = teams();
    if (!found) throw Object.assign(new Error("이 PC에서는 지금 팀을 볼 수 없습니다."), { status: 404 });
    return found;
  };
  router.use(compression({ threshold: 1024 }));
  router.get("/:id/changes", (req, res) => {
    const { after, rev, have } = reading.parse(req.query);
    res.json(changesForPhone(known().changes(req.params.id, after, rev), after, have));
  });
  router.get("/:id/log", (req, res) => {
    res.json(known().log(req.params.id, { limit: PAGE, ...teamLogQuery.parse(req.query), kinds }));
  });
  router.post("/:id/say", (req, res) => {
    known().say(req.params.id, teamSayInput.parse(req.body));
    res.json({ ok: true });
  });
  router.post("/:id/questions/:q", (req, res) => {
    known().answer(req.params.id, req.params.q, teamAnswerInput.parse(req.body).answer);
    res.json({ ok: true });
  });
  router.post("/:id/control", (req, res) => {
    known().control(req.params.id, teamControlInput.parse(req.body).action);
    res.json({ ok: true });
  });
  router.post("/:id/seen", (req, res) => {
    known().seen(req.params.id, teamSeenInput.parse(req.body).seq);
    res.json({ ok: true });
  });
  return router;
}

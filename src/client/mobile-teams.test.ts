import test from "node:test";
import assert from "node:assert/strict";
import { withChanges } from "./mobile/team-feed";
import { mobileTeamLists, type MobileTeamChanges } from "../shared/mobile-team";
import type { Team, TeamEvent } from "../shared/team";
import { fakeTeams } from "../test/mobile-team";

const { busy, log } = fakeTeams(() => {});
const entries = (from: number, to: number) =>
  log(busy.id).filter((event) => event.seq >= from && event.seq <= to);
const reply = (more: Partial<MobileTeamChanges>): MobileTeamChanges => ({
  ...{ seq: 20, rev: 5, live: {}, log: [], have: "a", team: busy },
  ...more,
});
const seqs = (events: TeamEvent[]) => events.map((event) => event.seq);
const first = withChanges(undefined, reply({ log: entries(1, 20) }))!;

test("news goes to the end, once, and leaves the rest as it is", () => {
  assert.equal(first.more, false);
  const calm = withChanges(first, reply({ team: undefined, have: undefined }))!;
  assert.equal(calm.log, first.log, "without news the list is the same object");
  assert.equal(calm.team, first.team);
  assert.equal(calm.have, "a");
  // Two replies that overlap: the second one was on its way already.
  const news = withChanges(first, reply({ seq: 23, log: entries(21, 23) }))!;
  const again = withChanges(news, reply({ seq: 24, log: entries(21, 24) }))!;
  assert.deepEqual(seqs(again.log), seqs(entries(1, 24)));
  assert.equal(again.log[0], first.log[0]);
});

test("a gap starts the list anew, and what lies before it is read page by page", () => {
  const next = withChanges(first, reply({ seq: 40, log: entries(31, 40), more: true }))!;
  assert.deepEqual(seqs(next.log), seqs(entries(31, 40)));
  assert.equal(next.more, true);
});

test("a PC that knows less than the phone, or nothing, starts over", () => {
  assert.equal(withChanges(first, reply({ seq: 3, log: [] })), undefined);
  assert.equal(withChanges(undefined, reply({ team: undefined })), undefined);
});

test("lists that did not change stay, and what is gone goes", () => {
  const paused = { ...busy, status: "paused", why: "내가 멈춤", tasks: [] } as Team;
  for (const name of mobileTeamLists) if (name !== "tasks") delete (paused as Partial<Team>)[name];
  const next = withChanges(first, reply({ team: paused, rev: 6, have: "b" }))!;
  assert.equal(next.team.members, first.team.members);
  assert.deepEqual(next.team.tasks, []);
  assert.deepEqual([next.team.status, next.team.why, next.have], ["paused", "내가 멈춤", "b"]);
  const { why: _why, ...resumed } = { ...paused, status: "working" } as Team;
  assert.equal("why" in withChanges(next, reply({ team: resumed, rev: 7 }))!.team, false);
});

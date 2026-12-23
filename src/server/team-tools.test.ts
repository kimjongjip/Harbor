import assert from "node:assert/strict";
import test from "node:test";
import { TEAM_MEMBERS_MAX, teamRoles, type Team, type TeamMember, type TeamRole } from "../shared/team.js";
import { readCall, toolSpecs } from "./team-tools.js";

const team = {} as Team;
const as = (role: TeamRole) => ({ role }) as TeamMember;
const names = (role: TeamRole) => toolSpecs(team, as(role)).map((tool) => tool.name);
const refusal = (role: TeamRole, name: string, args: unknown) => {
  const read = readCall(team, as(role), name, args);
  assert.ok("problem" in read, `${name} was let through`);
  return read.problem;
};

test("everybody gets the tools of the own role and no others", () => {
  for (const tool of ["plan", "hire", "dismiss", "change_task", "drop_task", "set_check", "finish"]) {
    assert.ok(names("leader").includes(tool), tool);
    assert.match(refusal("maker", tool, {}), /Only the leader/);
  }
  for (const role of teamRoles) {
    const own = names(role);
    assert.equal(new Set(own).size, own.length);
    for (const tool of ["say", "ask", "reply", "offer", "stance", "add_tasks", "done", "gather", "view", "ask_user", "take_back", "board", "read"])
      assert.ok(own.includes(tool), `${role}: ${tool}`);
    assert.equal(own.includes("finish"), role === "leader", role);
    assert.equal(own.includes("verdict"), role === "critic", role);
  }
});

test("the CLIs get plain schemas that say what each tool is for", () => {
  const specs = toolSpecs(team, as("leader"));
  // They stand in every conversation of every member.
  assert.ok(JSON.stringify(specs).length < 24_000, `${JSON.stringify(specs).length} characters`);
  for (const { name, description, inputSchema } of specs) {
    assert.match(name, /^[a-z_]{2,20}$/);
    assert.ok(description.length > 20, name);
    assert.equal(inputSchema.type, "object", name);
    assert.equal(inputSchema.additionalProperties, false, name);
    assert.ok(!("$schema" in inputSchema), name);
  }
  const reads = specs.filter((spec) => spec.reads).map((spec) => spec.name);
  assert.deepEqual(reads, ["board", "read"]);
});

test("a call is read kindly, and a refusal names what to change", () => {
  const read = readCall(team, as("maker"), "stance", { id: " o4 ", stance: "for", text: " it holds " });
  assert.deepEqual(read, { call: { tool: "stance", input: { id: "O4", stance: "for", text: "it holds" } } });
  assert.match(refusal("maker", "stance", { id: "4", stance: "for", text: "ok" }), /id.*O\d/s);
  assert.match(refusal("maker", "stance", { id: "O4", stance: "maybe", text: "ok" }), /stance/);
  assert.match(refusal("maker", "say", { to: "all", text: "x".repeat(3001) }), /text/);
  assert.match(refusal("maker", "say", { to: "all", text: "ok", loud: true }), /loud/);
  assert.match(refusal("maker", "shout", {}), /no tool "shout"/);
});

test("an opinion comes with a headline, in a gathering too", () => {
  assert.match(refusal("maker", "offer", { text: "One file, because it is simple." }), /title/);
  const idea = { text: "One file, because it is simple." };
  assert.match(refusal("maker", "view", { id: "G1", text: "I think so.", ideas: [idea] }), /title/);
  const read = readCall(team, as("maker"), "view", { id: "G1", text: "I think so.", ideas: [{ ...idea, title: "Keep one file" }] });
  assert.ok("call" in read);
});

test("the whole team can be hired and gathered at once", () => {
  const others = Array.from({ length: TEAM_MEMBERS_MAX - 1 }, (_, i) => `손${i}`);
  assert.ok("call" in readCall(team, as("leader"), "gather", { topic: "What first?", members: others }));
  const hire = (count: number) =>
    readCall(team, as("leader"), "hire", {
      members: Array.from({ length: count }, (_, i) => ({ role: "maker", job: `일 ${i}`, duty: "만들고 시험한다" })),
    });
  assert.ok("call" in hire(TEAM_MEMBERS_MAX - 1));
  assert.ok("problem" in hire(TEAM_MEMBERS_MAX));
});

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  currentWorkspaceName,
  workspacePages,
  workspaceSidebars,
} from "../shared/desktop-workspace";
import {
  ROOM_TABS,
  addRoom,
  knownRooms,
  roomKey,
  roomOf,
  saveRooms,
  savedRooms,
} from "./room-tabs";

const store = (values: Record<string, string>) => (key: string) => values[key] ?? null;

test("a room key names its kind and id, and nothing else passes for one", () => {
  const id = randomUUID();
  assert.deepEqual(roomOf(roomKey("team", id)), { kind: "team", id });
  assert.deepEqual(roomOf(roomKey("debate", id)), { kind: "debate", id });
  for (const other of [id, `note:${id}`, "team:", `team:${id}x`, "debate:../../x", ""])
    assert.equal(roomOf(other), undefined, other);
});

test("the debates that were open before 2.6.0 stay open, each window its own", () => {
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const old = store({
    "harbor.debateTabs": JSON.stringify([a, "../x", 3, a]),
    "harbor.debateTabs.second": JSON.stringify([b]),
  });
  assert.deepEqual(savedRooms(old, null), [roomKey("debate", a)]);
  assert.deepEqual(savedRooms(old, "second"), [roomKey("debate", b)]);
  assert.deepEqual(savedRooms(old, "third"), []);
  // Once rooms were saved, the old list no longer counts, even when empty.
  assert.deepEqual(
    savedRooms(store({ "harbor.debateTabs": `["${a}"]`, "harbor.roomTabs": "[]" }), null),
    [],
  );
  const both = [roomKey("team", c), roomKey("debate", b)];
  const written: Record<string, string> = {};
  saveRooms((key, value) => (written[key] = value), "second", both);
  assert.deepEqual(Object.keys(written), ["harbor.roomTabs.second"]);
  assert.deepEqual(savedRooms(store(written), "second"), both);
  assert.deepEqual(savedRooms(store({ "harbor.roomTabs": "{broken" }), null), []);
  assert.deepEqual(savedRooms(store({ "harbor.roomTabs": '{"a":1}' }), null), []);
});

test("a window from before 2.6.0 finds its page under the new name", () => {
  for (const names of [workspacePages, workspaceSidebars] as readonly (readonly string[])[]) {
    for (const [old, now] of [
      ["debates", "teams"],
      ["research", "teams"],
      ["day", "journal"],
    ]) {
      assert.equal(currentWorkspaceName(old), now);
      assert.ok(names.includes(now), now);
      assert.ok(!names.includes(old), old);
    }
    for (const name of names) assert.equal(currentWorkspaceName(name), name);
  }
  assert.equal(currentWorkspaceName(undefined), undefined);
});

test("many debates never close the tab of a team", () => {
  const team = roomKey("team", randomUUID());
  let rooms = [team];
  const debates = Array.from({ length: ROOM_TABS + 3 }, () => roomKey("debate", randomUUID()));
  for (const debate of debates) rooms = addRoom(rooms, debate);
  assert.deepEqual(rooms, [team, ...debates.slice(3)]);
  assert.equal(addRoom(rooms, team), rooms, "an open room is not opened twice");
});

test("a tab closes when its room is gone, but not before the lists are there", () => {
  const team = roomKey("team", randomUUID());
  const debate = roomKey("debate", randomUUID());
  const rooms = [team, debate];
  const none = new Map<string, number>();
  assert.equal(knownRooms(rooms, { team: undefined, debate: undefined }, none, 1e6), rooms);
  assert.deepEqual(knownRooms(rooms, { team: [], debate: undefined }, none, 1e6), [debate]);
  assert.deepEqual(knownRooms(rooms, { team: [roomOf(team)!.id], debate: [] }, none, 1e6), [team]);
  // One that was made a moment ago is not in the list yet.
  const opened = new Map([[debate, 1e6 - 5000]]);
  assert.equal(knownRooms(rooms, { team: [roomOf(team)!.id], debate: [] }, opened, 1e6), rooms);
  assert.deepEqual(
    knownRooms(rooms, { team: [roomOf(team)!.id], debate: [] }, opened, 1e6 + 15000),
    [team],
  );
});

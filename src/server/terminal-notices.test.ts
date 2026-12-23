import test from "node:test";
import assert from "node:assert/strict";
import { TerminalNotices } from "./terminal-notices.js";
test("attention from any terminal survives split OSCs and is shared without image/progress noise", () => {
  const notices = new TerminalNotices();
  notices.append("a", "Build Server", "\x1b]9;답변");
  notices.append("a", "Build Server", "이 필요합니다\x1b");
  notices.append(
    "a",
    "Build Server",
    "\\\x1b]9;4;1;50\x07\x1b]1337;File=" + "a".repeat(5000),
  );
  notices.append("a", "Build Server", "\x07");
  notices.append("b", "Local", "\x1b]777;notify;완료;확인하세요\x07");
  assert.equal(notices.list().length, 2);
  assert.equal(notices.list()[1].body, "답변이 필요합니다");
  notices.read("a");
  assert.equal(notices.list()[1].read, true);
  assert.equal(notices.list()[0].read, false);
  notices.close("a");
  assert.equal(notices.list().length, 2);
});

test("a team has one notice with its last news, read once the user has seen the team", () => {
  const notices = new TerminalNotices();
  let changes = 0;
  notices.on("change", () => changes++);
  notices.append("a", "Build Server", "\x1b]9;완료\x07");
  notices.team("t1", "색인 만들기", "question");
  notices.team("t2", "논문 조사", "done");
  notices.team("t1", "색인 만들기", "stopped");
  assert.deepEqual(
    notices.list().map(({ teamId, terminalId, title, body, read }) => [teamId, terminalId, title, body, read]),
    [
      ["t1", "", "색인 만들기", "팀이 멈췄습니다.", false],
      ["t2", "", "논문 조사", "팀이 끝났습니다.", false],
      [undefined, "a", "Build Server", "완료", false],
    ],
  );
  notices.read("t2");
  assert.deepEqual(
    notices.list().map((n) => n.read),
    [false, true, false],
  );

  // Seen on the phone and renamed by the leader: told once.
  changes = 0;
  const teams = [
    { id: "t1", title: "검색 색인", unseen: 0, asking: [] },
    { id: "t2", title: "논문 조사", unseen: 3, asking: [] },
  ];
  notices.followTeams(teams);
  notices.followTeams(teams);
  assert.equal(changes, 1);
  assert.deepEqual(
    notices.list().map((n) => [n.title, n.read]),
    [
      ["검색 색인", true],
      ["논문 조사", true],
      ["Build Server", false],
    ],
  );
  // The same team asks again later, and the other one was deleted.
  notices.team("t1", "검색 색인", "question");
  const asks = { id: "t1", title: "검색 색인", unseen: 1, asking: ["Q1"] };
  notices.followTeams([asks]);
  assert.deepEqual(
    notices.list().map((n) => [n.teamId, n.read]),
    [
      ["t1", false],
      [undefined, false],
    ],
  );
  // Answered in the inbox, without a look at the team.
  notices.followTeams([{ ...asks, asking: [] }]);
  assert.equal(notices.list()[0].read, true);
  notices.read();
  assert.ok(notices.list().every((n) => n.read));
});

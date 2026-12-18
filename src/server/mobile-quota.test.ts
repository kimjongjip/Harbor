import test from "node:test";
import assert from "node:assert/strict";
import { mobileFixture } from "../test/mobile-fixture";

test("the phone reads this PC's AI limits only after pairing, without the account address", async () => {
  const f = await mobileFixture();
  try {
    const calls: [string, boolean][] = [];
    // Before the host is updated the route says so instead of failing silently.
    const cookie = await f.pair();
    assert.equal(
      (await f.http("/mobile-api/quota/accounts", undefined, { cookie })).status,
      404,
    );
    f.operations.quota = async (kind, refresh) => {
      calls.push([kind, refresh]);
      return kind === "accounts"
        ? [
            {
              provider: "codex",
              account: "person@example.test",
              plan: "pro",
              windows: [{ label: "5시간 한도", remaining: 72, resetsAt: 1 }],
              updatedAt: 1,
            },
          ]
        : [{ provider: "antigravity", windows: [], updatedAt: 1, error: "없음" }];
    };
    assert.equal((await f.http("/mobile-api/quota/accounts")).status, 401);
    const accounts = await f.http("/mobile-api/quota/accounts", undefined, { cookie });
    assert.equal(accounts.status, 200);
    const body = await accounts.json();
    assert.equal(body.accounts[0].plan, "pro");
    assert.equal(body.accounts[0].windows[0].remaining, 72);
    assert.equal("account" in body.accounts[0], false);
    const agy = await f.http("/mobile-api/quota/antigravity?refresh=1", undefined, { cookie });
    assert.equal((await agy.json()).accounts[0].provider, "antigravity");
    assert.equal(
      (await f.http("/mobile-api/quota/other", undefined, { cookie })).status,
      400,
    );
    assert.deepEqual(calls, [
      ["accounts", false],
      ["antigravity", true],
    ]);
  } finally {
    await f.close();
  }
});

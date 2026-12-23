import test from "node:test";
import assert from "node:assert/strict";
import { readPreview } from "./previewPath";

/** Files by their folder; what is asked for is written down. */
function server(t: test.TestContext, files: Record<string, string>) {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { searchParams } = new URL(url, "http://localhost");
    const [path, cwd] = [searchParams.get("path")!, searchParams.get("cwd")!];
    asked.push(cwd);
    const found = files[`${cwd}/${path}`];
    return new Response(JSON.stringify(found ? { path: `${cwd}/${path}`, name: found } : { error: `not in ${cwd}` }), {
      status: found ? 200 : 400,
      headers: { "content-type": "application/json" },
    });
  });
  return asked;
}

test("a report named without its folder is found in the team's folder", async (t) => {
  const asked = server(t, { "/copy/src/a.ts": "a.ts", "/team/report.md": "report.md" });
  const place = { hostId: "local", cwd: "/copy", also: "/team" };
  assert.deepEqual(await readPreview(place, "src/a.ts"), { path: "/copy/src/a.ts", name: "a.ts" });
  assert.deepEqual(await readPreview(place, "report.md"), { path: "/team/report.md", name: "report.md", resolvedFrom: "/team" });
  assert.deepEqual(asked, ["/copy", "/copy", "/team"]);
});

test("a file that is nowhere is missed where it was looked for first", async (t) => {
  const asked = server(t, {});
  await assert.rejects(readPreview({ hostId: "local", cwd: "/copy", also: "/team" }, "b.md"), /not in \/copy/);
  await assert.rejects(readPreview({ hostId: "local", cwd: "/copy", also: "/team" }, "/elsewhere/b.md"), /not in \/copy/);
  await assert.rejects(readPreview({ hostId: "local", cwd: "/copy" }, "b.md"), /not in \/copy/);
  assert.deepEqual(asked, ["/copy", "/team", "/copy", "/copy"], "a whole path has one place only");
});

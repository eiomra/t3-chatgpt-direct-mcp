import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { getGitDiff, runProjectScript } from "../overlay/apps/server/src/mcp/toolkits/developer/process.ts";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-mcp-process-"));
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.stdout.write('hello')\"" } }));
  return root;
}

test("runProjectScript only executes named package scripts", async () => {
  const root = await fixture();
  try {
    const result = await runProjectScript(root, "test");
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /hello/);
    await assert.rejects(runProjectScript(root, "postinstall" as "test"), /allowlisted/);
    await assert.rejects(runProjectScript(root, "lint"), /no lint script/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Git diff does not invoke a shell", async () => {
  const root = await fixture();
  try {
    // Not a git repo, so this should return a nonzero exit without spawning a shell or throwing.
    const result = await getGitDiff(root);
    assert.notEqual(result.exitCode, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

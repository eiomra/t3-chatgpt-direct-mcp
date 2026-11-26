import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {patchWorkspaceFile, readWorkspaceFile, searchWorkspace} from "../overlay/apps/server/src/mcp/toolkits/developer/workspace.ts";

test("coding search excludes secrets and patches reject ambiguity and stale files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-coding-"));
  try {
    await fs.writeFile(path.join(root, "main.ts"), "const value = 1;\nvalue; value;\n");
    await fs.writeFile(path.join(root, ".env"), "value=SECRET");
    const result = await searchWorkspace(root, "value");
    assert.deepEqual(result.matches.map(match => [match.path, match.line]), [["main.ts",1],["main.ts",2]]);
    assert.equal((await searchWorkspace(root,"value","",1)).truncated, true);
    const before = await readWorkspaceFile(root,"main.ts");
    await assert.rejects(patchWorkspaceFile(root,"main.ts","value","other",before.sha256), /Ambiguous/);
    await patchWorkspaceFile(root,"main.ts","const value = 1;","const value = 2;",before.sha256);
    await assert.rejects(patchWorkspaceFile(root,"main.ts","value","other",before.sha256), /changed/);
    assert.match((await readWorkspaceFile(root,"main.ts")).content, /value = 2/);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

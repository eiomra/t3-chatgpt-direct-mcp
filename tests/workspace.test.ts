import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { listWorkspaceFiles, readWorkspaceFile, safeWorkspacePath, sha256, writeWorkspaceFile } from "../overlay/apps/server/src/mcp/toolkits/developer/workspace.ts";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-mcp-test-"));
  await fs.writeFile(path.join(root, "existing.ts"), "const foo = 1;\n");
  return root;
}

test("normal reads and optimistic writes", async () => {
  const root = await fixture();
  try {
    const orig = await readWorkspaceFile(root, "existing.ts");
    assert.equal(orig.sha256, sha256("const foo = 1;\n"));
    const result = await writeWorkspaceFile(root, "existing.ts", "const foo = 2;\n", orig.sha256);
    assert.equal(result.created, false);
    assert.equal((await readWorkspaceFile(root, "existing.ts")).content, "const foo = 2;\n");
    await assert.rejects(writeWorkspaceFile(root, "existing.ts", "oops", orig.sha256), /changed/);
    await assert.rejects(writeWorkspaceFile(root, "existing.ts", "oops", null), /changed/);
    const fresh = await writeWorkspaceFile(root, "new.ts", "export {};\n", null);
    assert.equal(fresh.created, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("blocked paths, symlinks, and traversal", async () => {
  const root = await fixture();
  try {
    await fs.mkdir(path.join(root, ".git"));
    await fs.writeFile(path.join(root, ".env"), "SECRET=yes");
    // Windows junctions exercise reparse-point rejection without symlink privileges.
    await fs.symlink(process.platform === "win32" ? root : path.join(root, "existing.ts"), path.join(root, "link.ts"), process.platform === "win32" ? "junction" : "file");
    for (const p of ["../etc/passwd", "/etc/passwd", ".git/config", ".env", "sub/../existing.ts", "link.ts", "C:\\Windows\\System32\\drivers\\etc\\hosts"]) {
      await assert.rejects(safeWorkspacePath(root, p), undefined, `blocked ${p}`);
    }
    const listing = await listWorkspaceFiles(root);
    assert.deepEqual(listing.entries.map(e => e.name), ["existing.ts"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("no implicit directory creation, no unsupported binary", async () => {
  const root = await fixture();
  try {
    await fs.writeFile(path.join(root, "binary"), Buffer.from([0, 1, 2]));
    await assert.rejects(readWorkspaceFile(root, "binary"), /Binary/);
    await assert.rejects(writeWorkspaceFile(root, "missing/file.ts", "x", null));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

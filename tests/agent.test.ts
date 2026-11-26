import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AgentSessionStore } from "../overlay/apps/server/src/mcp/toolkits/developer/agent.ts";

test("agent checkpoints survive restart, preserve goals and reject stale updates", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-agent-"));
  try {
    const first = new AgentSessionStore(root);
    const started = await first.start("session-1", "project-1", "Fix the failing test");
    const updated = await first.update("session-1", "project-1", started.revision, {
      status: "working", summary: "Found the cause", plan: ["Fix", "Test"],
    });
    const restarted = new AgentSessionStore(root);
    assert.deepEqual(await restarted.read("session-1", "project-1"), updated);
    assert.equal((await restarted.start("session-1", "project-1")).goal, "Fix the failing test");
    await assert.rejects(restarted.update("session-1", "project-1", started.revision, {status:"completed"}), /changed/);
    await assert.rejects(restarted.read("session-1", "other-project"), /project/);
    const changes = await Promise.allSettled([
      restarted.update("session-1", "project-1", updated.revision, {summary:"First writer"}),
      restarted.update("session-1", "project-1", updated.revision, {summary:"Second writer"}),
    ]);
    assert.equal(changes.filter(item => item.status === "fulfilled").length, 1);
  } finally { await fs.rm(root, {recursive:true, force:true}); }
});

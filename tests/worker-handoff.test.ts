import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { WorkerStore, workerView, type WorkerInput } from "../overlay/apps/server/src/mcp/toolkits/developer/workers.ts";

const fixture = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-handoff-"));
  const store = new WorkerStore(root);
  return { root, execute: (input: WorkerInput) => store.execute("session", "project", "Verify fixture listings without submitting applications", input),
    cleanup: () => fs.rm(root, { recursive: true, force: true }) };
};

test("a report hands off the next question and the coordinator can drain ten workers without another next call", async () => {
  const f = await fixture();
  try {
    await f.execute({ action: "plan", plan: ["Verify ten sources", "Synthesize findings"], constraints: ["No applications"],
      workers: Array.from({ length: 10 }, (_, index) => ({ id: `source-${index}`, question: `Verify fixture source ${index}` })) });
    let current = await f.execute({ action: "next" });
    for (let index = 0; index < 10; index++) {
      const before = workerView(current.team, current.worker);
      assert.equal(before.continuation.action, "execute");
      const task = before.continuation.worker!;
      assert.equal(task.id, `source-${index}`);
      assert.deepEqual(before.team?.constraints, ["No applications"]);
      await fs.appendFile(path.join(f.root, "findings.txt"), `${task.id}: fixture source verified\n`);
      const report = { action: "report", workerId: task.id, claimId: task.claimId!, expectedRevision: before.team!.revision,
        status: "completed", result: `Verified fixture source ${index}`, evidence: [`https://example.test/${index}`], artifacts: ["findings.txt"] } satisfies WorkerInput;
      current = await f.execute(report);
      assert.deepEqual(await f.execute(report), current, "a lost report response must not claim another worker");
      assert.equal(current.team!.workers.filter((worker) => worker.status === "claimed").length, index === 9 ? 0 : 1);
    }
    const final = workerView(current.team, current.worker);
    assert.equal(final.continuation.action, "synthesize");
    assert.equal(final.continuation.remaining, 0);
    assert.equal(final.team?.completed, true);
    assert.equal((await fs.readFile(path.join(f.root, "findings.txt"), "utf8")).trim().split("\n").length, 10);
    assert.equal(final.independentBackgroundAgent, false);
  } finally { await f.cleanup(); }
});

test("blocked work hands off another ready question and autoAdvance=false preserves explicit control", async () => {
  const f = await fixture();
  try {
    await f.execute({ action: "plan", plan: ["Check sources"], workers: [
      { id: "blocked", question: "Check a source needing authentication" },
      { id: "ready", question: "Check an available source" },
      { id: "later", question: "Check a third source" },
    ] });
    const first = await f.execute({ action: "next" });
    const blocked = await f.execute({ action: "report", workerId: "blocked", claimId: first.worker!.claimId!, expectedRevision: first.team!.revision,
      status: "blocked", result: "Authentication required." });
    const handoff = workerView(blocked.team, blocked.worker);
    assert.equal(handoff.continuation.action, "execute");
    assert.equal(handoff.continuation.worker?.id, "ready");
    const paused = await f.execute({ action: "report", workerId: "ready", claimId: handoff.continuation.worker!.claimId!, expectedRevision: blocked.team!.revision,
      status: "completed", result: "Available source checked.", autoAdvance: false });
    assert.equal(paused.team!.workers.find((worker) => worker.id === "later")?.status, "queued");
    assert.equal(paused.team!.workers.filter((worker) => worker.status === "claimed").length, 0);
    assert.equal(workerView(paused.team, paused.worker).continuation.action, "claim");
  } finally { await f.cleanup(); }
});

test("the handoff includes completed dependency evidence and reports real dependency blockers", async () => {
  const f = await fixture();
  try {
    await f.execute({ action: "plan", plan: ["Find evidence", "Review evidence"], workers: [
      { id: "source", question: "Verify a source" }, { id: "review", question: "Review saved source evidence", dependsOn: ["source"] },
    ] });
    const first = await f.execute({ action: "next" });
    const saved = await f.execute({ action: "report", workerId: "source", claimId: first.worker!.claimId!, expectedRevision: first.team!.revision,
      status: "completed", result: "Verified source evidence", evidence: ["https://example.test/source"], artifacts: ["source.txt"] });
    const handoff = workerView(saved.team, saved.worker);
    assert.equal(handoff.continuation.worker?.id, "review");
    assert.equal(handoff.continuation.dependencies[0]?.result, "Verified source evidence");
    assert.deepEqual(handoff.continuation.dependencies[0]?.artifacts, ["source.txt"]);
    const failed = await f.execute({ action: "report", workerId: "review", claimId: handoff.continuation.worker!.claimId!, expectedRevision: saved.team!.revision,
      status: "failed", result: "Evidence file unavailable for review." });
    const blocked = workerView(failed.team, failed.worker);
    assert.equal(blocked.continuation.action, "resolve-blocker");
    assert.equal(blocked.continuation.worker, null);
    assert.equal(blocked.continuation.remaining, 1);
    assert.equal(blocked.team?.completed, false);
  } finally { await f.cleanup(); }
});

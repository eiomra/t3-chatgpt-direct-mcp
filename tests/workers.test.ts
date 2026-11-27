import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { WorkerStore, workerView, type WorkerInput } from "../overlay/apps/server/src/mcp/toolkits/developer/workers.ts";

const fixture = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-workers-"));
  const store = new WorkerStore(root);
  const execute = (input: WorkerInput) => store.execute("session", "project", "Research verified listings; do not send applications.", input);
  const plan = { action: "plan", plan: ["Verify sources", "Synthesize saved evidence"], constraints: ["Do not submit applications"],
    workers: [{ id: "sources", question: "Verify eligible source listings" }, { id: "review", question: "Check the saved evidence and synthesize", dependsOn: ["sources"] }] } satisfies WorkerInput;
  return { root, store, execute, plan, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
};

test("the connected model pulls worker questions, resumes claims and synthesizes dependency results", async () => {
  const f = await fixture();
  try {
    const created = await f.execute(f.plan);
    assert.equal(created.team?.revision, 1);
    assert.deepEqual(await f.execute(f.plan), created);
    assert.equal(workerView(created.team, null).team?.completed, false);
    await assert.rejects(f.execute({ action: "next", workerId: "review" }), /not ready/);
    const first = await f.execute({ action: "next" });
    assert.equal(first.worker?.id, "sources");
    assert.equal(first.worker?.status, "claimed");
    const restarted = new WorkerStore(f.root);
    const resumed = await restarted.execute("session", "project", created.team!.goal, { action: "next" });
    assert.equal(resumed.worker?.claimId, first.worker?.claimId);
    const report = { action: "report", workerId: "sources", claimId: first.worker!.claimId!, expectedRevision: first.team!.revision,
      status: "completed", result: "Two verified eligible listings saved.", evidence: ["https://example.com/jobs/1"], artifacts: ["results.txt"] } satisfies WorkerInput;
    const saved = await f.execute(report);
    assert.deepEqual(await f.execute(report), saved);
    const second = await f.execute({ action: "next" });
    assert.equal(second.worker?.id, "review");
    assert.equal(workerView(second.team, second.worker).dependencies[0]?.result, report.result);
    assert.deepEqual(second.team?.constraints, f.plan.constraints);
    const finished = await f.execute({ action: "report", workerId: "review", claimId: second.worker!.claimId!,
      expectedRevision: second.team!.revision, status: "completed", result: "Verified results and saved final report.", artifacts: ["final.txt"] });
    const view = workerView(finished.team, finished.worker);
    assert.equal(view.team?.completed, true);
    assert.equal(view.independentBackgroundAgent, false);
    assert.equal(view.isolatedModelContexts, false);
    await assert.rejects(f.store.read("session", "another-project"), /project/);
  } finally { await f.cleanup(); }
});

test("invalid plans never replace a valid queue or discard task constraints", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.execute({ ...f.plan, workers: [{ id: "a", question: "Cycle", dependsOn: ["b"] }, { id: "b", question: "Cycle", dependsOn: ["a"] }] }), /cycle/);
    assert.equal(await f.store.read("session", "project"), null);
    await assert.rejects(f.execute({ ...f.plan, workers: [{ id: "a", question: "Missing", dependsOn: ["missing"] }] }), /not exist/);
    await assert.rejects(f.execute({ ...f.plan, workers: Array.from({ length: 65 }, (_, index) => ({ id: `worker-${index}`, question: "Verify a source" })) }), /1–64/);
    const original = await f.execute(f.plan);
    await assert.rejects(f.execute({ ...f.plan, constraints: [], expectedRevision: original.team!.revision }), /constraints/);
    await assert.rejects(f.execute({ ...f.plan, workers: [{ id: "sources", question: "Replace the goal" }], expectedRevision: original.team!.revision }), /replaced/);
    await assert.rejects(f.execute({ ...f.plan, workers: [{ id: "extra", question: "New task" }], expectedRevision: 0 }), /changed/);
    assert.deepEqual(await f.store.read("session", "project"), original.team);
  } finally { await f.cleanup(); }
});

test("concurrent pulls keep one claim and stale or cancelled reports cannot overwrite results", async () => {
  const f = await fixture();
  try {
    await f.execute(f.plan);
    const [one, two] = await Promise.all([f.execute({ action: "next" }), f.execute({ action: "next" })]);
    assert.equal(one.worker?.claimId, two.worker?.claimId);
    const report = { action: "report", workerId: "sources", claimId: one.worker!.claimId!, expectedRevision: one.team!.revision,
      status: "completed", result: "First evidence" } satisfies WorkerInput;
    const attempts = await Promise.allSettled([f.execute(report), f.execute({ ...report, result: "Different evidence" })]);
    assert.equal(attempts.filter((value) => value.status === "fulfilled").length, 1);
    const next = await f.execute({ action: "next" });
    await f.execute({ action: "cancel", expectedRevision: next.team!.revision });
    await assert.rejects(f.execute({ ...report, workerId: "review", claimId: next.worker!.claimId!, expectedRevision: next.team!.revision + 1 }), /claim/);
    assert.equal(workerView((await f.execute({ action: "status" })).team, null).team?.completed, false);
  } finally { await f.cleanup(); }
});

test("a blocked question can be retried while other ready workers remain usable", async () => {
  const f = await fixture();
  try {
    await f.execute({ ...f.plan, workers: [...f.plan.workers, { id: "other", question: "Verify another category" }] });
    const first = await f.execute({ action: "next" });
    const blocked = await f.execute({ action: "report", workerId: "sources", claimId: first.worker!.claimId!,
      expectedRevision: first.team!.revision, status: "blocked", result: "Source requires manual authentication." });
    const other = await f.execute({ action: "next" });
    assert.equal(other.worker?.id, "other");
    const retry = await f.execute({ action: "report", workerId: "sources", claimId: first.worker!.claimId!,
      expectedRevision: other.team!.revision, status: "queued", result: "Authentication restored; retry the source." });
    const fresh = await f.execute({ action: "next", workerId: "sources", expectedRevision: retry.team!.revision });
    assert.notEqual(fresh.worker?.claimId, blocked.worker?.claimId);
    assert.equal(fresh.worker?.status, "claimed");
  } finally { await f.cleanup(); }
});

test("failed source work can be explicitly retried without stranding its dependent review", async () => {
  const f = await fixture();
  try {
    await f.execute(f.plan);
    const started = await f.execute({ action: "next" });
    const failed = await f.execute({ action: "report", workerId: "sources", claimId: started.worker!.claimId!,
      expectedRevision: started.team!.revision, status: "failed", result: "Source temporarily unavailable." });
    assert.equal(workerView(failed.team, null).phase, "blocked");
    assert.equal((await f.execute({ action: "next" })).worker, null);
    const retry = await f.execute({ action: "report", workerId: "sources", claimId: failed.worker!.claimId!,
      expectedRevision: failed.team!.revision, status: "queued", result: "Retry source after service recovery." });
    const next = await f.execute({ action: "next", expectedRevision: retry.team!.revision });
    assert.equal(next.worker?.id, "sources");
    assert.notEqual(next.worker?.claimId, failed.worker?.claimId);
  } finally { await f.cleanup(); }
});

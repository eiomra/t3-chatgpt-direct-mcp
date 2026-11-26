import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DirectJobs } from "../overlay/apps/server/src/mcp/toolkits/developer/jobs.ts";

test("commands accept stdin, preserve Unicode, isolate owners and cap output", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-direct-jobs-"));
  const jobs = new DirectJobs(process.platform);
  try {
    await fs.writeFile(path.join(root, "input.js"), "process.stdin.on('data', data => { process.stdout.write('received:' + data); process.exit(0); });");
    const started = await jobs.start("owner-a", root, "node input.js");
    assert.equal(started.status, "running");
    assert.throws(() => jobs.read("owner-b", root, started.commandId), /not found/);
    assert.throws(() => jobs.read("owner-a", root + "other", started.commandId), /not found/);
    await jobs.input("owner-a", root, started.commandId, "héllo 😀");
    const done = await jobs.wait("owner-a", root, started.commandId);
    assert.equal(done.status, "completed");
    assert.equal(done.exitCode, 0);
    assert.match(done.output, /received:héllo 😀/);
    assert.equal(jobs.read("owner-a", root, started.commandId, done.nextOffset).output, "");
    await fs.writeFile(path.join(root, "large.js"), "process.stdout.write('x'.repeat(100000));");
    const large = await jobs.start("owner-a", root, "node large.js");
    const tail = await jobs.wait("owner-a", root, large.commandId);
    assert.equal(tail.status, "completed");
    assert.equal(tail.output.length, 24 * 1024);
    assert.equal(tail.truncated, true);
    await assert.rejects(jobs.start("owner-a", root, "node large.js", "../"), /relative|traversal|path/i);
  } finally { await jobs.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test("commands can be cancelled and service shutdown stops owned subprocesses", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "t3-direct-stop-"));
  const jobs = new DirectJobs(process.platform);
  try {
    await fs.writeFile(path.join(root, "running.js"), "setInterval(() => {}, 1000);");
    const started = await jobs.start("owner", root, "node running.js");
    const stopped = await jobs.stop("owner", root, started.commandId);
    assert.equal(stopped.status, "cancelled");
    const another = await jobs.start("owner", root, "node running.js");
    await jobs.close();
    assert.throws(() => jobs.read("owner", root, another.commandId), /not found/);
    await assert.rejects(jobs.start("owner", root, "node running.js"), /closed/);
  } finally { await jobs.close(); await fs.rm(root, { recursive: true, force: true }); }
});

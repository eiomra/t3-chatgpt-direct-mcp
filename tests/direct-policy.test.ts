import { test } from "node:test";
import assert from "node:assert/strict";
import { DIRECT_NATIVE_TOOLS, PROVIDER_TOOLS, directToolPolicy } from "../overlay/apps/server/src/mcp/toolkits/developer/directPolicy.ts";

test("direct mode covers every native domain and refuses recursive or unreviewed tools", () => {
  for (const name of ["preview_snapshot", "device_open", "html_render", "t3_attachment_prepare_upload", "t3_project_clone", "t3_thread_transfer", "t3_worktree_handoff", "link_pull_request", "list_scheduled_tasks", "t3_pending_request"]) {
    assert(DIRECT_NATIVE_TOOLS.has(name));
  }
  for (const name of ["dev_tool_call", "dev_command", "future_tool"]) assert.match(directToolPolicy(name, {})!, /reviewed/);
  for (const name of PROVIDER_TOOLS) assert.match(directToolPolicy(name, {})!, /provider/);
});

test("conditional native operations cannot indirectly launch a provider", () => {
  assert.match(directToolPolicy("schedule_task", {})!, /disabled/);
  assert.equal(directToolPolicy("schedule_task", { enabled: false }), undefined);
  assert.match(directToolPolicy("t3_worktree_handoff", { continuationPrompt: "continue" })!, /provider/);
  assert.equal(directToolPolicy("t3_worktree_handoff", { runSetupScript: false }), undefined);
  assert.match(directToolPolicy("t3_thread_transfer", { action: "merge_back" })!, /resume/);
  assert.equal(directToolPolicy("t3_thread_transfer", { action: "fork" }), undefined);
  assert.match(directToolPolicy("t3_queue", { action: "send" })!, /provider/);
  assert.equal(directToolPolicy("t3_queue", { action: "read" }), undefined);
  assert.match(directToolPolicy("t3_pending_request", { action: "respond" })!, /provider/);
  assert.equal(directToolPolicy("t3_pending_request", { action: "read" }), undefined);
  assert.equal(directToolPolicy("t3_workflow", { action: "read" }), undefined);
  assert.match(directToolPolicy("t3_workflow", { action: "start" })!, /provider/);
  assert.match(directToolPolicy("t3_workflow", { action: "signal" })!, /provider/);
});

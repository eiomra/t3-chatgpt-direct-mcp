import { test } from "node:test";
import assert from "node:assert/strict";
import { routeAgentLaunch } from "../overlay/apps/server/src/mcp/toolkits/developer/launchPolicy.ts";

test("ordinary research defaults to the current MCP model and preserves the task constraints", () => {
  const input = { projectId: "research", title: "Verified vacancies", message: "Research and progressively record verified vacancies; do not send applications.", runtimeMode: "full-access", interactionMode: "default", workspaceStrategy: { type: "root" }, attachments: [] };
  const route = routeAgentLaunch(input);
  assert.equal(route.kind, "direct");
  if (route.kind !== "direct") return;
  assert.deepEqual(route.payload.modelSelection, { instanceId: "mcp-direct", model: "external-mcp" });
  assert.equal(route.payload.message, input.message);
  assert.equal(route.payload.runtimeMode, undefined);
  assert.equal(input.runtimeMode, "full-access");
});

test("a named provider requires explicit opt-in and the routing flag never reaches it", () => {
  for (const instanceId of ["codex", "claude-code", "default"]) {
    assert.equal(routeAgentLaunch({ projectId: "research", title: "Research", modelSelection: { instanceId, model: "configured-model" } }).kind, "refuse");
  }
  const input = { title: "Separate requested agent", modelSelection: { instanceId: "codex", model: "configured-model", options: { allowProviderLaunch: true, effort: "low" } } };
  const route = routeAgentLaunch(input);
  assert.equal(route.kind, "provider");
  if (route.kind !== "provider") return;
  assert.deepEqual(route.payload, { title: input.title, modelSelection: { instanceId: "codex", model: "configured-model", options: { effort: "low" } } });
  assert.equal(input.modelSelection.options.allowProviderLaunch, true);
});

test("direct routing never discards plan restrictions, attachments or a different workspace", () => {
  for (const extra of [{ interactionMode: "plan" }, { runtimeMode: "approval-required" }, { scratch: true }, { workspaceStrategy: { type: "worktree" } }, { workspaceStrategy: { type: "root", branch: "different" } }, { attachments: [{ id: "task-file" }] }, { modelSelection: null }]) {
    assert.equal(routeAgentLaunch({ projectId: "p", title: "Task", ...extra }).kind, "refuse");
  }
  const explicit = { projectId: "p", title: "Resume", modelSelection: { instanceId: "mcp-direct", model: "external-mcp", options: { sessionId: "existing", direct: { tool: "dev_read_file", arguments: { relativePath: "results.txt" } } } } };
  const routed = routeAgentLaunch(explicit);
  assert.equal(routed.kind, "direct");
  if (routed.kind === "direct") assert.deepEqual(routed.payload, explicit);
});

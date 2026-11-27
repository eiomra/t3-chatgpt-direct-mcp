export const DIRECT_NATIVE_TOOLS = new Set([
  "send_to_user",
  "t3_feedback",
  "t3_theme_read",
  "t3_theme_set",
  "t3_workflow",
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
  "preview_status",
  "preview_open",
  "preview_dialog",
  "preview_navigate",
  "preview_resize",
  "preview_set_appearance",
  "preview_snapshot",
  "preview_act",
  "preview_evaluate",
  "preview_wait_for",
  "preview_recording_start",
  "preview_recording_stop",
  "t3_preview_list",
  "t3_preview_close",
  "html_preview",
  "html_render",
  "device_list",
  "device_open",
  "device_screenshot",
  "device_close",
  "t3_attachment_prepare_upload",
  "t3_attachment_discard",
  "t3_project_list",
  "t3_project_read",
  "t3_project_create",
  "t3_project_update",
  "t3_project_delete",
  "t3_project_clone",
  "t3_environment_read",
  "t3_environment_preferences_update",
  "orchestrator_capabilities",
  "t3_environment_links",
  "t3_environment_link",
  "t3_environment_unlink",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_update",
  "t3_thread_search",
  "t3_thread_organize",
  "t3_thread_configure",
  "t3_thread_interrupt",
  "t3_thread_wait",
  "t3_thread_transfer",
  "t3_queue",
  "t3_pending_request",
  "t3_worktree_status",
  "t3_worktree_list",
  "t3_worktree_handoff",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "pull_request_read",
  "pull_request_list",
  "pull_request_create",
  "pull_request_update",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_merge",
  "ci_logs",
  "ci_rerun",
  "list_thread_pull_requests",
  "unwatch_pull_request",
  "read_pull_request_guide",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "schedule_task",
  "t3_workflow_stop",
]);

export const PROVIDER_TOOLS = new Set([
  "t3_submit_output",
  "delegate_task",
  "task_status",
  "task_cancel",
  "create_threads",
  "t3_thread_launch",
  "t3_thread_send",
  "t3_thread_send_attachments",
  "run_scheduled_task_now",
  "write_pull_request_guides",
  "request_secret",
  "watch_pull_request",
  "t3_background_wait",
]);

const LIVE_THREAD_TOOLS = new Set([
  "delegate_task",
  "task_status",
  "task_cancel",
  "create_threads",
  "request_secret",
  "t3_background_wait",
]);

export function nativeCallerField(tool: string) {
  if (LIVE_THREAD_TOOLS.has(tool)) return "providerThreadId";
  if (
    /^(preview_|device_|html_|t3_preview_)/.test(tool) ||
    tool === "t3_worktree_status" ||
    tool === "t3_worktree_handoff" ||
    /^(pull_request_|ci_)/.test(tool) ||
    tool === "send_to_user" ||
    /^(list_issues|read_issue|create_issue|comment_on_issue|set_issue_state|link_issue|unlink_issue|list_thread_issues)$/.test(tool)
  )
    return "directSessionId";
  return undefined;
}

export function directToolPolicy(name: string, args: Readonly<Record<string, unknown>>) {
  if (PROVIDER_TOOLS.has(name))
    return "This operation requires a provider-owned run, or starts/resumes a provider agent. For current ChatGPT/MCP-model workers, use dev_agent_workers to plan, pull questions, do tool work and report results.";
  if (!DIRECT_NATIVE_TOOLS.has(name))
    return "This tool has not been reviewed for direct execution by the connected model.";
  if (name === "t3_workflow" && !["list", "read", "questions", "store", "hooks", "cancel", "store_set", "store_delete"].includes(String(args.action)))
    return "Starting, signaling or resuming a workflow can launch a provider; use the native tool for those actions.";
  if (name === "schedule_task" && args.enabled !== false)
    return "Direct mode can save disabled schedules only; enabled schedules launch a provider.";
  if (name === "t3_worktree_handoff" && args.continuationPrompt !== undefined)
    return "Omit continuationPrompt in direct mode; it launches a provider turn.";
  if (name === "t3_queue" && args.action !== "list" && args.action !== "read")
    return "Direct mode exposes queue inspection only; queue mutations can start provider turns.";
  if (name === "t3_pending_request" && args.action !== "list" && args.action !== "read")
    return "Direct mode exposes pending-request inspection only; responding can resume a provider turn.";
  if (name === "t3_thread_transfer" && args.action !== "fork" && args.action !== "status")
    return "Direct mode exposes fork and transfer status; merge_back can resume an agent.";
  return undefined;
}

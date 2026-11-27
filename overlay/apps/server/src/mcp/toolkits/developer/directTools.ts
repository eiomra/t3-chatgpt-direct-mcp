import {
  OrchestratorMcpFailure,
  OrchestratorMcpEnvironmentTarget,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as DirectRuntime from "./DirectRuntime.ts";
import * as DirectBridge from "./DirectBridge.ts";
import * as Terminal from "../../../terminal/Manager.ts";

const common = {
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ProjectService.ProjectService,
    ThreadManagementService.ThreadManagementService,
    DirectRuntime.DirectRuntime,
    DirectBridge.DirectBridge,
  ],
};
const target = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: ProjectId,
  sessionId: Schema.optional(ThreadId),
};
const result = Schema.Record(Schema.String, Schema.Unknown);
const Capabilities = Tool.make("dev_capabilities", {
  ...common,
  description: "Check direct task permissions and execution tools. You are the agent; no additional provider or sampling channel is required for enabled direct tools. Start research, browser, file or coding work with dev_agent_start.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: result,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ToolList = Tool.make("dev_tool_list", {
  ...common,
  description:
    "List every installed T3 MCP tool, its direct-mode availability and provider requirement. Pass name to obtain the tool's exact input schema before dev_tool_call. Includes browser, previews, HTML, devices, projects, threads, attachments, worktrees, PRs, scheduling and orchestration.",
  parameters: Schema.Struct({ name: Schema.optional(Schema.String) }),
  success: result,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const Session = Tool.make("dev_session", {
  ...common,
  description:
    "Create and select a workspace for the connected MCP model provider for this OAuth authorization. Then call preview, device, HTML, and worktree tools by their native names. Pass directSessionId to target a specific workspace, or use sessionId with dev_tool_call. Full-access/default OAuth and T3_DIRECT_MCP_ENABLE_AGENT_TOOLS=1 required.",
  parameters: Schema.Struct({ ...target, title: Schema.optional(Schema.String) }),
  success: result,
}).annotate(Tool.Destructive, false);
const Command = Tool.make("dev_command", {
  ...common,
  description:
    "Start a shell command in a registered project without spawning another model. Returns commandId immediately; read output, send stdin or stop with dev_command_control. PowerShell on Windows, sh elsewhere. Full-access OAuth and T3_DIRECT_MCP_ENABLE_SHELL=1 required. Commands have OS-user access, not a filesystem sandbox. Default timeout 2 minutes; maximum 1 hour.",
  parameters: Schema.Struct({
    ...target,
    command: Schema.String,
    relativePath: Schema.optional(Schema.String),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 3_600_000 })),
    ),
  }),
  success: result,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
const CommandControl = Tool.make("dev_command_control", {
  ...common,
  description:
    "Read incremental command output with offset=nextOffset, send literal stdin, or stop a command tree. Commands belong to the authenticated client and project. Input is piped, not a PTY. Shell opt-in required for input; stop remains available after opt-in is revoked.",
  parameters: Schema.Struct({
    ...target,
    commandId: Schema.String,
    action: Schema.Literals(["read", "wait", "input", "stop"]),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    text: Schema.optional(Schema.String),
    end: Schema.optional(Schema.Boolean),
  }),
  success: result,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const DirectCallInput = Schema.Struct({
  sessionId: ThreadId,
  tool: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
});
export const DirectCallTool = Tool.make("dev_tool_call", {
  ...common,
  description:
    "Execute an installed T3 tool directly in a dev_session without launching a provider. Use dev_tool_list(name) for arguments. Returns the native MCP result, including images and errors. Full-access/default OAuth and agent-tools opt-in required. Provider-launching actions are refused; their schemas remain discoverable. Sessions are local to one environment. Browser/device settings, ownership and existing tool permissions still apply.",
  parameters: DirectCallInput,
  success: result,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
const AgentStart = Tool.make("dev_agent_start", {
  ...common,
  description:
    "Start or resume yourself as the agent for research, browser, file or coding work. Returns tools, operating instructions and a durable checkpoint; then keep calling terminal/files/browser tools until the deliverable is verified. No Codex/Claude provider is needed and no independent background agent starts. Call this first for task execution. For plans and worker questions, continue with dev_agent_workers.",
  parameters: Schema.Struct({
    ...target,
    goal: Schema.optional(Schema.String.check(Schema.isMaxLength(16000))),
    title: Schema.optional(Schema.String),
  }),
  success: result,
}).annotate(Tool.Destructive, false);
const AgentStatus = Tool.make("dev_agent_status", {
  ...common,
  description:
    "Read a direct agent's persisted goal, plan, progress and revision after interruption or reconnect. This checkpoint does not run a background model.",
  parameters: Schema.Struct({ sessionId: ThreadId }),
  success: Schema.NullOr(result),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const AgentWorkers = Tool.make("dev_agent_workers", {
  ...common,
  description:
    "Execute worker questions using the current model. plan saves questions/constraints; next claims the first. report saves verified results/evidence/artifacts and automatically hands off the next ready question. Execute continuation.worker with real tools, report with claimId and expectedRevision, then repeat until synthesis. autoAdvance=false leaves the next question queued. status resumes; cancel cancels queue work. No additional provider, parallel model contexts or automatic chat turns are supplied.",
  parameters: Schema.Struct({
    sessionId: ThreadId,
    action: Schema.Literals(["plan", "next", "report", "status", "cancel"]),
    autoAdvance: Schema.optional(Schema.Boolean),
    expectedRevision: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    plan: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(Schema.isMaxLength(50))),
    constraints: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(Schema.isMaxLength(20))),
    workers: Schema.optional(Schema.Array(Schema.Struct({
      id: Schema.String.check(Schema.isNonEmpty()).check(Schema.isMaxLength(80)),
      question: Schema.String.check(Schema.isNonEmpty()).check(Schema.isMaxLength(8000)),
      dependsOn: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(80))).check(Schema.isMaxLength(16))),
    })).check(Schema.isMaxLength(64))),
    workerId: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    claimId: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    status: Schema.optional(Schema.Literals(["completed", "blocked", "failed", "queued"])),
    result: Schema.optional(Schema.String.check(Schema.isMaxLength(16000))),
    evidence: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(Schema.isMaxLength(40))),
    artifacts: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(1000))).check(Schema.isMaxLength(40))),
  }),
  success: result,
}).annotate(Tool.Destructive, false);
const AgentUpdate = Tool.make("dev_agent_update", {
  ...common,
  description:
    "Checkpoint verified progress for resume. Supply expectedRevision from start/status to reject concurrent overwrites. completed means the requested outcome and checks are finished; waiting records a blocker. This does not stop processes or create a native provider turn.",
  parameters: Schema.Struct({
    sessionId: ThreadId,
    expectedRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    status: Schema.optional(Schema.Literals(["working", "waiting", "completed", "failed"])),
    summary: Schema.optional(Schema.String.check(Schema.isMaxLength(16000))),
    plan: Schema.optional(
      Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(Schema.isMaxLength(50)),
    ),
  }),
  success: result,
}).annotate(Tool.Destructive, false);
const TerminalTool = Tool.make("dev_terminal", {
  ...common,
  dependencies: [...common.dependencies, Terminal.TerminalManager],
  description:
    "Use T3's real persistent PTY without another model: open, read bounded terminal history, input literal text/control keys, resize, close. Session ownership is checked. open/input/resize require shell opt-in and full-access OAuth. read/close remain available after shell opt-in is revoked. A running shell is not command success; use dev_command for explicit command exit codes.",
  parameters: Schema.Struct({
    sessionId: ThreadId,
    action: Schema.Literals(["open", "read", "input", "resize", "close"]),
    terminalId: Schema.String.check(Schema.isNonEmpty()).check(Schema.isMaxLength(80)),
    relativePath: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(65536))),
    cols: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
    rows: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  success: result,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const DirectToolkit = Toolkit.make(
  AgentStart,
  AgentStatus,
  AgentUpdate,
  AgentWorkers,
  TerminalTool,
  Capabilities,
  ToolList,
  Session,
  Command,
  CommandControl,
);

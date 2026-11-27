import { enabled } from "./flags.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { modelTransport, connectedProvider } from "./modelTransport.ts";
import { clientProfile } from "./mcpClient.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as DirectBridge from "./DirectBridge.ts";
import * as DirectRuntime from "./DirectRuntime.ts";
import * as DirectTerminal from "./DirectTerminal.ts";
import { DirectToolkit } from "./directTools.ts";
export { initializedClient } from "./mcpClient.ts";

const optIn = (flag: string) => enabled(flag).pipe(Effect.flatMap((allowed) =>
  allowed
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `${flag}=1 must be set on the server.`,
        }),
      )));
const commandContext = Effect.fn("DirectMcp.commandContext")(function* (
  projectId: Parameters<Project.ProjectService["Service"]["getById"]>[0],
  sessionId?: Parameters<DirectBridge.DirectBridge["Service"]["workspace"]>[0],
) {
  const caller = yield* readCaller();
  if (!caller.scope.client || caller.scope.thread)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Direct commands require an outside OAuth client.",
    });
  if (sessionId !== undefined) {
    const workspace = yield* (yield* DirectBridge.DirectBridge).workspace(sessionId);
    if (workspace.thread.projectId !== projectId)
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Session belongs to another project.",
      });
    return { owner: caller.scope.client.sessionId, root: workspace.root };
  }
  const project = yield* (yield* Project.ProjectService)
    .getById(projectId)
    .pipe(Effect.mapError(unavailable));
  if (Option.isNone(project))
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Project not found.",
    });
  return { owner: caller.scope.client.sessionId, root: project.value.workspaceRoot };
});
export const layer = McpToolAccess.toLayer(DirectToolkit, {
  dev_agent_start: McpToolAccess.writesEnvironment((input) =>
    Effect.flatMap(DirectBridge.DirectBridge, (bridge) => bridge.startAgent(input)),
  ),
  dev_agent_status: McpToolAccess.reads((input) =>
    Effect.flatMap(DirectBridge.DirectBridge, (bridge) => bridge.agentStatus(input.sessionId)),
  ),
  dev_agent_workers: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* recheck;
      return yield* (yield* DirectBridge.DirectBridge).workers(input);
    }),
  ),
  dev_agent_update: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* recheck;
      const { sessionId, expectedRevision, ...update } = input;
      return yield* (yield* DirectBridge.DirectBridge).updateAgent(
        sessionId,
        expectedRevision,
        update,
      );
    }),
  ),
  dev_terminal: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* recheck;
      return yield* DirectTerminal.execute(input);
    }),
  ),
  dev_capabilities: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const scope = yield* Invocation.McpInvocationContext;
      const client = yield* clientProfile;
      const agentTools = yield* enabled("T3_DIRECT_MCP_ENABLE_AGENT_TOOLS");
      const ceiling = Invocation.clientModeCeiling(scope.client);
      const canCoordinate = agentTools && !!scope.client && !scope.thread && !scope.client.linked && ceiling.runtimeMode === "full-access" && ceiling.interactionMode === "default";
      return {
        modelTransport: modelTransport(Option.getOrUndefined(client)),
        connectedModelProvider: { ...connectedProvider(Option.getOrUndefined(client)), coordinator: canCoordinate, clientDrivenWorkers: canCoordinate },
        providerRequired: false,
        executionMode: "direct",
        executor: "current-mcp-model",
        independentBackgroundAgent: false,
        next: "Use dev_agent_start, then execute the task with file, terminal and browser tools yourself. Do not configure another model provider for direct tasks.",
        access: scope.client?.access ?? "provider-thread",
        write: (yield* enabled("T3_DIRECT_MCP_ENABLE_WRITE")),
        scripts: (yield* enabled("T3_DIRECT_MCP_ENABLE_EXEC")),
        shell: (yield* enabled("T3_DIRECT_MCP_ENABLE_SHELL")),
        agentTools,
        discovery: "dev_tool_list",
        session: "dev_session",
        agent: "dev_agent_start",
        checkpoint: "dev_agent_update",
        workers: "dev_agent_workers",
        terminal: "dev_terminal",
        search: "dev_search",
        patch: "dev_patch_file",
        execute: "dev_tool_call",
      };
    }),
  ),
  dev_tool_list: McpToolAccess.reads((input) =>
    Effect.flatMap(DirectBridge.DirectBridge, (bridge) => bridge.list(input.name)),
  ),
  dev_session: McpToolAccess.writesEnvironment((input) =>
    Effect.flatMap(DirectBridge.DirectBridge, (bridge) => bridge.createSession(input)),
  ),
  dev_command: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* optIn("T3_DIRECT_MCP_ENABLE_SHELL");
      const { owner, root } = yield* commandContext(input.projectId, input.sessionId);
      yield* recheck;
      return yield* (yield* DirectRuntime.DirectRuntime).start(
        owner,
        root,
        input.command,
        input.relativePath,
        input.timeoutMs,
      );
    }),
  ),
  dev_command_control: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      const { owner, root } = yield* commandContext(input.projectId, input.sessionId);
      const runtime = yield* DirectRuntime.DirectRuntime;
      yield* recheck;
      if (input.action === "read" || input.action === "wait")
        return yield* input.action === "read"
          ? runtime.read(owner, root, input.commandId, input.offset)
          : runtime.wait(owner, root, input.commandId, input.offset);
      if (input.action === "stop") return yield* runtime.stop(owner, root, input.commandId);
      if (input.action === "input") {
        if (input.text === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Input requires text (an empty string can close stdin with end=true).",
          });
        yield* optIn("T3_DIRECT_MCP_ENABLE_SHELL");
        return yield* runtime.input(owner, root, input.commandId, input.text, input.end);
      }
      return yield* runtime.read(owner, root, input.commandId);
    }),
  ),
});

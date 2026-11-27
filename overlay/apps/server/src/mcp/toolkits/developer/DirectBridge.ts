import { enabled } from "./flags.ts";
// @effect-diagnostics nodeBuiltinImport:off -- Stable ownership namespaces for OAuth sessions.
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema } from "effect/ai";
import * as Project from "../../../project/ProjectService.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import { unavailable, dispatchFailure, isLiveCallerShell } from "../../threadAccess.ts";
import { DirectCaller } from "./DirectCaller.ts";
import {
  DIRECT_NATIVE_TOOLS,
  PROVIDER_TOOLS,
  directToolPolicy,
  nativeCallerField,
} from "./directPolicy.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ServerConfig from "../../../config.ts";
import * as NodePath from "node:path";
import { AGENT_INSTRUCTIONS, AgentSessionStore, type AgentUpdate } from "./agent.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as DirectToolRegistry from "./DirectToolRegistry.ts";
import { routeAgentLaunch } from "./launchPolicy.ts";
import { connectedProvider } from "./modelTransport.ts";
import { WorkerStore, workerView, type WorkerInput } from "./workers.ts";
import { clientProfile } from "./mcpClient.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
const missingCaller = (message: string) =>
  new OrchestratorMcpFailure({ code: "thread_credential_required", message });
export const agentToolsEnabled = enabled("T3_DIRECT_MCP_ENABLE_AGENT_TOOLS");

// New MCP transports enforce discovery predicates on calls as well as tool lists.
// Only the thread-presence predicate is adapted; feature and provider gates remain upstream.
export const nativeVisibility = (original: Context.Service.Shape<typeof McpSchema.EnabledWhen> | undefined) =>
  (profile: Parameters<Context.Service.Shape<typeof McpSchema.EnabledWhen>>[0]): boolean => {
    if (original === undefined || original(profile)) return true;
    const threadOnly = ("hiddenFromOutsideClients" in Invocation && original === Invocation.hiddenFromOutsideClients) ||
      ("hiddenWithoutBackgroundWait" in Invocation && original === Invocation.hiddenWithoutBackgroundWait);
    if (!threadOnly) return false;
    const fiber = Fiber.getCurrent();
    const scope = fiber && Context.getOrUndefined(fiber.context, Invocation.McpInvocationContext);
    if (!scope?.client || scope.thread || scope.client.linked) return false;
    const ceiling = Invocation.clientModeCeiling(scope.client);
    return ceiling.runtimeMode === "full-access" && ceiling.interactionMode === "default";
  };
const selectWorkspace =
  "Select a registered project with dev_agent_start, or t3_thread_launch with projectId, title and message and no modelSelection; then continue using direct tools yourself.";
const ownerPrefix = (sessionId: string) =>
  `mcp-direct:${NodeCrypto.createHash("sha256").update(sessionId).digest("hex")}:`;
const directModel = { instanceId: ProviderInstanceId.make("mcp-direct"), model: "external-mcp" };
const isDirectLaunch = Schema.is(
  Schema.Struct({
    modelSelection: Schema.Struct({ instanceId: Schema.Literal("mcp-direct") }),
  }),
);
const decodeDirectLaunch = Schema.decodeUnknownEffect(
  Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    title: TrimmedNonEmptyString,
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    message: Schema.optional(Schema.String.check(Schema.isMaxLength(16000))),
    modelSelection: Schema.Struct({
      instanceId: Schema.Literal("mcp-direct"),
      model: Schema.Literal("external-mcp"),
      options: Schema.optional(
        Schema.Struct({
          sessionId: Schema.optional(ThreadId),
          direct: Schema.optional(
            Schema.Struct({
              tool: Schema.String,
              arguments: Schema.Record(Schema.String, Schema.Unknown),
            }),
          ),
        }),
      ),
    }),
  }),
  { onExcessProperty: "error" },
);
const decodeLaunchTarget = Schema.decodeUnknownOption(
  Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
);
const decodeLaunchedRun = Schema.decodeUnknownOption(
  Schema.Struct({
    threadId: ThreadId,
    runId: RunId,
  }),
);
const decodeToolProperties = Schema.decodeUnknownOption(Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Unknown),
}));
const isCallToolResult = Schema.is(McpSchema.CallToolResult);
const encodeCallText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isThreadId = Schema.is(ThreadId);
const decodeCapabilities = Schema.decodeUnknownOption(Schema.Struct({ providers: Schema.Array(Schema.Unknown) }));
type Selection = { directSessionId?: ThreadId; providerRun?: { threadId: ThreadId; runId: RunId } };
const requireClient = Effect.fn("DirectBridge.requireClient")(function* () {
  const scope = yield* Invocation.McpInvocationContext;
  const ceiling = Invocation.clientModeCeiling(scope.client);
  if (
    !scope.client ||
    scope.thread ||
    scope.client.linked ||
    ceiling.runtimeMode !== "full-access" ||
    ceiling.interactionMode !== "default"
  ) {
    return yield* denied(
      "Direct agent tools require a full-access/default OAuth client, outside a provider thread or peer link.",
    );
  }
  if (!(yield* enabled("T3_DIRECT_MCP_ENABLE_AGENT_TOOLS")))
    return yield* denied(
      "Set T3_DIRECT_MCP_ENABLE_AGENT_TOOLS=1 on the server to enable native T3 tools in direct mode.",
    );
  return { ...scope, client: scope.client };
});

const make = Effect.gen(function* () {
  const registry = yield* DirectToolRegistry.DirectToolRegistry;
  const threads = yield* Threads.ThreadManagementService;
  const projects = yield* Project.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const checkpoints = new AgentSessionStore(NodePath.join(config.stateDir, "direct-agent"));
  const workerQueues = new WorkerStore(NodePath.join(config.stateDir, "direct-workers"));
  const checkpointOperation = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: cause instanceof Error ? cause.message : "Checkpoint operation failed.",
        }),
    });
  const selections = new Map<string, Selection>();
  const select = (owner: string, selection: Selection) => {
    selections.delete(owner);
    selections.set(owner, selection);
    if (selections.size > 512) {
      const oldest = selections.keys().next().value;
      if (oldest !== undefined) selections.delete(oldest);
    }
  };
  const clearSelection = (
    owner: string,
    expected: Selection | undefined,
    field: keyof Selection,
  ) => {
    if (expected === undefined || selections.get(owner) !== expected) return;
    const remaining = { ...expected };
    delete remaining[field];
    if (remaining.directSessionId || remaining.providerRun) select(owner, remaining);
    else selections.delete(owner);
  };

  const list = Effect.fn("DirectBridge.list")(function* (name?: string) {
    const tools = (yield* registry.list)
      .filter((tool) => !name || tool.name === name)
      .map((tool) => ({
        name: tool.name,
        description: name ? tool.description : tool.description?.slice(0, 160),
        direct: DIRECT_NATIVE_TOOLS.has(tool.name) || tool.name.startsWith("dev_"),
        throughBridge: DIRECT_NATIVE_TOOLS.has(tool.name),
        providerRequired: PROVIDER_TOOLS.has(tool.name),
        ...(nativeCallerField(tool.name) ? { callerField: nativeCallerField(tool.name) } : {}),
        ...(name ? { inputSchema: tool.inputSchema } : {}),
      }));
    return {
      tools,
      enabled: (yield* enabled("T3_DIRECT_MCP_ENABLE_AGENT_TOOLS")),
      instruction:
        "Create a dev_session, then use the native tool names or dev_tool_call. For tools that require a running provider, use the native tool with providerThreadId. Inspect a tool by name to see its schema.",
    };
  });

  const createSession = Effect.fn("DirectBridge.createSession")(function* (input: {
    projectId: ProjectId;
    title?: string | undefined;
    clientRequestId?: string | undefined;
  }) {
    const scope = yield* requireClient();
    const project = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* denied("Project not found.");
    const prefix = ownerPrefix(scope.client.sessionId);
    const key =
      input.clientRequestId === undefined
        ? yield* Effect.sync(() => NodeCrypto.randomUUID())
        : NodeCrypto.createHash("sha256")
            .update(`${input.projectId.length}:`)
            .update(input.projectId)
            .update(input.clientRequestId)
            .digest("hex")
            .slice(0, 32);
    const threadId = ThreadId.make(`${prefix}${key}`);
    const existing =
      input.clientRequestId === undefined
        ? null
        : yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (existing === null)
      yield* threads
        .dispatch({
          type: "thread.create",
          commandId: CommandId.make(threadId),
          threadId,
          projectId: input.projectId,
          title: input.title ?? "Direct MCP workspace",
          modelSelection: directModel,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "mcp",
        })
        .pipe(Effect.mapError(dispatchFailure));
    if (existing !== null) yield* loadDirectSession(scope, threadId);
    select(scope.client.sessionId, { directSessionId: threadId });
    return { sessionId: threadId, threadId, projectId: input.projectId, providerStarted: false };
  });

  const runLaunch = Effect.fn("DirectBridge.runLaunch")(function* <E, R>(
    payload: unknown,
    handle: (
      args: unknown,
    ) => Effect.Effect<McpSchema.CallToolResult | McpSchema.InputRequired, E, R>,
  ) {
    const invocation = yield* Effect.serviceOption(Invocation.McpInvocationContext);
    if (Option.isNone(invocation) || invocation.value.thread || !invocation.value.client)
      return yield* handle(payload);
    const scope = invocation.value;
    const authorized = requireClient().pipe(
      Effect.provideService(Invocation.McpInvocationContext, scope),
    );
    let launchPayload = payload;
    if (yield* agentToolsEnabled) {
      const route = routeAgentLaunch(payload);
      if (route.kind === "refuse") return yield* denied(route.message);
      launchPayload = route.payload;
    }
    if (isDirectLaunch(launchPayload)) {
      const outer = yield* authorized;
      const input = yield* decodeDirectLaunch(launchPayload).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "For a direct workspace, pass projectId, title, modelSelection {instanceId:'mcp-direct',model:'external-mcp'}, and optional clientRequestId. An optional message sets the goal; options.sessionId resumes a workspace and options.direct calls a developer tool. Omit attachments and provider launch options.",
            }),
        ),
      );
      if (input.environmentId !== undefined && input.environmentId !== outer.environmentId)
        return yield* denied("Select the workspace on the destination environment's MCP server.");
      const session = input.modelSelection.options?.sessionId
        ? {
            sessionId: input.modelSelection.options.sessionId,
            threadId: input.modelSelection.options.sessionId,
            projectId: input.projectId,
          }
        : yield* createSession(input).pipe(
            Effect.provideService(Invocation.McpInvocationContext, outer),
          );
      const selected = yield* loadDirectSession(outer, session.sessionId);
      if (selected.projectId !== input.projectId)
        return yield* denied("Session belongs to another project.");
      select(outer.client.sessionId, { directSessionId: session.sessionId });
      const direct = input.modelSelection.options?.direct;
      if (direct) {
        if (input.message !== undefined)
          return yield* denied("Omit message when calling a direct tool.");
        const allowed = new Set([
          "dev_capabilities",
          "dev_tool_list",
          "dev_agent_start",
          "dev_agent_status",
          "dev_agent_update",
          "dev_agent_workers",
          "dev_terminal",
          "dev_command",
          "dev_command_control",
          "dev_search",
          "dev_patch_file",
          "dev_read_file",
          "dev_write_file",
          "dev_list_files",
          "dev_git_status",
          "dev_git_diff",
          "dev_run_script",
        ]);
        if (!allowed.has(direct.tool))
          return yield* denied(
            "Use a native tool or dev_tool_call for this operation; it is not a direct developer tool.",
          );
        const target = (yield* registry.list).find((tool) => tool.name === direct.tool);
        const schema = decodeToolProperties(target?.inputSchema);
        const boundArguments = { ...direct.arguments };
        for (const [key, expected] of Object.entries({
          projectId: input.projectId,
          sessionId: session.sessionId,
        })) {
          if (direct.arguments[key] !== undefined && direct.arguments[key] !== expected)
            return yield* denied(`Direct tool ${key} differs from this workspace.`);
          if (Option.isSome(schema) && Object.hasOwn(schema.value.properties, key)) boundArguments[key] = expected;
          else delete boundArguments[key];
        }
        return yield* registry
          .call({
            name: direct.tool,
            arguments: boundArguments,
          })
          .pipe(Effect.provideService(Invocation.McpInvocationContext, outer));
      }
      const bootstrap = yield* startAgent({
        projectId: input.projectId,
        sessionId: session.sessionId,
        ...(input.message === undefined ? {} : { goal: input.message }),
      }).pipe(Effect.provideService(Invocation.McpInvocationContext, outer));
      const result = {
        link: Invocation.threadLinkFor(outer, session.threadId),
        ...bootstrap,
        modelSelection: directModel,
        runId: null,
        status: null,
      };
      const text = yield* encodeCallText(result).pipe(Effect.orDie);
      return new McpSchema.CallToolResult({
        structuredContent: result,
        content: [{ type: "text", text }],
      });
    }
    const result = yield* handle(launchPayload);
    if (isCallToolResult(result) && !result.isError) {
      const launched = decodeLaunchedRun(result.structuredContent);
      const target = decodeLaunchTarget(launchPayload);
      if (
        Option.isSome(launched) &&
        Option.isSome(target) &&
        (target.value.environmentId === undefined ||
          target.value.environmentId === scope.environmentId)
      ) {
        const outer = yield* authorized.pipe(Effect.option);
        if (Option.isSome(outer)) {
          const owner = outer.value.client.sessionId;
          select(owner, { ...selections.get(owner), providerRun: launched.value });
        }
      }
    }
    return result;
  });

  const loadDirectSession = Effect.fn("DirectBridge.loadDirectSession")(function* (
    outer: Effect.Success<ReturnType<typeof requireClient>>,
    sessionId: ThreadId,
  ) {
    if (!sessionId.startsWith(ownerPrefix(outer.client.sessionId)))
      return yield* denied("This direct session belongs to another OAuth client.");
    const thread = yield* threads.getThreadShell(sessionId).pipe(Effect.mapError(unavailable));
    if (
      !thread ||
      thread.deletedAt ||
      thread.archivedAt ||
      thread.activeRunId ||
      (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
      thread.providerInstanceId !== "mcp-direct" ||
      thread.runtimeMode !== "full-access" ||
      thread.interactionMode !== "default"
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `The direct workspace is unavailable. ${selectWorkspace} Use a new clientRequestId if reopening a closed workspace.`,
      });
    }
    return thread;
  });

  const workspace = Effect.fn("DirectBridge.workspace")(function* (sessionId: ThreadId) {
    const outer = yield* requireClient();
    const thread = yield* loadDirectSession(outer, sessionId);
    const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* denied("Project not found.");
    return { outer, thread, root: thread.worktreePath ?? project.value.workspaceRoot };
  });
  const startAgent = Effect.fn("DirectBridge.startAgent")(function* (input: {
    projectId: ProjectId;
    sessionId?: ThreadId | undefined;
    goal?: string | undefined;
    title?: string | undefined;
  }) {
    const sessionId = input.sessionId ?? (yield* createSession(input)).sessionId;
    const { outer, thread, root } = yield* workspace(sessionId);
    if (thread.projectId !== input.projectId)
      return yield* denied("Session belongs to another project.");
    select(outer.client.sessionId, { directSessionId: sessionId });
    const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const effective = resolveProjectSettings(current, thread.projectId).settings;
    const existingTeam = yield* checkpointOperation(() => workerQueues.read(sessionId, thread.projectId));
    if (existingTeam && input.goal !== undefined && input.goal !== existingTeam.goal)
      return yield* denied("This session has a saved worker plan for another goal. Start a new session to preserve its questions and results.");
    const checkpoint = yield* checkpointOperation(() =>
      checkpoints.start(sessionId, thread.projectId, input.goal),
    );
    return {
      sessionId,
      threadId: sessionId,
      projectId: thread.projectId,
      workspaceRoot: root,
      providerStarted: false,
      execution: {
        mode: "direct",
        executor: "current-mcp-model",
        independentBackgroundAgent: false,
        next: "Perform the task through terminal, files and browser tools in this conversation. A workspace/checkpoint is not completed work. Continue calling tools until the deliverable is verified or a concrete blocker requires the user.",
      },
      provider: connectedProvider(Option.getOrUndefined(yield* clientProfile)),
      instructions: AGENT_INSTRUCTIONS,
      checkpoint,
      capabilities: {
        files: true,
        write: (yield* enabled("T3_DIRECT_MCP_ENABLE_WRITE")),
        scripts: (yield* enabled("T3_DIRECT_MCP_ENABLE_EXEC")),
        shell: (yield* enabled("T3_DIRECT_MCP_ENABLE_SHELL")),
        browser: effective.enableAgentBrowserAccess,
        devices: effective.enableAgentDeviceAccess,
        discovery: "dev_tool_list",
        execute: "dev_tool_call",
        terminal: "dev_terminal",
      },
      next: "Read the task files and applicable instructions, then take the next real action through files, terminal or browser. Save and verify results, checkpoint progress and continue until done. This workspace is not a separate running agent; do not stop at a thread link or Starting status.",
    };
  });
  const agentStatus = Effect.fn("DirectBridge.agentStatus")(function* (sessionId: ThreadId) {
    const { thread } = yield* workspace(sessionId);
    return yield* checkpointOperation(() => checkpoints.read(sessionId, thread.projectId));
  });
  const workers = Effect.fn("DirectBridge.workers")(function* (input: WorkerInput & { sessionId: ThreadId }) {
    const { thread } = yield* workspace(input.sessionId);
    const checkpoint = yield* checkpointOperation(() => checkpoints.read(input.sessionId, thread.projectId));
    if (!checkpoint) return yield* denied("Start dev_agent_start with the task goal before creating worker questions.");
    if (checkpoint.status === "completed" && input.action !== "status")
      return yield* denied("The task checkpoint is complete. Reopen it with dev_agent_update before adding or executing further worker questions.");
    const result = yield* checkpointOperation(() => workerQueues.execute(input.sessionId, thread.projectId, checkpoint.goal, input));
    return workerView(result.team, result.worker);
  });

  const runCapabilities = Effect.fn("DirectBridge.runCapabilities")(function* <E, R>(
    payload: unknown,
    handle: (args: unknown) => Effect.Effect<McpSchema.CallToolResult | McpSchema.InputRequired, E, R>,
  ) {
    const result = yield* handle(payload);
    const invocation = yield* Effect.serviceOption(Invocation.McpInvocationContext);
    if (Option.isNone(invocation) || invocation.value.thread || !invocation.value.client || invocation.value.client.linked ||
        !(yield* agentToolsEnabled) || !isCallToolResult(result) || result.isError) return result;
    const target = decodeLaunchTarget(payload);
    if (Option.isSome(target) && target.value.environmentId !== undefined && target.value.environmentId !== invocation.value.environmentId) return result;
    const decoded = decodeCapabilities(result.structuredContent);
    if (Option.isNone(decoded)) return result;
    const catalog = decoded.value;
    const ceiling = Invocation.clientModeCeiling(invocation.value.client);
    const provider = connectedProvider(Option.getOrUndefined(yield* clientProfile));
    const canExecute = ceiling.runtimeMode === "full-access" && ceiling.interactionMode === "default";
    const updated = Object.assign({}, result.structuredContent, {
      providers: [...catalog.providers.filter((entry: unknown) => typeof entry !== "object" || entry === null || !("providerInstanceId" in entry) || entry.providerInstanceId !== "mcp-direct"),
        { ...provider, coordinator: canExecute, clientDrivenWorkers: canExecute }],
      connectedModelProvider: { ...provider, coordinator: canExecute, clientDrivenWorkers: canExecute },
    });
    return new McpSchema.CallToolResult({ ...result, structuredContent: updated,
      content: [{ type: "text", text: yield* encodeCallText(updated).pipe(Effect.orDie) }] });
  });
  const updateAgent = Effect.fn("DirectBridge.updateAgent")(function* (
    sessionId: ThreadId,
    revision: number,
    update: AgentUpdate,
  ) {
    const { thread } = yield* workspace(sessionId);
    if (update.status === "completed") {
      const team = yield* checkpointOperation(() => workerQueues.read(sessionId, thread.projectId));
      if (team?.workers.some((worker) => worker.status !== "completed"))
        return yield* denied("Worker questions are unfinished. Read dev_agent_workers status, finish/synthesize the results or record the task as waiting/failed.");
    }
    return yield* checkpointOperation(() =>
      checkpoints.update(sessionId, thread.projectId, revision, update),
    );
  });

  const directScope = Effect.fn("DirectBridge.directScope")(function* (
    outer: Effect.Success<ReturnType<typeof requireClient>>,
    thread: Effect.Success<ReturnType<typeof loadDirectSession>>,
    bound: boolean,
  ) {
    const currentSettings = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const effective = resolveProjectSettings(currentSettings, thread.projectId).settings;
    const capabilities = new Set(outer.capabilities);
    capabilities.delete("preview");
    capabilities.delete("device");
    if (effective.enableAgentBrowserAccess) capabilities.add("preview");
    if (effective.enableAgentDeviceAccess) capabilities.add("device");
    return {
      ...outer,
      capabilities,
      thread: bound
        ? {
            threadId: thread.id,
            providerInstanceId: thread.providerInstanceId,
            providerSessionId: ownerPrefix(outer.client.sessionId).slice(0, -1),
          }
        : undefined,
    } satisfies Invocation.McpInvocationScope;
  });

  const call = Effect.fn("DirectBridge.call")(function* (input: {
    sessionId: ThreadId;
    tool: string;
    arguments: Readonly<Record<string, unknown>>;
  }) {
    const outer = yield* requireClient();
    const refusal = directToolPolicy(input.tool, input.arguments);
    if (refusal) return yield* denied(refusal);
    if (
      input.arguments.environmentId !== undefined &&
      input.arguments.environmentId !== outer.environmentId
    )
      return yield* denied(
        "Direct sessions are local to this environment; create a session at the destination MCP server.",
      );
    const thread = yield* loadDirectSession(outer, input.sessionId);
    const bound =
      nativeCallerField(input.tool) === "directSessionId" || input.tool === "schedule_task";
    const scope = yield* directScope(outer, thread, bound);
    const args = { ...input.arguments };
    if (
      input.tool === "schedule_task" &&
      args.projectId !== undefined &&
      args.projectId !== thread.projectId
    )
      return yield* denied("Save direct schedules in the session's own project.");
    if (
      !bound &&
      /^(t3_thread_|t3_worktree_|t3_queue$|.*pull_request)/.test(input.tool) &&
      args.threadId === undefined
    )
      args.threadId = thread.id;
    if (
      (input.tool === "list_scheduled_tasks" || input.tool === "schedule_task") &&
      args.projectId === undefined
    )
      args.projectId = thread.projectId;
    return yield* registry
      .call({ name: input.tool, arguments: args })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, scope),
        Effect.provideService(DirectCaller, { scope }),
      );
  });

  const runNative = Effect.fn("DirectBridge.runNative")(function* <A, E, R>(
    tool: string,
    payload: unknown,
    handle: (args: unknown) => Effect.Effect<A, E, R>,
  ) {
    const field = nativeCallerField(tool);
    const invocation = yield* Effect.serviceOption(Invocation.McpInvocationContext);
    if (!field || Option.isNone(invocation) || invocation.value.thread || !invocation.value.client)
      return yield* handle(payload);
    const outer = yield* requireClient().pipe(
      Effect.provideService(Invocation.McpInvocationContext, invocation.value),
    );
    const args =
      typeof payload === "object" && payload !== null && !Array.isArray(payload)
        ? ({ ...payload } as Record<string, unknown>)
        : {};
    const owner = outer.client.sessionId;
    const selection = selections.get(owner);
    const explicitId = args[field];
    const rawId =
      explicitId === undefined
        ? field === "directSessionId"
          ? selection?.directSessionId
          : selection?.providerRun?.threadId
        : explicitId;
    delete args[field];
    if (rawId !== undefined && !isThreadId(rawId))
      return yield* denied(`${field} must be a nonempty thread identifier.`);
    if (field === "directSessionId") {
      if (typeof rawId !== "string") return yield* missingCaller(selectWorkspace);
      const refusal = directToolPolicy(tool, args);
      if (refusal) return yield* denied(refusal);
      const thread = yield* loadDirectSession(outer, ThreadId.make(rawId)).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (explicitId === undefined && error.code === "thread_not_found")
              clearSelection(owner, selection, "directSessionId");
          }),
        ),
      );
      const scope = yield* directScope(outer, thread, true);
      return yield* handle(args).pipe(
        Effect.provideService(Invocation.McpInvocationContext, scope),
        Effect.provideService(DirectCaller, { scope }),
      );
    }
    if (typeof rawId !== "string")
      return yield* missingCaller(
        "Pass providerThreadId for an active T3 thread, or start a provider turn with t3_thread_launch from this connector before retrying.",
      );
    const thread = yield* threads
      .getThreadShell(ThreadId.make(rawId))
      .pipe(Effect.mapError(unavailable));
    if (
      !thread ||
      thread.deletedAt ||
      thread.providerInstanceId === "mcp-direct" ||
      thread.lineage.relationshipToParent === "subagent" ||
      (explicitId === undefined && thread.activeRunId !== selection?.providerRun?.runId) ||
      !isLiveCallerShell(thread, thread.providerInstanceId)
    ) {
      if (explicitId === undefined) clearSelection(owner, selection, "providerRun");
      return yield* new OrchestratorMcpFailure({
        code: "parent_not_active",
        message:
          "The selected provider run is no longer active. Start a new turn with t3_thread_launch or pass providerThreadId for an active T3 thread.",
      });
    }
    const scope: Invocation.McpInvocationScope = {
      ...outer,
      thread: {
        threadId: thread.id,
        providerInstanceId: thread.providerInstanceId,
        providerSessionId: ownerPrefix(outer.client.sessionId).slice(0, -1),
      },
    };
    return yield* handle(args).pipe(Effect.provideService(Invocation.McpInvocationContext, scope));
  });
  return {
    list,
    createSession,
    call,
    runNative,
    runLaunch,
    workspace,
    startAgent,
    agentStatus,
    updateAgent,
    workers,
    runCapabilities,
  };
});

export class DirectBridge extends Context.Service<DirectBridge, Effect.Success<typeof make>>()(
  "t3/mcp/toolkits/developer/DirectBridge",
) {}
export const layer = Layer.effect(DirectBridge, make);

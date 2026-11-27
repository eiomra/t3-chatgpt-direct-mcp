import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  Project as ProjectSchema,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as Projects from "../../../project/ProjectService.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Terminal from "../../../terminal/Manager.ts";
import * as Broker from "../../PreviewAutomationBroker.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import { assertLiveCaller } from "../../threadAccess.ts";
import * as DirectCaller from "./DirectCaller.ts";
import * as DirectBridge from "./DirectBridge.ts";
import { initializedClient, clientProfile } from "./mcpClient.ts";
import * as Option from "effect/Option";
import { DIRECT_NATIVE_TOOLS, PROVIDER_TOOLS } from "./directPolicy.ts";
import { PreviewToolkit } from "../preview/tools.ts";
import { PreviewControlsToolkit } from "../previewControls/tools.ts";
import { DeviceToolkit } from "../device/tools.ts";
import { HtmlToolkit } from "../html/tools.ts";
import { AttachmentToolkit } from "../attachment/tools.ts";
import { EnvironmentToolkit } from "../environment/tools.ts";
import { ProjectToolkit } from "../project/tools.ts";
import { WorktreeToolkit } from "../worktree/tools.ts";
import { ThreadToolkit } from "../thread/tools.ts";
import { PullRequestsToolkit } from "../pullRequests/tools.ts";
import { OrchestratorToolkit } from "../orchestrator/tools.ts";

// Integration tests exercise the actual process opt-ins used by the launcher.
const testEnvironment = process.env;
const testConfig = ConfigProvider.make((path) => Effect.sync(() => {
  const value = testEnvironment[path.join("_")];
  return value === undefined ? undefined : ConfigProvider.makeValue(value);
}));
const environmentId = EnvironmentId.make("direct-test-environment");
const projectId = ProjectId.make("direct-test-project");
const invocation: Invocation.McpInvocationScope = {
  environmentId,
  requestNamespace: "client:direct-test",
  issuedAt: 0,
  thread: undefined,
  client: { sessionId: "direct-test", label: "Direct test", access: "full-access" },
  capabilities: new Set(["orchestration", "worktree", "pull-requests"]),
};
const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "direct-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "direct-test", version: "1" },
  },
  getClient: Effect.die("No reverse model requests are expected"),
});

const enabled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = testEnvironment.T3_DIRECT_MCP_ENABLE_AGENT_TOOLS;
      testEnvironment.T3_DIRECT_MCP_ENABLE_AGENT_TOOLS = "1";
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete testEnvironment.T3_DIRECT_MCP_ENABLE_AGENT_TOOLS;
        else testEnvironment.T3_DIRECT_MCP_ENABLE_AGENT_TOOLS = previous;
      }),
  ).pipe(Effect.provideService(ConfigProvider.ConfigProvider, testConfig));

const decodeProject = Schema.decodeEffect(ProjectSchema);
const decodeSession = Schema.decodeUnknownEffect(Schema.Struct({ threadId: ThreadId }));
const isCallToolResult = Schema.is(McpSchema.CallToolResult);
const fixture = Effect.gen(function* () {
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
  const commands: string[] = [];
  const settings = yield* Ref.make({ ...DEFAULT_SERVER_SETTINGS, enableAgentBrowserAccess: true });
  const project = yield* decodeProject({
    id: projectId,
    title: "Direct test",
    workspaceRoot: process.cwd(),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  });
  const threads = Layer.mock(Threads.ThreadManagementService)({
    getThreadShell: (id) => Effect.sync(() => shells.get(id) ?? null),
    dispatch: (command) =>
      Effect.sync(() => {
        commands.push(command.type);
        if (command.type === "thread.create")
          shells.set(command.threadId, {
            ...liveThreadShell(command.threadId, { activeRunId: null }),
            projectId: command.projectId,
            title: command.title,
            providerInstanceId: command.modelSelection.instanceId,
            modelSelection: command.modelSelection,
          });
        return { sequence: commands.length, storedEvents: [] };
      }),
  });
  const layer = Layer.mergeAll(
    McpHttpServer.layerDirectToolkit,
    McpHttpServer.layerPreviewToolkit,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerDirectBridge),
    Layer.provideMerge(McpServer.McpServer.layer),
    Layer.provideMerge(Broker.layer),
    Layer.provideMerge(threads),
    Layer.provide(
      Layer.mock(Terminal.TerminalManager)({
        open: (input) =>
          Effect.succeed({
            threadId: input.threadId,
            terminalId: input.terminalId,
            cwd: input.cwd,
            worktreePath: null,
            status: "running",
            pid: 123,
            history: "ready",
            exitCode: null,
            exitSignal: null,
            label: "shell",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        write: () => Effect.void,
        resize: () => Effect.void,
        close: () => Effect.void,
        observeStream: (input, listener) =>
          listener({
            type: "snapshot",
            snapshot: {
              threadId: input.threadId,
              terminalId: input.terminalId,
              cwd: process.cwd(),
              worktreePath: null,
              status: "running",
              pid: 123,
              history: "result",
              exitCode: null,
              exitSignal: null,
              label: "shell",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          }).pipe(Effect.as(() => {})),
      }),
    ),
    Layer.provide(
      Layer.mock(Projects.ProjectService)({ getById: () => Effect.succeedSome(project) }),
    ),
    Layer.provide(
      Layer.mock(ServerSettings.ServerSettingsService)({ getSettings: Ref.get(settings) }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-direct-test-" })),
    Layer.provide(NodeServices.layer),
  );
  return { layer, commands, shells, settings };
});

const call = (name: string, args: Record<string, unknown>, scope = invocation) =>
  Effect.gen(function* () {
    return yield* (yield* McpServer.McpServer)
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  });
const sessionIdOf = (result: McpSchema.CallToolResult) =>
  decodeSession(result.structuredContent).pipe(Effect.map((value) => value.threadId));

it.effect("request-scoped clients retain negotiated capabilities and can use the cached-tool bridge", () =>
  enabled(Effect.gen(function* () {
    const profile = { clientId: 17, protocolVersion: "2025-06-18", clientInfo: { name: "test-chatgpt", version: "1" }, clientCapabilities: {} };
    const f = yield* fixture;
    return yield* Effect.gen(function* () {
      expect(Option.getOrUndefined(yield* clientProfile)).toMatchObject(profile);
      const bridge = yield* DirectBridge.DirectBridge;
      const result = yield* bridge.runLaunch({ projectId, title: "Request-scoped capability probe", clientRequestId: "request-profile-test",
        modelSelection: { instanceId: "mcp-direct", model: "external-mcp", options: { direct: { tool: "dev_capabilities", arguments: {} } } } },
      () => Effect.die("Do not launch an independent provider"));
      expect(isCallToolResult(result) && result.structuredContent).toMatchObject({ modelTransport: { client: "test-chatgpt", sampling: false },
        connectedModelProvider: { coordinator: true, nativeT3Provider: false } });
      expect(Option.isNone(yield* initializedClient.pipe(Effect.provideService(McpSchema.McpRequestContext, { ...profile, protocolVersion: "future-protocol" })))).toBe(true);
    }).pipe(Effect.provideService(Invocation.McpInvocationContext, invocation), Effect.provideService(McpSchema.McpRequestContext, profile), Effect.provide(f.layer));
  })),
);

it.effect("advertises the connected model as a client-driven provider without changing native provider runs", () =>
  enabled(Effect.gen(function* () {
    const f = yield* fixture;
    return yield* Effect.gen(function* () {
      const bridge = yield* DirectBridge.DirectBridge;
      const original = new McpSchema.CallToolResult({ structuredContent: { providers: [{ providerInstanceId: "codex", canRunChildTask: false }] }, content: [] });
      const catalog = yield* bridge.runCapabilities({}, () => Effect.succeed(original));
      expect(isCallToolResult(catalog) && catalog.structuredContent).toMatchObject({
        providers: [{ providerInstanceId: "codex", canRunChildTask: false }, {
          providerInstanceId: "mcp-direct", coordinator: true, clientDrivenWorkers: true,
          canRunChildTask: false, nativeT3Provider: false, independentBackgroundAgent: false,
        }],
      });
      expect(yield* bridge.runCapabilities({}, () => Effect.succeed(original)).pipe(
        Effect.provideService(Invocation.McpInvocationContext, { ...invocation, thread: { threadId: ThreadId.make("native"), providerInstanceId: ProviderInstanceId.make("codex"), providerSessionId: "native" } }),
      )).toBe(original);
      expect(yield* bridge.runCapabilities({ environmentId: "elsewhere" }, () => Effect.succeed(original))).toBe(original);
      const readOnly = yield* bridge.runCapabilities({}, () => Effect.succeed(original)).pipe(
        Effect.provideService(Invocation.McpInvocationContext, { ...invocation, client: { ...invocation.client!, access: "read-only" } }),
      );
      expect(isCallToolResult(readOnly) && readOnly.structuredContent).toMatchObject({ connectedModelProvider: { coordinator: false, clientDrivenWorkers: false } });
    }).pipe(Effect.provideService(Invocation.McpInvocationContext, invocation), Effect.provideService(McpSchema.McpServerClient, mcpClient), Effect.provide(f.layer));
  })),
);

it.effect("the current model coordinates workers through real MCP calls and cached catalogs with OAuth ownership", () =>
  enabled(Effect.gen(function* () {
    const f = yield* fixture;
    return yield* Effect.gen(function* () {
      const started = yield* call("dev_agent_start", { projectId, goal: "Research verified listings; do not submit applications." });
      const sessionId = yield* sessionIdOf(started);
      const decodeReply = Schema.decodeUnknownEffect(Schema.Struct({
        team: Schema.Struct({ revision: Schema.Number, completed: Schema.Boolean }),
        worker: Schema.NullOr(Schema.Struct({ id: Schema.String, claimId: Schema.NullOr(Schema.String) })),
      }));
      const planned = yield* call("dev_agent_workers", { sessionId, action: "plan", constraints: ["No applications"], plan: ["Research", "Review"],
        workers: [{ id: "find", question: "Find and verify listings" }, { id: "review", question: "Review saved evidence", dependsOn: ["find"] }] });
      expect(planned.isError).not.toBe(true);
      expect((yield* call("dev_agent_update", { sessionId, expectedRevision: 1, status: "completed" })).isError).toBe(true);
      const bridge = yield* DirectBridge.DirectBridge;
      const cached = yield* bridge.runLaunch({ projectId, title: "Next worker", modelSelection: { instanceId: "mcp-direct", model: "external-mcp",
        options: { sessionId, direct: { tool: "dev_agent_workers", arguments: { action: "next" } } } } }, () => Effect.die("No independent provider may start"));
      if (!isCallToolResult(cached)) return yield* Effect.die("Unexpected input request");
      const first = yield* decodeReply(cached.structuredContent);
      expect(first.worker?.id).toBe("find");
      const denied = yield* call("dev_agent_workers", { sessionId, action: "status" }, { ...invocation, client: { sessionId: "other", label: "Other", access: "full-access" } });
      expect(denied.isError).toBe(true);
      const saved = yield* call("dev_agent_workers", { sessionId, action: "report", workerId: "find", claimId: first.worker!.claimId,
        expectedRevision: first.team.revision, status: "completed", result: "Verified fixture listing evidence", evidence: ["https://example.test/jobs/1"], artifacts: ["results.txt"] });
      expect(saved.isError).not.toBe(true);
      expect(saved.structuredContent).toMatchObject({ continuation: { action: "execute", remaining: 1,
        worker: { id: "review", question: "Review saved evidence", status: "claimed" },
        dependencies: [{ id: "find", result: "Verified fixture listing evidence" }],
      } });
      const next = yield* call("dev_agent_workers", { sessionId, action: "next" });
      const second = yield* decodeReply(next.structuredContent);
      expect(second.worker?.id).toBe("review");
      expect(next.structuredContent).toMatchObject({ dependencies: [{ id: "find", result: "Verified fixture listing evidence" }], independentBackgroundAgent: false });
      const final = yield* call("dev_agent_workers", { sessionId, action: "report", workerId: "review", claimId: second.worker!.claimId,
        expectedRevision: second.team.revision, status: "completed", result: "Checked evidence and saved the final deliverable", artifacts: ["final.txt"] });
      expect((yield* decodeReply(final.structuredContent)).team.completed).toBe(true);
      const checkpoint = yield* call("dev_agent_update", { sessionId, expectedRevision: 1, status: "completed", summary: "Deliverable verified" });
      expect(checkpoint.structuredContent).toMatchObject({ status: "completed" });
      expect(f.commands).toEqual(["thread.create"]);
    }).pipe(Effect.provideService(Invocation.McpInvocationContext, invocation), Effect.provideService(McpSchema.McpServerClient, mcpClient), Effect.provide(f.layer));
  })),
);

it.effect("classifies the complete installed native tool surface", () =>
  Effect.sync(() => {
    for (const toolkit of [
      PreviewToolkit,
      PreviewControlsToolkit,
      DeviceToolkit,
      HtmlToolkit,
      AttachmentToolkit,
      EnvironmentToolkit,
      ProjectToolkit,
      WorktreeToolkit,
      ThreadToolkit,
      PullRequestsToolkit,
      OrchestratorToolkit,
    ]) {
      for (const name of Object.keys(toolkit.tools))
        expect(DIRECT_NATIVE_TOOLS.has(name) || PROVIDER_TOOLS.has(name), name).toBe(true);
    }
  }),
);

it.effect("native browser calls work without provider runs and preserve MCP images", () =>
  enabled(
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const broker = yield* Broker.PreviewAutomationBroker;
          const ready = yield* Deferred.make<void>();
          const requests: string[] = [];
          const events = yield* broker.connect({ clientId: "direct-browser-host", environmentId });
          yield* Stream.runForEach(events, (event) => {
            if (event.type === "connected") return Deferred.succeed(ready, undefined);
            requests.push(event.request.operation);
            return broker.respond({
              clientId: "direct-browser-host",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: {
                available: true,
                visible: true,
                tabId: null,
                url: "https://example.test/",
                title: "Direct page",
                loading: false,
                visibleText: "Direct page",
                interactiveElements: [],
                accessibilityTree: "- button Go [ref=e1]",
                consoleEntries: [],
                networkEntries: [],
                actionTimeline: [],
                screenshot: {
                  mimeType: "image/png",
                  data: Buffer.from("png").toString("base64"),
                  width: 10,
                  height: 5,
                },
              },
            });
          }).pipe(Effect.forkScoped);
          yield* Deferred.await(ready);
          const unselected = yield* call("preview_open", { url: "https://example.test/" });
          expect(unselected.isError).toBe(true);
          const bridge = yield* DirectBridge.DirectBridge;
          const launchInput = {
            projectId,
            title: "Cached connector workspace",
            modelSelection: { instanceId: "mcp-direct", model: "external-mcp" },
            clientRequestId: "cached-browser-test",
          };
          const launch = (payload: unknown) =>
            bridge
              .runLaunch(payload, () =>
                Effect.die("A provider-free launch must not call the provider launch handler"),
              )
              .pipe(Effect.provideService(Invocation.McpInvocationContext, invocation));
          expect((yield* launch({ ...launchInput, attachments: [{ id: "task-file" }] }).pipe(Effect.flip)).code).toBe(
            "capability_denied",
          );
          const created = yield* launch(launchInput);
          if (!isCallToolResult(created)) return yield* Effect.die("Unexpected input request");
          expect(created.isError).not.toBe(true);
          const sessionId = yield* sessionIdOf(created);
          const retry = yield* launch(launchInput);
          expect(retry).toEqual(created);
          const opened = yield* call("preview_open", { url: "https://example.test/" });
          expect(opened.isError).not.toBe(true);
          const snapshot = yield* call("preview_snapshot", {
            directSessionId: sessionId,
            includeImage: true,
          });
          expect(snapshot.isError).toBe(false);
          expect(snapshot.content.some((item) => item.type === "image")).toBe(true);
          expect(snapshot.structuredContent).toMatchObject({ title: "Direct page" });
          expect(requests).toContain("open");
          expect(requests).toContain("snapshot");
          expect(f.commands).toEqual(["thread.create"]);
          expect(f.shells.get(sessionId)?.activeRunId).toBeNull();
          yield* Ref.update(f.settings, (current) => ({
            ...current,
            enableAgentBrowserAccess: false,
          }));
          const denied = yield* call(
            "dev_tool_call",
            {
              sessionId,
              tool: "preview_open",
              arguments: {},
            },
            { ...invocation, capabilities: new Set([...invocation.capabilities, "preview"]) },
          );
          expect(denied.isError).toBe(true);
          f.shells.delete(sessionId);
          const closed = yield* call("preview_status", {});
          expect(closed.content).toEqual([
            { type: "text", text: expect.stringMatching(/unavailable.*t3_thread_launch/) },
          ]);
          const cleared = yield* call("preview_status", {});
          expect(cleared.content).toEqual([
            { type: "text", text: expect.stringMatching(/^Select a registered project/) },
          ]);
        }).pipe(Effect.provide(f.layer)),
      );
    }),
  ),
);

it.effect("rejects unauthorized, narrowed and cross-client sessions before native execution", () =>
  enabled(
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const sessionId = yield* sessionIdOf(yield* call("dev_session", { projectId }));
        for (const client of [
          { sessionId: "other", label: "Other", access: "full-access" as const },
          { sessionId: "direct-test", label: "Read only", access: "read-only" as const },
          {
            sessionId: "direct-test",
            label: "Narrowed",
            access: "full-access" as const,
            narrowedTo: { runtimeMode: "auto" as const, interactionMode: "default" as const },
          },
          { sessionId: "direct-test", label: "Peer", access: "full-access" as const, linked: true },
        ]) {
          const result = yield* call(
            "dev_tool_call",
            { sessionId, tool: "preview_open", arguments: {} },
            { ...invocation, client },
          );
          expect(result.isError).toBe(true);
          const native = yield* call(
            "preview_open",
            { directSessionId: sessionId },
            { ...invocation, client },
          ).pipe(Effect.catch((error) => Effect.succeed(new McpSchema.CallToolResult({
            isError: true, content: [{ type: "text", text: error.message }],
          }))));
          expect(native.isError).toBe(true);
        }
        for (const tool of ["delegate_task", "dev_tool_call", "future_tool"]) {
          const result = yield* call("dev_tool_call", { sessionId, tool, arguments: {} });
          expect(result.isError).toBe(true);
        }
        testEnvironment.T3_DIRECT_MCP_ENABLE_AGENT_TOOLS = "0";
        expect(
          (yield* call("dev_tool_call", { sessionId, tool: "preview_open", arguments: {} }))
            .isError,
        ).toBe(true);
        expect(f.commands).toEqual(["thread.create"]);
      }).pipe(Effect.provide(f.layer));
    }),
  ),
);

it.effect("external agent work defaults to direct execution and refuses an accidental provider launch", () =>
  enabled(
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const bridge = yield* DirectBridge.DirectBridge;
        const goal = "Research verified vacancies and record them progressively in the laptop file. Do not submit applications.";
        const started = yield* bridge.runLaunch({ projectId, title: "Vacancy research", message: goal }, () => Effect.die("A direct task must not launch a provider"));
        expect(isCallToolResult(started)).toBe(true);
        if (!isCallToolResult(started)) return;
        expect(started.structuredContent).toMatchObject({ providerStarted: false, modelSelection: { instanceId: "mcp-direct", model: "external-mcp" }, checkpoint: { goal }, runId: null });
        const sessionId = yield* sessionIdOf(started);
        expect(f.shells.get(sessionId)?.providerInstanceId).toBe("mcp-direct");
        const refused = yield* bridge.runLaunch({ projectId, title: "Research", modelSelection: { instanceId: "codex", model: "gpt-5.3-codex" } }, () => Effect.die("An implicit provider switch must be refused")).pipe(Effect.flip);
        expect(refused.message).toContain("allowProviderLaunch");
        expect(f.commands).toEqual(["thread.create"]);
      }).pipe(Effect.provideService(Invocation.McpInvocationContext, invocation), Effect.provide(f.layer));
    }),
  ),
);

it.effect("uses only the active run explicitly named or launched by the OAuth client", () =>
  enabled(
    Effect.gen(function* () {
      const f = yield* fixture;
      const id = ThreadId.make("provider-run-test");
      yield* Effect.gen(function* () {
        const bridge = yield* DirectBridge.DirectBridge;
        const run = (args: Record<string, unknown>) =>
          bridge.runNative("delegate_task", args, (payload) =>
            Effect.map(Invocation.McpInvocationContext, (scope) => ({ scope, payload })),
          );
        expect((yield* run({}).pipe(Effect.flip)).code).toBe("thread_credential_required");
        f.shells.set(id, liveThreadShell(id, { activeRunId: null }));
        expect((yield* run({ providerThreadId: id }).pipe(Effect.flip)).code).toBe(
          "parent_not_active",
        );
        const active = liveThreadShell(id);
        f.shells.set(id, active);
        const result = yield* run({ providerThreadId: id, task: "Probe" });
        expect(result.scope.client).toBe(invocation.client);
        expect(result.scope.thread).toMatchObject({
          threadId: id,
          providerInstanceId: active.providerInstanceId,
        });
        expect(result.payload).toEqual({ task: "Probe" });
        yield* bridge.runLaunch({ projectId, title: "Fixture", modelSelection: { instanceId: "codex", model: "test-model", options: { allowProviderLaunch: true } } }, () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              structuredContent: { threadId: id, runId: active.activeRunId },
              content: [],
            }),
          ),
        );
        expect((yield* run({ task: "Cached connector" })).scope.thread?.threadId).toBe(id);
        f.shells.set(id, { ...active, activeRunId: RunId.make("replacement-run") });
        expect((yield* run({}).pipe(Effect.flip)).code).toBe("parent_not_active");
        expect((yield* run({}).pipe(Effect.flip)).code).toBe("thread_credential_required");
      }).pipe(
        Effect.provideService(Invocation.McpInvocationContext, invocation),
        Effect.provide(f.layer),
      );
    }),
  ),
);

it.effect("the idle-caller exception is scoped to the exact authorized invocation", () =>
  enabled(
    Effect.gen(function* () {
      const shell = {
        ...liveThreadShell(ThreadId.make("idle-direct"), { activeRunId: null }),
        providerInstanceId: ProviderInstanceId.make("mcp-direct"),
      };
      const scope = {
        ...invocation,
        thread: {
          threadId: shell.id,
          providerInstanceId: shell.providerInstanceId,
          providerSessionId: "direct-test",
        },
      };
      const context = {
        scope,
        caller: shell,
        threads: yield* Threads.ThreadManagementService,
        limits: { runtimeMode: "full-access" as const, interactionMode: "default" as const },
      };
      expect((yield* assertLiveCaller(context).pipe(Effect.flip)).code).toBe("parent_not_active");
      yield* assertLiveCaller(context).pipe(
        Effect.provideService(DirectCaller.DirectCaller, { scope }),
      );
      expect(
        (yield* assertLiveCaller(context).pipe(
          Effect.provideService(DirectCaller.DirectCaller, { scope: { ...scope } }),
          Effect.flip,
        )).code,
      ).toBe("parent_not_active");
    }).pipe(Effect.provide(Layer.mock(Threads.ThreadManagementService)({}))),
  ),
);

it.effect("bootstraps the agent, guards PTYs and supports cached-catalog direct tools", () =>
  enabled(
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const capabilities = yield* call("dev_capabilities", {});
        expect(capabilities.structuredContent).toMatchObject({
          modelTransport: {
            sampling: false,
            nativeT3Provider: false,
            status: "client-model-channel-unavailable",
          },
        });
        const started = yield* call("dev_agent_start", {
          projectId,
          goal: "Implement and verify a change",
        });
        expect(started.isError).not.toBe(true);
        expect(started.structuredContent).toMatchObject({
          providerStarted: false,
          execution: { mode: "direct", executor: "current-mcp-model", independentBackgroundAgent: false },
          checkpoint: { goal: "Implement and verify a change", status: "working", revision: 1 },
        });
        const prompt = yield* (yield* McpServer.McpServer).getPromptResult({
          name: "t3-coding-agent",
          arguments: { goal: "Fix tests" },
        });
        expect(prompt.messages).toContainEqual({
          role: "user",
          content: { type: "text", text: expect.stringContaining("User task: Fix tests") },
        });
        const sessionId = yield* sessionIdOf(started);
        const bridge = yield* DirectBridge.DirectBridge;
        const previousShell = testEnvironment.T3_DIRECT_MCP_ENABLE_SHELL;
        yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            testEnvironment.T3_DIRECT_MCP_ENABLE_SHELL = "0";
          }),
          () =>
            Effect.gen(function* () {
              const denied = yield* call("dev_terminal", {
                sessionId,
                action: "open",
                terminalId: "test",
              });
              expect(denied.isError).toBe(true);
              testEnvironment.T3_DIRECT_MCP_ENABLE_SHELL = "1";
              const opened = yield* call("dev_terminal", { sessionId, action: "open", terminalId: "test" });
              expect(opened).toMatchObject({ structuredContent: { terminalId: "test", status: "running" } });
              expect(
                (yield* call("dev_terminal", {
                  sessionId,
                  action: "input",
                  terminalId: "test",
                  text: "echo result\r",
                })).isError,
              ).not.toBe(true);
              testEnvironment.T3_DIRECT_MCP_ENABLE_SHELL = "0";
              expect(
                (yield* call("dev_terminal", { sessionId, action: "read", terminalId: "test" }))
                  .structuredContent,
              ).toMatchObject({ history: "result" });
              expect(
                (yield* call("dev_terminal", { sessionId, action: "close", terminalId: "test" }))
                  .structuredContent,
              ).toMatchObject({ closed: true });
              expect(
                (yield* call(
                  "dev_terminal",
                  { sessionId, action: "read", terminalId: "test" },
                  {
                    ...invocation,
                    client: { sessionId: "other", label: "Other", access: "full-access" },
                  },
                )).isError,
              ).toBe(true);
              const invoke = (tool: string, args: Record<string, unknown>) =>
                bridge.runLaunch(
                  {
                    projectId,
                    title: "Cached",
                    modelSelection: {
                      instanceId: "mcp-direct",
                      model: "external-mcp",
                      options: { sessionId, direct: { tool, arguments: args } },
                    },
                  },
                  () => Effect.die("No provider should launch"),
                );
              const cached = yield* invoke("dev_agent_status", {});
              expect(isCallToolResult(cached) && cached.structuredContent).toMatchObject({
                goal: "Implement and verify a change",
              });
              const shellDenied = yield* invoke("dev_command", { command: "echo forbidden" });
              expect(isCallToolResult(shellDenied) && shellDenied.isError).toBe(true);
              expect(
                (yield* invoke("dev_agent_status", { projectId: "other" }).pipe(Effect.flip)).code,
              ).toBe("capability_denied");
              expect((yield* invoke("delegate_task", {}).pipe(Effect.flip)).code).toBe(
                "capability_denied",
              );
            }),
          () =>
            Effect.sync(() => {
              if (previousShell === undefined) delete testEnvironment.T3_DIRECT_MCP_ENABLE_SHELL;
              else testEnvironment.T3_DIRECT_MCP_ENABLE_SHELL = previousShell;
            }),
        );
        const updated = yield* call("dev_agent_update", {
          sessionId,
          expectedRevision: 1,
          status: "completed",
          summary: "Verified",
        });
        expect(updated.structuredContent).toMatchObject({ revision: 2, status: "completed" });
        expect(
          (yield* call("dev_agent_update", { sessionId, expectedRevision: 1, status: "working" }))
            .isError,
        ).toBe(true);
        expect(f.commands).toEqual(["thread.create"]);
      }).pipe(
        Effect.provideService(Invocation.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
        Effect.provide(f.layer),
      );
    }),
  ),
);

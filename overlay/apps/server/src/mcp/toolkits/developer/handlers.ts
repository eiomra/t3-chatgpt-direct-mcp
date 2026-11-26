/**
 * All filesystem roots are resolved from T3's ProjectService. No caller can
 * specify a host path. Writes are full-access only and OFF by default.
 */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Project from "../../../project/ProjectService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import * as DirectBridge from "./DirectBridge.ts";
import { DeveloperToolkit } from "./tools.ts";
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  patchWorkspaceFile,
  searchWorkspace,
} from "./workspace.ts";
import { getGitDiff, getGitStatus, runProjectScript } from "./process.ts";

const operation = <A>(invoke: () => Promise<A>) =>
  Effect.tryPromise({
    try: invoke,
    catch: (cause) =>
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: cause instanceof Error ? cause.message : "Workspace operation failed.",
      }),
  });

const projectRoot = Effect.fn("developer.projectRoot")(function* (
  projectId: Parameters<Project.ProjectService["Service"]["getById"]>[0],
  sessionId?: Parameters<DirectBridge.DirectBridge["Service"]["workspace"]>[0],
) {
  yield* readCaller();
  if (sessionId !== undefined) {
    const workspace = yield* (yield* DirectBridge.DirectBridge).workspace(sessionId);
    if (workspace.thread.projectId !== projectId)
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Session belongs to another project.",
      });
    return workspace.root;
  }
  const projects = yield* Project.ProjectService;
  const result = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(result)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Project not found or no longer registered.",
    });
  }
  return result.value.workspaceRoot;
});

const requireOptIn = (name: "T3_DIRECT_MCP_ENABLE_WRITE" | "T3_DIRECT_MCP_ENABLE_EXEC") =>
  process.env[name] === "1"
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `${name}=1 must be set on the T3 server to enable this operation.`,
        }),
      );

export const layer = McpToolAccess.toLayer(DeveloperToolkit, {
  dev_list_files: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const root = yield* projectRoot(input.projectId, input.sessionId);
      return yield* operation(() =>
        listWorkspaceFiles(root, input.relativePath ?? "", input.maxEntries ?? 150),
      );
    }),
  ),
  dev_read_file: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const root = yield* projectRoot(input.projectId, input.sessionId);
      return yield* operation(() => readWorkspaceFile(root, input.relativePath));
    }),
  ),
  dev_write_file: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* requireOptIn("T3_DIRECT_MCP_ENABLE_WRITE");
      const root = yield* projectRoot(input.projectId, input.sessionId);
      yield* recheck;
      return yield* operation(() =>
        writeWorkspaceFile(root, input.relativePath, input.content, input.expectedSha256),
      );
    }),
  ),
  dev_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const root = yield* projectRoot(input.projectId, input.sessionId);
      return yield* operation(() =>
        searchWorkspace(root, input.query, input.relativePath, input.maxMatches),
      );
    }),
  ),
  dev_patch_file: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* requireOptIn("T3_DIRECT_MCP_ENABLE_WRITE");
      const root = yield* projectRoot(input.projectId, input.sessionId);
      yield* recheck;
      return yield* operation(() =>
        patchWorkspaceFile(
          root,
          input.relativePath,
          input.oldText,
          input.newText,
          input.expectedSha256,
        ),
      );
    }),
  ),
  dev_run_script: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      yield* requireOptIn("T3_DIRECT_MCP_ENABLE_EXEC");
      const root = yield* projectRoot(input.projectId, input.sessionId);
      yield* recheck;
      return yield* operation(() => runProjectScript(root, input.script));
    }),
  ),
  dev_git_diff: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const root = yield* projectRoot(input.projectId, input.sessionId);
      return yield* operation(() => getGitDiff(root));
    }),
  ),
  dev_git_status: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const root = yield* projectRoot(input.projectId, input.sessionId);
      return yield* operation(() => getGitStatus(root));
    }),
  ),
});

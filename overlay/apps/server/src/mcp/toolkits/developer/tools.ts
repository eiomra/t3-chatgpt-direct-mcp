/** Direct ChatGPT-to-laptop development tools; no nested coding agent. */
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as DirectBridge from "./DirectBridge.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const common = {
  description: "",
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    DirectBridge.DirectBridge,
    ProjectService.ProjectService,
    ThreadManagementService.ThreadManagementService,
  ],
};
const selector = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: ProjectId,
  sessionId: Schema.optional(ThreadId),
};
const pathField = Schema.String.annotate({
  description: "A project-relative path, never absolute; .git, secrets and symlinks are excluded.",
});
const resultLine = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["file", "directory", "other"]),
});
const commandResult = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Number),
  output: Schema.String,
  truncated: Schema.Boolean,
  timedOut: Schema.Boolean,
});

const ListFiles = Tool.make("dev_list_files", {
  ...common,
  description: "List files under a registered project's relative directory; exclusions apply.",
  parameters: Schema.Struct({
    ...selector,
    relativePath: Schema.optional(pathField),
    maxEntries: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  success: Schema.Struct({ entries: Schema.Array(resultLine), truncated: Schema.Boolean }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ReadFile = Tool.make("dev_read_file", {
  ...common,
  description: "Read a UTF-8 project file, max 128 KiB. Keep the sha256 for any later write.",
  parameters: Schema.Struct({ ...selector, relativePath: pathField }),
  success: Schema.Struct({
    path: Schema.String,
    content: Schema.String,
    sha256: Schema.String,
    bytes: Schema.Number,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WriteFile = Tool.make("dev_write_file", {
  ...common,
  description:
    "Atomically replace or create a project file, max 128 KiB. expectedSha256=null creates only; otherwise pass the hash from dev_read_file to avoid overwriting concurrent edits. Requires full-access OAuth approval plus explicit server write opt-in.",
  parameters: Schema.Struct({
    ...selector,
    relativePath: pathField,
    content: Schema.String,
    expectedSha256: Schema.NullOr(Schema.String),
  }),
  success: Schema.Struct({
    path: Schema.String,
    sha256: Schema.String,
    bytes: Schema.Number,
    created: Schema.Boolean,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const RunScript = Tool.make("dev_run_script", {
  ...common,
  description:
    "Run ONLY a package.json script named test, build, lint or typecheck; never arbitrary shell commands. Requires full-access OAuth approval and explicit execution opt-in. These scripts may execute untrusted code.",
  parameters: Schema.Struct({
    ...selector,
    script: Schema.Literals(["test", "build", "lint", "typecheck"]),
  }),
  success: commandResult,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const Search = Tool.make("dev_search", {
  ...common,
  description:
    "Search literal source text recursively in a registered project. Returns paths, line numbers and matching lines, with bounded traversal/results and the file tools' secret, generated-file and symlink exclusions.",
  parameters: Schema.Struct({
    ...selector,
    query: Schema.String,
    relativePath: Schema.optional(pathField),
    maxMatches: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: Schema.Struct({
    matches: Schema.Array(
      Schema.Struct({ path: Schema.String, line: Schema.Number, text: Schema.String }),
    ),
    truncated: Schema.Boolean,
    skipped: Schema.Number,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const Patch = Tool.make("dev_patch_file", {
  ...common,
  description:
    "Apply one exact source replacement atomically. Requires the SHA-256 from dev_read_file; rejects stale files, absent matches and ambiguous matches. Include surrounding context to identify one occurrence. Write opt-in and full-access OAuth required.",
  parameters: Schema.Struct({
    ...selector,
    relativePath: pathField,
    oldText: Schema.String,
    newText: Schema.String,
    expectedSha256: Schema.String,
  }),
  success: Schema.Struct({
    path: Schema.String,
    sha256: Schema.String,
    bytes: Schema.Number,
    created: Schema.Boolean,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const GitDiff = Tool.make("dev_git_diff", {
  ...common,
  description:
    "Read the current repository diff with external diff commands disabled; output capped at 24 KiB.",
  parameters: Schema.Struct(selector),
  success: commandResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const GitStatus = Tool.make("dev_git_status", {
  ...common,
  description: "Read short Git status for the registered project.",
  parameters: Schema.Struct(selector),
  success: commandResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const DeveloperToolkit = Toolkit.make(
  ListFiles,
  ReadFile,
  WriteFile,
  Patch,
  Search,
  RunScript,
  GitDiff,
  GitStatus,
);

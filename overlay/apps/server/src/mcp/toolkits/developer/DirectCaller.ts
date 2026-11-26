import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { clientModeCeiling, type McpInvocationScope } from "../../McpInvocationContext.ts";

export class DirectCaller extends Context.Service<
  DirectCaller,
  {
    readonly scope: McpInvocationScope;
  }
>()("t3/mcp/toolkits/developer/DirectCaller") {}

// This service exists only inside one authorized bridge invocation, never on an HTTP credential.
export const allowsIdleCaller = (caller: OrchestrationV2ThreadShell, scope: McpInvocationScope) =>
  Effect.serviceOption(DirectCaller).pipe(
    Effect.map((binding) => {
      const ceiling = clientModeCeiling(scope.client);
      return (
        Option.isSome(binding) &&
        binding.value.scope === scope &&
        scope.client !== undefined &&
        scope.client.linked !== true &&
        ceiling.runtimeMode === "full-access" &&
        ceiling.interactionMode === "default" &&
        scope.thread?.threadId === caller.id &&
        caller.providerInstanceId === "mcp-direct" &&
        caller.archivedAt === null &&
        caller.deletedAt === null &&
        caller.activeRunId === null &&
        (caller.pendingBackgroundTasks?.length ?? 0) === 0 &&
        caller.runtimeMode === "full-access" &&
        caller.interactionMode === "default" &&
        process.env.T3_DIRECT_MCP_ENABLE_AGENT_TOOLS === "1"
      );
    }),
  );

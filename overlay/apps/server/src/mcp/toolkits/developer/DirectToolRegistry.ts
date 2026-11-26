import type { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { McpSchema } from "effect/ai";

export class DirectToolRegistry extends Context.Service<
  DirectToolRegistry,
  {
    readonly list: Effect.Effect<
      ReadonlyArray<{
        readonly name: string;
        readonly description: string | undefined;
        readonly inputSchema: unknown;
      }>
    >;
    readonly call: (input: {
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }) => Effect.Effect<
      McpSchema.CallToolResult,
      OrchestratorMcpFailure | McpSchema.InvalidParams | McpSchema.InternalError
    >;
  }
>()("t3/mcp/toolkits/developer/DirectToolRegistry") {}

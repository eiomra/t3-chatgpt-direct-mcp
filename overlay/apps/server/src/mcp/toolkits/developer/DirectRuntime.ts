import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DirectJobs } from "./jobs.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

const operation = <A>(run: () => Promise<A> | A) =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: cause instanceof Error ? cause.message : "Command operation failed.",
      }),
  });
const make = Effect.gen(function* () {
  const jobs = new DirectJobs(yield* HostProcess.Platform);
  yield* Effect.addFinalizer(() => operation(() => jobs.close()).pipe(Effect.ignore));
  return {
    start: Effect.fn("DirectRuntime.start")(
      (owner: string, root: string, command: string, relativePath?: string, timeoutMs?: number) =>
        operation(() => jobs.start(owner, root, command, relativePath, timeoutMs)),
    ),
    read: Effect.fn("DirectRuntime.read")(
      (owner: string, root: string, id: string, offset?: number) =>
        operation(() => jobs.read(owner, root, id, offset)),
    ),
    wait: Effect.fn("DirectRuntime.wait")(
      (owner: string, root: string, id: string, offset?: number) =>
        operation(() => jobs.wait(owner, root, id, offset)),
    ),
    input: Effect.fn("DirectRuntime.input")(
      (owner: string, root: string, id: string, text: string, end?: boolean) =>
        operation(() => jobs.input(owner, root, id, text, end)),
    ),
    stop: Effect.fn("DirectRuntime.stop")((owner: string, root: string, id: string) =>
      operation(() => jobs.stop(owner, root, id)),
    ),
  };
});
export class DirectRuntime extends Context.Service<DirectRuntime, Effect.Success<typeof make>>()(
  "t3/mcp/toolkits/developer/DirectRuntime",
) {}
export const layer = Layer.effect(DirectRuntime, make);

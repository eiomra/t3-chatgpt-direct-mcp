import { enabled } from "./flags.ts";
import {
  OrchestratorMcpFailure,
  type ThreadId,
  type TerminalSessionSnapshot,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Terminal from "../../../terminal/Manager.ts";
import * as DirectBridge from "./DirectBridge.ts";
import { safeWorkspacePath } from "./workspace.ts";

type Input = {
  sessionId: ThreadId;
  action: "open" | "read" | "input" | "resize" | "close";
  terminalId: string;
  relativePath?: string | undefined;
  text?: string | undefined;
  cols?: number | undefined;
  rows?: number | undefined;
};
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
export const execute = Effect.fn("DirectTerminal.execute")(function* (input: Input) {
  const { thread, root } = yield* (yield* DirectBridge.DirectBridge).workspace(input.sessionId);
  const manager = yield* Terminal.TerminalManager;
  const target = { threadId: thread.id, terminalId: `mcp-${input.terminalId}` };
  if (
    ["open", "input", "resize"].includes(input.action) &&
    !(yield* enabled("T3_DIRECT_MCP_ENABLE_SHELL"))
  )
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "T3_DIRECT_MCP_ENABLE_SHELL=1 is required for PTY execution.",
    });
  if (input.action === "open") {
    const cwd = yield* Effect.tryPromise({
      try: () => safeWorkspacePath(root, input.relativePath),
      catch: (cause) =>
        invalid(cause instanceof Error ? cause.message : "Invalid terminal directory."),
    });
    const opened = yield* manager
      .open({
        ...target,
        cwd,
        worktreePath: thread.worktreePath,
        ...(input.cols === undefined ? {} : { cols: input.cols }),
        ...(input.rows === undefined ? {} : { rows: input.rows }),
      })
      .pipe(Effect.mapError((cause) => invalid(cause.message)));
    return {
      ...opened,
      terminalId: input.terminalId,
      history: opened.history.slice(-24576),
      truncated: opened.history.length > 24576,
    };
  }
  if (input.action === "input") {
    if (!input.text)
      return yield* invalid(
        "input requires nonempty text, including an explicit newline to submit a command.",
      );
    yield* manager
      .write({ ...target, data: input.text })
      .pipe(Effect.mapError((cause) => invalid(cause.message)));
    return { terminalId: input.terminalId, inputAccepted: true };
  }
  if (input.action === "resize") {
    if (input.cols === undefined || input.rows === undefined)
      return yield* invalid("resize requires cols and rows.");
    yield* manager
      .resize({ ...target, cols: input.cols, rows: input.rows })
      .pipe(Effect.mapError((cause) => invalid(cause.message)));
    return { terminalId: input.terminalId, cols: input.cols, rows: input.rows };
  }
  if (input.action === "close") {
    yield* manager.close(target).pipe(Effect.mapError((cause) => invalid(cause.message)));
    return { terminalId: input.terminalId, closed: true };
  }
  let snapshot: TerminalSessionSnapshot | undefined;
  const stop = yield* manager
    .observeStream(target, (event) =>
      Effect.sync(() => {
        if (event.type === "snapshot") snapshot = event.snapshot;
      }),
    )
    .pipe(Effect.mapError((cause) => invalid(cause.message)));
  yield* Effect.sync(stop);
  if (snapshot === undefined) return yield* invalid("Terminal snapshot was unavailable.");
  return {
    ...snapshot,
    terminalId: input.terminalId,
    history: snapshot.history.slice(-24576),
    truncated: snapshot.history.length > 24576,
  };
});

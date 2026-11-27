type RecordInput = Record<string, unknown>;
const record = (value: unknown): value is RecordInput =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type LaunchRoute =
  | { kind: "direct" | "provider"; payload: RecordInput }
  | { kind: "refuse"; message: string };

export function routeAgentLaunch(payload: unknown): LaunchRoute {
  if (!record(payload)) return { kind: "refuse", message: "Pass a projectId, title and optional message as the task goal." };
  const model = payload.modelSelection;
  if (model !== undefined && !record(model)) return { kind: "refuse", message: "Omit modelSelection for direct execution, or pass a model selection object." };
  if (model !== undefined && model.instanceId !== "mcp-direct") {
    if (!record(model.options) || model.options.allowProviderLaunch !== true) {
      return { kind: "refuse", message: "You are already the task's agent. Direct research, file, terminal and browser work needs no Codex/Claude provider. Call dev_agent_start, or retry t3_thread_launch with projectId, title and message and omit modelSelection. Continue using the tools yourself. Only when the user explicitly requests a separate provider agent, set modelSelection.options.allowProviderLaunch=true with that provider's model." };
    }
    const { allowProviderLaunch: _acknowledged, ...options } = model.options;
    return { kind: "provider", payload: { ...payload, modelSelection: { ...model, options } } };
  }
  if (payload.runtimeMode !== undefined && payload.runtimeMode !== "full-access") return { kind: "refuse", message: "Direct execution requires full-access mode. With existing full-access OAuth, omit runtimeMode for direct work; otherwise report the access limitation. Do not switch providers to work around the user's requested restrictions." };
  if (payload.interactionMode !== undefined && payload.interactionMode !== "default") return { kind: "refuse", message: "Direct execution cannot act in plan mode. Keep the task in planning or obtain permission before switching to default mode." };
  if (payload.scratch === true || (payload.workspaceStrategy !== undefined && (!record(payload.workspaceStrategy) || payload.workspaceStrategy.type !== "root" || Object.keys(payload.workspaceStrategy).some((key) => key !== "type")))) return { kind: "refuse", message: "Select or register the workspace as a project, then pass its projectId for direct execution. Direct launch uses that project's existing root." };
  if (payload.attachments !== undefined && (!Array.isArray(payload.attachments) || payload.attachments.length > 0)) return { kind: "refuse", message: "Read the task files with the direct file or attachment tools and pass their context in message; direct launch does not start an attachment-processing provider." };
  const { runtimeMode: _runtime, interactionMode: _interaction, workspaceStrategy: _workspace, attachments: _attachments, scratch: _scratch, ...input } = payload;
  return { kind: "direct", payload: { ...input, modelSelection: model ?? { instanceId: "mcp-direct", model: "external-mcp" } } };
}

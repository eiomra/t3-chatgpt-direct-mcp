/** MCP model access is negotiated by the client; HTTP/SSE alone supplies none. */
export function connectedProvider(client?: { clientInfo: { name: string; version: string } }) {
  return {
    providerInstanceId: "mcp-direct",
    driverKind: "external-mcp",
    displayName: "ChatGPT / connected MCP model",
    models: [{ id: "external-mcp", label: "Current connected model" }],
    client: client?.clientInfo.name ?? null,
    executionMode: "client-driven",
    coordinator: true,
    clientDrivenWorkers: true,
    workerTool: "dev_agent_workers",
    independentBackgroundAgent: false,
    isolatedModelContexts: false,
    nativeT3Provider: false,
    canRunChildTask: false,
    canRunCrossProviderChildTask: false,
    constraints: ["Use dev_agent_workers for plans and worker question/result loops executed by the current connected model. Native delegate_task starts independent provider runs and cannot target this client-driven provider. T3 cannot start a new ChatGPT turn through this adapter."],
  };
}

export function modelTransport(
  client:
    | {
        protocolVersion: string;
        clientInfo: { name: string; version: string };
        clientCapabilities: { sampling?: { tools?: unknown; context?: unknown } | undefined };
      }
    | undefined,
) {
  const sampling = client?.clientCapabilities.sampling;
  return {
    protocolVersion: client?.protocolVersion ?? null,
    client: client?.clientInfo.name ?? null,
    clientVersion: client?.clientInfo.version ?? null,
    sampling: sampling !== undefined,
    samplingTools: sampling?.tools !== undefined,
    samplingContext: sampling?.context !== undefined,
    nativeT3Provider: false,
    status:
      sampling === undefined
        ? "client-model-channel-unavailable"
        : "sampling-declared-not-yet-verified",
    explanation:
      sampling === undefined
        ? "The current chat model can plan and execute enabled direct tools without another provider. This client has not declared sampling/createMessage, so only server-initiated model requests are unavailable; that does not block your normal tool loop. HTTP/SSE supplies transport, not an independent background model."
        : "The client declares sampling/createMessage. A reverse-request probe and a T3 provider adapter are still required; capability declaration alone does not establish a working harness.",
  };
}

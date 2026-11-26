/** MCP model access is negotiated by the client; HTTP/SSE alone supplies none. */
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
        ? "This MCP client has not declared sampling/createMessage support. The server cannot request model decisions through this connection. Streamable HTTP/SSE is a transport, not an LLM API. Direct tools remain available; they do not make the client a T3 provider."
        : "The client declares sampling/createMessage. A reverse-request probe and a T3 provider adapter are still required; capability declaration alone does not establish a working harness.",
  };
}

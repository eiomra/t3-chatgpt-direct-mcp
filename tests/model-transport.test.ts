import { test } from "node:test";
import assert from "node:assert/strict";
import { modelTransport } from "../overlay/apps/server/src/mcp/toolkits/developer/modelTransport.ts";

test("HTTP/SSE and tool access do not imply access to the client's model", () => {
  const client = {protocolVersion:"2025-06-18",clientInfo:{name:"test",version:"1"},clientCapabilities:{}};
  assert.equal(modelTransport(client).sampling, false);
  assert.equal(modelTransport(client).status, "client-model-channel-unavailable");
  assert.equal(modelTransport(undefined).nativeT3Provider, false);
  const withSampling = modelTransport({...client,clientCapabilities:{sampling:{tools:{}}}});
  assert.equal(withSampling.sampling, true);
  assert.equal(withSampling.samplingTools, true);
  assert.equal(withSampling.nativeT3Provider, false);
  assert.equal(withSampling.status, "sampling-declared-not-yet-verified");
});

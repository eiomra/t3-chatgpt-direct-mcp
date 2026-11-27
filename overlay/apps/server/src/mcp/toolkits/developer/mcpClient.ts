import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Context from "effect/Context";
import { McpSchema } from "effect/ai";

type Profile = Pick<Context.Service.Shape<typeof McpSchema.McpServerClient>, "clientId" | "clientCapabilities" | "clientInfo"> & { protocolVersion: string };

// New transports expose negotiated metadata on McpRequestContext instead of the legacy client facade.
export const clientProfile: Effect.Effect<Option.Option<Profile>> = Effect.gen(function* () {
  const client = yield* Effect.serviceOption(McpSchema.McpServerClient);
  if (Option.isSome(client)) return Option.some({ ...client.value, clientInfo: client.value.clientInfo });
  const request = yield* Effect.serviceOption(McpSchema.McpRequestContext);
  return Option.map(request, (profile) => ({ ...profile,
    clientInfo: profile.clientInfo ?? { name: "connected-mcp-client", version: "unknown" },
  }));
});

export const initializedClient = Effect.gen(function* () {
  const client = yield* Effect.serviceOption(McpSchema.McpServerClient);
  if (Option.isSome(client)) return client;
  const profile = yield* clientProfile;
  if (Option.isNone(profile) || profile.value.protocolVersion !== "2025-06-18") return Option.none();
  const value = profile.value;
  // Preserve the actual negotiated version/capabilities. This facade only enables local tool dispatch.
  return Option.some(McpSchema.McpServerClient.of({
    clientId: value.clientId,
    protocolVersion: "2025-06-18",
    clientCapabilities: value.clientCapabilities,
    clientInfo: value.clientInfo,
    initializePayload: { protocolVersion: "2025-06-18", capabilities: value.clientCapabilities, clientInfo: value.clientInfo },
    getClient: Effect.die("Reverse requests are unavailable on this bridge. Continue using the connected model's direct tool loop."),
  }));
});

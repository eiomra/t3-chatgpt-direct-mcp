import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const enabled = (name: string) =>
  Config.String(name).pipe(Config.withDefault("0"), Config.map((value) => value === "1"), Effect.orDie);

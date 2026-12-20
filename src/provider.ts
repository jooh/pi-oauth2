import { randomUUID } from "node:crypto";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import {
  openAICompletionsApi,
  openAIResponsesApi,
} from "@earendil-works/pi-ai/compat";
import {
  getBuiltinModels,
  getBuiltinProviders,
} from "@earendil-works/pi-ai/providers/all";
import { z } from "zod";
import type { Config } from "./config.ts";
import { authentication } from "./oauth.ts";

const catalog = new Map<string, Model<Api>[]>();
for (const source of getBuiltinProviders()) {
  for (const m of getBuiltinModels(source)) {
    if (!catalog.has(m.id)) catalog.set(m.id, []);
    catalog.get(m.id)!.push(m);
  }
}
export const reserved = new Set<string>([
  ...getBuiltinProviders(),
  "radius",
  "google-ai-ultra",
  "constructor",
  "prototype",
]);
const listing = z.object({
  data: z.array(z.object({ id: z.string().trim().min(1) })),
});

export function model(
  config: Config,
  provider: string,
  id: string,
): Model<Api> {
  const matches = catalog.get(id) ?? [];
  const first = matches[0];
  const known = matches.every(
    (m) =>
      m.contextWindow === first.contextWindow &&
      m.maxTokens === first.maxTokens &&
      m.reasoning === first.reasoning &&
      m.input.join() === first.input.join(),
  )
    ? first
    : undefined;
  const overrides = Object.hasOwn(config.modelOverrides, id)
    ? config.modelOverrides[id]
    : {};
  return {
    id,
    provider,
    api: config.api,
    baseUrl: config.baseUrl,
    name: known?.name ?? id,
    input: known?.input ?? ["text"],
    reasoning: known?.reasoning ?? false,
    contextWindow: known?.contextWindow ?? 8192,
    maxTokens: known?.maxTokens ?? 2048,
    cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...overrides,
  };
}

export function makeProvider(
  id: string,
  c: Config,
  warn: (message: string) => void,
): Provider {
  const name = c.name ?? id;
  const { auth, check } = authentication(c, name);
  // Reuse only the built-in streaming functions. Credentials and models are ours.
  const adapter =
    c.api === "openai-responses"
      ? openAIResponsesApi()
      : openAICompletionsApi();
  const fallback = randomUUID();
  function headers(session?: string) {
    return Object.fromEntries(
      Object.entries(c.headers).map(([k, v]) => [
        k,
        v.replaceAll("{sessionId}", session || fallback),
      ]),
    );
  }
  let models: Model<Api>[] = [];
  return {
    id,
    name,
    baseUrl: c.baseUrl,
    auth: { oauth: auth },
    getModels: () => models,
    async refreshModels(ctx) {
      const publish = (next: Model<Api>[]) =>
        ctx.publish({
          update: () => {
            models = next;
          },
        });
      if (ctx.credential?.type !== "oauth") {
        await publish([]);
        return;
      }
      if (!ctx.allowNetwork) return;
      let reason = "check configuration or connectivity";
      try {
        const token = check(ctx.credential);
        const res = await fetch(c.baseUrl + "/models", {
          redirect: "error",
          headers: { ...headers(), Authorization: "Bearer " + token },
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(10000)]),
        });
        if (!res.ok) {
          reason = "HTTP " + res.status;
          throw Error();
        }
        reason = "invalid model list";
        const { data } = listing.parse(await res.json());
        const ids = new Set(data.map((m) => m.id));
        await publish([...ids].map((key) => model(c, id, key)));
      } catch {
        if (ctx.signal.aborted) return;
        if (await publish([]))
          warn(
            id +
              ": discovery failed (" +
              reason +
              "). Retry with /oauth2-refresh.",
          );
      }
    },
    stream(m, ctx, opts) {
      return adapter.stream(m, ctx, {
        ...opts,
        headers: { ...opts?.headers, ...headers(opts?.sessionId) },
      });
    },
    streamSimple(m, ctx, opts) {
      return adapter.streamSimple(m, ctx, {
        ...opts,
        headers: { ...opts?.headers, ...headers(opts?.sessionId) },
      });
    },
  };
}

import { z } from "zod";
import { validateHeaderName, validateHeaderValue } from "node:http";

export function local(u: URL) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
}
const endpoint = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return (
    !u.username &&
    !u.password &&
    !u.hash &&
    (u.protocol === "https:" || (local(u) && u.protocol === "http:"))
  );
});
const nonempty = z.string().trim().min(1);
const limits = z.strictObject({
  name: nonempty.optional(),
  contextWindow: z.int().positive().optional(),
  maxTokens: z.int().positive().optional(),
  reasoning: z.boolean().optional(),
  input: z
    .array(z.enum(["text", "image"]))
    .min(1)
    .optional(),
  cost: z
    .strictObject({
      input: z.number().nonnegative(),
      output: z.number().nonnegative(),
      cacheRead: z.number().nonnegative(),
      cacheWrite: z.number().nonnegative(),
    })
    .optional(),
});
export const schema = z.strictObject({
  name: nonempty.optional(),
  baseUrl: endpoint
    .refine((s) => URL.canParse(s) && !new URL(s).search)
    .transform((s) => s.replace(/\/+$/, "")),
  api: z
    .enum(["openai-completions", "openai-responses"])
    .default("openai-completions"),
  headers: z
    .record(nonempty, nonempty)
    .default({})
    .refine((headers) => {
      try {
        for (const [k, v] of Object.entries(headers)) {
          if (
            /^(authorization|host|cookie|content-length|transfer-encoding|proxy-authorization)$/i.test(
              k,
            )
          )
            return false;
          validateHeaderName(k);
          validateHeaderValue(k, v);
        }
        return true;
      } catch {
        return false;
      }
    }),
  modelOverrides: z.record(nonempty, limits).default({}),
  oauth: z.strictObject({
    issuer: endpoint.refine((s) => URL.canParse(s) && !new URL(s).search),
    clientId: nonempty,
    scopes: z.array(nonempty).default([]),
    flow: z.enum(["pkce", "device"]).default("pkce"),
    redirectUri: endpoint
      .refine((s) => {
        if (!URL.canParse(s)) return false;
        const u = new URL(s);
        return local(u) && u.protocol === "http:" && !!u.port && !u.search;
      })
      .default("http://127.0.0.1:8765/callback"),
    authorizationEndpoint: endpoint.optional(),
    tokenEndpoint: endpoint.optional(),
    deviceAuthorizationEndpoint: endpoint.optional(),
  }),
});
export type Config = z.infer<typeof schema>;

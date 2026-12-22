import {
  getSupportedThinkingLevels,
  type Api,
  type Model,
  type ModelInputModality,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import { z } from "zod";

// Only IDs are required. A malformed optional field must not invalidate its
// siblings or clear the entire provider. Never accept routing or auth here.
function optional<T extends z.ZodType>(field: T) {
  return field.optional().catch(undefined);
}
const tokens = optional(z.int().positive());
const strings = optional(z.array(z.string()));
const entry = z.object({
  id: z.string().trim().min(1),
  name: optional(z.string().trim().min(1)),
  // OpenCode
  limit: optional(z.object({ context: tokens, output: tokens })),
  modalities: optional(z.object({ input: strings })),
  capabilities: optional(
    z.object({
      reasoning: optional(
        z.object({
          supported: optional(z.boolean()),
          effort: strings,
          toggle: optional(z.boolean()),
        }),
      ),
    }),
  ),
  // DeepSeek
  context_window: tokens,
  max_output_tokens: tokens,
  input_modalities: strings,
  effort: optional(z.object({ supported_levels: strings })),
  // OpenRouter
  context_length: tokens,
  top_provider: optional(z.object({ max_completion_tokens: tokens })),
  architecture: optional(z.object({ input_modalities: strings })),
  supported_parameters: strings,
});
export const listing = z.object({ data: z.array(entry) });
export type Entry = z.infer<typeof entry>;

const levels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
function effortMap(
  effort?: string[],
  toggle = false,
): ThinkingLevelMap | undefined {
  if (!effort || !levels.some((level) => effort.includes(level))) return;
  const map: ThinkingLevelMap = {
    off:
      effort.includes("none") || effort.includes("off") || toggle
        ? "none"
        : null,
  };
  for (const level of levels)
    map[level] = effort.includes(level) ? level : null;
  return map;
}

function inputs(values?: string[]): ModelInputModality[] | undefined {
  if (!values) return;
  const result: ModelInputModality[] = [];
  if (values.includes("text")) result.push("text");
  if (values.some((v) => v === "image" || v.startsWith("image/")))
    result.push("image");
  return result.length ? result : undefined;
}

export function metadata(m: Entry, matches: Model<Api>[]) {
  const first = matches[0];
  const commonInput = first?.input.filter((i) =>
    matches.every((other) => other.input.includes(i)),
  );
  const live = m.capabilities?.reasoning;
  const effort = effortMap(
    live?.effort ?? m.effort?.supported_levels,
    live?.toggle,
  );
  const reasoning =
    live?.supported ??
    Boolean(
      effort ||
      m.supported_parameters?.some(
        (p) => p === "reasoning" || p === "reasoning_effort",
      ) ||
      (first && matches.every((other) => other.reasoning)),
    );
  const supported = matches.map(getSupportedThinkingLevels);
  const common = supported[0]?.filter((level) =>
    supported.every((set) => set.includes(level)),
  );
  return {
    name: m.name ?? first?.name ?? m.id,
    input:
      inputs(
        m.modalities?.input ??
          m.input_modalities ??
          m.architecture?.input_modalities,
      ) ??
      (commonInput?.length ? commonInput : (["text"] as ModelInputModality[])),
    reasoning,
    thinkingLevelMap: reasoning ? (effort ?? effortMap(common)) : undefined,
    contextWindow:
      m.limit?.context ??
      m.context_window ??
      m.context_length ??
      (first ? Math.min(...matches.map((other) => other.contextWindow)) : 8192),
    maxTokens:
      m.limit?.output ??
      m.max_output_tokens ??
      m.top_provider?.max_completion_tokens ??
      (first ? Math.min(...matches.map((other) => other.maxTokens)) : 2048),
    cost: first?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

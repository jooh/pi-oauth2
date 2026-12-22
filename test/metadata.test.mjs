import test from "node:test";
import assert from "node:assert/strict";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { listing, metadata } from "../src/metadata.ts";
import { model } from "../src/provider.ts";
import { schema } from "../src/config.ts";

function resolve(entry, modelOverrides = {}) {
  const config = schema.parse({
    baseUrl: "https://gateway.example/v1",
    api: "openai-responses",
    oauth: { issuer: "https://login.example", clientId: "pi" },
    modelOverrides,
  });
  return model(config, "gateway", listing.parse({ data: [entry] }).data[0]);
}

for (const [id, output] of [
  ["deepseek-v4.1-flash", 384000],
  ["glm-5.3-flash", 131072],
]) {
  test(
    id + " uses gateway capabilities while preserving configured transport",
    () => {
      const m = resolve({
        id,
        name: "Live model",
        limit: { context: 1000000, output },
        modalities: { input: ["text", "image/jpeg", "image/png", "video/mp4"] },
        capabilities: {
          reasoning: { supported: true, effort: ["low", "high", "max"] },
        },
        recommended_api: "chat-completions",
        api: { "chat-completions": { base_url: "https://other.example" } },
        baseUrl: "https://other.example",
        headers: { Authorization: "bad" },
      });
      assert.equal(m.name, "Live model");
      assert.equal(m.contextWindow, 1000000);
      assert.equal(m.maxTokens, output);
      assert.deepEqual(m.input, ["text", "image"]);
      assert.deepEqual(getSupportedThinkingLevels(m), ["low", "high", "max"]);
      assert.equal(m.api, "openai-responses");
      assert.equal(m.provider, "gateway");
      assert.equal(m.baseUrl, "https://gateway.example/v1");
      assert.equal(m.headers, undefined);
    },
  );
}

test("explicit overrides win independently and disabling reasoning clears effort levels", () => {
  const m = resolve(
    {
      id: "new",
      limit: { context: 32000, output: 8192 },
      capabilities: { reasoning: { supported: true, effort: ["max"] } },
    },
    { new: { contextWindow: 16000, reasoning: false } },
  );
  assert.equal(m.contextWindow, 16000);
  assert.equal(m.maxTokens, 8192);
  assert.equal(m.reasoning, false);
  assert.equal(m.thinkingLevelMap, undefined);
});

test("optional metadata fails per field, including unknown modalities and effort levels", () => {
  const m = resolve({
    id: "new",
    name: 42,
    limit: { context: -1, output: 5000 },
    modalities: { input: ["audio"] },
    capabilities: { reasoning: { supported: true, effort: ["future"] } },
  });
  assert.equal(m.name, "new");
  assert.equal(m.contextWindow, 8192);
  assert.equal(m.maxTokens, 5000);
  assert.deepEqual(m.input, ["text"]);
  assert.equal(m.reasoning, true);
  assert.equal(m.thinkingLevelMap, undefined);
  assert.throws(() => listing.parse({ data: [{ id: " " }] }));
});

test("DeepSeek and OpenRouter listings work without catalog matches", () => {
  const deep = resolve({
    id: "new",
    context_window: 1048576,
    max_output_tokens: 393216,
    input_modalities: ["text", "image"],
    effort: { supported_levels: ["none", "high"] },
  });
  assert.equal(deep.contextWindow, 1048576);
  assert.equal(deep.maxTokens, 393216);
  assert.deepEqual(deep.input, ["text", "image"]);
  assert.deepEqual(getSupportedThinkingLevels(deep), ["off", "high"]);
  const router = resolve({
    id: "new",
    context_length: 64000,
    top_provider: { max_completion_tokens: 4096 },
    architecture: { input_modalities: ["text", "image"] },
    supported_parameters: ["reasoning"],
  });
  assert.equal(router.contextWindow, 64000);
  assert.equal(router.maxTokens, 4096);
  assert.deepEqual(router.input, ["text", "image"]);
  assert.equal(router.reasoning, true);
});

test("catalog disagreement only affects the disputed fields", () => {
  const a = {
    contextWindow: 1000000,
    maxTokens: 384000,
    input: ["text", "image"],
    reasoning: true,
    thinkingLevelMap: { max: "max" },
  };
  const b = {
    ...a,
    contextWindow: 1048576,
    maxTokens: 131072,
    thinkingLevelMap: { off: null, medium: null, max: "max" },
  };
  const m = metadata({ id: "example" }, [a, b]);
  assert.equal(m.contextWindow, 1000000);
  assert.equal(m.maxTokens, 131072);
  assert.deepEqual(m.input, ["text", "image"]);
  assert.deepEqual(getSupportedThinkingLevels(m), [
    "minimal",
    "low",
    "high",
    "max",
  ]);
  const partial = metadata(
    {
      id: "example",
      limit: { output: 300000 },
      capabilities: { reasoning: { supported: false } },
    },
    [a, b],
  );
  assert.equal(partial.contextWindow, 1000000);
  assert.equal(partial.maxTokens, 300000);
  assert.equal(partial.reasoning, false);
  const mixed = metadata({ id: "example" }, [
    a,
    { ...b, input: ["text"], reasoning: false },
  ]);
  assert.deepEqual(mixed.input, ["text"]);
  assert.equal(mixed.reasoning, false);
});

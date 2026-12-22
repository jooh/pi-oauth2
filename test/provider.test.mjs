import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { normalizeContext } from "@earendil-works/pi-ai";
import { schema } from "../src/config.ts";
import { makeProvider, model } from "../src/provider.ts";

const issuer = "https://login.example.com";
const options = {
  baseUrl: "https://api.example.com/v1",
  oauth: { issuer, clientId: "cli" },
};
const controller = new AbortController();
const signal = controller.signal;
const publish = async (p) => {
  assert.equal(p.persist, undefined);
  p.update();
  return true;
};
const token = {
  token_type: "Bearer",
  access_token: "sample",
  refresh_token: "renew",
  expires_in: 3600,
};

test("validation and overrides", () => {
  for (const baseUrl of [
    "http://api.example.com",
    "https://user:pass@example.com",
    "file:///tmp/x",
  ])
    assert.equal(schema.safeParse({ ...options, baseUrl }).success, false);
  assert.throws(() =>
    schema.parse({ ...options, headers: { Authorization: "bad" } }),
  );
  const c = schema.parse({
    ...options,
    modelOverrides: { custom: { contextWindow: 32000 } },
  });
  assert.equal(model(c, "sample", { id: "custom" }).contextWindow, 32000);
  assert.equal(model(c, "sample", { id: "unknown" }).reasoning, false);
  assert.equal(model(c, "sample", { id: "unknown" }).maxTokens, 2048);
});

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "http://127.0.0.1:" + server.address().port;
}

function events(api, tools) {
  if (api === "openai-completions") {
    const delta = tools
      ? {
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "echo", arguments: "{}" },
            },
          ],
        }
      : { content: "hello" };
    return [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      {
        choices: [
          { index: 0, delta: {}, finish_reason: tools ? "tool_calls" : "stop" },
        ],
      },
    ];
  }
  const item = tools
    ? {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "echo",
        arguments: "{}",
      }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        content: [{ type: "output_text", text: "hello", annotations: [] }],
      };
  return [
    { type: "response.created", response: { id: "resp_1" } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, content: [], arguments: "" },
    },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: { id: "resp_1", status: "completed", output: [item] },
    },
  ];
}

for (const flow of ["pkce", "device"])
  for (const api of ["openai-completions", "openai-responses"])
    test(flow + " " + api, async (t) => {
      let tools = false,
        listing = {
          data: [
            {
              id: "sample-model",
              limit: { context: 64000, output: 4096 },
              capabilities: {
                reasoning: { supported: true, effort: ["low", "high", "max"] },
              },
            },
          ],
        },
        challenge,
        polls = 0;
      const baseUrl = await listen(t, (req, res) => {
        assert.equal(req.headers.authorization, "Bearer sample");
        assert.ok(req.headers["x-session"]);
        if (req.url === "/models") return res.end(JSON.stringify(listing));
        assert.equal(
          req.url,
          api === "openai-completions" ? "/chat/completions" : "/responses",
        );
        assert.equal(req.headers["x-session"], "conversation");
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const ev of events(api, tools))
          res.write("data: " + JSON.stringify(ev) + "\n\n");
        res.end("data: [DONE]\n\n");
      });
      const original = globalThis.fetch;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!String(url).startsWith(issuer)) return original(url, init);
        if (String(url).includes(".well-known"))
          return Response.json({
            issuer,
            authorization_endpoint: issuer + "/authorize",
            token_endpoint: issuer + "/token",
            device_authorization_endpoint: issuer + "/device",
          });
        if (String(url).endsWith("/device"))
          return Response.json({
            device_code: "code",
            user_code: "ABC",
            verification_uri: issuer + "/verify",
            interval: 1,
            expires_in: 30,
          });
        const body = new URLSearchParams(init.body);
        assert.equal(body.get("client_id"), "cli");
        if (body.has("refresh_token"))
          return Response.json({
            ...token,
            access_token: "new",
            refresh_token: undefined,
          });
        if (flow === "pkce") {
          assert.equal(body.get("redirect_uri"), expectedRedirect);
          assert.equal(
            createHash("sha256")
              .update(body.get("code_verifier"))
              .digest("base64url"),
            challenge,
          );
        } else if (!polls++)
          return Response.json(
            { error: "authorization_pending" },
            { status: 400 },
          );
        return Response.json(token);
      });
      const warnings = [];
      const cfg = schema.parse({
        ...options,
        baseUrl,
        api,
        headers: { "x-session": "{sessionId}" },
        oauth: {
          ...options.oauth,
          flow,
          redirectUri: "http://127.0.0.1:0/callback",
        },
      });
      const p = makeProvider("sample", cfg, (m) => warnings.push(m));
      let callback, expectedRedirect;
      const credential = await p.auth.oauth.login({
        signal,
        notify(event) {
          if (flow === "device") {
            assert.equal(event.userCode, "ABC");
            return;
          }
          const url = new URL(event.url);
          challenge = url.searchParams.get("code_challenge");
          const redirect = new URL(url.searchParams.get("redirect_uri"));
          expectedRedirect = redirect.href;
          assert.ok(Number(redirect.port) > 0);
          callback = (async () => {
            assert.equal(
              (await original(redirect + "?code=x&state=bad")).status,
              400,
            );
            assert.equal(
              (
                await original(
                  redirect + "?code=x&state=" + url.searchParams.get("state"),
                )
              ).status,
              200,
            );
          })();
        },
      });
      await callback;
      const rotated = await p.auth.oauth.refresh(credential, signal);
      assert.equal(rotated.refresh, "renew");
      assert.equal(rotated.access, "new");
      const ctx = { publish, signal, credential, allowNetwork: true };
      await p.refreshModels(ctx);
      assert.equal(p.getModels()[0].id, "sample-model");
      assert.equal(p.getModels()[0].contextWindow, 64000);
      assert.equal(p.getModels()[0].maxTokens, 4096);
      assert.equal(p.getModels()[0].thinkingLevelMap.medium, null);
      for (tools of [false, true]) {
        const context = normalizeContext({
          messages: [{ role: "user", content: "Hi", timestamp: Date.now() }],
        });
        let payload;
        const result = await p
          .streamSimple(p.getModels()[0], context, {
            apiKey: credential.access,
            sessionId: "conversation",
            reasoning: "low",
            onPayload(body) {
              payload = body;
            },
          })
          .result();
        if (api === "openai-responses") {
          assert.equal(payload.max_output_tokens, 4096);
          assert.equal(payload.reasoning.effort, "low");
        } else {
          assert.equal(
            payload.max_completion_tokens ?? payload.max_tokens,
            4096,
          );
          assert.equal(payload.reasoning_effort, "low");
        }
        assert.equal(
          result.content[0]?.type,
          tools ? "toolCall" : "text",
          result.errorMessage,
        );
        assert.equal(
          tools ? result.content[0].name : result.content[0].text,
          tools ? "echo" : "hello",
        );
      }
      listing = { error: "sample secret" };
      await p.refreshModels(ctx);
      assert.deepEqual(p.getModels(), []);
      assert.equal(warnings.length, 1);
      assert.ok(!warnings[0].includes("secret"));
      listing = { data: [] };
      await p.refreshModels(ctx);
      assert.equal(warnings.length, 1);
      listing = { data: [{ id: "another" }] };
      await p.refreshModels(ctx);
      assert.equal(p.getModels()[0].id, "another");
      await p.refreshModels({
        ...ctx,
        credential: undefined,
        allowNetwork: false,
      });
      assert.deepEqual(p.getModels(), []);
    });

test("issuer mismatch fails closed without disclosing metadata", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ issuer: "https://other.example.com", secret: "private" }),
  );
  const p = makeProvider("fixture", schema.parse(options), assert.fail);
  await assert.rejects(
    p.auth.oauth.login({ signal, notify: assert.fail }),
    /^Error: OAuth login failed: check issuer/,
  );
});

test("explicit endpoints skip discovery, support cancellation and reject cross-provider reuse", async (t) => {
  const c = schema.parse({
    ...options,
    oauth: {
      ...options.oauth,
      flow: "device",
      deviceAuthorizationEndpoint: issuer + "/device",
      tokenEndpoint: issuer + "/token",
    },
  });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(String(url));
    return Response.json({
      device_code: "code",
      user_code: "ABC",
      verification_uri: issuer + "/verify",
      interval: 1,
      expires_in: 30,
    });
  });
  const p = makeProvider("fixture", c, assert.fail);
  const cancel = new AbortController();
  await assert.rejects(
    p.auth.oauth.login({ signal: cancel.signal, notify: () => cancel.abort() }),
    { name: "AbortError" },
  );
  assert.deepEqual(requests, [issuer + "/device"]);
  await assert.rejects(
    p.auth.oauth.toAuth({
      type: "oauth",
      access: "credential",
      binding: "other",
    }),
    /configuration changed/,
  );
});

test("invalid URL is isolated to one entry", () => {
  assert.equal(
    schema.safeParse({ ...options, baseUrl: "invalid" }).success,
    false,
  );
  assert.equal(
    schema.safeParse({
      ...options,
      oauth: { ...options.oauth, redirectUri: "bad" },
    }).success,
    false,
  );
});

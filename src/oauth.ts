import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createHash } from "node:crypto";
import * as oauth from "oauth4webapi";
import type {
  OAuthAuth,
  OAuthCredential,
  ProviderAuthInteraction,
} from "@earendil-works/pi-ai";
import type { Config } from "./config.ts";

type Settings = Config["oauth"];
const timeout = (signal: AbortSignal, ms = 15000) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)]);

async function metadata(c: Settings, signal: AbortSignal) {
  const issuer = new URL(c.issuer);
  let as: oauth.AuthorizationServer = { issuer: c.issuer };
  if (
    !c.tokenEndpoint ||
    !(c.flow === "device"
      ? c.deviceAuthorizationEndpoint
      : c.authorizationEndpoint)
  ) {
    for (const algorithm of ["oidc", "oauth2"] as const) {
      const res = await oauth.discoveryRequest(issuer, {
        algorithm,
        signal: timeout(signal),
      });
      if (algorithm === "oidc" && res.status === 404) continue;
      as = await oauth.processDiscoveryResponse(issuer, res);
      if (as.issuer !== c.issuer) throw Error("Issuer mismatch");
      break;
    }
  }
  as = {
    ...as,
    authorization_endpoint:
      c.authorizationEndpoint ?? as.authorization_endpoint,
    device_authorization_endpoint:
      c.deviceAuthorizationEndpoint ?? as.device_authorization_endpoint,
    token_endpoint: c.tokenEndpoint ?? as.token_endpoint,
  };
  const entry =
    c.flow === "device"
      ? as.device_authorization_endpoint
      : as.authorization_endpoint;
  for (const endpoint of [entry, as.token_endpoint]) {
    if (!endpoint || new URL(endpoint).protocol !== "https:")
      throw Error("Missing or insecure OAuth endpoint");
  }
  return as;
}

async function browser(
  c: Settings,
  as: oauth.AuthorizationServer,
  client: oauth.Client,
  ui: ProviderAuthInteraction,
) {
  const signal = timeout(ui.signal, 300000);
  const verifier = oauth.generateRandomCodeVerifier();
  const state = oauth.generateRandomState();
  const url = new URL(as.authorization_endpoint!);
  const params = {
    client_id: c.clientId,
    response_type: "code",
    state,
    code_challenge_method: "S256",
    code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (c.scopes.length) url.searchParams.set("scope", c.scopes.join(" "));
  const redirect = new URL(c.redirectUri);
  const server = createServer();
  try {
    server.listen(
      Number(redirect.port),
      redirect.hostname === "[::1]"
        ? "::1"
        : redirect.hostname === "localhost"
          ? "127.0.0.1"
          : redirect.hostname,
    );
    await once(server, "listening", { signal });
    // Bind first so an ephemeral callback port is reserved through the exchange.
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("No callback listener");
    let redirectUri = c.redirectUri;
    if (redirect.port === "0") {
      redirect.port = String(address.port);
      redirectUri = redirect.href;
    }
    url.searchParams.set("redirect_uri", redirectUri);
    const result = new Promise<URLSearchParams>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
      server.on("request", (req, res) => {
        let callback: URL;
        try {
          callback = new URL(req.url ?? "/", redirect);
        } catch {
          res.writeHead(400).end();
          return;
        }
        res.setHeader("Content-Type", "text/plain");
        res.setHeader("Cache-Control", "no-store");
        if (
          callback.origin !== redirect.origin ||
          req.method !== "GET" ||
          callback.pathname !== redirect.pathname ||
          callback.searchParams.get("state") !== state
        ) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        try {
          resolve(oauth.validateAuthResponse(as, client, callback, state));
          res.end("Return to Pi to finish signing in.");
        } catch (err) {
          res.writeHead(400).end("Sign-in failed.");
          reject(err);
        }
      });
    });
    ui.notify({ type: "auth_url", url: url.href });
    const code = await result;
    const res = await oauth.authorizationCodeGrantRequest(
      as,
      client,
      oauth.None(),
      code,
      redirectUri,
      verifier,
      { signal: timeout(signal) },
    );
    return await oauth.processAuthorizationCodeResponse(as, client, res);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function device(
  c: Settings,
  as: oauth.AuthorizationServer,
  client: oauth.Client,
  ui: ProviderAuthInteraction,
) {
  const res = await oauth.deviceAuthorizationRequest(
    as,
    client,
    oauth.None(),
    c.scopes.length ? { scope: c.scopes.join(" ") } : {},
    { signal: timeout(ui.signal) },
  );
  const d = await oauth.processDeviceAuthorizationResponse(as, client, res);
  if (new URL(d.verification_uri).protocol !== "https:")
    throw Error("Invalid device verification URI");
  let interval = d.interval ?? 5;
  ui.notify({
    type: "device_code",
    userCode: d.user_code,
    verificationUri: d.verification_uri,
    intervalSeconds: interval,
    expiresInSeconds: d.expires_in,
  });
  const signal = timeout(ui.signal, d.expires_in * 1000);
  while (true) {
    await sleep(interval * 1000, undefined, { signal });
    try {
      const response = await oauth.deviceCodeGrantRequest(
        as,
        client,
        oauth.None(),
        d.device_code,
        { signal: timeout(signal) },
      );
      return await oauth.processDeviceCodeResponse(as, client, response);
    } catch (err) {
      if (!(err instanceof oauth.ResponseBodyError)) throw err;
      if (err.error === "slow_down") interval += 5;
      else if (err.error !== "authorization_pending") throw err;
    }
  }
}

export function authentication(config: Config, name: string) {
  const c = config.oauth;
  const client = { client_id: c.clientId };
  const binding = createHash("sha256")
    .update(JSON.stringify([config.baseUrl, c]))
    .digest("hex");
  function check(cred: OAuthCredential) {
    if (cred.binding !== binding)
      throw Error("Provider configuration changed. Sign in again.");
    return cred.access;
  }
  function credential(
    t: oauth.TokenEndpointResponse,
    previous = "",
  ): OAuthCredential {
    if (t.token_type.toLowerCase() !== "bearer")
      throw Error("Expected bearer token");
    const lifetime = t.expires_in ?? 3600;
    return {
      type: "oauth",
      access: t.access_token,
      refresh: t.refresh_token ?? previous,
      binding,
      expires: Date.now() + 1000 * (lifetime - Math.min(60, lifetime / 10)),
    };
  }
  const auth: OAuthAuth = {
    name,
    async login(ui) {
      try {
        const as = await metadata(c, ui.signal);
        return credential(
          await (c.flow === "device" ? device : browser)(c, as, client, ui),
        );
      } catch (err) {
        ui.signal.throwIfAborted();
        const code =
          err instanceof oauth.ResponseBodyError &&
          [
            "access_denied",
            "invalid_client",
            "invalid_scope",
            "expired_token",
          ].includes(err.error)
            ? err.error
            : "check issuer, client, scopes and redirect URI";
        throw Error("OAuth login failed: " + code);
      }
    },
    async refresh(old, signal) {
      check(old);
      if (!old.refresh) throw Error("No refresh token. Sign in again.");
      try {
        const as = await metadata(c, signal);
        const res = await oauth.refreshTokenGrantRequest(
          as,
          client,
          oauth.None(),
          old.refresh,
          { signal: timeout(signal) },
        );
        return credential(
          await oauth.processRefreshTokenResponse(as, client, res),
          old.refresh,
        );
      } catch {
        throw Error(
          "OAuth refresh failed. Check connectivity or sign in again.",
        );
      }
    },
    async toAuth(cred) {
      return { apiKey: check(cred) };
    },
  };
  return { auth, check };
}

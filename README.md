# pi-oauth2

Add OAuth 2.0 providers with live model discovery to interactive Pi. Sign in with `/login`, pick live models in `/model`, and choose OpenAI Chat Completions or Responses per provider.

Built for OpenAI-compatible APIs and LLM gateways that authenticate users with OAuth 2.0 bearer tokens (such as Agent Gateway or LiteLLM) and expose `GET /models`.

## Quick start

**Requirements:** Pi 1.10+, Node 22.18+, and an `oauth2.json` config (or OAuth settings) from your service admin.

### 1. Install

```sh
pi install git:github.com/jooh/pi-oauth2
```

### 2. Configure

Save your provider config to `~/.pi/agent/oauth2.json` (or your custom Pi agent directory). If the file already exists, add another entry under `providers` using a unique lowercase ID (letters, digits, `-`, `_`).

```json
{
  "providers": {
    "team-ai": {
      "baseUrl": "https://api.example.com/v1",
      "api": "openai-responses",
      "oauth": {
        "issuer": "https://login.example.com",
        "clientId": "pi-cli",
        "scopes": ["inference", "offline_access"]
      }
    }
  }
}
```

### 3. Sign in

1. Start Pi (or run `/reload`) and sign in with `/login team-ai` (or choose the provider from `/login`).
2. Select a discovered model in `/model`. Pi 1.10 may not set a default model automatically on first login.
3. Use `/oauth2-refresh` to reload the model list, and `/logout` to clear saved credentials.

## Configuration reference

| Field | Default | Description |
| --- | --- | --- |
| `baseUrl` | *required* | API root including version prefix (e.g. `https://api.example.com/v1`). HTTPS required (HTTP allowed for loopback). |
| `api` | `openai-completions` | Wire protocol: `openai-completions` or `openai-responses`. |
| `name` | provider key | Optional display name shown in Pi. |
| `headers` | `{}` | Extra headers sent to the API only (never auth headers). Supports `{sessionId}` interpolation, e.g. `{"X-Session-Id": "{sessionId}"}`. |
| `modelOverrides` | `{}` | Per-model metadata overrides keyed by exact model ID (`name`, `input` (`["text"]`/`["image"]`), `reasoning`, `contextWindow`, `maxTokens`, `cost` per million tokens). Never adds models absent from `/models`. |
| `oauth.issuer` | *required* | OAuth/OIDC issuer URL. Used for discovery (`/.well-known/openid-configuration`, falling back to `/.well-known/oauth-authorization-server` on 404). |
| `oauth.clientId` | *required* | Public OAuth 2.0 client ID. No client secret is used. |
| `oauth.scopes` | `[]` | Scopes to request. Include `offline_access` if your issuer requires it for refresh tokens. |
| `oauth.flow` | `pkce` | `pkce` (local browser callback) or `device` (Device Authorization Grant for remote/headless terminals). |
| `oauth.redirectUri` | `http://127.0.0.1:8765/callback` | Loopback HTTP callback URL with a port. Use port `0` (e.g. `http://localhost:0/callback`) for an ephemeral port if your IdP allows dynamic loopback ports. |
| `oauth.*Endpoint` | discovered | Optional HTTPS overrides: `authorizationEndpoint`, `tokenEndpoint`, `deviceAuthorizationEndpoint`. Providing both endpoints for the active flow skips discovery. |

## Admin setup

Register a single **public client** (no client secret) with your identity provider. All users share the same `clientId` and sign in with their own accounts.

1. Enable **Authorization Code + PKCE (S256)** and register the loopback redirect URI `http://127.0.0.1:8765/callback` (or your chosen loopback URI).
2. For SSH or headless environments, enable **Device Authorization Grant** and set `"flow": "device"` in the config you share.
3. Grant the client the delegated API scopes your gateway requires.
4. Share a ready-to-paste `oauth2.json` snippet with your users.

### Identity provider notes

- **AWS Cognito:** Create a User Pool app client **without a client secret**, enable Authorization code grant, and add `http://127.0.0.1:8765/callback` to Allowed callback URLs. Set `issuer` to `https://cognito-idp.<region>.amazonaws.com/<user-pool-id>` and request your resource server scopes (e.g. `<resource-server>/<scope>`).
- **Microsoft Entra ID:** Create an app registration with a **Mobile and desktop applications** platform redirect URI (`http://127.0.0.1:8765/callback`), or enable public client flows for device code. Set `issuer` to `https://login.microsoftonline.com/<tenant-id>/v2.0`. Delegated API scopes typically look like `api://<api-app-id>/<scope>` (using the API's app ID, not Pi's client ID) plus `offline_access`.
- **Google Cloud / Google OAuth:** Google's standard desktop OAuth 2.0 clients (`accounts.google.com`) require a `client_secret` even with PKCE, so they cannot be used directly with `pi-oauth2`. On GCP, place a standard secretless-PKCE OIDC provider (such as Keycloak, Okta, Auth0, or Dex) in front of your gateway.
- **Okta / Auth0 / Keycloak (other OIDC providers):** Create a native/public client (no client secret) with PKCE (S256) and/or Device Authorization enabled, register the loopback redirect URI, and use the provider's OIDC issuer URL.

## Model discovery

The extension calls `GET {baseUrl}/models`. A standard listing such as `{"data":[{"id":"example"}]}` is enough. A gateway can also advertise capabilities directly.

```json
{
  "data": [
    {
      "id": "example",
      "limit": { "context": 1000000, "output": 384000 },
      "modalities": { "input": ["text", "image/png"] },
      "capabilities": {
        "reasoning": { "supported": true, "effort": ["low", "high", "max"] }
      }
    }
  ]
}
```

Each field is resolved independently, in priority order.

1. Explicit `modelOverrides` for the exact ID.
2. Valid metadata in the live listing. The extension understands OpenCode fields like those above, DeepSeek's `context_window`, `max_output_tokens`, `input_modalities` and `effort.supported_levels`, and OpenRouter's `context_length`, `top_provider.max_completion_tokens`, `architecture.input_modalities` and reasoning support in `supported_parameters`. Unknown or malformed optional fields are ignored.
3. Exact ID matches in Pi's built-in catalogs. The extension uses the smallest context and output limits independently, common input types and unanimous reasoning support. It uses shared thinking levels when available.
4. Unknown models default to text only, reasoning off, 8192 context and 2048 max output.

The listing can supply a display name. Cost estimates use an explicit override, the first matching Pi catalog entry or zero. The configured API, base URL, headers and OAuth settings always control requests. Discovery failures clear the in-memory list and show a warning.

## Runtime notes

- **Credentials:** Pi stores and refreshes OAuth tokens in its agent directory — protect that directory and only configure trusted issuers and gateways. Changing `baseUrl` or any `oauth` setting requires signing in again.
- **Pi 1.10 caveat:** Use interactive `/login` and `/model`. Standalone `pi auth login` and `--list-models` do not reliably load dynamic extension catalogs.

## Development

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
python3 test/cli.py
```

The CLI smoke test (`test/cli.py`) requires Python 3, OpenSSL 3+, and a Unix PTY. It packs and installs the extension into a disposable Pi profile against a local TLS issuer and verifies login, streaming, and model rediscovery.

## License

[MIT](LICENSE)

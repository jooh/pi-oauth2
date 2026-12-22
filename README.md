# pi-oauth2

Add OAuth 2.0 providers to interactive Pi. Each provider signs in through
`/login` and lists live models in `/model`. Choose OpenAI Chat Completions
or Responses independently for each API.

Useful for LLM gateways that support oauth like Agent Gateway, LiteLLM, Bicep.

## Prerequisites

You need Pi (developed for 1.10.0), Node 24 and access to an OpenAI-compatible API or
gateway that accepts OAuth 2.0 bearer access tokens and exposes `GET /models`
under its API base URL.

**If you use an existing service**, ask its operator for a Pi provider
configuration or the values below. You can use the same public client ID
on multiple computers. Each user signs in with their own account.

**If you operate the service**, set up a public native client for Pi with
your identity provider once. Microsoft Entra calls this an app registration.
Enable authorization code with PKCE (S256) and register the loopback redirect
URI `http://127.0.0.1:8765/callback`, or supply your registered alternative.
For remote terminals, you can enable device authorization instead. Allow the
client to request the API permissions users need. Pi requires no client secret.

Share the following settings with users.

| Setting | Value to supply |
| --- | --- |
| `baseUrl` | API root including any version prefix, such as `https://api.example.com/v1` |
| `api` | `openai-completions` for Chat Completions or `openai-responses` for Responses |
| `oauth.issuer` | OAuth issuer URL from the identity provider |
| `oauth.clientId` | Public client ID assigned to Pi |
| `oauth.scopes` | Exact scope strings to request, if required |
| `oauth.redirectUri` | Registered callback if different from the default |
| `oauth.flow` | `device` for device authorization, otherwise omit for PKCE |

Scopes are how OAuth clients request permissions. The names depend on the
API and issuer. For example, one API might use `inference`, while an API
registered with Entra might use `api://<api-app-id>/Inference.Invoke.Delegated`.
The API's ID in that scope is distinct from Pi's client ID. Include
`offline_access` if the issuer requires it for refresh tokens.

## Install

```sh
pi install git:github.com/jooh/pi-oauth2
```

## Configure Pi

Save the supplied configuration as `oauth2.json` in your Pi agent directory
(normally `~/.pi/agent`). If you received individual settings, replace the
example values below. If the file already exists, add the new entry under
`providers`. Choose a unique lowercase name such as `team-ai` for use in
`/login`.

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

## Sign in

1. Start Pi or run `/reload`. Select the provider in `/login` or run
   `/login team-ai`. Complete browser sign-in.
2. Choose a discovered model in `/model`. Pi 1.10 may report no default model
   on first login. Select one manually after discovery finishes.
3. Use `/oauth2-refresh` to retry discovery and `/logout` to remove credentials.

## Configuration reference

- `baseUrl` is the API root including any version prefix. Use HTTPS. HTTP is
  allowed for a loopback API. Pi sends a bearer access token to this API.
- `api` defaults to `openai-completions`. Use `openai-responses` for Responses.
- Set `oauth.flow` to `device` for Device Authorization on a remote terminal.
  Enable that grant at the issuer. The default `pkce` uses a local browser.
  If your issuer accepts variable loopback ports, use
  `http://localhost:0/callback` to let the OS assign a free port.
  To change its callback set `oauth.redirectUri` to a loopback HTTP URL with a port.
- The extension tries OpenID Connect discovery, then OAuth authorization server
  metadata on a 404. The issuer must match. Override `oauth.tokenEndpoint`,
  `oauth.authorizationEndpoint` or `oauth.deviceAuthorizationEndpoint` as needed.
  Supplying both endpoints for the selected flow skips discovery. Keep the
  issuer configured. OAuth endpoints must use HTTPS.
- Optional provider `headers` are sent to the API only. For example,
  `{"X-Conversation": "{sessionId}"}` uses Pi's session ID when available
  and a process-local identifier otherwise. Keep credentials out of headers.
- `modelOverrides` maps exact model IDs to optional `name`, `input` (text or
  image), `reasoning`, `contextWindow`, `maxTokens`, and `cost` (input, output,
  cacheRead and cacheWrite per million tokens). For example,
  `{"custom-chat": {"contextWindow": 32768, "maxTokens": 4096}}`.
  Overrides never add unavailable models.

## Runtime behavior

Pi stores and refreshes OAuth credentials in its agent profile. Protect that
directory. Sign in again after changing the API URL or OAuth settings.
Use only trusted issuer and gateway URLs. No client secret is supported.

Discovery expects `GET {baseUrl}/models` to return
`{"data":[{"id":"custom-chat"}]}`. The extension treats these as chat models.
Exact IDs inherit Pi catalog capabilities when matches agree. Other models
start text-only with reasoning off, an 8192-token context and a 2048-token
output limit. Zero cost means unknown for unmatched models.

Only the current process holds the list. A discovery failure empties the
affected list and shows a warning. Pi controls when network refresh runs.
In Pi 1.10 use interactive `/login` and `/model`. The standalone `pi auth login`
and `--list-models` paths do not reliably load dynamic extension catalogs.

## Development

Install development dependencies with `npm ci --ignore-scripts`. Run
`npm run typecheck`, `npm test` and `python3 test/cli.py`.
The CLI smoke test uses a Unix PTY, Python 3, OpenSSL 3 or
later, a temporary local TLS issuer, and a disposable Pi profile. It installs
the packed extension with npm and verifies
sign-in, streaming and rediscovery after changing the catalog.

## License

[MIT](LICENSE)

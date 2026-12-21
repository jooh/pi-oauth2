# pi-oauth2

Add OAuth 2.0 providers to interactive Pi. Each provider signs in through
`/login` and lists live models in `/model`. Choose OpenAI Chat Completions
or Responses independently for each API.

## Try it

Use Pi 1.10.0 and Node 24. From this checkout run `npm ci --ignore-scripts`,
then `pi -e ./src/index.ts`. For persistent installation use
`pi install /absolute/path/to/checkout` after installing dependencies.

Create `oauth2.json` in your Pi agent directory (normally `~/.pi/agent`).
Use a unique lowercase identifier for each provider. Don't reuse another
extension's or built-in provider's name.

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

1. Register a public client with your identity provider. For the default
   authorization code flow, enable PKCE with S256 and register the exact redirect
   URI `http://127.0.0.1:8765/callback`. Use the delegated scopes your API
   requires. Request offline access if your issuer needs it to issue refresh tokens.
2. Start Pi or run `/reload`. Select the provider in `/login` or run
   `/login team-ai`. Complete browser sign-in.
3. Choose a discovered model in `/model`. Pi 1.10 may report no default model
   on first login. Select one manually after discovery finishes.
4. Use `/oauth2-refresh` to retry discovery and `/logout` to remove credentials.

## Configuration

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

Run `npm run typecheck`, `npm test` and `python3 test/cli.py` after installing
dependencies. The CLI smoke test uses a Unix PTY, Python 3, OpenSSL 3 or
later, a temporary local TLS issuer, and a disposable Pi profile. It installs
the packed extension offline using npm's populated cache and verifies
sign-in, streaming and rediscovery after changing the catalog.

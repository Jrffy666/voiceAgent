# Cloudflare Workers Deployment

The frontend is deployed as Cloudflare Workers Static Assets with an edge Worker in front of every application route. The Worker performs three jobs:

1. Validate the Cloudflare Access JWT for every HTML and API request.
2. Proxy the allowlisted same-origin API routes to the HTTPS backend.
3. Inject the backend API key from an encrypted Worker secret.

The browser never receives the backend origin or backend API key.

## Architecture

```text
Browser
  -> Cloudflare Access
  -> voice-agent-frontend Worker
       -> static assets from dist
       -> /api/*, /health, /ready, /live
            -> HTTPS backend with X-API-Key
```

## Required Cloudflare setup

1. Create a Cloudflare Zero Trust organization and connect the required identity provider.
2. Create an Access application for the production hostname or the Worker.
3. Add an Allow policy limited to the guard-console users or group. Require MFA for production.
4. Copy the Access team domain and the Application Audience (AUD) value.
5. Ensure the backend has a public HTTPS origin, uses `AUTH_MODE=api_key`, and uses the same strong key configured below.

The Worker fails closed when the Access JWT or any required setting is missing. A deployment is not publicly usable before Access is configured.

## Production secrets

Create `frontend/.env.production` from `.env.production.example` and replace every placeholder:

```text
BACKEND_ORIGIN=https://api.example.com
BACKEND_API_KEY=<strong-backend-api-key>
ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
ACCESS_AUD=<access-application-aud>
```

The deploy command uploads these values as encrypted Worker secrets. `.env.production` is ignored by Git. Do not use `VITE_*` for any secret because Vite embeds those variables in the public bundle.

## Deploy

Run from `frontend`:

```powershell
npm ci
npm run deploy
```

`npm run deploy` performs the production build, verifies the bundle, uploads the secrets, and deploys the Worker plus `dist` assets.

The Worker configuration is in `wrangler.jsonc`. SPA fallback is explicit, so direct requests and refreshes for `/agent` and `/voice` return `index.html` before React selects the page.

## Local full-stack preview

Create `frontend/.dev.vars` from `.dev.vars.example`, then run:

```powershell
npm run preview:cloudflare
```

The preview command enables the Access bypass only for `localhost`, `127.0.0.1`, or `[::1]`. The same flag cannot bypass authentication on a deployed hostname.

The regular `npm run dev` command remains available for Vite-only development and uses `VITE_BACKEND_PROXY_TARGET`.

## Exposed backend routes

The Worker proxies only the routes used by this frontend:

```text
GET  /health
GET  /ready
GET  /live
GET  /api/greeting
POST /api/chat
GET  /api/models
POST /api/model
GET  /api/registrations
GET  /api/sessions
GET  /api/sessions/:id
GET  /api/notifications
```

Other `/api/*` routes return an edge `404` and are never sent to the backend.

## Security behavior

- Cloudflare Access JWTs are verified with the account JWKS, expected issuer, audience, expiry, and RS256 signature.
- Browser-provided cookies, authorization headers, API keys, origins, and forwarded identity headers are removed before proxying.
- API responses are always marked `Cache-Control: no-store`.
- HTML responses include a restrictive Content Security Policy and browser security headers.
- Hashed Vite assets under `/assets/*` bypass Worker execution and keep Cloudflare static-asset caching and pricing behavior.
- The backend should reject direct requests without its API key. Restrict the backend origin further with firewall rules or Cloudflare Tunnel when possible.

## Preview deployments

Do not connect an unprotected preview hostname to production data. Protect previews with an Access policy and use a staging backend/key, or keep previews local until a separate staging environment exists.

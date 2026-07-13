# Cloudflare Workers Deployment

The frontend is deployed as Cloudflare Workers Static Assets with an edge Worker in front of every route. It is not a Cloudflare Pages project.

The edge Worker:

1. validates the Cloudflare Access JWT for HTML and API requests;
2. serves the Vite build from `dist`;
3. forwards the allowlisted same-origin API routes through the `API` Service Binding to `voice-agent-api`.

```text
Browser
  -> Cloudflare Access
  -> voice-agent-frontend Worker
       -> static assets from dist
       -> /api/*, /health, /ready, /live
            -> API Service Binding
            -> voice-agent-api
```

The browser never receives a backend origin or backend credential. `BACKEND_ORIGIN` and `BACKEND_API_KEY` belonged to the retired public-HTTP proxy design and are not used by the current Worker.

## Required Cloudflare setup

1. Create a Cloudflare Zero Trust organization and connect the required identity provider.
2. Create an Access application for the production frontend hostname.
3. Add an Allow policy limited to guard-console users or groups. Require MFA for production users.
4. Configure `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` as encrypted secrets on `voice-agent-frontend`.
5. Ensure `voice-agent-api` exists in the same Cloudflare account before deploying the frontend, because the frontend has a Service Binding to it.

The Worker fails closed when the Access JWT or either required setting is missing.

## Production secrets

Set the two runtime secrets once through the Cloudflare dashboard or Wrangler:

```powershell
cd frontend
npx.cmd wrangler secret put ACCESS_TEAM_DOMAIN
npx.cmd wrangler secret put ACCESS_AUD
```

`wrangler.jsonc` declares these names through `secrets.required`. That declaration validates that the deployed Worker already has them; it does not upload `.env.production` automatically. A regular `wrangler deploy` preserves existing encrypted secrets.

If a controlled secret rotation must happen with the code deployment, use Wrangler's explicit `--secrets-file` option from a protected CI environment. Never commit the populated file.

## Manual deploy

Run from `frontend`:

```powershell
npm ci
npm run build
npx.cmd wrangler deploy --strict
```

The production CI/CD workflow builds and deploys the frontend only after the D1 migration, Core Worker, and Vapi ingress steps have succeeded. See [`docs/CI_CD.md`](../docs/CI_CD.md).

## Local full-stack preview

Create `frontend/.dev.vars` from `.dev.vars.example`, then run:

```powershell
npm run preview:cloudflare
```

The preview command enables the Access bypass only for `localhost`, `127.0.0.1`, or `[::1]`. It cannot bypass authentication on a deployed hostname.

The regular `npm run dev` command remains available for Vite-only development and uses `VITE_BACKEND_PROXY_TARGET`.

## Exposed backend routes

The Worker proxies only these routes:

```text
GET/HEAD  /health
GET/HEAD  /ready
GET/HEAD  /live
GET       /api/registrations
GET       /api/sessions
GET       /api/sessions/:id
GET       /api/notifications
```

Other `/api/*` routes return an edge `404` and are never sent to Core.

## Security behavior

- Access JWTs are verified against the account JWKS, issuer, audience, expiry, and RS256 signature.
- Browser cookies, authorization headers, API keys, origins, and forwarded identity headers are removed before proxying.
- API responses are marked `Cache-Control: no-store`.
- HTML responses include a restrictive Content Security Policy and browser security headers.
- Hashed Vite assets under `/assets/*` bypass Worker execution and retain static-asset caching behavior.

## Preview deployments

Do not deploy PR branches with the production Wrangler configuration. Its Service Binding points to the production Core Worker. Create a separate staging D1 database, Queues, Workers, Access application, and secrets before enabling remote preview deployments.

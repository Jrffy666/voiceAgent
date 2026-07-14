# GitHub Actions and Cloudflare CI/CD

This repository uses GitHub Actions as the only production deployment orchestrator. Do not enable automatic Cloudflare Workers Builds for the same production Workers, because independent builds cannot enforce the repository's D1 and Service Binding deployment order.

## Deployment order

```text
CI
  -> production secret and URL gate
  -> existing D1 baseline guard
  -> D1 Time Travel restore point
  -> D1 migrations
  -> D1 schema gate
  -> voice-agent-api
  -> voice-agent-vapi-ingress
  -> voice-agent-frontend
  -> ingress and authenticated dashboard smoke tests
```

The workflow is `.github/workflows/voiceagent-ci-cd.yml`.

`.github/dependabot.yml` opens weekly pull requests for GitHub Actions, both npm projects, and the Python API so CI can validate dependency upgrades before they are merged.

The personal Qwen process and its HTTPS Tunnel run outside Cloudflare Workers and are not deployed by this workflow. CI validates its OpenAI-compatible API with a fake runtime, so model weights are never downloaded in GitHub Actions.

- Pull requests to `main` or `迭代分支` run CI only.
- Pushes to `迭代分支` run CI only during the branch transition.
- Pushes to `main` run CI and then request a `production` deployment.
- Manual production deployment is allowed only when the selected ref is `main`.
- Production deployments are serialized and are never cancelled while running.

## User setup checklist

Complete these steps before the first push to `main`.

### 1. Create the production branch

Create `main`, make it the GitHub default branch, and protect it. Require pull requests and these status checks:

```text
AI Agent CI
Backend CI
Frontend CI
```

Enable “Require review from Code Owners” so changes to production workflows, Wrangler configuration, and D1 migrations use the committed `.github/CODEOWNERS` rules.

GitHub does not provide branch protection for private repositories on GitHub Free. For a private production repository, upgrade to GitHub Pro (or an applicable Team/Enterprise plan) before relying on enforced pull requests, required checks, or Code Owner review. If the repository remains private on GitHub Free, these controls are process-only and cannot prevent an administrator from pushing directly to `main`; the workflow's deployment condition still rejects non-`main` refs, but that is not a substitute for branch protection.

Do not push `main` until the GitHub Actions repository configuration and Cloudflare credentials below exist.

### 2. Configure GitHub repository secrets and variables

This repository uses repository-level Actions secrets and variables so production deployment works for a private repository on GitHub Free. In GitHub, open `Settings -> Secrets and variables -> Actions`.

GitHub Free does not make Environments available to private repositories, so `deploy-production` intentionally has no `environment` key. See GitHub's documentation for [managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) and [creating repository secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets#creating-secrets-for-a-repository).

Add Repository secrets:

```text
CLOUDFLARE_ACCOUNT_ID
CLOUDFLARE_API_TOKEN
CF_ACCESS_CLIENT_ID
CF_ACCESS_CLIENT_SECRET
```

Add Repository variables:

```text
FRONTEND_URL
VAPI_INGRESS_URL
```

The production job only runs from `main` on a push or manual dispatch. It validates all four secrets and both URLs before installing dependencies, reading or migrating D1, or deploying a Worker. It also requires lowercase 32-character account IDs and full HTTPS URLs without trailing slashes, so a configuration error cannot produce a partial deployment.

Repository secrets do not provide environment-level reviewers or environment-specific isolation. Keep write access narrow because anyone who can modify and run trusted workflows can potentially use repository secrets.

Use full HTTPS origins without a trailing slash, for example:

```text
FRONTEND_URL=https://records.example.com
VAPI_INGRESS_URL=https://voice-agent-vapi-ingress.<account-subdomain>.workers.dev
```

### 3. Create the Cloudflare deployment token

Create a custom API token scoped to only the production Cloudflare account. It needs:

```text
Workers Scripts: Edit
D1: Edit
```

Add `Queues: Edit` only if the token will also bootstrap or reconfigure Queues. Daily code deployments should not recreate the database or Queues.

Cloudflare's current GitHub Actions guide requires `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`: <https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/>.

### 4. Verify Worker runtime secrets

These stay in Cloudflare and are not copied into GitHub deployment secrets:

```text
voice-agent-api:
  WECOM_WEBHOOK_URL

voice-agent-vapi-ingress:
  VAPI_WEBHOOK_SECRET

voice-agent-frontend:
  ACCESS_TEAM_DOMAIN
  ACCESS_AUD
  QWEN_BASE_URL
  QWEN_API_KEY
```

`QWEN_BASE_URL` must be the personal API HTTPS origin ending in `/v1`; `QWEN_API_KEY` must match the at-least-32-character key configured on that API. `secrets.required` makes deployment fail when one is missing. It does not upload local `.env` files. See <https://developers.cloudflare.com/workers/configuration/secrets/>.

### 5. Create the Access smoke-test identity

Create a Cloudflare Access Service Token for GitHub Actions and add a Service Auth policy for the frontend Access application. Store the generated client ID and client secret as repository Actions secrets named `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.

The workflow uses this identity to request `/api/registrations` without printing the response body. That validates the protected frontend, Service Binding, Core Worker, and D1 read path.

### 6. Verify one-time cloud resources

The following resources must already exist:

```text
D1 database: voice-agent
Queue: voice-agent-notifications
DLQ: voice-agent-notifications-dlq
Worker: voice-agent-api
Worker: voice-agent-vapi-ingress
Worker: voice-agent-frontend
Personal Qwen API: protected HTTPS `/v1` endpoint
```

The downstream Workers have Service Bindings to `voice-agent-api`, so Core must exist first.

### 7. Audit the existing D1 baseline

From `backend`, authenticate with Wrangler and run:

```powershell
npm.cmd run d1:migrations:list:remote
npm.cmd run d1:baseline:check:remote
```

After both npm projects have been installed, the repository also provides a read-only combined audit:

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\check_cicd_cloud.ps1
```

It checks authentication, D1 visibility, Queue names, deployed Worker secret names, the migration list, and the baseline guard. It does not modify Cloudflare resources.

The baseline guard permits either an empty database or a schema whose `d1_migrations` ledger agrees with the existing tables. It blocks the dangerous state where tables were created manually but `0001_initial.sql` is still pending.

If the guard fails, stop. Export and review the database and create a one-time baseline plan. Do not edit the production migration ledger ad hoc.

Cloudflare documents that CI migration apply skips confirmation, captures a backup, and rolls back a failing migration: <https://developers.cloudflare.com/d1/wrangler-commands/>.

## First repository push

After the external setup is complete, commit the CI/CD changes on `迭代分支` and push them:

```powershell
git add .github .gitignore ai-agent backend frontend data docs README.md
git commit -m "ci: add Cloudflare production pipeline"
git push origin 迭代分支
```

This push runs CI only. Create or update `main` through a reviewed pull request. On the first `main` push, the production configuration gate runs before any D1 operation or Worker deployment.

## Migration and rollback policy

- Use expand/contract migrations so the previous Worker version remains compatible with the new schema.
- Never edit an applied migration.
- A failed migration stops the workflow before any Worker is deployed.
- `wrangler rollback` restores Worker code and bindings, not D1 or Queue state.
- D1 Time Travel overwrites the database and must be treated as an incident-recovery action. Pause ingress, Queue consumption, and cron recovery before a restore, then reconcile notifications before resuming traffic.

Worker rollback limitations: <https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/>.

### Manual Worker rollback

First confirm that the target code remains compatible with the current D1 schema. List versions and copy the exact stable version IDs:

```powershell
cd frontend
npx.cmd wrangler versions list --json

cd ..\backend
npx.cmd wrangler versions list --config wrangler.vapi.jsonc --json
npx.cmd wrangler versions list --config wrangler.jsonc --json
```

If the complete release must be reverted, roll back downstream consumers before Core:

```powershell
cd frontend
npx.cmd wrangler rollback <frontend-version-id> --yes --message "rollback failed release"

cd ..\backend
npx.cmd wrangler rollback <ingress-version-id> --config wrangler.vapi.jsonc --yes --message "rollback failed release"
npx.cmd wrangler rollback <core-version-id> --config wrangler.jsonc --yes --message "rollback failed release"
```

Roll back only the failed component when the other deployed versions are known to be compatible. Repeat both production smoke tests after any rollback. Never run D1 Time Travel automatically as part of this code rollback.

## Staging and previews

The committed Wrangler files currently describe production resources only. PRs therefore perform local tests and dry-run bundles but do not upload preview versions.

Before enabling remote previews, create separate staging resources:

```text
voice-agent-staging D1
staging Queue and DLQ
voice-agent-api-staging
voice-agent-vapi-ingress-staging
voice-agent-frontend-staging
staging Access application and runtime secrets
```

Never point a PR preview at the production Core Service Binding or production D1 database.

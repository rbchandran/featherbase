# Invoice Verify — deployment audit and isolated dev-service proposal

*18-Dec-2026. Evidence-based: every finding below names its source. This
session had GitHub access to `rbchandran/featherbase` only, and **no Railway
access** (no CLI, no token, no dashboard). Findings about Railway itself are
therefore inferred from what Railway leaves behind in git and on the
network, and are marked as such.*

## 1. Findings

### 1.1 The development instance: none is reachable

| Instance | Source | State on 18-Dec-2026 |
|---|---|---|
| `featherbase-dev.up.railway.app` | PROGRESS.md, 3-Aug-2026 | **Gone.** Every path, `/api/health` and `/api/login` included, returns Railway's edge `404 {"message":"Application not found"}` |
| `featherbase-rama.up.railway.app` | PROGRESS.md, 3-Aug-2026 | The Rama/Jeyarama production instance. Not touched and not probed |

*Renamed, suspended or deleted?* "Application not found" is Railway's edge
answer when **no service owns that domain any more**. A suspended (sleeping)
or crashed service still owns its domain and answers differently (a wake-up,
or a 502/503 from the service). So the service was **deleted, or its domain
removed or renamed**. Telling those apart needs the Railway dashboard
(project `featherbase-dev`, PROGRESS.md 3-Aug), which this session can't see.
**Owner action:** open Railway → project `featherbase-dev` and check whether
the service still exists.

### 1.2 Active development moved upstream

- This repository's `main` has not moved since 3-Aug-2026 (`ac8f1e9`).
- Branch `promote/jeyarama-prod-main-ebb0c573c` (pushed 17-Dec-2026) holds a
  merge of **PR #1601 from `feather-tools/ci-fast-shards`**, and it is
  **6,324 commits ahead of this repo's `main`**. Active Featherbase
  development is in **`feather-tools/featherbase`**. This repository is a
  downstream copy that receives promotions.
- GitHub records **no deployments** for this repository (`GET
  /repos/rbchandran/featherbase/deployments` → `[]`) and no commit statuses
  on `main`. Railway reports deployments to the repositories it builds from,
  so **no Railway service currently builds from `rbchandran/featherbase`**
  (inferred).

### 1.3 Branches and deploy triggers (upstream, as committed)

From `.railway/railway.ts` on the promote branch (its comment says the values
were read from Railway on 31-Oct-2026):

| Railway environment | Service | Branch it deploys | Trigger |
|---|---|---|---|
| production | `jeyarama-featherbase` | `release/jeyarama-dash-prod` | push to that release branch (production deploys only what is promoted) |
| staging | `featherbase` | `main` of `feather-tools/featherbase` | push to `main`, limited by `watchPatterns` (apps/**, packages/**, lockfile, client/example app folders) |
| PR environments | cloned per PR | PR head | PR open/push; torn down on merge/close (docs/PREVIEW.md) |
| `dev-preview` | `dev-preview` service | `dev-preview` | push to `dev-preview` (docs/PREVIEW.md) |

On **this** repository: `railway.json` (Dockerfile build, `release`
pre-deploy, `/api/ping` healthcheck) is what a service built from here would
use. Railway stopped reading config-as-code files on 1-Dec-2026, per the
upstream comment, so any new service needs these settings entered by hand.
GitHub Actions here run tests and Pages only; none of them deploy.

### 1.4 Can an isolated service deploy straight from the feature branch?

**Yes.** A Railway service's source is a repository plus any branch, set in
Service → Settings → Source → Branch. It redeploys on every push to that
branch. A service in **its own Railway project**, with its own Postgres,
cannot reach production's database: Railway's variable references
(`${{Postgres.DATABASE_URL}}`) resolve only within a project, and production
lives in a different project.

### 1.5 What this means for the Invoice Verify PR

The draft PR targets this repository's `main`, as asked. **It is built on
the August code base.** Merging it here deploys nothing (1.2), and it does
not reach the code base production runs. The way to production is to port
the app into `feather-tools/featherbase`'s current app-package format
(`client-apps/…`) and open the PR there. Upstream's PR environments then
give it an isolated, throw-away instance automatically (1.3).

## 2. Proposal: an isolated Railway dev service for this branch

For hands-on testing now, before any port, from the feature branch as it
stands.

| Item | Setting |
|---|---|
| Railway project | **new** project `invoice-verify-dev`, separate from production and staging |
| Database | Railway Postgres added **inside that project**. Disposable: wipe whenever you like |
| Service source | GitHub `rbchandran/featherbase`, branch `claude/determined-fermi-mqfnsy` |
| Build / deploy | Dockerfile `apps/server/Dockerfile`; pre-deploy `pnpm --filter server release`; healthcheck `/api/ping` (from `railway.json`) |
| Volume | mount for `FILE_STORAGE_DIR` (uploaded invoice originals) |
| Domain | generate a Railway domain |
| Access | Railway project members: owner only. App access: IV roles only (below) |

**Variables.** Secrets are entered in Railway, never in git.

| Variable | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}`, a reference to **this project's** Postgres. Never paste a connection string from another project |
| `JWT_SECRET` | output of `openssl rand -hex 32`, unique to this service |
| `ADMIN_PASSWORD` | a generated passphrase of 20+ characters, kept in a password manager, never shared |
| `FILE_STORAGE_DIR` | the volume's mount path |
| *(no others)* | no MotherDuck, SMTP or data-source credentials: this instance needs none |

**Credential safety in the code, added in this PR.** With
`NODE_ENV=production` (the image sets it):
- the server **refuses to start** without a 32+ character `JWT_SECRET`;
- a missing `ADMIN_PASSWORD` **locks** Administrator password login, and a
  weak one (`admin`, or under 12 characters) **fails the release**;
- `NEW_PASSWORD=… pnpm --filter server cli set-password <user>` rotates a
  password over `railway ssh` without putting it in shell history.

The old featherbase-dev could not have run with `Administrator`/`admin` under
these rules.

**Bring-up, once deployed.**
1. Sign in as Administrator and install the app: `POST /api/install_app {"name":"invoice-verify"}`.
2. Create named accounts for you and each tester. Give each the IV roles
   they test (`IV AP Maker`, `IV Finance Checker`, `IV Finance Controller`).
   Never share the Administrator login.
3. Leave the instance's currency setting as it is (it is out of scope). The
   form shows the platform's currency format; amounts are rupees.

**What this proposal deliberately does not do.** It does not connect to any
production database, modify `featherbase-rama`, change global settings, or
grant the `All` role or any organization-wide access.

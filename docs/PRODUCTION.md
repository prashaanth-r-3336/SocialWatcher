# Production deploy checklist

Status 2026-12-11: **plan only. Nothing has been done in Production.** Every step marked "the owner" needs the owner's approval first (billing, console changes, domain and DNS, and anything visible to the public). Everything so far was deployed to Development only.

## What was checked (read-only) and what it means

| Finding | Source | Consequence |
|---|---|---|
| Catalyst CLI 1.27.0 `catalyst deploy --help` says it deploys "to the Catalyst development environment" and has no `--production` option, though the plugin's notes mention one | CLI help, 2026-12-11 | Do not assume a CLI deploy can reach Production. The way up is the console (Deploy to Production) or a newer CLI. Check which before the day. |
| MCP calls with `Environment: Production` were refused ("Invalid input value for Env Name") | MCP, 2026-12-11 | Production probably does not exist for this project yet. It is created by the first promotion from the console. Until then MCP cannot be used to prepare it. |
| A custom domain went live on 2026-12-14 with a valid certificate (Let's Encrypt, to 2027-03-10), HTTP redirects to HTTPS, same headers as the Development address, and the hosted sign-in page opens on it; on 2026-12-14 the owner signed in on it and the admin view loaded | curl, openssl, browser | It serves the Development app and data today. The certificate is a shared multi-name one. For Production, map the domain again after promotion. |
| Development table defaults gave App User read access; all nine tables now have none | B1-10 | Production tables must be checked the same way (step 4). New tables in Production may come with the default. |
| Table rules differ from the code's assumptions in two places (both fixed 2026-12-11) | live schema | `SourceQuota.quota_key` is mandatory and unique, `Brands.brand_id` was unique across all teams. See "Schema" below. |

## Before Production (gates)

1. Fresh security audit run (`/catalyst-security-audit:audit`) with no critical or high findings. Several features were added after the A7 run.
2. B1-08 done: a licence file in the repo and the Hacker News (Algolia) and Stack Exchange terms recorded. Needed before the code is public.
3. B1-09 done or consciously postponed: YouTube stays off ("Needs a key") until a project-owned key exists.
4. Console checks, read-only: sign-up mode (must stay closed or restricted), session cookie flags, Security Rules, that the static files sit behind the intended auth. Record the results here.
5. Decide whether the GitHub repo is pushed before or after Production. Never push without the owner's approval.
6. the owner: billing is set up for the org (Production requires it) and the "Start Exploring" activation is done for Data Store, AppSail, Functions and Job Scheduling in this project.

## Steps

1. **Promote from Development (the owner, console).** Console, Deploy, pick Production. This should carry the AppSail, the `scan_tick` function and the Data Store schema (not the data). If the CLI has a Production option by then, use `catalyst deploy --production --only appsail:socialwatcher -ni` and the same for the function, after `catalyst whoami` shows the corporate account in this folder.
2. **Hosted sign-in.** Production has its own app id (ZAID). Read it from the Production console. Rebuild the app with it: `SW_ZAID=<production zaid> node scripts/build-appsail.js`, then `cd appsail-build && npm ci --omit=dev`, then deploy that build. The sign-out link and the sign-in redirect depend on it; the Development app id must not be reused. Confirm hosted login is enabled in Production and public sign-up is off.
3. **Environment variables (the owner, console, never in chat or the repo).** `SW_ZAID` is written at build time. `YOUTUBE_API_KEY` is set in the AppSail and the `scan_tick` function settings only when B1-09 is done. Do not read variables back through MCP: AppSail returns them in plain text.
4. **Data Store.** Check all nine tables exist with the columns below. Set App User and App Administrator permissions to none on every table.
5. **Seed the first team.** In Production Data Store: one row in Tenants, one in Memberships for the first admin. The key is the SHA-256 of the lowercased email: `node -e "console.log(require('./store/brand').userKeyOf('person@example.com'))"`; also set `member_key` to `<tenant_id>|<user_key>` (a pipe, as `putMembership` builds it). Better: seed through a small script that calls the store, not by hand. Add a Brands row with `brand_key` = `<tenant_id>:<brand_id>`, `terms_json`, `sources_json`, `status` = active.
6. **Schedule.** Job pool (type Function, 512 MB) and a cron that runs `scan_tick` hourly (`0 * * * *`, Asia/Kolkata). They must be created in Production; they do not come across by themselves.
7. **Custom domain (the owner).** Already live for Development (2026-12-14). When Production exists, move the mapping there and re-check the certificate and a full sign-in before announcing it.
8. **Smoke test on the Production address,** signed in as the seeded admin: page loads; unsigned API call returns 401; members panel, activity, source health load; Scan now returns runs; sign out ends the session; a second account that is not a member gets "no access"; rate limit answers 429 after the limits in `docs/MILESTONE-B.md`. Run the job once by hand and confirm Runs rows and no errors.
9. **Monitoring.** Turn on application alerts and check the job's logs after the first two hourly runs.

## Schema (Development, 2026-12-11)

Columns the code reads or writes. `*` = mandatory, `U` = unique. Every table also has ROWID, CREATORID, CREATEDTIME, MODIFIEDTIME.

| Table | Columns |
|---|---|
| Tenants | tenant_id*U, name, status |
| Memberships | member_key*U, tenant_id*, user_key*, role, label |
| Brands | brand_key U, brand_id*, tenant_id*, name, terms_json, exclude_json, exclude_authors_json (text), sources_json, status |
| Filters | filter_key U (`tenant:brand:filter_id`), filter_id*, tenant_id*, brand_id*, name, source, q, created_by, created_at |
| Items | item_key*U, tenant_id*, brand_id*, source*, external_id*, url, link, title, snippet, author, author_url, published_at, metrics_json, kind, first_seen, last_seen |
| Runs | tenant_id*, brand_id*, source, term, status, requests, items_found, items_new, rejected, cursor_json, error, retry_at, started_at, finished_at |
| SourceQuota | quota_key*U (`<day>:<source>`), source*, day*, used, window_json (unused) |
| Audit | tenant_id, at, actor_key, actor_label, action, target, detail |
| RateLimit | bucket, used, expires |
| Locks | lock_key*U, held_until (not used by the code yet) |

Fixed on 2026-12-11 after reading this schema: the quota insert did not set `quota_key`, so the first YouTube take would have failed (never seen live because YouTube has no key; now covered by a test database that enforces these rules); and `Brands.brand_id` was unique across all teams, so two teams could not share a brand id (now `brand_key` is the unique column).

## Rollback

- App or job: redeploy the previous build from Development, or use the console rollback for the Production deployment.
- Stop the schedule first if a bad scan is writing data: disable the cron.
- Data Store changes are not undone by a rollback. Never truncate a Production table without the owner.

## Open questions for the owner

1. Which production address (name) and who owns the DNS?
2. Console deploy or wait for a CLI option?
3. Who is the first Production admin, and which team name?

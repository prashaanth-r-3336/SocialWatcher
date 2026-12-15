# Design

## Goal

A user signs in to their tenant, sees their brands, selects one, and sees what people are saying about it from several sources. Anyone can add a source by adding one file; the app then searches it and lists the results with no other change.

Milestone A: one tenant, one brand ("Catalyst"), sources Hacker News, GitHub and YouTube.
Milestone B: many tenants and brands, invitations, per-brand source settings, more sources.
A is B with one row in the tenant and brand tables, so nothing built for A is thrown away.

## Source contract

One file per source in `sources/`:

```js
module.exports = {
  id: 'hackernews',
  label: 'Hacker News',
  terms: { termsUrl, keyRequired, attribution, retentionDays, derivedMetricsAllowed, checkedOn },
  hosts: ['hn.algolia.com'],          // the only hosts it may call
  envKeys: [],                        // the only environment variables it may read
  limits: { perMinute, perDay, dayZone },   // or a function of the environment
  ready(env) { return { ok, missing }; },
  async search({ term, since, cursor, limit }, ctx) { return { items, next }; },
};
```

The core gives a source `ctx.getJson` (read-only, HTTPS, declared hosts, no redirects, timeout, size cap, throttle answers turned into a pause) and enforces everything else: request limits, duplicates, retention, tenant scoping. An item is `{ external_id, url, link?, title, snippet, author, author_url, published_at, metrics, kind }`, all plain text.

## Data model (Catalyst Data Store, next step)

All rows carry `tenant_id`; Data Store has no row-level isolation, so every query filters on it and a test fails if one does not.

| Table | Key columns |
|---|---|
| Tenants | tenant_id, name, status |
| Memberships | tenant_id, user, role (admin or viewer) |
| Filters | filter_key (unique), filter_id, tenant_id, brand_id, name, source, q: a saved view of a brand's feed, shared by the team |
| Brands | brand_key (unique), brand_id, tenant_id, name, terms, ignore words (exclude_json), ignored authors (exclude_authors_json), enabled sources |
| Items | item_key (tenant, brand, source, external id), title, url, snippet, author, published_at, metrics, first_seen, last_seen |
| Runs | run_id, brand, source, term, status, cursor, requests, items found, error, retry time |
| SourceQuota | day, source, used |
| RateLimit | bucket, used, expires (write counters per user per hour; expired rows purged by the job) |

## Jobs

A scheduled job and a "scan now" action (admin) create a run per brand, source and term. The worker pages through results, stores items, saves the cursor and records pauses. Retention runs daily and deletes items a source's terms do not allow keeping unrefreshed.

## API and UI (not built yet)

`GET /api/sources`, `GET /api/brands`, `GET /api/brands/:id/items?source=&q=&cursor=`, `GET /api/brands/:id/runs`, and admin-only `POST /api/brands` and `POST /api/brands/:id/scan` with CSRF protection. Roles: tenant admin and viewer, default deny, invitations only. The UI builds its source tabs from the registry; no platform names are hard-coded.

## Source rules from the providers' terms

| Source | Rule |
|---|---|
| Hacker News | Official API has no stated rate limit. Algolia search terms not read yet. |
| GitHub | 10 search requests a minute without a token, 30 with one, 1,000 results per query. Do not share tokens to exceed limits. |
| YouTube | Key required. Stored API data must be refreshed or deleted within 30 days. No derived scores or metrics. Show YouTube as the source. Default quota is about 100 searches a day, reset at midnight Pacific. |
| Stack Exchange, Reddit | Not read. Read before adding. |

## Plan

| Step | Output | State |
|---|---|---|
| A1 | New repository, guards (secret scan, no internal names) | done locally |
| A2 | Registry, runner, quota, guarded HTTP, retention, storage contract | done, 41 tests |
| A3 | Hacker News, GitHub and YouTube modules | done; first two checked live, YouTube needs a key |
| A4 | Catalyst Data Store storage with tenant-scoped queries | done: 7 tables in Development, store passes the shared contract against a fake db; ZCQL shapes checked live |
| A5 | AppSail app: sign-in, brand page, source tabs | built and deployed to Development; fails closed (api returns 401 without a session). Signed in with Catalyst hosted login (Zoho account) and the app showed the tenant, role and brand (2026-12-10). Not yet checked: Scan now, sign out, the custom domain |
| A6 | Scheduled scans and daily retention | Code done: daily quota ledger in the SourceQuota table (`store/durable-quota.js`), `core/tick.js` (scan every active brand, then retention), job function `scan_tick` (`jobs/scan_tick/`, built by `scripts/build-function.js`). Deployed to Development. Job pool `socialwatcher_pool` and cron `scan_tick_hourly` (`0 * * * *`, Asia/Kolkata) created 2026-12-10; one manual run took 28 s and was safe to repeat |
| A7 | Security review before any public hosting | |

## Things found by testing the real service (2026-12-10)

- ZCQL `LIKE` returned nothing on these columns; equality, `<`, `ORDER BY` with two columns and `ROWID` filters work. Text search therefore runs in code over the newest 1,500 rows.
- ZCQL `LIMIT a, b`: `a` is the 1-based first row, not an offset. The query builder writes offset + 1.
- `getCurrentUser()` returns null for project collaborators and admins, so a person must be registered as an app user before they can sign in to the app.
- Sign-in: enable hosted authentication in the project, register the person as an app user (a person who signs up on `/__catalyst/auth/login` is registered by that), and link the AppSail in `catalyst.json` so `catalyst deploy --only appsail:<name>` can read `app-config.json`. `catalyst_auth` did not force a login page; the app's own 401 plus a sign-in link does the gating.
- Sign-out: `/__catalyst/auth/logout` is 404, but the web SDK builds `/accounts/p/<ZAID>/logout?servicename=ZohoCatalyst&serviceurl=<url>` on the same host and clears cookies; following that link ends the session (verified). The ZAID is passed to the app as `SW_ZAID` at build time.
- Scan-now skips day-limited sources (YouTube): its quota ledger is in memory. The scheduled job uses the SourceQuota table, so day-limited sources run only from the schedule. The count is read, then written, so two processes at the same instant can both pass once: keep `perDay` a little under the provider's limit.
- GitHub issue and pull request bodies are Markdown with HTML: `core/text.js markdownToText` turns them into plain text before they are stored. Items stored before this change keep their old text until a scan sees them again.
- A job function needs a job pool (Function type) and is started by a cron or an immediate job. `functions/` is git-ignored and rebuilt by `npm run build:function` equivalent: `node scripts/build-function.js`.

## Open questions

- Sign-in: Catalyst hosted login only, or Zoho sign-in; how invited users map to tenants.
- Licence.
- Whether the Algolia and Stack Exchange terms allow public redisplay.

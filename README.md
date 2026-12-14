# SocialWatcher

An app built on Zoho Catalyst that watches what people say about a brand or topic across several public sources, and lists it in one place.

Status: early. Milestone A (one brand, "Catalyst", sources Hacker News, GitHub and YouTube) is in progress. The source layer, job runner, retention, Data Store storage and a small AppSail app (brand page, source tabs, scan now) exist and run in a Catalyst Development environment. Sign-in with a Zoho account (Catalyst hosted login) works in Development. Access is by membership only, and nothing is open to the public.

## How it works

- A **source** is one file in `sources/`. It says where its terms are, what limits apply, which hosts it may call, and how to search. The core loads every file in that folder.
- A **scan** runs each search term of a brand through each enabled source, page by page, stores new items, and records a run. A source that is throttled or fails pauses or fails on its own; the others carry on.
- **Items** are plain text with a link back to the original. Nothing is rewritten or scored.
- **Tenants and brands** are part of every query from the start (`tenant_id`), so one tenant with one brand today grows into many later without a rewrite.

## Add a source

1. Copy a file in `sources/` (`github.js` is the simplest) to `sources/<id>.js`.
2. Fill in `terms` (the provider's terms URL, whether a key is needed, retention and scoring rules, the date you read them), `hosts` (the only hosts it may call), `limits`, `ready(env)` and `search({ term, since, cursor, limit }, ctx)`.
3. In `search`, use `ctx.getJson(url, headers)`. Return `{ items, next }`, where `next` is the cursor for the next page or `null`.
4. Add a fixture and a test in `test/sources.test.js`. Run `npm test`.

The core handles request limits, throttling answers, timeouts, redirects, response size, duplicates, retention and tenant scoping. A source does not.

## Sources

| Source | Key | Limits used | Rules enforced by the core |
|---|---|---|---|
| Hacker News (Algolia search) | none | 60 requests a minute | Algolia terms not read yet (`checkedOn: null`) |
| GitHub issues and pull requests | optional `GITHUB_TOKEN` | 8 a minute, 25 with a token | none beyond limits |
| YouTube Data API | required `YOUTUBE_API_KEY` | 10 a minute, 90 searches a day (Pacific day) | stored data deleted unless refreshed within 30 days, no derived scores, "Source: YouTube" shown |

## Run it

```bash
npm test                      # no network, no keys
npm run scan-secrets          # must print "clean"
node scripts/live-check.js hackernews "Zoho Catalyst"   # one real read-only request
```

Needs Node 20 or newer. No dependencies.

## Layout

| Folder | What it holds |
|---|---|
| `core/` | registry, runner, quota ledger, guarded HTTP, item checks, retention |
| `sources/` | one file per source |
| `store/` | storage (in-memory now; Catalyst Data Store next) |
| `test/`, `test-support/` | tests, fixtures and the store contract every storage must pass |
| `app/` | the web app: request handler, Catalyst adapter, page |
| `scripts/` | secret scan, live source check, AppSail build |
| `docs/DESIGN.md` | design and plan |

## Rules

Read `AGENTS.md`. Short version: public data only, read-only, no secrets in the repository, every query scoped to a tenant, nothing published without approval.

## Licence

MIT, see `LICENSE`. The licence covers the code only. What each data source allows is in `docs/SOURCE-TERMS.md`.

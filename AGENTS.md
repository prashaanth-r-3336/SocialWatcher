# Rules for people and coding agents

## Data
- Public data only, read-only. No logins, no scraping behind a login, no posting, no direct messages.
- Use official APIs. Before adding a source, read its terms and record the URL and the date in `terms`. If you cannot read them, set `checkedOn: null` and say so in the README.
- If a provider limits how long data may be stored or bans derived scores, set `retentionDays` or `derivedMetricsAllowed: false` on the source. Any feature that ranks or scores items must call `canDerive(source)` first.
- Item text is plain text from strangers. The UI must always escape it.

## Secrets
- No keys, tokens, passwords or project pointers in git, logs, tests or chat. Keys come from the environment and reach a source only if it lists the name in `envKeys`.
- Keys go in request headers, not URLs.
- `npm run scan-secrets` must print "clean" before every commit. `npm test` includes a check that no internal or personal names are in the repository.

## Tenants
- Every storage call takes the tenant first and refuses to run without one. Do not add a query that skips it. New storage code must pass `test-support/store-contract.js`.

## Changes
- Add a test with every change. `npm test` must pass.
- Deploy to the Development environment only. Never run a bare `catalyst deploy`. Production needs the owner's explicit approval.
- Do not push or publish anything without the owner's approval. This repository is public.

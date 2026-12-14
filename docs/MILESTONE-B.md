# Milestone B backlog

Written 2026-12-10 from the gap list against the old Radar-based app (`Catalyst-Proj/SocialWatcher`, reference only: copy nothing from it without a scrub). Milestone A (one tenant, one brand, three sources, sign-in, scheduled scan) is done in Development.

Each item says what to build, why, and how we know it is done. Order is by dependency and risk: items in B1 gate any public launch; B2 and B3 are product choices for the owner. Items from the A7 security audit are added to B1 once its report is in.

## B1. Needed before any public launch

| ID | Item | Why | Done when |
|---|---|---|---|
| B1-01 | (DONE 2026-12-10, Development) Invites and users page: an admin invites an email to the tenant with a role (admin or viewer); admin can list and remove members | Today the one admin is seeded by hand, and multi-tenant is the goal | Admin invites a second person, that person signs in and sees only that tenant; removal blocks access on the next request; tests cover cross-tenant denial |
| B1-02 | (DONE 2026-12-10, Development) Audit trail: who invited, removed, changed a brand, or ran a scan | Needed to trust a shared tool | An `Audit` table (tenant-scoped), written by every admin action, readable by admins, with a test per action |
| B1-03 | (DONE 2026-12-10, Development; see "B1-03 as built") General API rate limiting per user and per IP (reads and writes) | Only scan-now has a cooldown. Counters kept in the db, not per instance | Burst of requests gets 429 with Retry-After; limit survives a restart |
| B1-04 | Sign-out control (DONE 2026-12-10) | The hosted logout path was 404 | Done: the web SDK's own address `/accounts/p/<ZAID>/logout?servicename=ZohoCatalyst&serviceurl=<origin>/` ends the session on the app host; verified live (api 401 afterwards). The ZAID differs per environment: build with `SW_ZAID=<id> node scripts/build-appsail.js` (`CATALYST_` is a reserved prefix) |
| B1-05 | (DONE 2026-12-10, Development; see "B1-05 as built") Source health view: per source, last run, last error, paused until, key present or missing | Skipped and paused sources are only visible in the runs table | Admin page lists each source's state from Runs and SourceQuota |
| B1-06 | (DONE 2026-12-11 for the code-fixable findings; see "B1-06 as built") Fix everything the A7 audit confirms as critical or high | Gate for going public | Report re-run shows no confirmed critical or high |
| B1-07 | (PLAN WRITTEN 2026-12-11 in `docs/PRODUCTION.md`; the Production deploy itself waits for the owner) Production deploy plan: Production environment, ZAID for hosted sign-in, custom-domain certificate, env keys | Only Development exists | Written checklist, then a verified Production deploy approved by the owner |
| B1-08 | (DONE 2026-12-14 except the Hacker News terms, see `docs/SOURCE-TERMS.md`) Choose a licence; read the Algolia (Hacker News search) and Stack Exchange terms | Repo is public; redisplay rights are unknown | Licence file added; terms recorded in each source file's `terms` block |
| B1-09 | YouTube API key (project-owned, set as `YOUTUBE_API_KEY` in the environment, never in the repo) | YouTube rows are skipped without it | Next tick stores YouTube items and writes SourceQuota rows; 30-day retention is shown working |

### B1-06 detail: A7 audit result (2026-12-10: PASS, 0 critical, 0 high, 3 medium, 6 low, 2 info; 0 vulnerable dependencies, no secrets in files or history)

| ID | Sev | What | Plan |
|---|---|---|---|
| SEC-AUTH-001 | Medium | Access is keyed on a hash of the email. If native sign-up is open without email ownership checks, someone could sign up with an admin's address | Check the sign-up setting in the console (read-only first); restrict to Zoho accounts or add an invite token (ties to B1-01) |
| SCALE-API-001 | Medium | No rate limit on `/api/*`; text search can read up to five ZCQL pages | Same as B1-03, plus a short identity and membership cache and a lower search cap |
| SCALE-QUOTA-001 | Medium | One tenant can use the whole shared daily quota (YouTube) | Per-tenant daily budget and a rotating start tenant |
| SCALE-JOB-001 | Low | Job is sequential with no time budget; tenants capped at 300, brands at 200 | Progress cursor and paging once there are many tenants |
| COMP-HN-001 | Low | Hacker News (Algolia) terms unreviewed | B1-08 |
| SEC-DEP-001 | Low | `^3.0.0` range and no committed lockfile | Pin an exact SDK version and commit the lockfiles |
| SEC-INFO-001 | Low | Raw error text from runs shown to viewers | Map to a fixed set of error codes |
| SCALE-QUOTA-002 | Low | App and job keep separate per-minute ledgers; Runs never purged | One durable ledger; Runs retention |
| COMP-DS-001 | Low | Several memberships: default tenant depends on row order | ORDER BY, uniqueness check, user-chosen default |
| SEC-INFO-002 | Info | Unsalted SHA-256 of email is reversible by dictionary; no record of who ran a scan | HMAC with a server secret; audit trail (B1-02) |
| SEC-INFO-003 | Info | Console-only facts unchecked: cookie flags, auth coverage of static files, key handling | Read-only console check before Production |

### B1-06 as built (2026-12-11)

The A7 audit found 0 critical and 0 high, so the gate was already met. This pass fixed the findings that code can fix. Status per finding:

| ID | Status |
|---|---|
| SCALE-API-001 | Rate limits done (B1-03), including a higher cost for text search. Not done: a short cache of identity and membership. Skipped on purpose: a cache would let a removed member keep access until it expires. Revisit if load needs it. |
| SCALE-QUOTA-001 | Partly: the scheduled job visits teams in a rotating order that moves one place a day, so no team always gets first use of the shared daily quota. Not done: a per-team daily budget. With one team and YouTube still without a key this has no effect yet; do it before a second team is added. |
| SEC-DEP-001 | Done: SDK pinned to 3.4.0 in both build scripts and the lockfiles committed in `scripts/locks/` (copied into each build). `npm audit`: 0 vulnerabilities. |
| SEC-INFO-001 | Done: viewers see only short error codes (`core/errors.js` `publicError`); free text, URLs and provider messages become "error". Applies to the runs list, the scan response and the health panel. |
| SCALE-QUOTA-002 | Partly: runs older than 30 days are deleted by the scheduled job; rate-limit counter rows carry an expiry and are purged by the job. The separate per-minute ledgers of the app and the job remain (harmless while the app skips day-limited sources). Audit entries are kept for now; add a retention period if volume needs it. |
| COMP-DS-001 | Done: memberships come back in a fixed order (by team id), so the default team is stable; `?tenant=` still picks another. Not done: a user-chosen default. |
| SEC-INFO-002 | Audit trail done (B1-02). Not done: HMAC for the email hash. It changes every user key (a migration) and needs a server secret set in the console, so it needs the owner's go-ahead. |
| SEC-AUTH-001 | Mitigated by B1-01 (access needs an admin to approve the address). Console sign-up check still to do. |
| SCALE-JOB-001, COMP-HN-001, SEC-INFO-003 | Unchanged: SCALE-JOB-001 only matters with many teams; COMP-HN-001 is B1-08; SEC-INFO-003 is the read-only console check before Production (B1-07). |

A fresh run of the audit (`/catalyst-security-audit:audit`) is worth doing before the first Production deploy, because members, audit trail, rate limiting and source health were added after the A7 run.

### B1-07 as written (2026-12-11)

`docs/PRODUCTION.md` holds the checklist, gates, schema, rollback and three questions for the owner. Reading the live schema for it found two defects, both fixed and deployed to Development: the daily quota insert lacked the mandatory unique `quota_key` (the YouTube ledger could never have worked), and `Brands.brand_id` was unique across all teams (new unique `brand_key`). The test database now enforces the live column rules so this class of bug fails in tests. Two facts to settle before the day: this CLI version deploys to Development only, and Production is not reachable through MCP until the first console promotion. **No Production action has been taken.**

### Re-audit 2026-12-11 (after B1-01 to B1-07): PASS, 0 critical, 0 high, 1 medium, 6 low, 5 info, 6 needs validation

Compared with A7: SCALE-API-001 fixed (rate limits), SEC-DEP-001 fixed, SEC-INFO-001 fixed, SEC-INFO-002 partly (audit trail exists; the email hash is still unsalted), SCALE-QUOTA-001 partly (rotation only). Tenant isolation, authorization on the new routes, member-removal IDOR, ZCQL value safety, SSRF, CSRF, XSS, headers, fail-closed behaviour and secrets handling were all reviewed and found secure. The report said `npm audit` was not run; it was (0 vulnerabilities, 2026-12-11).

| ID | Sev | What | Plan |
|---|---|---|---|
| SEC-REPO-001 | Medium | Before a public push: every commit carries the owner's name and corporate email; docs name the owner by first name; `docs/PRODUCTION.md` holds the Development app id and the planned domain; the repo test scans only the working tree | Push a fresh repo with a squashed neutral-identity history (or rewrite with a mailmap); neutral wording in the docs; drop the ids from `PRODUCTION.md`; extend the deny test to cover commit metadata. **Gate for the first push.** |
| SEC-AUTH-001 (now confirmed relevant) | Needs decision | Read live on 2026-12-11: `public_signup` is **true** (changed 2026-12-10 16:05 when hosted sign-in was enabled). Access still needs a membership row (default deny), but if sign-up does not verify email ownership, someone could register an admin's address and become that admin | The owner decides: set sign-up closed and add people as app users by invite, or confirm in the console that sign-up verifies email. Check before any public announcement. |
| SEC-RL-001 | Low | Behind the proxy all unsigned callers share one address key, so 300 unsigned requests a minute make signed-out visitors see "rate limited" and hides the sign-in link | Show the sign-in link on that error; maybe a cheap check before the identity call |
| SEC-RL-002 | Low | Address keys and user keys share one in-memory map; many distinct addresses could evict user windows | Separate maps |
| SEC-AUDIT-001 | Low | Audit table has no retention; denied admin attempts are not recorded | Purge old entries in the job; consider auditing denials |
| SEC-MEM-001 | Low | Last-admin check and member cap are read-then-write; two admins acting at once could remove the last admin (recoverable by reseeding); admins see each member's hash as the id | Document recovery; HMAC id later |
| SCALE-JOB-001 | Low | Purge loops have no iteration cap; job has no time budget | Add caps |
| SEC-GIT-001, SEC-DOCKER-001 | Info | `.gitignore` lacks `*.pem`, `*.key`, `*.p12`, `.claude/`; no `.dockerignore` | Add both |

Needs validation (console only): sign-up mode and email verification (above), session cookie flags, Security Rules and `catalyst_auth` coverage, per-table permissions as set, that the job's install honours its lockfile, and that `lt` on ISO strings deletes the right rows (purge of expired rate-limit rows was proven live on 2026-12-11; runs cleanup not yet seen on old rows).

#### Re-audit fix pass, 2026-12-11 (deployed to Development)

Done: public sign-up closed in the console setting (`public_signup` false; the signed-in admin still works, members, activity and health load); SEC-REPO-001 prepared (neutral wording in docs, ids removed, name test now scans the files git would publish and also denies the owner's first name, the app id and the domain; `scripts/export-public.js` builds a one-commit neutral-author copy and checks it); SEC-RL-001 (sign-in link shown when a signed-out visitor is rate limited); SEC-RL-002 (separate memory map for addresses); SEC-AUDIT-001 (audit entries older than 400 days are deleted by the job; denied attempts still not recorded); SCALE-JOB-001 (purge loops capped at 5000 rows per call); SEC-GIT-001 and SEC-DOCKER-001 (ignore patterns, `.dockerignore`). Still open: SEC-MEM-001 (last-admin race, member id is the hash), SEC-INFO-002 (HMAC), the job time budget, cookie flags and Security Rules checks in the console, B1-08 and B1-09.

#### Console checks, 2026-12-11 (Development, read-only)

| Check | Result |
|---|---|
| Public sign-up | Closed (`public_signup` false), set today and re-read |
| Session cookies on the app host | The sign-in cookies (`CAUTH`, the `_iamadt`/`_iambdt`/`iamsdt` client cookies, `JSESSIONID`, `stk`, the load-balancer cookies) are all Secure and HttpOnly. `CAUTH` and the three `_iam*` cookies are SameSite=None, which is the platform's choice for hosted sign-in; the others are Lax. The only readable cookies are the CSRF helpers (`ZD_CSRF_TOKEN`, `iamcsr`), which are meant to be. The app's own header and Sec-Fetch-Site check covers the SameSite=None cookies. **Result: acceptable; nothing to change on our side.** |
| HTTPS | Every response sends Strict-Transport-Security with includeSubDomains and preload |
| Unsigned access | Page and scripts are public by design (they hold no data); `/api/me` returns 401; `/health` returns only status; unknown paths 404 |
| Table permissions | All nine tables: App Administrator and App User have no permissions (read back from the console today) |
| AppSail settings | One variable set (`SW_ZAID`, not a secret); no API keys are set; 256 MB, port 9000, started by `node app/server.js` |
| Function `scan_tick` | Type job, authenticated, no variables set; invoked only by the scheduler |
| Security Rules for the AppSail | **Not readable through MCP.** The behaviour above (401 from the app, public static files) is what the app itself enforces; whether a platform-level rule also sits in front is a console-only view that is still to be looked at by eye |

Remaining console-only item: look at the AppSail's Security Rules page once, and note whether a platform rule exists.

### B1-01 as built

- An admin types an email and a role (admin or viewer). That person then signs in with Zoho; access follows the verified address. There is no token to forward: the invite is the pre-approved address. Adding the same address again changes the role.
- The Memberships table has a `label` column (`p***@example.com`); the list never shows full addresses. Tenant isolation: members are read and removed only inside the caller's own tenant.
- Rules: admins only; same CSRF checks as scan; you cannot change or remove yourself; the last admin cannot be demoted or removed; 50 members per team.
- Verified live: add, role change, remove, self-protection. Test row removed.
- Still open: a two-step invite with an expiring token if we later need to invite people whose sign-up email we cannot predict; the audit trail (B1-02) will record these actions (for now they are logged without addresses).
 (The owner decides which)

| ID | Item | Notes |
|---|---|---|
| B2-01 | Brand management in the UI: create and edit brands, terms and enabled sources | Today brands are seeded. Uses `cleanBrand` validation that already exists |
| B2-02 | Backfill for a new brand: fill history within each source's limits | Old app had X-specific backfills; here it is per source, within quota |
| B2-03 | Hashtag or keyword tracking beyond plain terms | Old app had full hashtag collection with schedules and deletion |
| B2-04 | Item actions: mark read, star, hide, notes | Makes the feed usable by a team |
| B2-05 | Relevance filter: require the term in the title or snippet, or rank by match | GitHub search returns loosely related hits |
| B2-06 | Digest or alert: daily email or Cliq message of new items | Needs an approved outbound channel |

## B3. More sources and analysis (each needs a terms check first)

| ID | Item | Notes |
|---|---|---|
| B3-01 | Stack Exchange source | Terms unread |
| B3-02 | Reddit source | Terms unread; API access rules have changed before |
| B3-03 | Tavily web search source | Paid key; privacy note in the old compliance docs |
| B3-04 | AI summaries or sentiment per item or per day | Needs a model choice, a budget ledger (the old app had one) and a privacy review; derived scores are banned for YouTube data, so exclude it there |
| B3-05 | X, Facebook, Instagram, Threads | Old app collected these; terms and cost make them a separate decision |

## Out of scope (kept with the reason)

- Influencer discovery, directory, paid lists and promotion tracking: specific to the movie customer.
- India geography analytics: tied to that customer's reporting.
- Per-feature deployment and verification scripts: we use one build script per deployable.
- Saved-data performance work: our volumes do not need it.

## Suggested order

B1-04, B1-01, B1-02, B1-03, then B1-05; B1-06 as soon as the audit lands; B1-08 and B1-09 in parallel (they wait on people, not code); B1-07 last.

## B4. From the competitor study (2026-12-10, see `docs/COMPETITORS.md`)

| ID | Item | Why | Size |
|---|---|---|---|
| B4-01 | Per-brand exclude terms and required terms | Both products have them; cuts noise with no AI cost | S |
| B4-02 | CSV export of the feed (admin) | Both export; easy to test | S |
| B4-03 | Saved filters (name, source, term) | The base for alerts and digests | M |
| B4-04 | Alert destinations on a saved filter: email, then Slack or Teams, then outgoing webhook | The main gap; Octolens does all three, Brand24 lacks webhooks | L |
| B4-05 | Weekly digest email per brand | Both have a digest | M |
| B4-06 | Read-only API with API keys, scopes and an OpenAPI spec (needs B1-03 rate limiting first) | Octolens shows the shape: bearer key, read/write/admin scopes, 429 with Retry-After | L |
| B4-07 | Spike alert: mentions per day well above the recent average | Brand24 "storm alerts"; no AI needed | M |
| B4-08 | Sentiment label with manual override | Both have it; start with a simple word-list or QuickML text analytics, check data-centre availability first | M |
| B4-09 | Volume-over-time and per-source charts | Both have analytics | M |
| B4-10 | MCP server over the read API | Both ship one; do after B4-06 | M |
| B4-11 | Developer sources: Stack Overflow, DEV.to | Octolens covers them, Brand24 does not; our differentiator | M each |
| B4-12 | Relevance from a per-brand context text | Octolens' best idea; needs an LLM call per mention, so cost-limited; defer | L |

Rules carried over: the API must treat mention text as untrusted input (Octolens' docs warn about this too); webhooks must sign payloads and never follow redirects to private addresses.

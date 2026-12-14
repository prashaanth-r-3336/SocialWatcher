# Source terms (B1-08)

The licence covers this code only. It does not give anyone rights to the data the sources return. Each source's terms stay with the source.

| Source | What we use | Terms read | What the terms say | What we do |
|---|---|---|---|---|
| GitHub | Public search API, optional token | 2026-12-10 (terms of service) | Public data, rate limited; derived metrics are fine | Token only from an environment variable; respect the rate-limit headers |
| Hacker News via Algolia | `hn.algolia.com` search API, no key | **2026-12-14: not found.** The API page is rendered by script and returns no text; the Y Combinator legal page does not mention the search API; the HN Search project README has no licence or terms | Unknown: no stated rate limit, storage, redisplay or attribution rule | `checkedOn` stays `null`. We show "Data from Hacker News via Algolia", link every item back to its HN page, keep only title, snippet, author, link and counts, and show data only to signed-in team members, never publicly. Open question until someone finds the terms or asks the operator |
| YouTube | Data API, needs a project key | 2026-12-10 (developer policies) | Stored API data must be refreshed or deleted within 30 days; no derived metrics beyond what the policy allows | Off until B1-09; retention is 30 days in the source's declared terms |
| Stack Exchange | Not built | not read | n/a | Nothing to record until a source exists |

Rules that apply to every source: public data only, read-only requests, hosts on a per-source allow-list, and a daily request budget. A source whose terms have not been read must not be switched on for a public launch.

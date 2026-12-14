# Competitor study: Octolens and Brand24

Read 2026-12-10 from public pages only (marketing, pricing, help centre, public docs, public OpenAPI). No sign-in, trial or forms. The REA browser tools were not usable (they need a local debugging browser), so page text came from WebFetch and WebSearch, summarised by a small model: **verify any number before quoting it outside the team.** Nothing here comes from either product's app code.

## At a glance

| | Octolens | Brand24 | SocialWatcher today |
|---|---|---|---|
| Aim | Tech brands, DevRel, agents | Marketing, PR, agencies | Developer-community listening |
| Developer sources (HN, GitHub, Stack Overflow, DEV) | Yes | Not listed | HN, GitHub, YouTube |
| Entry price (annual billing) | $159/mo: 15k mentions, 10 keywords | $199/mo: 2k mentions, 3 keywords | Free pet app |
| Seats | Unlimited on all plans | 1 on the lowest plan, then unlimited | Members, admin or viewer |
| Relevance filtering | AI score against a written company context | Paid "Smart Context Search" add-on | Plain term match |
| Sentiment | Yes | Yes, manual override | No |
| Tags | AI tags (buy intent, bug report, competitor) | Manual tags | No |
| Saved filters as alerts | "Feeds" with email, Slack, webhook | Presets; Slack, Teams, email, push | No |
| Spike alerts | Not seen | "Storm alerts" | No |
| Digest | Daily Brief | Weekly AI insights email | No |
| Public API | REST v2, OpenAPI, 500 req/h, bearer scopes | Paid add-on, key issued by a person | No |
| Agent access | MCP server, CLI | MCP server | No |
| Outgoing webhooks | Yes, per mention, retried | None found | No |
| Export | CSV | Excel, PDF, PowerPoint | No |
| Audit trail | Not seen | Not seen | Yes |

## What each does well (our reading)

- **Octolens** makes the feed a product: saved filters double as alert rules with chosen destinations. Relevance is scored against a context the customer writes, which removes common-word noise. It treats agents and APIs as first-class (public OpenAPI, MCP, CLI).
- **Brand24** covers far more sources and sells analytics and reports: share of voice, influence score, reach, topic clusters, event detection. It is a marketing and PR tool, not aimed at developer communities.

## Where SocialWatcher stands

- Our edge: developer sources, open code, a per-team audit trail (neither product showed one), and no per-mention pricing.
- Our gaps are mostly on the "act on it" side: no alerts, no digest, no export, no API.

## Backlog this adds (B4, in order of value for effort)

See `docs/MILESTONE-B.md` section B4.

## Not worth copying (recorded reasons)

- Broad social coverage (X, Instagram, TikTok, Facebook): provider terms and paid API access make it a poor fit for a free public app.
- Per-mention overage billing and plan tiers: we have no billing.
- AVE and influence scores: Brand24 does not disclose the method, and AVE is widely criticised.
- AI-search visibility tracking: a different product.

## Unknowns

Octolens team roles and permissions; both products' collection methods and legal basis; Brand24 API endpoints and limits (docs not readable); per-plan history; accuracy of either product's sentiment or relevance.

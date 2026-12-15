# YouTube key (B1-09): steps for the project owner

SocialWatcher searches YouTube through the official Data API, which needs a key owned by the project. Without it the YouTube source shows "needs a key" and is skipped. The key is a secret: it lives only in the Catalyst console settings, never in the repo, a chat, a ticket or a screenshot.

## What you are setting up

| Item | Value |
|---|---|
| Variable name | `YOUTUBE_API_KEY` (exactly this) |
| Where it is read | The scheduled job (function `scan_tick`) does the scanning, so the key matters most there. The app (AppSail) also needs it so its source list shows YouTube as ready. Set both. |
| Cost | The API is free inside its default quota: 10,000 units a day. One search costs 100 units, so about 100 searches a day. The app stops at 90 a day and resets at midnight Pacific time. |
| What it stores | Title, description snippet, channel name and link, publish date. No view counts or scores. Stored YouTube data is deleted after 30 days if not seen again. |

## Steps

1. **Pick the Google account that will own the key.** Use an account the team can keep (a team or company account rather than a personal one), because the key and its terms acceptance belong to the Google Cloud project it is created in.
2. **Create a project.** In the Google Cloud console, create a new project (for example "SocialWatcher") or choose an existing one you are happy to use.
3. **Turn on the API.** In APIs & Services, Library, search "YouTube Data API v3" and click Enable. Read and accept the YouTube API Services terms if asked.
4. **Create the key.** APIs & Services, Credentials, Create credentials, API key. Copy it once; do not paste it anywhere except the two console fields below.
5. **Restrict the key.** Open the key, under "API restrictions" choose "Restrict key" and tick only "YouTube Data API v3". Save. Leave application restrictions on "None": Catalyst does not give the job a fixed address to allow-list, so a website or IP restriction would block it.
6. **Set it on the job.** Catalyst console, SocialWatcher project, Development environment, Functions, `scan_tick`, Environment variables: add `YOUTUBE_API_KEY` with the key as the value. Save.
7. **Set it on the app.** Same project, AppSail, `socialwatcher`, Environment variables: add `YOUTUBE_API_KEY` with the same value. Save. (This may restart the app; that is expected.)
8. **Tell me it is done.** Say only "key set". Do not send the key.

## Check that it works (the assistant does this, nothing for you to do)

1. The source list on the brand page shows YouTube without "needs a key".
2. After the next hourly job run, the run list shows YouTube runs with status done, and the Items tab "YouTube" shows videos. A good sign: videos such as the Catalyst plugin for Claude Code demo and the Zoho Catalyst free credits walkthrough, which a social-listening tool also finds for the same words.
3. The daily quota table has a row for the day with a count below 90.
4. After any later deploy, the source list is checked again to confirm the key was not removed by the deploy.

## Rotation and removal

- To rotate: create a second key in the same Google project, set it in both places, check step 1 above, then delete the old key in the Google console.
- To switch YouTube off: delete the variable in both places. The source goes back to "needs a key"; stored videos are removed after 30 days.
- If the key is ever shown in a chat, log or screenshot: delete it in the Google console straight away and make a new one.

## Production

Variables are per environment. When the app is promoted to Production (`docs/PRODUCTION.md`), set `YOUTUBE_API_KEY` again in the Production settings of both the function and the app.

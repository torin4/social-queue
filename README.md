# social-queue

Schedules and publishes SP Digital Labs social posts. It does the job Postiz did, from plain files in git.

- `queue/` holds one JSON file per post: the text, images, channels and publish time.
- `media/` holds the images. Instagram and Threads fetch them from GitHub, so they must be pushed before the post is due.
- GitHub Actions runs `node sq.js publish` every 15 minutes. It posts what is due, writes the post links back into the file and moves it to `sent/` when every channel is done.
- A failed post turns the run red, and GitHub emails you. A channel is retried on the next two runs, then marked failed.
- Posts more than 12 hours late are not sent. That catches a wrong date before it goes out.

API keys live only in the repository's GitHub secrets (Settings > Secrets and variables > Actions), never in files.

## Timing

GitHub's own schedule (every 15 minutes) can start hours late, and on a new repo it may not start at all. As a second trigger, a launchd job on Joe's Mac runs `scripts/trigger.sh` every 15 minutes, which asks GitHub to run Publish now. It only fires while the Mac is awake; a post that comes due while it sleeps goes out when it wakes (up to 12 hours late; after that it is marked missed).

- Job: `~/Library/LaunchAgents/app.spdigitallabs.social-queue.plist`, log: `~/Library/Logs/social-queue-trigger.log`
- Stop it: `launchctl bootout gui/$(id -u)/app.spdigitallabs.social-queue`

## A post file

`queue/2026-12-04-hanjo-kitchen.json`:

```json
{
  "publishAt": "2026-12-04T19:00:00+09:00",
  "status": "scheduled",
  "posts": {
    "instagram/hanjo": {
      "text": "建てる前に、キッチンに立ってみる。",
      "media": ["media/hanjo-kitchen.jpg"]
    },
    "threads/joe": {
      "text": "Walk through a house before it is built.",
      "media": [{ "path": "media/hanjo-kitchen.jpg", "alt": "A kitchen in Hanjo at eye level." }]
    }
  }
}
```

- `publishAt` needs a time zone (`+09:00` for Japan).
- `status: "draft"` keeps a post in the queue without sending it.
- Text and media can go at the top level and be shared by every channel; a channel's own `text` or `media` overrides them.
- Instagram: `type` is `feed` (1 image), `carousel` (2 to 10) or `story` (1 image, 9:16). JPEG only, between 4:5 and 1.91:1 for feed posts.
- Threads: 500 characters, up to 20 images.
- Bluesky: 300 characters, up to 4 images, each under 1 MB.
- LinkedIn: 3,000 characters.

Channels are listed in `channels.json`. `"enabled": false` turns one off; posts for it are skipped.

## Commands

```
node sq.js validate          check every file in queue/
node sq.js list              what is queued and when
node sq.js publish --dry-run what would be posted right now
npm test
```

Stats and key checks need the keys, which only GitHub has:

```
gh workflow run check.yml -f command=stats
gh workflow run check.yml -f command=whoami
```

## Setting up a channel

### Instagram

Each account must be a business or creator account (Instagram app > Settings > Account type and tools).

1. At developers.facebook.com, create an app with the use case "Manage messaging and content on Instagram", connected to the SP Digital Labs business portfolio.
2. Under the use case's "API setup with Unified login", create a configuration (system user access token).
3. In Business settings for the portfolio, add the Instagram accounts (Accounts > Instagram accounts), create a system user (Users > System users), assign it the accounts and the app, and generate a token with `instagram_basic` and `instagram_content_publish`. This token never expires and covers every assigned account.
4. Save it as the repository secret `META_SYSTEM_TOKEN`.
5. Run `gh workflow run check.yml -f command=ig-accounts` to find each account's `igUserId` and put it in `channels.json`. If it finds nothing, also save the portfolio's ID (the number in the Business settings URL) as `META_BUSINESS_ID` and run it again.

An Instagram Login token (graph.instagram.com) also works: leave `igUserId` out of the channel and the Refresh tokens workflow renews it.

### Threads

1. In the same Meta app (or a new one), add the use case "Access the Threads API" with `threads_basic` and `threads_content_publish`.
2. Add your Threads account as a Threads Tester and accept the invite in Threads (Settings > Account > Website permissions).
3. Generate a token in the use case settings and exchange it for a 60-day token. Save it as `THREADS_JOE_TOKEN`.
4. Set `"enabled": true` for `threads/joe` in `channels.json`.

### X

X charges per post (roughly $0.015, and much more when the post contains a link), from credit you add in the developer console. Apps made from December 2026 on can only use OAuth 2.0.

1. At developer.x.com, sign up, add credit, and create an app (Pay Per Use).
2. In the app's User authentication settings: "Read and write", type "Web app, automated app or bot", callback `http://127.0.0.1:8723/callback`, website `https://spdigitallabs.app/`. Save, and keep the OAuth 2.0 Client ID and Client Secret it shows.
3. On a laptop with `gh` signed in, in a terminal: `node sq.js x-login`. It asks for the client ID and secret, opens X to authorize, and saves `X_JOE_CLIENT_ID`, `X_JOE_CLIENT_SECRET` and `X_JOE_REFRESH_TOKEN` as secrets.
4. Set `"enabled": true` for `x/joe`.

The refresh token changes every time it is used. Each run saves the new one back to GitHub with `SECRETS_PAT`, and all workflows share one concurrency group so two runs never refresh at once. If X ever says the token is invalid, run `node sq.js x-login` again.

### Bluesky

1. In Bluesky, Settings > Privacy and security > App passwords, create one.
2. Save it as `BLUESKY_JOE_APP_PASSWORD`, put the handle in `channels.json` and set `"enabled": true`.

### LinkedIn (personal profile)

1. At linkedin.com/developers, create an app and add the products "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect".
2. Generate a token with the scopes `openid profile w_member_social` (the developer portal's OAuth token tool does this). Save it as `LINKEDIN_JOE_TOKEN`.
3. The token lasts 60 days and cannot be renewed automatically: repeat step 2 every two months.

A company page needs LinkedIn to approve the app for the Community Management API.

## Keeping keys alive

Instagram and Threads keys expire after 60 days unless renewed. The "Refresh tokens" workflow renews them every Monday and saves the new keys, using a secret named `SECRETS_PAT`: a fine-grained GitHub token for this repository only, with "Secrets: read and write".

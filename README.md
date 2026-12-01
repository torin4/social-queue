# social-queue

Schedules and publishes SP Digital Labs social posts. It does the job Postiz did, from plain files in git.

- `queue/` holds one JSON file per post: the text, images, channels and publish time.
- `media/` holds the images. Instagram and Threads fetch them from GitHub, so they must be pushed before the post is due.
- GitHub Actions runs `node sq.js publish` every 15 minutes. It posts what is due, writes the post links back into the file and moves it to `sent/` when every channel is done.
- A failed post turns the run red, and GitHub emails you. A channel is retried on the next two runs, then marked failed.
- Posts more than 12 hours late are not sent. That catches a wrong date before it goes out.

API keys live only in the repository's GitHub secrets (Settings > Secrets and variables > Actions), never in files.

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

1. At developers.facebook.com, create an app. Choose the use case "Manage messaging and content on Instagram".
2. Under App roles > Roles, add each Instagram account as an Instagram Tester. Accept the invite in Instagram (Settings > Website permissions > Apps and websites > Tester invites).
3. In the use case's "API setup with Instagram login", add the permissions `instagram_business_basic` and `instagram_business_content_publish`, then under "Generate access tokens" add each account and generate its token.
4. Save each token as a repository secret, named as in `channels.json` (for example `INSTAGRAM_HANJO_TOKEN`).

The app can stay in development mode: it only posts to accounts that have accepted the tester invite, so it needs no App Review.

### Threads

1. In the same Meta app (or a new one), add the use case "Access the Threads API" with `threads_basic` and `threads_content_publish`.
2. Add your Threads account as a Threads Tester and accept the invite in Threads (Settings > Account > Website permissions).
3. Generate a token in the use case settings and exchange it for a 60-day token. Save it as `THREADS_JOE_TOKEN`.
4. Set `"enabled": true` for `threads/joe` in `channels.json`.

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

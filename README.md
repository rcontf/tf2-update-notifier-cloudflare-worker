<div align="center">
  <h1>TF2 Update Notifier</h1>
  <p><em>A notification service that alerts on Discord whether there was a TF2 update, powered by Cloudflare Workers</em></p>
</div>

Sends a Discord webhook when there is a new TF2 update. This stack can be adjusted to notify a build job, to create alerts for users, or to get the latest update news!

## Features

- Cron schedule to check every 5 minutes
- API access to check whether a new update is available
- Unit tests to verify the behavior

## Stack

- Cloudflare Workers, Workers KV

## Getting Started

### One-click Deploy

1. Deploy to Cloudflare. The deploy flow will automatically provision required resources and prompt for additional information.

     [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rcontf/tf2-update-notifier-cloudflare-worker)

### Installation

Use a current Node.js release supported by [the Cloudflare CLI (`cf`)](https://developers.cloudflare.com/cf/get-started/#requirements).

```bash
npm ci
cp .env.example .env # Skip this if you already have a local .env file
npm run dev
```

Set `DISCORD_WEBHOOK_1` in `.env` to a test Discord webhook URL before making local requests. The Worker uses local KV in development, but it can still send real Discord notifications.

Run `npm test -- --run` for the Worker tests (no real webhook required), `npm run build` to build, or `npm run cf-typegen` to regenerate the Worker types in `.cloudflare/types`.

### Deploy

`cloudflare.config.ts` points to the existing `TF2_UPDATE` KV namespace. If you're deploying to your own Cloudflare account, create a KV namespace there and replace the ID in that file.

```bash
npx cf auth login
npm run deploy -- --dry-run
npm run deploy
```

For a new deployment, provide `DISCORD_WEBHOOK_1` either through the Worker’s secrets in the Cloudflare dashboard or with `npm run deploy -- --secrets-file <path>` using an untracked file that contains only the secrets you intend to deploy. Local `.env` values are not uploaded automatically.

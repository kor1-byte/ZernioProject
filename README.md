# ZernioProject

Cloudflare Workers application that lets a website owner add **one simple script** to their website. Visitor clicks Google button → Worker finds free nickname → Zernio OAuth → Google → Telegram notification → redirect to thank-you page.

- Zernio-only (no Nango)
- Google Ads focused
- Modular TypeScript, Workers compatible
- 2 connections per nickname (sharded: `nick` + `nick--2`)
- Controlled through Telegram

## Project Structure

```
ZernioProject/
├── src/
│   ├── index.ts      # Worker routes + embed generation
│   ├── zernio.ts     # Zernio API adapter
│   ├── telegram.ts   # Telegram commands + auth
│   ├── storage.ts    # KV access
│   └── types.ts      # Shared types
├── wrangler.jsonc
├── package.json
├── tsconfig.json
├── .gitignore
├── .dev.vars.example
└── README.md
```

## Setup

```bash
npm install
cp .dev.vars.example .dev.vars
# edit .dev.vars with TELEGRAM_BOT_TOKEN and ALLOWED_TG_USER_IDS
npm run dev    # http://localhost:8787
```

## Environment

`wrangler.jsonc` vars (non-secret):

- `ZERNIO_HOST` — default `https://zernio.com/api`
- `ALLOWED_TG_USER_IDS` — comma-separated IDs, fail-closed
- `PROVIDER_KEY` — `zernio`

Secrets (via `wrangler secret put`):

```bash
wrangler secret put TELEGRAM_BOT_TOKEN
```

No global `ZERNIO_API_KEY` — every nickname has its own key stored in KV as `key:<nickname>` → `{ secret, profileId, apiKey, createdAt }`.

KV namespace: `bea91d8401c04601b49476c565f9a006`

## Embed System

### Automatic button

```html
<script src="https://YOUR-WORKER/embed.js" data-redirect="https://yoursite.com/thanks"></script>
```

### Custom selector

```html
<script src="https://YOUR-WORKER/embed.js" data-redirect="https://yoursite.com/thanks" data-custom-selector="#myBtn"></script>
<button id="myBtn">Connect</button>
<button data-zernio-trigger>Also triggers</button>
```

Programmatic:

```js
Zernio.connect({ button: el });
```

### Modal

```html
<script src="https://YOUR-WORKER/embed.js" data-redirect="https://yoursite.com/thanks" data-modal data-delay="3000"></script>
```

Modal appears only after delay + `scrollY > 1`, one-shot per load, large centered card, title `sign in with your google account`.

## Routes

- `GET /`, `/default`, `/custom`, `/modal`, `/thanks` — demos
- `GET /embed.js` — dynamic embed JS (no-cache)
- `GET /api/connect-url?redirect_url=` — returns `{ authUrl, nick, profileId }` or 429 `no_free_nickname`
- `GET /oauth/callback?nick=&profileId=&final_redirect=&accountId=&error=` — 302 to `final_redirect`, Telegram notify (deduped)
- `GET /api/health?nick=` — live counts `{ nick, used, total, capacity, free, provider }`
- `GET /api/healthz` — Worker health check
- `POST /api/notify` — fallback notify
- `POST /webhooks/zernio` — Zernio `account.connected` webhook
- `POST /webhook/telegram` — Telegram updates
- `POST /api/report-error` — frontend error → Telegram (deduped)
- `OPTIONS /*` — CORS `*`

## Telegram Commands

- `/add` → then send `nickname sk_xxx` lines (probe + ensureProfile + KV store, report `0/2`)
- `/list` — live `nick — 1/2`
- `/health` — detailed health
- `/remove <nick>` — delete KV record
- `/rename <old> <new>` — validate `^[a-z0-9_-]{1,64}$`
- `/getscript https://client.com/thanks` — returns embed script with dynamic Worker origin
- `/help`, `/start`

Gating: `ALLOWED_TG_USER_IDS` fail-closed. Private: `from.id` in allowlist. Groups: `getChatMember` must be member/administrator/creator. Unauthorized → `⛔ allowlist`.

## Sharding Model

- `shop1` → slot0, `shop1--2` → slot1
- `countForNickSharded()` returns `{ total, counts:{slot0,slot1}, profileIds:{slot0,slot1} }`
- Capacity `2` = sum of both. Second shard is not a separate nickname.

## Deployment

```bash
npm run deploy  # wrangler deploy
```

Worker URL: `https://<worker-name>.<subdomain>.workers.dev`

### Telegram Webhook

```bash
curl -X POST "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook?url=https://YOUR-WORKER/webhook/telegram"
```

### Zernio Webhook (optional)

```bash
curl -X POST https://zernio.com/api/v1/webhooks/settings \
  -H "Authorization: Bearer <key>" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://YOUR-WORKER/webhooks/zernio","events":["account.connected"]}'
```

## Local Development

```bash
npm install
npm run dev   # wrangler dev --local --persist-to ./.wrangler/state --port 8787
npx tsc --noEmit
```

## Verification

- [x] No `src/nango.ts`, no Nango imports, no global `ZERNIO_API_KEY`
- [x] `npx tsc --noEmit` passes
- [x] `wrangler dev --local` works on 8787

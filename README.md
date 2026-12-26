# AimatcheZ

**Community matchmaking for CS2.** Player-hosted lobbies, shared discovery, and atomic server-slot reservations.

The frontend is a static site hosted on GitHub Pages. The online matchmaking API runs separately on Cloudflare Workers and stores shared lobby state in Cloudflare D1.

> **Deployment status:** GitHub Pages, the Cloudflare Worker and the D1 database are deployed. Matchmaking uses the shared database. Steam profile enrichment and Crypto Pay payments are ready in code but remain inactive until their Worker secrets are configured. Automatic CS2 server provisioning is not connected yet.

## What is implemented

### Shared matchmaking
- Public lobby list read from the API; visitors see the same lobbies.
- Create 1v1, 2v2, and 5v5 lobbies with map, region, and title.
- Join a specific team, leave a lobby, and close a lobby as its host.
- Steam sign-in through backend-verified OpenID. No Steam Web API key is required. The Worker makes a best-effort request to Steam's legacy public profile XML for nickname and avatar; if Steam limits that endpoint or the profile hides its data, login still works with a generated Steam nickname and no avatar.
- Until an actual CS2 hosting provider is connected, only an existing player-owned server can be used as a fallback. Automatic provisioning is not implemented.
- Supporter donations in USDT through Crypto Pay (requires `CRYPTOPAY_API_TOKEN` and the webhook to be enabled in CryptoBot).
- The frontend refreshes the shared lobby list every 15 seconds while the tab is visible, and immediately when a player returns to it.
- Lobby reservations expire after six hours unless the host closes the lobby earlier.

### Capacity rules enforced by D1
- Every lobby reserves its full match size at creation: 1v1 = 2 slots, 2v2 = 4 slots, 5v5 = 10 slots.
- All active lobbies using the same normalized server address share one capacity budget of 10 slots.
- The total reservation for a server cannot exceed 10.
- Only one active 5v5 lobby can exist across the whole site.
- Team capacity and the overall lobby size are checked in database triggers.
- Create-lobby writes (lobby + host seat) commit in one D1 batch or roll back together. The server-capacity trigger and unique partial index are database constraints, not browser-side checks.

Cloudflare D1 runs a database's queries one at a time and `DB.batch()` executes its statements as one SQLite transaction. That is what makes the capacity and global 5v5 limits authoritative when several visitors submit requests almost at the same time.

### Server provisioning status
- Cloudflare Worker + D1 currently run matchmaking only. They do not start CS2 game processes, allocate UDP ports, or create a game server.
- Automatic server creation is intentionally disabled until a compatible hosting provider and API credentials are configured. The UI keeps an explicit manual-server fallback; it never invents an IP address.
- Region "Auto" is a preference inferred from Cloudflare's country signal. It is not a latency measurement and cannot guarantee the lowest ping. Real selection should ping available provider nodes before provisioning.
- A free FSHOST server must not be automatically created by scripts: [FSHOST's Terms of Service](https://fshost.me/terms-of-service) prohibit scripted creation of free servers. Their [platform API](https://fshost.me/platforms) is a separate commercial integration.

### What the site does not do
- It does not verify that a manually entered server is reachable or belongs to the host.
- Anonymous browser sessions can still be used before Steam login. Link Steam to make the profile portable across devices.
- There is no ELO, anti-cheat, match result verification, or tournament system yet.

## Deploy the backend (one-time setup)

You need a Cloudflare account. D1 and Workers have a Free plan; Cloudflare currently documents daily limits of 5 million rows read and 100,000 rows written for D1 Free.

1. Install Node.js, then authenticate Wrangler once:
   ```bash
   npx wrangler@4 login
   ```

2. Create the shared database:
   ```bash
   cd worker
   npx wrangler@4 d1 create aimatchez-db --location weur
   ```
   Wrangler returns a database ID. Put that exact value into `worker/wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

3. Create the tables, indexes, and database triggers:
   ```bash
   npx wrangler@4 d1 migrations apply aimatchez-db --remote
   ```

4. Deploy the API:
   ```bash
   npx wrangler@4 deploy
   ```
   Wrangler prints a URL similar to `https://aimatchez-api.<your-account>.workers.dev`.

5. Open the repository's `config.js` and set the public Worker URL:
   ```js
   window.AIMATCHEZ_API_URL = "https://aimatchez-api.<your-account>.workers.dev";
   ```
   Commit and push that change to `main`.

6. In `worker/wrangler.toml`, `ALLOWED_ORIGINS` already includes `https://zmlsaggg.github.io` and localhost for development. If the site uses a custom domain later, add its exact origin there and redeploy the Worker.

7. Enable GitHub Pages in **Settings → Pages → Source → GitHub Actions**. The Pages workflow deploys the static frontend on pushes to `main`.

### Optional: deploy the Worker from GitHub Actions

After creating the D1 database and replacing its ID in `worker/wrangler.toml`, add these repository Actions secrets under **Settings → Secrets and variables → Actions**:

- `CLOUDFLARE_API_TOKEN` — an API token with permission to edit Workers Scripts and D1 databases.
- `CLOUDFLARE_ACCOUNT_ID` — your Cloudflare account ID.

Then open **Actions → Deploy AimatcheZ API → Run workflow**. The workflow applies pending D1 migrations and deploys the Worker. Future changes under `worker/` trigger the same deployment automatically. The manual Wrangler commands above remain available as an alternative.

## Local development

Run the static frontend using any local static server, for example:

```bash
npx serve .
```

The deployed Worker allows `http://localhost:5173` by default. For another development origin, add it to `ALLOWED_ORIGINS` in `worker/wrangler.toml` and redeploy.

## Optional Crypto Pay configuration

Steam OpenID login is handled by the Worker and requires no Steam API key or Steam developer account. Public nickname/avatar lookup uses Steam's legacy XML profile endpoint on a best-effort basis; Valve may limit or deprecate this endpoint, and privacy settings may hide profile details.

Crypto Pay is optional and is not required for matchmaking. To enable supporter payments later, add `CRYPTOPAY_API_TOKEN` as a Worker secret in Cloudflare Dashboard → Workers & Pages → aimatcheZ-api → Settings → Variables and Secrets, then configure the webhook at `https://aimatcheZ-api.naikeeblan-c15.workers.dev/api/payments/cryptopay/webhook`.

The Worker accepts only fixed donation tiers (3, 5, or 10 USDT), creates the invoice server-side, validates Crypto Pay's HMAC webhook signature, and grants the Supporter badge only after a paid invoice event. Payments are optional donations; the site describes them as support for game-server rental/maintenance.

The D1 migration `0002_steam_supporter.sql` adds Steam identity, avatar, Supporter status, OpenID state, and donation records. The Worker deployment workflow applies pending migrations automatically.

## API routes

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/health` | No | API and database health |
| POST | `/api/session` | No | Create an anonymous player session |
| POST | `/api/auth/steam/start` | Bearer | Begin Steam OpenID login |
| GET | `/api/auth/steam/callback` | No | Verify Steam OpenID response |
| POST | `/api/supporter/invoice` | Bearer + Steam | Create a fixed-tier Crypto Pay invoice |
| POST | `/api/payments/cryptopay/webhook` | Crypto Pay HMAC | Confirm a paid donation |
| GET | `/api/session/me` | Bearer | Read current player |
| PATCH | `/api/session/me` | Bearer | Change nickname |
| GET | `/api/lobbies` | No | List shared active lobbies |
| POST | `/api/lobbies` | Bearer | Create lobby and reserve slots atomically |
| POST | `/api/lobbies/:id/join` | Bearer | Join Team A or Team B |
| POST | `/api/lobbies/:id/leave` | Bearer | Leave a lobby |
| POST | `/api/lobbies/:id/close` | Bearer | Host closes lobby |
| GET | `/api/servers/capacity?address=IP:PORT&format=1v1` | No | Preview server capacity |

## Capacity invariants

The D1 migration at `worker/migrations/0001_init.sql` is the authoritative source for the constraints.

- Five 1v1 lobbies on one server: 10/10 slots.
- Two 2v2 lobbies on one server: 8/10 slots; one more 1v1 can fit.
- One 5v5 lobby on one server: 10/10 slots.
- One 2v2 plus three 1v1 lobbies on one server: 10/10 slots.
- A 5v5 lobby on any server prevents another active 5v5 lobby on every other server until the first is closed or expires.

The D1 batch is atomic. The server-capacity trigger sums existing active reservations for the normalized server key and aborts an insert that would exceed 10. A partial unique index allows at most one active 5v5 row globally. Team and total player-count triggers protect join operations too.

## Project structure

- `index.html` — page structure and dialogs.
- `styles.css` — responsive visual system.
- `app.js` — API client, rendering, and lobby interactions.
- `config.js` — public API URL (no secrets).
- `worker/src/index.js` — Cloudflare Worker API.
- `worker/migrations/0001_init.sql` — D1 schema, triggers, and indexes.
- `worker/wrangler.toml` — Worker and D1 binding.
- `.github/workflows/pages.yml` — GitHub Pages deployment.

## Security

Never put Cloudflare API tokens, database credentials, private server passwords, or other secrets in `config.js` or browser JavaScript. The browser only contains the public Worker URL and an anonymous session token. The Worker stores only a hash of the bearer token.

Before opening the beta to a large public audience, add request rate limits or Cloudflare Turnstile to anonymous session creation and lobby creation. Use real authentication before introducing ranks, ratings, prizes, or player penalties.

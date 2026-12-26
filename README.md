# AimatcheZ

**Free multi-game matchmaking.** Standoff 2, Mobile Legends, Brawl Stars, CS 1.6, and CS2 lobbies with player rosters, private room details, and separate per-game ratings.

The frontend is a static GitHub Pages site. The API runs on Cloudflare Workers and stores sessions, lobbies, server nodes, and ratings in Cloudflare D1.

## Current design

- Ranked formats: **1v1** and **2v2** only.
- Steam OpenID login is verified by the Worker. It does **not** require a Steam Web API key or a Steamworks partner account.
- Every ranked player must sign in through Steam before creating or joining a match.
- Players never enter a server IP when creating a match. The Worker selects an already-running community server based on heartbeat, map, region preference, and available slots.
- When every slot is filled, the lobby displays a `steam://connect/IP:PORT` link and a copyable `connect IP:PORT` command.
- Each player has a separate Elo rating for 1v1 and 2v2. Ratings start at 1000, use K=32, and change only after every participant confirms the same winning team.
- A lobby invitation can be copied as a URL and shared with a friend.
- Lobby reservations expire after six hours unless the host closes the lobby earlier.

## Multi-game matchmaking

The main **Дисциплины** section adds independent lobbies for five games without requiring AimatcheZ to own every game's infrastructure.

| Game | How the match is hosted | Current first-version behavior |
| --- | --- | --- |
| Standoff 2 | Official game servers | Participants create a Private Match in the game; the host publishes its code in the AimatcheZ lobby. |
| Mobile Legends | Official game servers | Participants create a Custom Room; the host publishes its room ID and password. |
| Brawl Stars | Official game servers | The host creates Friendly Battle and invites players from Friends/Club in the game. AimatcheZ records who was invited. Team Code/QR belongs to the separate Team Up feature, not Friendly Battle. |
| Counter-Strike 1.6 | Player/community dedicated server | The host supplies a reachable server address and optional password. A managed AimatcheZ CS 1.6 pool is not provisioned yet. |
| Counter-Strike 2 | Player-hosted Dedicated Server | Steam sign-in is required. The host supplies the public IP:PORT of a running CS2 Dedicated Server. The website does not yet install or launch the server on the player's PC. |

Mobile game rooms are **not created automatically through private game APIs**. AimatcheZ handles finding opponents, team slots, invitations, room-code privacy, result confirmations, and ratings. The actual private room must be created inside the relevant game.

Room codes, passwords, and server addresses are returned only to the lobby host and participants. Public visitors can see that the room is ready but cannot read its join details. Lobbies expire after six hours.

Each game and format has its own Elo rating. Results are applied only after every participant confirms the same winning team. This is participant consensus, not an official game-server result feed or anti-cheat verification.

The original CS2 community-server pool and its /api/lobbies flow remain available below as a separate server-based matchmaking path.
## Managed free CS2 server (PingLess)

AimatcheZ can use one remotely hosted CS2 server instead of asking players to contribute servers. The Worker controls it through PingLess' Pterodactyl-compatible client API. The API token is stored only as a Cloudflare Worker secret.

### One-time provider setup

1. Create a free account at https://pingless.org/ and create a **Counter-Strike 2** server in a European location.
2. Allow the first installation to finish and start the server once from the PingLess panel. Make sure its state is **Running**.
3. Check storage before installation. PingLess' public support page describes a 10 GB base storage allocation and upgrades using earned credits; CS2 server installation needs roughly 60–70 GB of free disk in current setup guides. Increase the free storage allocation with legitimately earned credits to at least 70 GB before installing; PingLess' 10 GB base quota is not enough on its own. Do not automate AFK, advertising, referrals, or credit earning; PingLess prohibits that.
4. In the PingLess account panel, create a client API key that has permission to read the server, send console commands, use power controls, and renew the server. Copy the secret token when it is shown; it cannot be retrieved later.
5. Copy the server identifier shown in the panel/API and the exact game connection address in `IP:PORT` form.
6. In Cloudflare Dashboard → Workers & Pages → `aimatcheZ-api` → Settings → Variables and Secrets, add:
   - `PINGLESS_API_TOKEN` — **Secret**, the client API token.
   - `PINGLESS_SERVER_ID` — Text, the server identifier.
   - `PINGLESS_CONNECT_ADDRESS` — Text, the game's public `IP:PORT`.
   - `PINGLESS_API_BASE` — optional Text; defaults to `https://dash.pingless.org`.
7. Save and redeploy the Worker. `GET /api/health` will report `serverProvisioning: "pingless"`.

If PingLess asks for a Steam Game Server Login Token, create one for app ID `730` at https://steamcommunity.com/dev/managegameservers and put it in the server's startup variable for the game-server token. This token is free; never put it in frontend files.

### How it behaves

- **Create lobby** powers on the remote CS2 server if it is stopped, applies the chosen map and 1v1/2v2 match settings, and creates a private server password.
- When the roster is full, the Worker ends warmup and restarts the match. The lobby shows a Steam connect link and a copyable console command containing the password only to its participants.
- One physical server supports one active lobby at a time. Close the lobby after the game to free it for another match.
- A Cloudflare scheduled trigger calls PingLess' server renewal API daily to stay within its 48-hour free-server renewal window.
- If PingLess is not configured, AimatcheZ continues using the volunteer community pool below.

**Free-tier caveat:** PingLess is a shared free service with no uptime guarantee. Its terms allow resource limits and suspension for inactivity or excess use. The API integration automates server control, not the provider's resource upgrades. The server must have at least about 70 GB of available disk to finish installing CS2 before matchmaking can use it. If the free-credit store cannot raise the allocation that far, this provider cannot host the CS2 build on its current free tier.

## Free server pool

AimatcheZ does not rent, start, or pay for game servers. The pool consists of **already-running servers voluntarily contributed by the community**.

A server owner adds their CS2 address once using **Добавить сервер**. The site returns a private agent token once. The owner runs the small agent in `server-agent/` on a machine that can reach the public CS2 query port. The agent uses GameDig to query the server and reports its current map, player count, and online state to the Worker every 30 seconds. A node is treated as offline if its heartbeat is older than 90 seconds.

### Register and run a community node

Requirements:

- A running CS2 dedicated server with a public IP/domain and reachable UDP query/game port.
- Node.js 22 or newer on a machine that can send UDP queries to that server.
- Steam login on AimatcheZ.

Steps:

1. Sign in through Steam on the site.
2. Select **Добавить сервер** and enter the player-facing connect address, optional separate Query Port, region, and maximum player count. FSHOST shows the Query Port separately in the server's Connection info; leave the field blank only when the game and query ports are the same.
3. Copy the generated PowerShell commands. The node token is shown only once; keep it private.
4. Clone/download this repository on the machine that will run the agent, open PowerShell in `server-agent/`, paste the generated environment variable commands, then run:
   ```powershell
   npm install
   npm start
   ```
5. Keep the agent process running while the CS2 server is available. The website will include the node in automatic matching after a successful heartbeat.

The agent only monitors a server. It queries the provider's Query Port and reports the separate game connection address to the Worker. It does not create, start, stop, change the map, set a password, or configure teams on that server.

### Free hosting notes

- **FSHOST Free** can be used only as a server a person has already created and started manually. Its rules do not allow scripts to automatically create free servers. FSHOST exposes a separate Query Port in Connection info, so enter that port in the optional Query Port field. Free servers stop when empty and require a player to join within five minutes after starting, so they are not guaranteed always-on pool nodes. The server owner must start it from the provider panel and join it before it can be selected.
- **HostMode / self-hosting** can run a CS2 server on a volunteer's Windows or Linux computer. The owner must have enough hardware, a reachable public address, and correct router/UDP port forwarding. This is free to the project, but the volunteer supplies the hardware and internet connection.
- No paid hosting API or paid donation setup is required for matchmaking.

The server must already be running the map selected by the player. Region selection is a preference based on the player's approximate country and the node's declared region; it is **not a live ping measurement**.

## Map card imagery

The map picker uses lazy-loaded Counter-Strike 2 in-game screenshots from [MurkyYT/cs2-map-icons](https://github.com/MurkyYT/cs2-map-icons), pinned to a specific source revision. The Pages workflow resizes and converts them to local WebP assets before upload. That project notes that map icons, screenshots, radars, and overview data are Valve Corporation property; the project is not affiliated with or endorsed by Valve. The source project's README requests a link back as appreciated credit. For local preview, run `python -m pip install Pillow` and `python scripts/build-map-assets.py` before starting the static server.

## Rating and match results

- 1v1 and 2v2 have separate Elo values.
- The result is submitted by participants after the game.
- Every player in the lobby must confirm the same winning team before the rating is changed.
- If players submit conflicting results, the match is marked disputed and no rating is applied.

This is a first ladder implementation, **not a FACEIT-equivalent anti-cheat or server-authoritative result system**. The server does not yet verify demos or scores, lock a match with a per-lobby password, move players into teams, or enforce a private match configuration. Consensus confirmation helps avoid a single-host result claim, but colluding players could still manipulate a result. Only use trusted community nodes until server-side match control is added.

## API routes

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/game-catalog` | No | Supported disciplines and their room setup instructions |
| GET | `/api/game-lobbies` | Optional bearer | List public multi-game lobbies; room details are visible only to participants |
| POST | `/api/game-lobbies` | Bearer | Create a Standoff 2, Mobile Legends, Brawl Stars, CS 1.6, or CS2 lobby |
| POST | `/api/game-lobbies/:id/join` | Bearer | Join Team A or Team B in a multi-game lobby |
| POST | `/api/game-lobbies/:id/room` | Bearer + Host | Publish private room code or dedicated server address to participants |
| POST | `/api/game-lobbies/:id/leave` | Bearer | Leave a multi-game lobby |
| POST | `/api/game-lobbies/:id/close` | Bearer + Host | Close a multi-game lobby |
| POST | `/api/game-lobbies/:id/result` | Bearer + Participant | Confirm a game result and update the game-specific Elo |
| GET | `/api/game-ladder?game=standoff2&format=1v1` | No | Per-game, per-format leaderboard |
| GET | `/api/health` | No | API, database, and community pool health |
| POST | `/api/session` | No | Create an anonymous browser session before Steam linking |
| POST | `/api/auth/steam/start` | Bearer | Begin Steam OpenID login |
| GET | `/api/auth/steam/callback` | No | Verify Steam OpenID and link the Steam identity |
| GET | `/api/session/me` | Bearer | Read the player profile and ladder statistics |
| PATCH | `/api/session/me` | Bearer | Change the player nickname |
| GET | `/api/lobbies` | No | List active public lobbies |
| POST | `/api/lobbies` | Bearer + Steam | Create a lobby with an automatically selected community server |
| POST | `/api/lobbies/:id/join` | Bearer + Steam | Join Team A or Team B |
| POST | `/api/lobbies/:id/leave` | Bearer | Leave a lobby |
| POST | `/api/lobbies/:id/close` | Bearer | Host closes a lobby |
| POST | `/api/lobbies/:id/result` | Bearer + Steam | Confirm the winning team |
| GET | `/api/ladder?format=1v1` | No | 1v1 leaderboard (or use `2v2`) |
| GET | `/api/servers/pool` | No | Online community node summary |
| POST | `/api/servers/register` | Bearer + Steam | Register a community node and issue its agent token |
| GET | `/api/servers/mine` | Bearer | List the signed-in owner's nodes |
| POST | `/api/server-nodes/:id/heartbeat` | Node token | Report query status from the node agent |
| POST | `/api/servers/:id/remove` | Bearer | Disable an owned node |

## Deployment

The production configuration is already in this repository:

- Pages: `https://zmlsaggg.github.io/AimatcheZ/`
- Worker: `https://aimatchez-api.naikeeblan-c15.workers.dev`
- D1 binding/database: `aimatchez-db`

GitHub Actions deploy the static site on pushes to `main`, and deploy the Worker plus pending D1 migrations when files under `worker/` change.

Required GitHub Actions secrets for Worker deployment:

- `CLOUDFLARE_API_TOKEN` — permission to edit Workers and D1.
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID.

No `STEAM_API_KEY`, `CRYPTOPAY_API_TOKEN`, or payment webhook is required for Steam login or matchmaking. Crypto Pay code remains optional and dormant.

## Local development

Run the static frontend from the repository root:

```bash
npx serve .
```

The Worker allows `http://localhost:5173` by default. For another development origin, add it to `ALLOWED_ORIGINS` in `worker/wrangler.toml` and redeploy.

## Project structure

- `index.html` — page structure and dialogs.
- `styles.css` — responsive visual system.
- `app.js` — original CS2 community matchmaking and profile UI.
- `games.js` — multi-game catalog, lobbies, private room details, invitations, and result confirmations.
- `config.js` — public Worker URL; no secrets.
- `worker/src/index.js` — Cloudflare Worker API and route dispatch.
- `worker/src/game-lobbies.js` — multi-game lobby, room-sharing, result consensus, and Elo logic.
- `worker/migrations/` — D1 schema, triggers, and incremental migrations.
- `worker/wrangler.toml` — Worker and D1 binding.
- `server-agent/` — GameDig heartbeat agent for volunteer CS2 servers.
- `.github/workflows/pages.yml` — GitHub Pages deployment.
- `.github/workflows/worker-deploy.yml` — D1 migration and Worker deployment.

## Security

Never put Cloudflare API tokens, server RCON passwords, node tokens, or other secrets in `config.js` or browser JavaScript. The browser only contains the public Worker URL and an anonymous session token. Worker and node tokens are stored in D1 as SHA-256 hashes. A node agent token is shown once when a node is registered; if it is lost, disable the node and register it again.

Before opening the beta to a large public audience, add request rate limits/Turnstile to anonymous session creation and lobby creation, add server-side match configuration and authoritative result verification, and review abuse handling for community nodes.

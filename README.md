# AimatcheZ

**Community matchmaking for CS2.** Player-hosted lobbies, direct server ownership, and clear slot reservations.

AimatcheZ is a lightweight static site built for GitHub Pages. It has no framework, build step, or runtime dependency: the site is served directly from the repository root.

## Current state

The current release is an interactive **local demo**, not a live multi-user matchmaking service.

Implemented in the browser:
- Create 1v1, 2v2, and 5v5 lobbies.
- Host must provide an IP/domain and port.
- A server address has a 10-player reservation budget shared by every lobby using that address.
- 1v1 reserves 2 slots; 2v2 reserves 4; 5v5 reserves all 10.
- One active 5v5 lobby is allowed in the current browser's local data.
- Join a lobby, choose Team A or Team B, leave a lobby, and close a lobby as its host.
- Filter by format, search by host/map/server, sort by creation time.
- Reservations expire after six hours if they are not closed.
- Changes are shared between tabs in the same browser through localStorage events.

The demo stores lobby and nickname data in localStorage. It does **not** publish lobbies to other visitors, provide accounts, verify that a server is reachable, or enforce site-wide capacity. Nicknames are local demo identities and are not secure authentication. Do not use the demo's client-side limits as a production anti-abuse or capacity control.

## Publish on GitHub Pages

1. Open **Settings → Pages** in this repository.
2. Under **Build and deployment → Source**, select **GitHub Actions**.
3. The workflow at `.github/workflows/pages.yml` deploys the repository root after every push to `main`, and can also be started manually from the Actions tab.
4. Open **Settings → Pages → Visit site** after the first successful workflow run.

No API keys, build command, Node installation, or secret values are required for the static demo.

## Production matchmaking architecture

GitHub Pages is only the frontend host. To let different players see and join the same lobbies, add an HTTPS API backed by a transactional database. The browser must stop treating localStorage as the source of truth once that API is connected.

Suggested API contract:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/lobbies` | List active public player-created lobbies |
| POST | `/api/lobbies` | Create a lobby and reserve server slots |
| POST | `/api/lobbies/:id/join` | Join a team with the authenticated player identity |
| POST | `/api/lobbies/:id/leave` | Leave a lobby and release that player's seat |
| POST | `/api/lobbies/:id/close` | Host closes the lobby and releases its reservation |
| GET | `/api/servers/:id/capacity` | Return reserved and available slots for a host server |

Every write must be authenticated and validated on the server. The server must derive the owner/player ID from the authenticated session; it must never trust a nickname or host ID sent by the browser.

### Required atomic rules

**Per-server capacity:** lock the server row inside a database transaction, sum active reservations for that server, and reject a new lobby if the total would exceed 10. Reserve the full match capacity when the lobby is created, not one slot at a time as players arrive.

**One global 5v5:** enforce the rule in the database, not with a frontend check. For PostgreSQL, a partial unique index is one option:

```sql
CREATE UNIQUE INDEX one_active_5v5_lobby
ON lobbies (format)
WHERE format = '5v5'
  AND status IN ('open', 'ready', 'in_progress');
```

The unique index makes concurrent create requests race safely: only one transaction can hold the active 5v5 entry. A friendly API error should be returned to the losing request.

**Same host server, multiple matches:** a server can have several lobbies at once as long as the sum of their reserved player slots stays at or below 10. Examples:
- Five 1v1 lobbies = 10/10 slots.
- Two 2v2 lobbies = 8/10 slots.
- One 5v5 lobby = 10/10 slots.
- A 2v2 plus three 1v1 lobbies = 10/10 slots.

**Live updates:** use WebSockets or Server-Sent Events for immediate lobby changes. Polling can be used as an initial fallback. A client-side timer or browser lock is not sufficient for global matchmaking.

## Project structure

- `index.html` — page structure and dialogs.
- `styles.css` — responsive visual system.
- `app.js` — local demo state and lobby rules.
- `favicon.svg` — AimatcheZ mark.
- `.github/workflows/pages.yml` — automatic Pages deployment.

## Security note

Do not put backend secrets, service-role database keys, private server passwords, or API signing keys in this repository or in browser JavaScript. Public frontend configuration may contain a public API URL, but access control and all matchmaking invariants must be enforced by the backend.

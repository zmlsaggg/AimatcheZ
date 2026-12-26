# AimatcheZ CS2 community node agent

This agent is for a volunteer who already has a reachable CS2 dedicated server. It does not create, start, or pay for a server. It only queries the server with GameDig and reports its availability to the AimatcheZ Worker.

## Requirements

- Node.js 22 or newer.
- A running CS2 server with a public UDP game/query port.
- The owner has registered the server once in the AimatcheZ website and copied the one-time agent token.

## Windows PowerShell

Open this folder, run `npm install`, then set the values returned by the AimatcheZ registration form:

```powershell
$env:AIMATCHEZ_API_URL = "https://aimatchez-api.naikeeblan-c15.workers.dev"
$env:AIMATCHEZ_SERVER_ID = "SERVER_ID_FROM_SITE"
$env:AIMATCHEZ_NODE_TOKEN = "ONE_TIME_AGENT_TOKEN"
$env:AIMATCHEZ_SERVER_ADDRESS = "SERVER_IP:PORT"
$env:AIMATCHEZ_SERVER_QUERY_PORT = "QUERY_PORT_FROM_PROVIDER"
npm start
```

Keep the terminal open while the server is available. The agent reports an A2S/Source query every 30 seconds. When the query stops responding, the node becomes unavailable for new matches.

If the provider uses one port for both joining and queries, set `AIMATCHEZ_SERVER_QUERY_PORT` to the same port. If it exposes a separate query port (as FSHOST does for CS2), use that value here. The player-facing connect address always remains `AIMATCHEZ_SERVER_ADDRESS`.

## Linux / macOS

Use the same environment variables in your shell and run `npm install && npm start`.

## Important

- Do not publish the agent token or commit it to Git.
- The AimatcheZ website does not need the volunteer's IP when a player creates a lobby. A server owner enters it once during node registration.
- The selected map must already be running on the server. This first version does not change the map or server password through RCON.
- FSHOST Free servers are temporary and stop when empty. Their Terms prohibit automated creation of free servers by scripts, so this agent only monitors a server that its owner has created manually.
- Do not keep a free server alive by idling; follow the provider's fair-use rules.

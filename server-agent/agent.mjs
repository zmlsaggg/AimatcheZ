import { GameDig } from "gamedig";

const API_BASE = String(process.env.AIMATCHEZ_API_URL || "").replace(/\/+$/, "");
const SERVER_ID = process.env.AIMATCHEZ_SERVER_ID || "";
const NODE_TOKEN = process.env.AIMATCHEZ_NODE_TOKEN || "";
const SERVER_ADDRESS = process.env.AIMATCHEZ_SERVER_ADDRESS || "";
const SERVER_QUERY_PORT = String(process.env.AIMATCHEZ_SERVER_QUERY_PORT || "").trim();
const INTERVAL_MS = Math.max(15_000, Number(process.env.AIMATCHEZ_HEARTBEAT_MS || 30_000));

function parseAddress(value) {
  const match = String(value).trim().match(/^(.+):(\d{1,5})$/);
  if (!match) throw new Error("AIMATCHEZ_SERVER_ADDRESS must be host:port");
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid server port");
  let host = match[1];
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  return { host, port };
}

if (!API_BASE || !SERVER_ID || !NODE_TOKEN || !SERVER_ADDRESS) {
  console.error("Set AIMATCHEZ_API_URL, AIMATCHEZ_SERVER_ID, AIMATCHEZ_NODE_TOKEN and AIMATCHEZ_SERVER_ADDRESS.");
  process.exit(1);
}

const target = parseAddress(SERVER_ADDRESS);
const queryPort = SERVER_QUERY_PORT ? Number(SERVER_QUERY_PORT) : target.port;
if (!Number.isInteger(queryPort) || queryPort < 1 || queryPort > 65535) {
  console.error("AIMATCHEZ_SERVER_QUERY_PORT must be a port number between 1 and 65535.");
  process.exit(1);
}
let busy = false;

async function sendHeartbeat(payload) {
  const response = await fetch(API_BASE + "/api/server-nodes/" + encodeURIComponent(SERVER_ID) + "/heartbeat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + NODE_TOKEN
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("Heartbeat HTTP " + response.status + ": " + (await response.text()));
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const server = await GameDig.query({
      type: "counterstrike2",
      host: target.host,
      port: queryPort,
      maxRetries: 1,
      socketTimeout: 3500,
      attemptTimeout: 5000,
      requestPlayers: false
    });
    const currentPlayers = Number(server.numplayers || 0);
    const maxPlayers = Math.min(14, Math.max(2, Number(server.maxplayers || 14)));
    await sendHeartbeat({
      online: true,
      currentPlayers: Math.min(currentPlayers, maxPlayers),
      maxPlayers,
      currentMap: String(server.map || "")
    });
    console.log(new Date().toISOString(), "ONLINE", currentPlayers + "/" + maxPlayers, server.map || "map unknown");
  } catch (error) {
    try {
      await sendHeartbeat({ online: false, currentPlayers: 0, maxPlayers: 14, currentMap: "" });
    } catch (heartbeatError) {
      console.error("Could not report server status:", heartbeatError.message);
    }
    console.warn(new Date().toISOString(), "SERVER UNREACHABLE:", error.message);
  } finally {
    busy = false;
  }
}

console.log("AimatcheZ CS2 community node agent started for", SERVER_ADDRESS, "(query port", queryPort + ")");
await tick();
setInterval(tick, INTERVAL_MS);

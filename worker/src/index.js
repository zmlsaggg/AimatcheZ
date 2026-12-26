import { handleGameRoutes } from "./game-lobbies.js";

const ACTIVE = "status IN ('open', 'ready', 'in_progress')";
const SESSION_TTL = 180 * 24 * 60 * 60 * 1000;
const LOBBY_TTL = 6 * 60 * 60 * 1000;
const FORMATS = {
  "1v1": { slots: 2, players: 2, teamSize: 1 },
  "2v2": { slots: 4, players: 4, teamSize: 2 }
};
const SERVER_HEARTBEAT_TTL = 90_000;
const LADDER_K_FACTOR = 32;
const MAPS = ["Mirage", "Dust II", "Inferno", "Ancient", "Nuke", "Anubis", "Train", "Ваша карта"];
const REGIONS = ["EU North", "EU West", "EU East", "Central Europe", "RU", "Other"]; 
const STEAM_OPENID_URL = "https://steamcommunity.com/openid/login";

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
}

function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || "https://zmlsaggg.github.io,http://localhost:5173")
    .split(",").map((value) => value.trim()).filter(Boolean);
  const headers = {
    "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization",
    "access-control-max-age": "86400",
    "vary": "Origin"
  };
  if (origin && allowed.includes(origin)) headers["access-control-allow-origin"] = origin;
  return headers;
}

function randomId() {
  return crypto.randomUUID();
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function nicknameValue(value) {
  const nickname = String(value || "").trim().replace(/\s+/g, " ");
  const length = [...nickname].length;
  if (length < 3 || length > 16 || !/^[\p{L}\p{N}_ .-]+$/u.test(nickname)) {
    throw new ApiError(400, "INVALID_NICKNAME", "Никнейм должен содержать 3–16 символов: буквы, цифры, пробел, точку, дефис или подчёркивание.");
  }
  return nickname;
}

async function readJson(request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 16_384) throw new ApiError(413, "BODY_TOO_LARGE", "Запрос слишком большой.");
  try {
    return await request.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Некорректный JSON.");
  }
}

function inferredRegion(request) {
  const country = String(request.cf?.country || request.headers.get("CF-IPCountry") || "").toUpperCase();
  if (country === "RU") return "RU";
  if (["SE", "FI", "NO", "DK", "IS", "EE", "LV", "LT"].includes(country)) return "EU North";
  if (["PL", "CZ", "SK", "RO", "HU", "BG", "UA", "MD"].includes(country)) return "EU East";
  if (["FR", "NL", "BE", "GB", "IE", "ES", "PT", "IT"].includes(country)) return "EU West";
  if (["DE", "AT", "CH", "LU", "SI", "HR"].includes(country)) return "Central Europe";
  return "Central Europe";
}

function serverAddress(value) {
  const address = String(value || "").trim();
  const match = address.match(/^(.+):(\d{1,5})$/);
  if (!match) throw new ApiError(400, "INVALID_SERVER_ADDRESS", "Укажи IP или домен с портом, например 123.45.67.89:27015.");
  let host = match[1];
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || /\s/.test(host)) {
    throw new ApiError(400, "INVALID_SERVER_ADDRESS", "Некорректный адрес сервера или порт.");
  }

  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
    if (!host.includes(":") || !/^[0-9a-f:.]+$/i.test(host)) {
      throw new ApiError(400, "INVALID_SERVER_ADDRESS", "Некорректный IPv6-адрес.");
    }
  } else if (host.includes(":")) {
    throw new ApiError(400, "INVALID_SERVER_ADDRESS", "IPv6-адрес укажи в квадратных скобках: [2001:db8::1]:27015.");
  } else {
    host = host.replace(/\.$/, "");
    const octets = host.split(".");
    const isIpv4 = octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part));
    if (isIpv4) {
      if (!octets.every((part) => Number(part) >= 0 && Number(part) <= 255)) {
        throw new ApiError(400, "INVALID_SERVER_ADDRESS", "Некорректный IPv4-адрес.");
      }
      host = octets.map((part) => String(Number(part))).join(".");
    } else {
      if (host.length > 253 || !host.includes(".") || !host.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) {
        throw new ApiError(400, "INVALID_SERVER_ADDRESS", "Некорректный домен сервера.");
      }
      host = host.toLowerCase();
    }
  }

  const normalizedHost = match[1].startsWith("[") ? "[" + host.toLowerCase() + "]" : host.toLowerCase();
  const display = normalizedHost + ":" + port;
  return { display, key: display.toLowerCase() };
}

function databaseError(error) {
  const message = String(error?.message || error);
  if (message.includes("SERVER_CAPACITY")) return new ApiError(409, "SERVER_CAPACITY", "На этом сервере недостаточно свободных слотов. Максимум — 10 игроков во всех лобби вместе.");
  if (message.includes("GLOBAL_5V5_LIMIT") || message.includes("idx_one_active_5v5")) return new ApiError(409, "GLOBAL_5V5_LIMIT", "Глобальный слот 5v5 уже занят. Дождись закрытия текущего матча.");
  if (message.includes("TEAM_FULL")) return new ApiError(409, "TEAM_FULL", "В этой команде больше нет свободных мест.");
  if (message.includes("LOBBY_FULL")) return new ApiError(409, "LOBBY_FULL", "В лобби больше нет свободных мест.");
  if (message.includes("LOBBY_NOT_OPEN")) return new ApiError(409, "LOBBY_NOT_OPEN", "Это лобби больше не принимает игроков.");
  if (message.includes("ALREADY_JOINED") || message.includes("UNIQUE constraint failed: lobby_players.lobby_id, lobby_players.player_id")) return new ApiError(409, "ALREADY_JOINED", "Ты уже находишься в этом лобби.");
  if (message.includes("FOREIGN KEY constraint failed")) return new ApiError(404, "NOT_FOUND", "Связанная запись больше не существует.");
  return new ApiError(500, "DATABASE_ERROR", "Ошибка базы данных. Попробуй ещё раз.");
}

async function optionalSession(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{32,})$/);
  if (!match) return null;
  const tokenHash = await sha256(match[1]);
  return env.DB.prepare(
    "SELECT id FROM sessions WHERE token_hash = ? AND expires_at > ?"
  ).bind(tokenHash, Date.now()).first();
}

async function requireSession(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{32,})$/);
  if (!match) throw new ApiError(401, "AUTH_REQUIRED", "Сессия не найдена. Обнови страницу.");
  const tokenHash = await sha256(match[1]);
  const session = await env.DB.prepare(
    "SELECT id, nickname, steam_id AS steamId, avatar_url AS avatarUrl, profile_url AS profileUrl, supporter_since AS supporterSince, rating_1v1 AS rating1v1, wins_1v1 AS wins1v1, losses_1v1 AS losses1v1, rating_2v2 AS rating2v2, wins_2v2 AS wins2v2, losses_2v2 AS losses2v2 FROM sessions WHERE token_hash = ? AND expires_at > ?"
  ).bind(tokenHash, Date.now()).first();
  if (!session) throw new ApiError(401, "SESSION_EXPIRED", "Сессия истекла. Обнови страницу, чтобы создать новую.");
  return session;
}

async function expireLobbies(env) {
  const now = Date.now();
  const expiredManaged = await env.DB.prepare(
    "SELECT COUNT(*) AS amount FROM lobbies WHERE server_key LIKE 'pingless:%' AND " + ACTIVE + " AND expires_at <= ?"
  ).bind(now).first();
  await env.DB.prepare(
    "UPDATE lobbies SET status = 'expired' WHERE " + ACTIVE + " AND expires_at <= ?"
  ).bind(now).run();
  if (Number(expiredManaged?.amount || 0) > 0 && pinglessConfigured(env)) {
    await pinglessPower(env, "stop").catch(() => undefined);
  }
}

async function lobbyById(env, id) {
  const lobby = await env.DB.prepare(
    "SELECT l.id, l.format, l.title, l.map, l.region, l.server_address AS serverAddress, l.server_node_id AS serverNodeId, l.server_key AS serverKey, l.server_state AS serverState, l.server_password AS serverPassword, l.host_id AS hostId, l.host_name AS hostName, s.avatar_url AS hostAvatarUrl, s.supporter_since AS hostSupporterSince, l.reserved_slots AS reservedSlots, l.player_limit AS playerLimit, l.team_size AS teamSize, l.status, l.created_at AS createdAt, l.expires_at AS expiresAt FROM lobbies l LEFT JOIN sessions s ON s.id = l.host_id WHERE l.id = ?"
  ).bind(id).first();
  if (!lobby) return null;
  const players = await env.DB.prepare(
    "SELECT p.player_id AS id, p.nickname AS name, p.team, p.joined_at AS joinedAt, s.avatar_url AS avatarUrl, s.supporter_since AS supporterSince FROM lobby_players p LEFT JOIN sessions s ON s.id = p.player_id WHERE p.lobby_id = ? ORDER BY p.joined_at ASC"
  ).bind(id).all();
  lobby.players = (players.results || []).map((player) => ({ ...player, isHost: player.id === lobby.hostId }));
  const result = await env.DB.prepare(
    "SELECT winner_team AS winnerTeam, status, resolved_at AS resolvedAt, (SELECT COUNT(*) FROM match_result_votes WHERE lobby_id = ?) AS votes FROM match_results WHERE lobby_id = ?"
  ).bind(id, id).first();
  if (result) lobby.matchResult = { ...result, required: lobby.playerLimit };
  const password = String(lobby.serverPassword || "");
  lobby.connectUrl = "steam://connect/" + lobby.serverAddress + (password ? "/" + password : "");
  lobby.connectCommand = "connect " + lobby.serverAddress + (password ? "; password " + password : "");
  delete lobby.serverPassword;
  delete lobby.serverKey;
  return lobby;
}

async function listLobbies(env, viewerId = null) {
  await refreshPinglessProvisioning(env);
  await expireLobbies(env);
  const result = await env.DB.prepare(
    "SELECT l.id, l.format, l.title, l.map, l.region, l.server_address AS serverAddress, l.server_node_id AS serverNodeId, l.server_state AS serverState, l.server_password AS serverPassword, l.host_id AS hostId, l.host_name AS hostName, s.avatar_url AS hostAvatarUrl, s.supporter_since AS hostSupporterSince, l.reserved_slots AS reservedSlots, l.player_limit AS playerLimit, l.team_size AS teamSize, l.status, l.created_at AS createdAt, l.expires_at AS expiresAt FROM lobbies l LEFT JOIN sessions s ON s.id = l.host_id WHERE " + ACTIVE + " ORDER BY l.created_at DESC"
  ).all();
  const lobbies = result.results || [];
  if (!lobbies.length) return [];
  const playerResult = await env.DB.prepare(
    "SELECT p.lobby_id AS lobbyId, p.player_id AS id, p.nickname AS name, p.team, p.joined_at AS joinedAt, s.avatar_url AS avatarUrl, s.supporter_since AS supporterSince FROM lobby_players p LEFT JOIN sessions s ON s.id = p.player_id ORDER BY p.joined_at ASC"
  ).all();
  const byLobby = new Map(lobbies.map((lobby) => [lobby.id, []]));
  for (const player of playerResult.results || []) {
    if (byLobby.has(player.lobbyId)) {
      byLobby.get(player.lobbyId).push({
        id: player.id,
        name: player.name,
        team: player.team,
        joinedAt: player.joinedAt,
        avatarUrl: player.avatarUrl || null,
        supporterSince: player.supporterSince || null,
        isHost: player.id === lobbies.find((lobby) => lobby.id === player.lobbyId)?.hostId
      });
    }
  }
  const results = await env.DB.prepare(
    "SELECT lobby_id AS lobbyId, winner_team AS winnerTeam, status, resolved_at AS resolvedAt, (SELECT COUNT(*) FROM match_result_votes v WHERE v.lobby_id = match_results.lobby_id) AS votes FROM match_results WHERE lobby_id IN (SELECT id FROM lobbies WHERE " + ACTIVE + ")"
  ).all();
  const resultByLobby = new Map((results.results || []).map((item) => [item.lobbyId, item]));
  return lobbies.map((row) => {
    const matchResult = resultByLobby.get(row.id);
    const lobby = {
      ...row,
      players: byLobby.get(row.id) || [],
      ...(matchResult ? { matchResult: { ...matchResult, required: row.playerLimit } } : {})
    };
    const isParticipant = Boolean(viewerId) &&
      (lobby.hostId === viewerId || lobby.players.some((player) => player.id === viewerId));
    const password = isParticipant ? String(row.serverPassword || "") : "";
    lobby.connectUrl = "steam://connect/" + lobby.serverAddress + (password ? "/" + password : "");
    if (isParticipant) {
      lobby.connectCommand = "connect " + lobby.serverAddress + (password ? "; password " + password : "");
    }
    delete lobby.serverPassword;
    delete lobby.serverKey;
    return lobby;
  });
}

async function createSession(request, env) {
  const body = await readJson(request);
  const nickname = body.nickname ? nicknameValue(body.nickname) : "Игрок-" + String(1000 + Math.floor(Math.random() * 9000));
  const id = randomId();
  const token = randomToken();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions (id, nickname, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(id, nickname, await sha256(token), now, now + SESSION_TTL).run();
  return json({ token, user: { id, nickname, steamId: null, avatarUrl: null, profileUrl: null, supporterSince: null, rating1v1: 1000, wins1v1: 0, losses1v1: 0, rating2v2: 1000, wins2v2: 0, losses2v2: 0 }, expiresAt: now + SESSION_TTL }, 201);
}

async function joinLobby(request, env, session, id) {
  if (!session.steamId) throw new ApiError(403, "STEAM_REQUIRED", "Для рейтингового матча сначала войди через Steam.");
  const body = await readJson(request);
  const team = body.team === "B" ? "B" : body.team === "A" ? "A" : null;
  if (!team) throw new ApiError(400, "INVALID_TEAM", "Выбери команду A или B.");
  await expireLobbies(env);
  try {
    await env.DB.prepare(
      "INSERT INTO lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, session.id, session.nickname, team, Date.now()).run();
  } catch (error) {
    throw databaseError(error);
  }
  if (pinglessConfigured(env)) {
    await refreshPinglessProvisioning(env);
    const joinedLobby = await env.DB.prepare(
      "SELECT status, server_state AS serverState FROM lobbies WHERE id = ?"
    ).bind(id).first();
    if (joinedLobby?.status === "ready" && joinedLobby.serverState === "ready") {
      await startPinglessRoundIfReady(env, id);
    }
  }
  const lobby = await lobbyById(env, id);
  if (!lobby) throw new ApiError(404, "LOBBY_NOT_FOUND", "Лобби не найдено.");
  return json({ lobby });
}

async function leaveLobby(env, session, id) {
  await expireLobbies(env);
  const lobby = await env.DB.prepare(
    "SELECT host_id AS hostId FROM lobbies WHERE id = ? AND " + ACTIVE
  ).bind(id).first();
  if (!lobby) throw new ApiError(404, "LOBBY_NOT_FOUND", "Лобби не найдено или уже закрыто.");
  if (lobby.hostId === session.id) throw new ApiError(409, "HOST_MUST_CLOSE", "Хост должен закрыть лобби, чтобы освободить серверные слоты.");
  const result = await env.DB.prepare(
    "DELETE FROM lobby_players WHERE lobby_id = ? AND player_id = ?"
  ).bind(id, session.id).run();
  if (!result.meta?.changes) throw new ApiError(404, "PLAYER_NOT_IN_LOBBY", "Ты не состоишь в этом лобби.");
  return json({ ok: true, lobby: await lobbyById(env, id) });
}

async function closeLobby(env, session, id) {
  await expireLobbies(env);
  const existing = await env.DB.prepare(
    "SELECT host_id AS hostId, server_key AS serverKey FROM lobbies WHERE id = ? AND " + ACTIVE
  ).bind(id).first();
  if (!existing) throw new ApiError(404, "LOBBY_NOT_FOUND", "Лобби не найдено или уже закрыто.");
  if (existing.hostId !== session.id) throw new ApiError(403, "NOT_HOST", "Закрыть лобби может только его создатель.");
  const result = await env.DB.prepare(
    "UPDATE lobbies SET status = 'closed' WHERE id = ? AND host_id = ? AND " + ACTIVE
  ).bind(id, session.id).run();
  if (!result.meta?.changes) throw new ApiError(409, "CLOSE_CONFLICT", "Лобби уже изменилось. Обнови список.");
  if (String(existing.serverKey || "").startsWith("pingless:") && pinglessConfigured(env)) {
    await pinglessPower(env, "stop").catch(() => undefined);
  }
  return json({ ok: true });
}

async function serverCapacity(request, env) {
  await expireLobbies(env);
  const url = new URL(request.url);
  const address = serverAddress(url.searchParams.get("address"));
  const format = url.searchParams.get("format") || "1v1";
  const spec = FORMATS[format];
  if (!spec) throw new ApiError(400, "INVALID_FORMAT", "Неизвестный формат.");
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(reserved_slots), 0) AS reserved FROM lobbies WHERE server_key = ? AND " + ACTIVE
  ).bind(address.key).first();
  const active5v5 = await env.DB.prepare(
    "SELECT COUNT(*) AS amount FROM lobbies WHERE format = '5v5' AND " + ACTIVE
  ).first();
  const reserved = Number(row?.reserved || 0);
  return json({
    serverAddress: address.display,
    capacity: 10,
    reserved,
    available: Math.max(0, 10 - reserved),
    required: spec.slots,
    canFit: reserved + spec.slots <= 10,
    global5v5Available: Number(active5v5?.amount || 0) === 0
  });
}

function mapSlug(value) {
  const slug = String(value || "").toLowerCase().replace(/^de_/, "").replace(/[^a-z0-9]/g, "");
  return slug === "dustii" ? "dust2" : slug;
}

function regionPreference(region) {
  const preferences = {
    "RU": ["RU", "EU East", "Central Europe", "EU North", "EU West", "Other"],
    "EU North": ["EU North", "Central Europe", "EU East", "EU West", "RU", "Other"],
    "EU East": ["EU East", "Central Europe", "EU North", "RU", "EU West", "Other"],
    "EU West": ["EU West", "Central Europe", "EU North", "EU East", "RU", "Other"],
    "Central Europe": ["Central Europe", "EU East", "EU West", "EU North", "RU", "Other"],
    "Other": ["Other", "Central Europe", "EU East", "EU West", "EU North", "RU"]
  };
  return preferences[region] || preferences["Central Europe"];
}

async function expireServerNodes(env) {
  await env.DB.prepare(
    "UPDATE game_servers SET status = 'offline' WHERE status = 'online' AND last_heartbeat_at <= ?"
  ).bind(Date.now() - SERVER_HEARTBEAT_TTL).run();
}

async function serverPoolSummary(env) {
  await expireServerNodes(env);
  const now = Date.now();
  const result = await env.DB.prepare(
    "SELECT g.region, COUNT(g.id) AS amount, SUM(MAX(0, g.max_players - MAX(g.current_players, COALESCE(r.reserved_slots, 0)))) AS freeSlots FROM game_servers g LEFT JOIN (SELECT server_node_id, SUM(reserved_slots) AS reserved_slots FROM lobbies WHERE " + ACTIVE + " AND expires_at > ? AND server_node_id IS NOT NULL GROUP BY server_node_id) r ON r.server_node_id = g.id WHERE g.status = 'online' AND g.last_heartbeat_at > ? GROUP BY g.region ORDER BY g.region"
  ).bind(now, now - SERVER_HEARTBEAT_TTL).all();
  const regions = result.results || [];
  return json({
    online: regions.reduce((sum, item) => sum + Number(item.amount || 0), 0),
    freeSlots: regions.reduce((sum, item) => sum + Number(item.freeSlots || 0), 0),
    regions
  });
}

async function registerServerNode(request, env, session) {
  if (!session.steamId) throw new ApiError(403, "STEAM_REQUIRED", "Подключи Steam, чтобы добавить сервер в общий пул.");
  const body = await readJson(request);
  const address = serverAddress(body.serverAddress);
  const gamePort = Number(address.display.slice(address.display.lastIndexOf(":") + 1));
  const queryPort = body.queryPort == null || String(body.queryPort).trim() === ""
    ? gamePort
    : Number(body.queryPort);
  if (!Number.isInteger(queryPort) || queryPort < 1 || queryPort > 65535) {
    throw new ApiError(400, "INVALID_QUERY_PORT", "Query Port должен быть числом от 1 до 65535.");
  }
  const region = body.region === "AUTO" ? inferredRegion(request) : REGIONS.includes(body.region) ? body.region : null;
  if (!region) throw new ApiError(400, "INVALID_REGION", "Выбери корректный регион.");
  const maxPlayers = Number(body.maxPlayers || 14);
  if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 14) {
    throw new ApiError(400, "INVALID_MAX_PLAYERS", "Для сервера укажи от 2 до 14 слотов.");
  }
  const name = String(body.name || "Community CS2").trim().replace(/\s+/g, " ").slice(0, 32) || "Community CS2";
  const id = randomId();
  const token = randomToken();
  const now = Date.now();
  try {
    await env.DB.prepare(
      "INSERT INTO game_servers (id, owner_id, name, server_address, server_key, region, query_port, max_players, current_players, current_map, status, node_token_hash, created_at, last_heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', 'offline', ?, ?, NULL)"
    ).bind(id, session.id, name, address.display, address.key, region, queryPort, maxPlayers, await sha256(token), now).run();
  } catch (error) {
    const message = String(error?.message || error);
    if (message.includes("UNIQUE")) throw new ApiError(409, "SERVER_ALREADY_REGISTERED", "Этот адрес уже добавлен в пул.");
    throw error;
  }
  return json({
    server: { id, name, serverAddress: address.display, queryPort, region, maxPlayers, currentPlayers: 0, currentMap: "", status: "offline" },
    agentToken: token
  }, 201);
}

async function listMyServerNodes(env, session) {
  await expireServerNodes(env);
  const result = await env.DB.prepare(
    "SELECT g.id, g.name, g.server_address AS serverAddress, g.query_port AS queryPort, g.region, g.max_players AS maxPlayers, g.current_players AS currentPlayers, g.current_map AS currentMap, g.status, g.last_heartbeat_at AS lastHeartbeatAt, COALESCE((SELECT SUM(l.reserved_slots) FROM lobbies l WHERE l.server_node_id = g.id AND " + ACTIVE + "), 0) AS reservedSlots FROM game_servers g WHERE g.owner_id = ? ORDER BY g.created_at DESC"
  ).bind(session.id).all();
  return json({ servers: result.results || [] });
}

async function heartbeatServerNode(request, env, id) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{32,})$/);
  if (!match) throw new ApiError(401, "NODE_TOKEN_REQUIRED", "Токен серверного агента не передан.");
  const node = await env.DB.prepare(
    "SELECT id, node_token_hash AS tokenHash FROM game_servers WHERE id = ? AND status != 'disabled'"
  ).bind(id).first();
  if (!node || await sha256(match[1]) !== node.tokenHash) throw new ApiError(403, "INVALID_NODE_TOKEN", "Токен серверного агента недействителен.");
  const body = await readJson(request);
  const now = Date.now();
  const online = body.online === true;
  const currentPlayers = Number(body.currentPlayers || 0);
  const maxPlayers = Number(body.maxPlayers || 0);
  const currentMap = String(body.currentMap || "").trim().replace(/[^a-zA-Z0-9_ -]/g, "").slice(0, 48);
  if (!Number.isInteger(currentPlayers) || currentPlayers < 0 || !Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 14 || currentPlayers > maxPlayers) {
    throw new ApiError(400, "INVALID_SERVER_STATUS", "Агент прислал некорректное состояние сервера.");
  }
  await env.DB.prepare(
    "UPDATE game_servers SET status = ?, current_players = ?, max_players = ?, current_map = ?, last_heartbeat_at = ? WHERE id = ?"
  ).bind(online ? "online" : "offline", currentPlayers, maxPlayers, currentMap, now, id).run();
  return json({ ok: true, status: online ? "online" : "offline", currentPlayers, maxPlayers, currentMap });
}

async function removeServerNode(env, session, id) {
  const result = await env.DB.prepare(
    "UPDATE game_servers SET status = 'disabled' WHERE id = ? AND owner_id = ?"
  ).bind(id, session.id).run();
  if (!result.meta?.changes) throw new ApiError(404, "SERVER_NOT_FOUND", "Сервер не найден.");
  return json({ ok: true });
}

async function availableServerNodes(env, region, map, requiredSlots) {
  await expireServerNodes(env);
  const now = Date.now();
  const result = await env.DB.prepare(
    "SELECT g.id, g.server_address AS serverAddress, g.server_key AS serverKey, g.region, g.max_players AS maxPlayers, g.current_players AS currentPlayers, g.current_map AS currentMap, g.last_heartbeat_at AS lastHeartbeatAt, COALESCE(r.reserved_slots, 0) AS reservedSlots FROM game_servers g LEFT JOIN (SELECT server_node_id, SUM(reserved_slots) AS reserved_slots FROM lobbies WHERE " + ACTIVE + " AND expires_at > ? AND server_node_id IS NOT NULL GROUP BY server_node_id) r ON r.server_node_id = g.id WHERE g.status = 'online' AND g.last_heartbeat_at > ?"
  ).bind(now, now - SERVER_HEARTBEAT_TTL).all();
  const preference = regionPreference(region);
  return (result.results || []).map((node) => {
    const reserved = Number(node.reservedSlots || 0);
    const current = Number(node.currentPlayers || 0);
    const used = Math.max(reserved, current);
    const capacity = Number(node.maxPlayers || 0);
    const nodeMap = mapSlug(node.currentMap);
    const wantedMap = mapSlug(map);
    const mapMatches = map === "Ваша карта" || !wantedMap || nodeMap === wantedMap;
    return {
      ...node,
      availableSlots: Math.max(0, capacity - used),
      regionRank: Math.max(0, preference.indexOf(node.region)),
      mapMatches
    };
  }).filter((node) => node.mapMatches && node.availableSlots >= requiredSlots)
    .sort((a, b) => a.regionRank - b.regionRank ||
      (Number(a.currentPlayers) / Math.max(1, Number(a.maxPlayers))) - (Number(b.currentPlayers) / Math.max(1, Number(b.maxPlayers))) ||
      Number(b.lastHeartbeatAt) - Number(a.lastHeartbeatAt));
}


function pinglessConfigured(env) {
  return Boolean(env.PINGLESS_API_TOKEN && env.PINGLESS_SERVER_ID && env.PINGLESS_CONNECT_ADDRESS);
}

function pinglessServerId(env) {
  const id = String(env.PINGLESS_SERVER_ID || "").trim();
  if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
    throw new ApiError(503, "PINGLESS_SERVER_NOT_CONFIGURED", "Не задан корректный ID CS2-сервера PingLess в настройках Worker.");
  }
  return id;
}

async function pinglessRequest(env, path, options = {}) {
  const base = String(env.PINGLESS_API_BASE || "https://dash.pingless.org").replace(/\/+$/, "");
  const headers = {
    accept: "application/json",
    authorization: "Bearer " + env.PINGLESS_API_TOKEN,
    ...(options.body === undefined ? {} : { "content-type": "application/json" })
  };
  let response;
  try {
    response = await fetch(base + path, {
      method: options.method || "GET",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new ApiError(502, "PINGLESS_UNREACHABLE", "Не удалось связаться с API PingLess. Попробуй ещё раз.");
  }

  const raw = await response.text();
  let payload = {};
  try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = { message: raw.slice(0, 300) }; }
  if (!response.ok) {
    const detail = payload?.errors?.[0]?.detail || payload?.message || payload?.error || ("HTTP " + response.status);
    const code = response.status === 401 || response.status === 403
      ? "PINGLESS_AUTH_FAILED"
      : "PINGLESS_REQUEST_FAILED";
    throw new ApiError(502, code, "PingLess API отклонил запрос: " + String(detail).slice(0, 240));
  }
  return payload;
}

async function pinglessCurrentState(env) {
  const id = pinglessServerId(env);
  const payload = await pinglessRequest(env, "/api/client/servers/" + encodeURIComponent(id) + "/resources");
  const attributes = payload?.attributes || payload?.data?.attributes || payload?.data || payload;
  return String(attributes?.current_state || attributes?.state || "").toLowerCase();
}

async function pinglessPower(env, signal) {
  const id = pinglessServerId(env);
  return pinglessRequest(env, "/api/client/servers/" + encodeURIComponent(id) + "/power", {
    method: "POST",
    body: { signal }
  });
}

async function pinglessCommand(env, command) {
  const id = pinglessServerId(env);
  return pinglessRequest(env, "/api/client/servers/" + encodeURIComponent(id) + "/command", {
    method: "POST",
    body: { command }
  });
}

function pinglessMapName(map) {
  const slug = mapSlug(map);
  return ["mirage", "dust2", "inferno", "ancient", "nuke", "anubis", "train"].includes(slug)
    ? "de_" + slug
    : "de_mirage";
}

async function configurePinglessMatch(env, map, password) {
  const commands = [
    "sv_password " + String(password || ""),
    "game_type 0",
    "game_mode 1",
    "mp_limitteams 0",
    "mp_autoteambalance 0",
    "mp_maxrounds 24",
    "mp_freezetime 15",
    "mp_roundtime_defuse 1.92",
    "mp_startmoney 800",
    "mp_buytime 20",
    "bot_quota 0",
    "changelevel " + pinglessMapName(map)
  ];
  for (const command of commands) await pinglessCommand(env, command);
}

async function startPinglessRoundIfReady(env, lobbyId) {
  const lobby = await env.DB.prepare(
    "SELECT l.status, l.server_state AS serverState, " +
    "(SELECT COUNT(*) FROM lobby_players p WHERE p.lobby_id = l.id) AS players " +
    "FROM lobbies l WHERE l.id = ?"
  ).bind(lobbyId).first();
  if (!lobby || lobby.status !== "ready" || lobby.serverState !== "ready" ||
      Number(lobby.players || 0) < 2) return;

  const updated = await env.DB.prepare(
    "UPDATE lobbies SET status = 'in_progress' WHERE id = ? AND status = 'ready' AND server_state = 'ready'"
  ).bind(lobbyId).run();
  if (!updated.meta?.changes) return;
  await pinglessCommand(env, "mp_warmup_end");
  await pinglessCommand(env, "mp_restartgame 1");
}

async function refreshPinglessProvisioning(env) {
  if (!pinglessConfigured(env)) return;
  const serverKey = "pingless:" + pinglessServerId(env);
  const lobby = await env.DB.prepare(
    "SELECT id, map, server_password AS serverPassword, created_at AS createdAt FROM lobbies WHERE server_key = ? " +
    "AND server_state = 'starting' AND " + ACTIVE + " ORDER BY created_at ASC LIMIT 1"
  ).bind(serverKey).first();
  if (!lobby) return;

  try {
    const state = await pinglessCurrentState(env);
    if (state !== "running") {
      if (Date.now() - Number(lobby.createdAt || Date.now()) > 10 * 60 * 1000) {
        await env.DB.prepare(
          "UPDATE lobbies SET server_state = 'failed' WHERE id = ? AND server_state = 'starting'"
        ).bind(lobby.id).run();
      }
      return;
    }
    await configurePinglessMatch(env, lobby.map, lobby.serverPassword);
    await env.DB.prepare(
      "UPDATE lobbies SET server_state = 'ready' WHERE id = ? AND server_state = 'starting'"
    ).bind(lobby.id).run();
    await startPinglessRoundIfReady(env, lobby.id);
  } catch (error) {
    if (error instanceof ApiError &&
        ["PINGLESS_AUTH_FAILED", "PINGLESS_SERVER_NOT_CONFIGURED"].includes(error.code)) {
      await env.DB.prepare(
        "UPDATE lobbies SET server_state = 'failed' WHERE id = ? AND server_state = 'starting'"
      ).bind(lobby.id).run();
    }
  }
}

async function createPinglessLobby(request, env, session, format, spec, map, region, title) {
  const address = serverAddress(env.PINGLESS_CONNECT_ADDRESS);
  const serverId = pinglessServerId(env);
  const serverKey = "pingless:" + serverId;
  const active = await env.DB.prepare(
    "SELECT id FROM lobbies WHERE server_key = ? AND " + ACTIVE + " AND expires_at > ? LIMIT 1"
  ).bind(serverKey, Date.now()).first();
  if (active) {
    throw new ApiError(409, "PINGLESS_SERVER_BUSY", "Бесплатный сервер сейчас занят другим лобби. Дождись завершения текущего матча.");
  }

  let state = await pinglessCurrentState(env);
  if (!state) throw new ApiError(502, "PINGLESS_STATE_UNKNOWN", "PingLess не вернул состояние игрового сервера.");
  if (state === "suspended") {
    await pinglessRequest(env, "/api/client/servers/" + encodeURIComponent(serverId) + "/pingless/renewal/renew", {
      method: "POST",
      body: {}
    });
    state = await pinglessCurrentState(env);
  }
  const alreadyRunning = state === "running";
  if (!alreadyRunning && !["starting", "installing", "transferring"].includes(state)) {
    await pinglessPower(env, "start");
  }

  const id = randomId();
  const now = Date.now();
  const expiresAt = now + LOBBY_TTL;
  const password = randomToken().slice(0, 12);
  const serverState = alreadyRunning ? "ready" : "starting";

  if (alreadyRunning) await configurePinglessMatch(env, map, password);

  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO lobbies (id, format, title, map, region, server_address, server_key, host_id, host_name, reserved_slots, player_limit, team_size, status, created_at, expires_at, server_node_id, server_state, server_password) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL, ?, ?)"
      ).bind(id, format, title, map, region, address.display, serverKey, session.id, session.nickname,
        spec.slots, spec.players, spec.teamSize, now, expiresAt, serverState, password),
      env.DB.prepare(
        "INSERT INTO lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, 'A', ?)"
      ).bind(id, session.id, session.nickname, now)
    ]);
  } catch (error) {
    const message = String(error?.message || error);
    if (message.includes("idx_one_active_pingless_lobby")) {
      throw new ApiError(409, "PINGLESS_SERVER_BUSY", "Бесплатный CS2-сервер уже зарезервирован другим лобби.");
    }
    throw databaseError(error);
  }

  if (alreadyRunning) await startPinglessRoundIfReady(env, id);
  return json({ lobby: await lobbyById(env, id) }, 201);
}

async function createLobby(request, env, session) {
  if (!session.steamId) throw new ApiError(403, "STEAM_REQUIRED", "Для рейтингового матча сначала войди через Steam.");
  const body = await readJson(request);
  const format = String(body.format || "");
  const spec = FORMATS[format];
  if (!spec) throw new ApiError(400, "INVALID_FORMAT", "Доступны только рейтинговые форматы 1v1 и 2v2.");
  const map = MAPS.includes(body.map) ? body.map : "Mirage";
  const region = body.region === "AUTO" ? inferredRegion(request) : REGIONS.includes(body.region) ? body.region : inferredRegion(request);
  const title = String(body.title || "").trim().slice(0, 36);
  if (pinglessConfigured(env)) {
    return createPinglessLobby(request, env, session, format, spec, map, region, title);
  }
  const id = randomId();
  const now = Date.now();
  const expiresAt = now + LOBBY_TTL;
  await expireLobbies(env);
  const candidates = await availableServerNodes(env, region, map, spec.slots);
  if (!candidates.length) {
    throw new ApiError(503, "NO_SERVERS_AVAILABLE", "Сейчас нет свободного CS2-сервера в пуле с этой картой и регионом. Попробуй другую карту/регион или дождись, пока серверы сообщества появятся онлайн.");
  }
  for (const candidate of candidates) {
    const selectedMap = map === "Ваша карта" ? (candidate.currentMap || "Mirage") : map;
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO lobbies (id, format, title, map, region, server_address, server_key, host_id, host_name, reserved_slots, player_limit, team_size, status, created_at, expires_at, server_node_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)"
        ).bind(id, format, title, selectedMap, candidate.region, candidate.serverAddress, candidate.serverKey, session.id, session.nickname, spec.slots, spec.players, spec.teamSize, now, expiresAt, candidate.id),
        env.DB.prepare(
          "INSERT INTO lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, 'A', ?)"
        ).bind(id, session.id, session.nickname, now)
      ]);
      return json({ lobby: await lobbyById(env, id) }, 201);
    } catch (error) {
      const mapped = databaseError(error);
      if (mapped.code === "SERVER_CAPACITY") continue;
      throw mapped;
    }
  }
  throw new ApiError(503, "NO_SERVERS_AVAILABLE", "Свободный сервер только что заняли. Нажми «Создать лобби» ещё раз.");
}

async function submitMatchResult(request, env, session, lobbyId) {
  if (!session.steamId) throw new ApiError(403, "STEAM_REQUIRED", "Для рейтинговых матчей сначала войди через Steam.");
  const body = await readJson(request);
  const winnerTeam = body.winnerTeam === "A" || body.winnerTeam === "B" ? body.winnerTeam : null;
  if (!winnerTeam) throw new ApiError(400, "INVALID_WINNER", "Выбери команду-победителя.");
  const lobby = await env.DB.prepare(
    "SELECT id, format, player_limit AS playerLimit, status FROM lobbies WHERE id = ?"
  ).bind(lobbyId).first();
  if (!lobby || !["ready", "in_progress"].includes(lobby.status)) {
    throw new ApiError(409, "MATCH_NOT_READY", "Результат можно отправить только после заполнения матча.");
  }
  const player = await env.DB.prepare(
    "SELECT team FROM lobby_players WHERE lobby_id = ? AND player_id = ?"
  ).bind(lobbyId, session.id).first();
  if (!player) throw new ApiError(403, "NOT_MATCH_PLAYER", "Подтвердить результат могут только участники матча.");

  await env.DB.prepare(
    "INSERT OR IGNORE INTO match_results (lobby_id, format, status, created_at) VALUES (?, ?, 'pending', ?)"
  ).bind(lobbyId, lobby.format, Date.now()).run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO match_result_votes (lobby_id, player_id, winner_team, voted_at) VALUES (?, ?, ?, ?)"
  ).bind(lobbyId, session.id, winnerTeam, Date.now()).run();

  const votesResult = await env.DB.prepare(
    "SELECT winner_team AS winnerTeam, COUNT(*) AS amount FROM match_result_votes WHERE lobby_id = ? GROUP BY winner_team"
  ).bind(lobbyId).all();
  const voteGroups = votesResult.results || [];
  const totalVotes = voteGroups.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  if (voteGroups.length > 1) {
    await env.DB.prepare("UPDATE match_results SET status = 'disputed' WHERE lobby_id = ? AND status = 'pending'").bind(lobbyId).run();
    return json({ status: "disputed", votes: totalVotes, required: lobby.playerLimit, message: "Игроки указали разные результаты. Рейтинг не изменён." }, 409);
  }
  if (totalVotes < lobby.playerLimit) {
    return json({ status: "pending", votes: totalVotes, required: lobby.playerLimit, winnerTeam }, 200);
  }

  const rosterResult = await env.DB.prepare(
    "SELECT p.player_id AS playerId, p.team, s.rating_1v1 AS rating1v1, s.rating_2v2 AS rating2v2 FROM lobby_players p JOIN sessions s ON s.id = p.player_id WHERE p.lobby_id = ?"
  ).bind(lobbyId).all();
  const roster = rosterResult.results || [];
  if (roster.length !== lobby.playerLimit) throw new ApiError(409, "ROSTER_CHANGED", "Состав матча изменился. Обнови страницу.");
  const ratingColumn = lobby.format === "1v1" ? "rating1v1" : "rating2v2";
  const teamA = roster.filter((item) => item.team === "A");
  const teamB = roster.filter((item) => item.team === "B");
  if (teamA.length !== lobby.playerLimit / 2 || teamB.length !== lobby.playerLimit / 2) {
    throw new ApiError(409, "INVALID_TEAMS", "В командах должно быть одинаковое количество игроков.");
  }
  const averageA = teamA.reduce((sum, item) => sum + Number(item[ratingColumn] || 1000), 0) / teamA.length;
  const averageB = teamB.reduce((sum, item) => sum + Number(item[ratingColumn] || 1000), 0) / teamB.length;
  const expectedA = 1 / (1 + Math.pow(10, (averageB - averageA) / 400));
  const scoreA = winnerTeam === "A" ? 1 : 0;
  const deltaA = Math.round(LADDER_K_FACTOR * (scoreA - expectedA));
  const statements = roster.map((item) => {
    const won = item.team === winnerTeam;
    const delta = item.team === "A" ? deltaA : -deltaA;
    const column = lobby.format === "1v1" ? "rating_1v1" : "rating_2v2";
    const wins = lobby.format === "1v1" ? "wins_1v1" : "wins_2v2";
    const losses = lobby.format === "1v1" ? "losses_1v1" : "losses_2v2";
    return env.DB.prepare(
      "UPDATE sessions SET " + column + " = " + column + " + ?, " + wins + " = " + wins + " + ?, " + losses + " = " + losses + " + ? WHERE id = ? AND EXISTS (SELECT 1 FROM match_results WHERE lobby_id = ? AND status = 'pending')"
    ).bind(delta, won ? 1 : 0, won ? 0 : 1, item.playerId, lobbyId);
  });
  statements.push(env.DB.prepare(
    "UPDATE match_results SET winner_team = ?, status = 'confirmed', resolved_at = ? WHERE lobby_id = ? AND status = 'pending' AND (SELECT COUNT(*) FROM match_result_votes WHERE lobby_id = ?) = ? AND NOT EXISTS (SELECT 1 FROM match_result_votes WHERE lobby_id = ? AND winner_team != ?)"
  ).bind(winnerTeam, Date.now(), lobbyId, lobbyId, lobby.playerLimit, lobbyId, winnerTeam));
  await env.DB.batch(statements);

  const finalResult = await env.DB.prepare(
    "SELECT winner_team AS winnerTeam, status, resolved_at AS resolvedAt FROM match_results WHERE lobby_id = ?"
  ).bind(lobbyId).first();
  return json({
    status: finalResult?.status || "pending",
    winnerTeam: finalResult?.winnerTeam || null,
    votes: totalVotes,
    required: lobby.playerLimit,
    ratingApplied: finalResult?.status === "confirmed"
  });
}

async function leaderboard(env, request) {
  const url = new URL(request.url);
  const format = url.searchParams.get("format") || "1v1";
  if (!["1v1", "2v2"].includes(format)) throw new ApiError(400, "INVALID_FORMAT", "Доступны рейтинги 1v1 и 2v2.");
  const rating = format === "1v1" ? "rating_1v1" : "rating_2v2";
  const wins = format === "1v1" ? "wins_1v1" : "wins_2v2";
  const losses = format === "1v1" ? "losses_1v1" : "losses_2v2";
  const result = await env.DB.prepare(
    "SELECT id, nickname, steam_id AS steamId, avatar_url AS avatarUrl, " + rating + " AS rating, " + wins + " AS wins, " + losses + " AS losses FROM sessions WHERE steam_id IS NOT NULL ORDER BY " + rating + " DESC, " + wins + " DESC LIMIT 50"
  ).all();
  return json({ format, players: result.results || [] });
}


async function steamAuthStart(env, request, session) {
  // Steam OpenID itself is keyless; the Worker verifies its signed assertion with Steam.
  const state = randomToken();
  const stateHash = await sha256(state);
  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000;
  await env.DB.prepare("DELETE FROM steam_auth_states WHERE expires_at <= ?").bind(now).run();
  await env.DB.prepare(
    "INSERT INTO steam_auth_states (state_hash, session_id, expires_at) VALUES (?, ?, ?)"
  ).bind(stateHash, session.id, expiresAt).run();

  const callback = new URL("/api/auth/steam/callback", request.url);
  callback.searchParams.set("state", state);
  const realm = new URL(request.url).origin;
  const params = new URLSearchParams({
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.mode": "checkid_setup",
    "openid.return_to": callback.href,
    "openid.realm": realm,
    "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
    "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select"
  });
  return json({ url: STEAM_OPENID_URL + "?" + params.toString() });
}

function decodeXmlValue(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function steamXmlTag(xml, tag) {
  const match = xml.match(new RegExp("<" + tag + "[^>]*>([\\s\\S]*?)</" + tag + ">", "i"));
  return match ? decodeXmlValue(match[1]) : "";
}

async function fetchSteamPublicProfile(steamId) {
  const profileUrl = "https://steamcommunity.com/profiles/" + steamId + "/";
  const fallback = {
    steamName: "Steam-" + steamId.slice(-6),
    avatarUrl: null,
    profileUrl
  };

  try {
    const xmlUrl = new URL(profileUrl);
    xmlUrl.searchParams.set("xml", "1");
    const response = await fetch(xmlUrl.href, {
      headers: { "accept": "application/xml,text/xml;q=0.9,*/*;q=0.5" },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return fallback;

    const xml = await response.text();
    if (xml.length > 256_000 || !/<profile[\s>]/i.test(xml)) return fallback;

    const returnedSteamId = steamXmlTag(xml, "steamID64");
    if (returnedSteamId && returnedSteamId !== steamId) return fallback;

    const rawName = steamXmlTag(xml, "steamID");
    const cleanedName = rawName.replace(/[^\p{L}\p{N}_ .-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16);
    const rawAvatar = steamXmlTag(xml, "avatarFull") || steamXmlTag(xml, "avatarMedium") || "";
    let avatarUrl = null;
    try {
      const parsed = new URL(rawAvatar);
      if (parsed.protocol === "https:" && (parsed.hostname === "steamstatic.com" || parsed.hostname.endsWith(".steamstatic.com"))) {
        avatarUrl = parsed.href;
      }
    } catch { /* Missing or private profile avatar. */ }

    return {
      steamName: cleanedName.length >= 3 ? cleanedName : fallback.steamName,
      avatarUrl,
      profileUrl
    };
  } catch {
    // Steam's community XML is a legacy, best-effort profile source. Login still succeeds
    // when Valve rate-limits it or the player hides profile details.
    return fallback;
  }
}

async function steamAuthCallback(request, env) {
  const frontend = String(env.FRONTEND_URL || "https://zmlsaggg.github.io/AimatcheZ/").replace(/\/+$/, "/");
  const fail = (message) => Response.redirect(frontend + "?steam_error=" + encodeURIComponent(message), 302);
  try {
    if (!env.DB) return fail("База данных недоступна.");
    const url = new URL(request.url);
    const state = url.searchParams.get("state") || "";
    if (!state) return fail("Сессия входа Steam не найдена. Повтори вход.");
    const stateHash = await sha256(state);
    const stateRow = await env.DB.prepare(
      "SELECT session_id AS sessionId FROM steam_auth_states WHERE state_hash = ? AND expires_at > ?"
    ).bind(stateHash, Date.now()).first();
    if (!stateRow) return fail("Срок авторизации истёк. Повтори вход через Steam.");

    const claimedId = url.searchParams.get("openid.claimed_id") || "";
    const identity = url.searchParams.get("openid.identity") || "";
    const endpoint = url.searchParams.get("openid.op_endpoint") || "";
    const returnTo = url.searchParams.get("openid.return_to") || "";
    const openidMode = url.searchParams.get("openid.mode") || "";
    const openidNamespace = url.searchParams.get("openid.ns") || "";
    const expectedReturnTo = new URL("/api/auth/steam/callback", request.url);
    expectedReturnTo.searchParams.set("state", state);
    const steamMatch = claimedId.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);
    if (openidMode !== "id_res" || openidNamespace !== "http://specs.openid.net/auth/2.0" || !steamMatch || identity !== claimedId || endpoint.replace(/\/$/, "") !== STEAM_OPENID_URL.replace(/\/$/, "") || returnTo !== expectedReturnTo.href) {
      return fail("Steam вернул некорректные данные авторизации.");
    }

    const verification = new URLSearchParams();
    for (const [key, value] of url.searchParams.entries()) {
      if (key.startsWith("openid.")) verification.set(key, value);
    }
    verification.set("openid.mode", "check_authentication");
    const verified = await fetch(STEAM_OPENID_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: verification.toString()
    });
    const verificationText = await verified.text();
    if (!verified.ok || !/is_valid:true/i.test(verificationText)) return fail("Steam не подтвердил авторизацию.");

    const steamId = steamMatch[1];
    const steamProfile = await fetchSteamPublicProfile(steamId);
    const steamName = steamProfile.steamName;
    const avatarUrl = steamProfile.avatarUrl;
    const profileUrl = steamProfile.profileUrl;

    const existing = await env.DB.prepare(
      "SELECT id FROM sessions WHERE steam_id = ? LIMIT 1"
    ).bind(steamId).first();
    const currentSessionId = stateRow.sessionId;
    const targetSessionId = existing?.id || currentSessionId;
    if (existing && existing.id !== currentSessionId) {
      const active = await env.DB.prepare(
        "SELECT COUNT(*) AS amount FROM lobbies WHERE host_id = ? AND " + ACTIVE
      ).bind(currentSessionId).first();
      const joined = await env.DB.prepare(
        "SELECT COUNT(*) AS amount FROM lobby_players p JOIN lobbies l ON l.id = p.lobby_id WHERE p.player_id = ? AND " + ACTIVE
      ).bind(currentSessionId).first();
      if (Number(active?.amount || 0) || Number(joined?.amount || 0)) {
        return fail("Этот Steam уже привязан к другому профилю. Закрой активные лобби и попробуй войти снова.");
      }
    }

    const token = randomToken();
    const now = Date.now();
    const newHash = await sha256(token);
    await env.DB.prepare(
      "UPDATE sessions SET steam_id = ?, nickname = ?, avatar_url = ?, profile_url = ?, token_hash = ?, expires_at = ? WHERE id = ?"
    ).bind(steamId, steamName, avatarUrl, profileUrl, newHash, now + SESSION_TTL, targetSessionId).run();
    await env.DB.prepare("DELETE FROM steam_auth_states WHERE state_hash = ?").bind(stateHash).run();
    return Response.redirect(frontend + "#steam_token=" + encodeURIComponent(token), 302);
  } catch {
    return fail("Не удалось завершить вход через Steam. Попробуй ещё раз.");
  }
}

async function createSupporterInvoice(request, env, session) {
  if (!session.steamId) throw new ApiError(403, "STEAM_REQUIRED", "Для привязки Supporter сначала войди через Steam.");
  if (!env.CRYPTOPAY_API_TOKEN) throw new ApiError(503, "PAYMENTS_NOT_CONFIGURED", "Криптоплатежи пока не подключены.");
  const body = await readJson(request);
  const amount = Number(body.amount);
  if (![3, 5, 10].includes(amount)) throw new ApiError(400, "INVALID_AMOUNT", "Выбери сумму 3, 5 или 10 USDT.");
  const donationId = randomId();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO donations (id, session_id, amount_usdt, asset, status, created_at) VALUES (?, ?, ?, 'USDT', 'pending', ?)"
  ).bind(donationId, session.id, amount, now).run();

  const response = await fetch("https://pay.crypt.bot/api/createInvoice", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Crypto-Pay-API-Token": env.CRYPTOPAY_API_TOKEN
    },
    body: JSON.stringify({
      currency_type: "crypto",
      asset: "USDT",
      amount: String(amount),
      description: "Добровольная поддержка AimatcheZ — аренда игровых серверов",
      payload: donationId,
      expires_in: 3600,
      allow_comments: false,
      allow_anonymous: false
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok || !result.result?.invoice_id) {
    await env.DB.prepare("DELETE FROM donations WHERE id = ? AND status = 'pending'").bind(donationId).run();
    throw new ApiError(502, "PAYMENT_PROVIDER_ERROR", "Crypto Pay не смог создать счёт. Попробуй позже.");
  }
  const invoice = result.result;
  const paymentUrl = invoice.bot_invoice_url || invoice.mini_app_invoice_url || invoice.web_app_invoice_url;
  if (!paymentUrl) {
    await env.DB.prepare("DELETE FROM donations WHERE id = ? AND status = 'pending'").bind(donationId).run();
    throw new ApiError(502, "PAYMENT_LINK_MISSING", "Провайдер не вернул ссылку на оплату.");
  }
  await env.DB.prepare("UPDATE donations SET invoice_id = ? WHERE id = ?").bind(String(invoice.invoice_id), donationId).run();
  return json({ paymentUrl, invoiceId: String(invoice.invoice_id), amount, asset: "USDT" }, 201);
}

async function verifyCryptoPaySignature(rawBody, signature, token) {
  if (!signature || !token) return false;
  const keyDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const key = await crypto.subtle.importKey("raw", keyDigest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const expected = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

async function cryptoPayWebhook(request, env) {
  if (!env.CRYPTOPAY_API_TOKEN) return json({ ok: false, error: "NOT_CONFIGURED" }, 503);
  const rawBody = await request.text();
  const signature = request.headers.get("crypto-pay-api-signature") || "";
  if (!(await verifyCryptoPaySignature(rawBody, signature, env.CRYPTOPAY_API_TOKEN))) {
    return json({ ok: false, error: "INVALID_SIGNATURE" }, 401);
  }
  let update;
  try { update = JSON.parse(rawBody); } catch { return json({ ok: false, error: "INVALID_JSON" }, 400); }
  if (update.update_type !== "invoice_paid") return json({ ok: true, ignored: true });
  const invoice = update.payload || {};
  const donationId = String(invoice.payload || "");
  const invoiceId = String(invoice.invoice_id || "");
  if (!donationId || !invoiceId || invoice.status !== "paid") return json({ ok: true, ignored: true });
  const donation = await env.DB.prepare(
    "SELECT amount_usdt AS amount, asset, status FROM donations WHERE id = ? AND invoice_id = ?"
  ).bind(donationId, invoiceId).first();
  if (!donation || Number(invoice.amount) !== Number(donation.amount) || invoice.asset !== donation.asset) {
    return json({ ok: true, ignored: true });
  }
  const paidAt = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE donations SET status = 'paid', paid_at = ? WHERE id = ? AND invoice_id = ? AND status = 'pending'")
      .bind(paidAt, donationId, invoiceId),
    env.DB.prepare("UPDATE sessions SET supporter_since = COALESCE(supporter_since, ?) WHERE id = (SELECT session_id FROM donations WHERE id = ? AND invoice_id = ? AND status = 'paid')")
      .bind(paidAt, donationId, invoiceId)
  ]);
  return json({ ok: true });
}

async function handle(request, env) {
  if (!env.DB) throw new ApiError(503, "DATABASE_NOT_CONFIGURED", "D1 не подключена. Настрой binding DB в wrangler.toml.");
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const gameResponse = await handleGameRoutes({ request, env, path, method, optionalSession, requireSession });
  if (gameResponse) return gameResponse;

  if (path === "/api/health" && method === "GET") {
    await expireLobbies(env);
    await expireServerNodes(env);
    const row = await env.DB.prepare("SELECT COUNT(*) AS amount FROM lobbies WHERE " + ACTIVE).first();
    const pool = await env.DB.prepare("SELECT COUNT(*) AS amount FROM game_servers WHERE status = 'online' AND last_heartbeat_at > ?").bind(Date.now() - SERVER_HEARTBEAT_TTL).first();
    return json({
      ok: true,
      service: "aimatcheZ-api",
      mode: "online",
      activeLobbies: Number(row?.amount || 0),
      onlineCommunityServers: Number(pool?.amount || 0),
      steamAuthConfigured: true,
      steamProfileSource: "public_profile_xml_optional",
      cryptoPayConfigured: Boolean(env.CRYPTOPAY_API_TOKEN),
      serverProvisioning: pinglessConfigured(env) ? "pingless" : "community_pool",
      pinglessConfigured: pinglessConfigured(env),
      ratedFormats: ["1v1", "2v2"]
    });
  }

  if (path === "/api/auth/steam/callback" && method === "GET") return steamAuthCallback(request, env);
  if (path === "/api/payments/cryptopay/webhook" && method === "POST") return cryptoPayWebhook(request, env);
  if (path === "/api/session" && method === "POST") return createSession(request, env);
  if (path === "/api/lobbies" && method === "GET") {
    const viewer = await optionalSession(request, env);
    return json({ lobbies: await listLobbies(env, viewer?.id || null) });
  }
  if (path === "/api/servers/pool" && method === "GET") return serverPoolSummary(env);
  if (path === "/api/ladder" && method === "GET") return leaderboard(env, request);
  const heartbeatMatch = path.match(/^\/api\/server-nodes\/([0-9a-f-]+)\/heartbeat$/i);
  if (heartbeatMatch && method === "POST") return heartbeatServerNode(request, env, heartbeatMatch[1]);

  const session = await requireSession(request, env);
  if (path === "/api/auth/steam/start" && method === "POST") return steamAuthStart(env, request, session);
  if (path === "/api/supporter/invoice" && method === "POST") return createSupporterInvoice(request, env, session);
  if (path === "/api/servers/register" && method === "POST") return registerServerNode(request, env, session);
  if (path === "/api/servers/mine" && method === "GET") return listMyServerNodes(env, session);
  if (path === "/api/session/me" && method === "GET") return json({ user: session });
  if (path === "/api/session/me" && method === "PATCH") {
    const body = await readJson(request);
    const nickname = nicknameValue(body.nickname);
    await env.DB.batch([
      env.DB.prepare("UPDATE sessions SET nickname = ? WHERE id = ?").bind(nickname, session.id),
      env.DB.prepare("UPDATE lobby_players SET nickname = ? WHERE player_id = ?").bind(nickname, session.id),
      env.DB.prepare("UPDATE lobbies SET host_name = ? WHERE host_id = ? AND " + ACTIVE).bind(nickname, session.id)
    ]);
    return json({ user: { ...session, nickname } });
  }
  if (path === "/api/lobbies" && method === "POST") return createLobby(request, env, session);
  const serverRemoveMatch = path.match(/^\/api\/servers\/([0-9a-f-]+)\/remove$/i);
  if (serverRemoveMatch && method === "POST") return removeServerNode(env, session, serverRemoveMatch[1]);
  const resultMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/result$/i);
  if (resultMatch && method === "POST") return submitMatchResult(request, env, session, resultMatch[1]);

  const joinMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/join$/i);
  if (joinMatch && method === "POST") return joinLobby(request, env, session, joinMatch[1]);
  const leaveMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/leave$/i);
  if (leaveMatch && method === "POST") return leaveLobby(env, session, leaveMatch[1]);
  const closeMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/close$/i);
  if (closeMatch && method === "POST") return closeLobby(env, session, closeMatch[1]);

  throw new ApiError(404, "NOT_FOUND", "API-маршрут не найден.");
}

export default {
  async scheduled(controller, env, ctx) {
    if (!pinglessConfigured(env)) return;
    const id = pinglessServerId(env);
    ctx.waitUntil(
      pinglessRequest(env, "/api/client/servers/" + encodeURIComponent(id) + "/pingless/renewal/renew", {
        method: "POST",
        body: {}
      }).catch(() => undefined)
    );
  },
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = corsHeaders(origin, env);
    if (request.method === "OPTIONS") {
      if (origin && !headers["access-control-allow-origin"]) {
        return json({ error: "ORIGIN_NOT_ALLOWED" }, 403, headers);
      }
      return new Response(null, { status: 204, headers });
    }
    try {
      const response = await handle(request, env);
      const responseHeaders = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, value);
      return new Response(response.body, { status: response.status, headers: responseHeaders });
    } catch (error) {
      const apiError = error instanceof ApiError ? error : databaseError(error);
      return json({ error: apiError.code, message: apiError.message }, apiError.status, headers);
    }
  }
};

const ACTIVE = "status IN ('open', 'ready', 'in_progress')";
const SESSION_TTL = 180 * 24 * 60 * 60 * 1000;
const LOBBY_TTL = 6 * 60 * 60 * 1000;
const FORMATS = {
  "1v1": { slots: 2, players: 2, teamSize: 1 },
  "2v2": { slots: 4, players: 4, teamSize: 2 },
  "5v5": { slots: 10, players: 10, teamSize: 5 }
};
const MAPS = ["Mirage", "Dust II", "Inferno", "Ancient", "Nuke", "Anubis", "Train", "Ваша карта"];
const REGIONS = ["EU North", "EU West", "EU East", "Central Europe", "RU", "Other"];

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

async function requireSession(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{32,})$/);
  if (!match) throw new ApiError(401, "AUTH_REQUIRED", "Сессия не найдена. Обнови страницу.");
  const tokenHash = await sha256(match[1]);
  const session = await env.DB.prepare(
    "SELECT id, nickname FROM sessions WHERE token_hash = ? AND expires_at > ?"
  ).bind(tokenHash, Date.now()).first();
  if (!session) throw new ApiError(401, "SESSION_EXPIRED", "Сессия истекла. Обнови страницу, чтобы создать новую.");
  return session;
}

async function expireLobbies(env) {
  await env.DB.prepare(
    "UPDATE lobbies SET status = 'expired' WHERE " + ACTIVE + " AND expires_at <= ?"
  ).bind(Date.now()).run();
}

async function lobbyById(env, id) {
  const lobby = await env.DB.prepare(
    "SELECT id, format, title, map, region, server_address AS serverAddress, server_key AS serverKey, host_id AS hostId, host_name AS hostName, reserved_slots AS reservedSlots, player_limit AS playerLimit, team_size AS teamSize, status, created_at AS createdAt, expires_at AS expiresAt FROM lobbies WHERE id = ?"
  ).bind(id).first();
  if (!lobby) return null;
  const players = await env.DB.prepare(
    "SELECT player_id AS id, nickname AS name, team, joined_at AS joinedAt FROM lobby_players WHERE lobby_id = ? ORDER BY joined_at ASC"
  ).bind(id).all();
  lobby.players = (players.results || []).map((player) => ({ ...player, isHost: player.id === lobby.hostId }));
  delete lobby.serverKey;
  return lobby;
}

async function listLobbies(env) {
  await expireLobbies(env);
  const result = await env.DB.prepare(
    "SELECT id, format, title, map, region, server_address AS serverAddress, host_id AS hostId, host_name AS hostName, reserved_slots AS reservedSlots, player_limit AS playerLimit, team_size AS teamSize, status, created_at AS createdAt, expires_at AS expiresAt FROM lobbies WHERE " + ACTIVE + " ORDER BY created_at DESC"
  ).all();
  const lobbies = result.results || [];
  if (!lobbies.length) return [];
  const playerResult = await env.DB.prepare(
    "SELECT lobby_id AS lobbyId, player_id AS id, nickname AS name, team, joined_at AS joinedAt FROM lobby_players ORDER BY joined_at ASC"
  ).all();
  const byLobby = new Map(lobbies.map((lobby) => [lobby.id, []]));
  for (const player of playerResult.results || []) {
    if (byLobby.has(player.lobbyId)) {
      byLobby.get(player.lobbyId).push({
        id: player.id,
        name: player.name,
        team: player.team,
        joinedAt: player.joinedAt,
        isHost: player.id === lobbies.find((lobby) => lobby.id === player.lobbyId)?.hostId
      });
    }
  }
  return lobbies.map((lobby) => ({ ...lobby, players: byLobby.get(lobby.id) || [] }));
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
  return json({ token, user: { id, nickname }, expiresAt: now + SESSION_TTL }, 201);
}

async function createLobby(request, env, session) {
  const body = await readJson(request);
  const format = String(body.format || "");
  const spec = FORMATS[format];
  if (!spec) throw new ApiError(400, "INVALID_FORMAT", "Допустимые форматы: 1v1, 2v2 и 5v5.");
  const address = serverAddress(body.serverAddress);
  const map = MAPS.includes(body.map) ? body.map : "Mirage";
  const region = REGIONS.includes(body.region) ? body.region : "EU North";
  const title = String(body.title || "").trim().slice(0, 36);
  const id = randomId();
  const now = Date.now();
  const expiresAt = now + LOBBY_TTL;
  await expireLobbies(env);
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO lobbies (id, format, title, map, region, server_address, server_key, host_id, host_name, reserved_slots, player_limit, team_size, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)"
      ).bind(id, format, title, map, region, address.display, address.key, session.id, session.nickname, spec.slots, spec.players, spec.teamSize, now, expiresAt),
      env.DB.prepare(
        "INSERT INTO lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, 'A', ?)"
      ).bind(id, session.id, session.nickname, now)
    ]);
  } catch (error) {
    throw databaseError(error);
  }
  return json({ lobby: await lobbyById(env, id) }, 201);
}

async function joinLobby(request, env, session, id) {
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
    "SELECT host_id AS hostId FROM lobbies WHERE id = ? AND " + ACTIVE
  ).bind(id).first();
  if (!existing) throw new ApiError(404, "LOBBY_NOT_FOUND", "Лобби не найдено или уже закрыто.");
  if (existing.hostId !== session.id) throw new ApiError(403, "NOT_HOST", "Закрыть лобби может только его создатель.");
  const result = await env.DB.prepare(
    "DELETE FROM lobbies WHERE id = ? AND host_id = ?"
  ).bind(id, session.id).run();
  if (!result.meta?.changes) throw new ApiError(409, "CLOSE_CONFLICT", "Лобби уже изменилось. Обнови список.");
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

async function handle(request, env) {
  if (!env.DB) throw new ApiError(503, "DATABASE_NOT_CONFIGURED", "D1 не подключена. Настрой binding DB в wrangler.toml.");
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/health" && method === "GET") {
    await expireLobbies(env);
    const row = await env.DB.prepare("SELECT COUNT(*) AS amount FROM lobbies WHERE " + ACTIVE).first();
    return json({ ok: true, service: "aimatcheZ-api", mode: "online", activeLobbies: Number(row?.amount || 0) });
  }

  if (path === "/api/session" && method === "POST") return createSession(request, env);
  if (path === "/api/lobbies" && method === "GET") return json({ lobbies: await listLobbies(env) });
  if (path === "/api/servers/capacity" && method === "GET") return serverCapacity(request, env);

  const session = await requireSession(request, env);
  if (path === "/api/session/me" && method === "GET") return json({ user: session });
  if (path === "/api/session/me" && method === "PATCH") {
    const body = await readJson(request);
    const nickname = nicknameValue(body.nickname);
    await env.DB.batch([
      env.DB.prepare("UPDATE sessions SET nickname = ? WHERE id = ?").bind(nickname, session.id),
      env.DB.prepare("UPDATE lobby_players SET nickname = ? WHERE player_id = ?").bind(nickname, session.id),
      env.DB.prepare("UPDATE lobbies SET host_name = ? WHERE host_id = ? AND " + ACTIVE).bind(nickname, session.id)
    ]);
    return json({ user: { id: session.id, nickname } });
  }
  if (path === "/api/lobbies" && method === "POST") return createLobby(request, env, session);

  const joinMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/join$/i);
  if (joinMatch && method === "POST") return joinLobby(request, env, session, joinMatch[1]);
  const leaveMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/leave$/i);
  if (leaveMatch && method === "POST") return leaveLobby(env, session, leaveMatch[1]);
  const closeMatch = path.match(/^\/api\/lobbies\/([0-9a-f-]+)\/close$/i);
  if (closeMatch && method === "POST") return closeLobby(env, session, closeMatch[1]);

  throw new ApiError(404, "NOT_FOUND", "API-маршрут не найден.");
}

export default {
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

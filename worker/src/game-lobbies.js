const ACTIVE_GAME_LOBBIES = "status IN ('open', 'ready', 'in_progress')";

const GAME_FORMATS = {
  "1v1": { players: 2, teamSize: 1 },
  "2v2": { players: 4, teamSize: 2 },
  "3v3": { players: 6, teamSize: 3 },
  "5v5": { players: 10, teamSize: 5 }
};

export const GAME_CATALOG = [
  {
    id: "standoff2",
    name: "Standoff 2",
    short: "SO2",
    platform: "MOBILE",
    roomType: "code",
    roomLabel: "Private Match",
    formats: ["1v1", "2v2", "5v5"],
    description: "Закрытая комната создаётся внутри Standoff 2.",
    instructions: "Собери состав на AimatcheZ, затем создай Private Match в Standoff 2. Введи код комнаты и пароль здесь — они станут видны только участникам."
  },
  {
    id: "mlbb",
    name: "Mobile Legends",
    short: "ML",
    platform: "MOBILE",
    roomType: "code",
    roomLabel: "Custom Room",
    formats: ["1v1", "5v5"],
    description: "Игроки встречаются в Custom Room на серверах игры.",
    instructions: "После сбора состава создай Custom Room в Mobile Legends и опубликуй ID комнаты и пароль. AimatcheZ не создаёт комнату через закрытый API игры."
  },
  {
    id: "brawlstars",
    name: "Brawl Stars",
    short: "BS",
    platform: "MOBILE",
    roomType: "code",
    roomLabel: "Friendly Battle Invite",
    roomCodeOptional: true,
    formats: ["1v1", "3v3"],
    description: "Friendly Battle и приглашения через список друзей или клуб.",
    instructions: "Создай Friendly Battle, выбери событие и пригласи игроков из друзей или клуба. У Friendly Battle нет универсального кода комнаты. Отметь в примечании, кому отправлено приглашение. Team Code/QR — отдельная функция Team Up, а не код Friendly Battle."
  },
  {
    id: "cs16",
    name: "Counter-Strike 1.6",
    short: "1.6",
    platform: "PC",
    roomType: "server",
    roomLabel: "Dedicated Server",
    formats: ["1v1", "2v2", "5v5"],
    description: "Свой HLDS или уже работающий сервер сообщества.",
    instructions: "Запусти свой CS 1.6 dedicated server или используй сервер, к которому у тебя есть доступ. Укажи публичный адрес и порт. Автоматический пул AimatcheZ для CS 1.6 пока не подключён."
  },
  {
    id: "cs2",
    name: "Counter-Strike 2",
    short: "CS2",
    platform: "PC",
    roomType: "server",
    roomLabel: "Player Hosted",
    formats: ["1v1", "2v2"],
    requiresSteam: true,
    description: "Матч на выделенном сервере, который запускает один из игроков.",
    instructions: "Нужен запущенный CS2 Dedicated Server с доступным извне UDP-портом. Укажи его публичный IP:PORT. Steam-вход обязателен. AimatcheZ пока не запускает серверные файлы на ПК автоматически."
  }
];

const GAME_BY_ID = new Map(GAME_CATALOG.map((game) => [game.id, game]));

class GameRouteError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function gameJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function gameError(status, code, message) {
  return gameJson({ error: code, message }, status);
}

function randomId() {
  return crypto.randomUUID();
}

function validName(value, maxLength = 36) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, maxLength);
}

async function parseBody(request) {
  const size = Number(request.headers.get("content-length") || 0);
  if (size > 8192) throw new GameRouteError(413, "BODY_TOO_LARGE", "Запрос слишком большой.");
  try {
    return await request.json();
  } catch {
    throw new GameRouteError(400, "INVALID_JSON", "Некорректный JSON.");
  }
}

function gameAddress(value) {
  const address = String(value || "").trim();
  const match = address.match(/^(\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d{1,5})$/i);
  if (!match) {
    throw new GameRouteError(400, "INVALID_SERVER_ADDRESS", "Укажи публичный адрес сервера в формате IP:PORT или domain:PORT.");
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new GameRouteError(400, "INVALID_SERVER_ADDRESS", "Порт должен быть от 1 до 65535.");
  }
  const host = match[1];
  if (!host.startsWith("[")) {
    const labels = host.split(".");
    const isIpv4 = labels.length === 4 && labels.every((part) => /^\d{1,3}$/.test(part));
    if (isIpv4) {
      const octets = labels.map(Number);
      if (octets.some((part) => part < 0 || part > 255) ||
          octets[0] === 0 || octets[0] === 10 || octets[0] === 127 ||
          octets[0] >= 224 || (octets[0] === 169 && octets[1] === 254) ||
          (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
          (octets[0] === 192 && octets[1] === 168)) {
        throw new GameRouteError(400, "INVALID_SERVER_ADDRESS", "Укажи публичный IPv4-адрес, доступный обоим игрокам.");
      }
    } else if (host.length > 253 || labels.length < 2 || host === "localhost" || host.endsWith(".local") || host.startsWith(".") || host.endsWith(".") ||
        !labels.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) {
      throw new GameRouteError(400, "INVALID_SERVER_ADDRESS", "Некорректный публичный IP или домен.");
    }
  } else {
    const ipv6 = host.slice(1, -1).toLowerCase();
    if (ipv6 === "::1" || ipv6 === "::" || ipv6.startsWith("fc") ||
        ipv6.startsWith("fd") || ipv6.startsWith("fe80:")) {
      throw new GameRouteError(400, "INVALID_SERVER_ADDRESS", "Укажи публичный IPv6-адрес, доступный обоим игрокам.");
    }
  }
  return host.toLowerCase() + ":" + port;
}

async function expireGameLobbies(env) {
  await env.DB.prepare(
    "UPDATE game_lobbies SET status = 'expired' WHERE " + ACTIVE_GAME_LOBBIES + " AND expires_at <= ?"
  ).bind(Date.now()).run();
}

async function gameLobbyById(env, id, viewerId = null) {
  const lobby = await env.DB.prepare(
    "SELECT l.id, l.game_id AS gameId, l.format, l.title, l.host_id AS hostId, l.host_name AS hostName, l.player_limit AS playerLimit, l.team_size AS teamSize, l.status, l.created_at AS createdAt, l.expires_at AS expiresAt, l.room_code AS roomCode, l.room_password AS roomPassword, l.server_address AS serverAddress, l.room_note AS roomNote FROM game_lobbies l WHERE l.id = ?"
  ).bind(id).first();
  if (!lobby) return null;

  const playersResult = await env.DB.prepare(
    "SELECT p.player_id AS id, p.nickname AS name, p.team, p.joined_at AS joinedAt, s.avatar_url AS avatarUrl FROM game_lobby_players p LEFT JOIN sessions s ON s.id = p.player_id WHERE p.lobby_id = ? ORDER BY p.joined_at ASC"
  ).bind(id).all();
  lobby.players = playersResult.results || [];

  const game = GAME_BY_ID.get(lobby.gameId);
  const isParticipant = Boolean(viewerId) &&
    (lobby.hostId === viewerId || lobby.players.some((player) => player.id === viewerId));
  lobby.isHost = Boolean(viewerId) && lobby.hostId === viewerId;
  lobby.isParticipant = isParticipant;
  lobby.roomReady = game?.roomType === "server"
    ? Boolean(lobby.serverAddress)
    : Boolean(lobby.roomCode || lobby.roomNote);

  if (isParticipant) {
    lobby.room = {
      code: lobby.roomCode,
      password: lobby.roomPassword,
      serverAddress: lobby.serverAddress,
      note: lobby.roomNote
    };
  }
  delete lobby.roomCode;
  delete lobby.roomPassword;
  delete lobby.serverAddress;
  delete lobby.roomNote;
  return lobby;
}

async function listGameLobbies(env, viewerId, gameFilter) {
  await expireGameLobbies(env);
  const gameId = String(gameFilter || "").trim();
  if (gameId && !GAME_BY_ID.has(gameId)) {
    throw new GameRouteError(400, "INVALID_GAME", "Неизвестная дисциплина.");
  }
  const filterSql = gameId ? " AND game_id = ?" : "";
  const lobbyQuery = "SELECT id, game_id AS gameId, format, title, host_id AS hostId, host_name AS hostName, player_limit AS playerLimit, team_size AS teamSize, status, created_at AS createdAt, expires_at AS expiresAt, room_code AS roomCode, room_password AS roomPassword, server_address AS serverAddress, room_note AS roomNote FROM game_lobbies WHERE " + ACTIVE_GAME_LOBBIES + " AND expires_at > ?" + filterSql + " ORDER BY created_at DESC LIMIT 100";
  const playersQuery = "SELECT p.lobby_id AS lobbyId, p.player_id AS id, p.nickname AS name, p.team, p.joined_at AS joinedAt FROM game_lobby_players p JOIN game_lobbies l ON l.id = p.lobby_id WHERE " + ACTIVE_GAME_LOBBIES + " AND l.expires_at > ?" + filterSql + " ORDER BY p.joined_at ASC";
  const lobbyResult = gameId
    ? await env.DB.prepare(lobbyQuery).bind(Date.now(), gameId).all()
    : await env.DB.prepare(lobbyQuery).bind(Date.now()).all();
  const lobbyRows = lobbyResult.results || [];
  if (!lobbyRows.length) return [];

  const playerResult = gameId
    ? await env.DB.prepare(playersQuery).bind(Date.now(), gameId).all()
    : await env.DB.prepare(playersQuery).bind(Date.now()).all();
  const playersByLobby = new Map(lobbyRows.map((row) => [row.id, []]));
  for (const player of playerResult.results || []) {
    const group = playersByLobby.get(player.lobbyId);
    if (group) group.push(player);
  }

  return lobbyRows.map((row) => {
    const game = GAME_BY_ID.get(row.gameId);
    const players = playersByLobby.get(row.id) || [];
    const isParticipant = Boolean(viewerId) &&
      (row.hostId === viewerId || players.some((player) => player.id === viewerId));
    const roomReady = game?.roomType === "server"
      ? Boolean(row.serverAddress)
      : Boolean(row.roomCode || row.roomNote);
    const lobby = {
      id: row.id,
      gameId: row.gameId,
      format: row.format,
      title: row.title,
      hostId: row.hostId,
      hostName: row.hostName,
      playerLimit: row.playerLimit,
      teamSize: row.teamSize,
      status: row.status,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      players,
      isHost: Boolean(viewerId) && row.hostId === viewerId,
      isParticipant,
      roomReady
    };
    if (isParticipant) {
      lobby.room = {
        code: row.roomCode,
        password: row.roomPassword,
        serverAddress: row.serverAddress,
        note: row.roomNote
      };
    }
    return lobby;
  });
}

async function createGameLobby(request, env, session) {
  const body = await parseBody(request);
  const gameId = String(body.gameId || body.game || "");
  const game = GAME_BY_ID.get(gameId);
  if (!game) throw new GameRouteError(400, "INVALID_GAME", "Выбери поддерживаемую игру.");
  const format = String(body.format || "");
  if (!game.formats.includes(format)) {
    throw new GameRouteError(400, "INVALID_FORMAT", "Этот формат пока не поддерживается для выбранной игры.");
  }
  if (game.requiresSteam && !session.steamId) {
    throw new GameRouteError(403, "STEAM_REQUIRED", "Для Counter-Strike 2 сначала войди через Steam.");
  }
  const spec = GAME_FORMATS[format];
  const id = randomId();
  const now = Date.now();
  const title = validName(body.title, 36);
  const expiresAt = now + 6 * 60 * 60 * 1000;

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO game_lobbies (id, game_id, format, title, host_id, host_name, player_limit, team_size, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)"
    ).bind(id, gameId, format, title, session.id, session.nickname, spec.players, spec.teamSize, now, expiresAt),
    env.DB.prepare(
      "INSERT INTO game_lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, session.id, session.nickname, "A", now)
  ]);

  return gameJson({ lobby: await gameLobbyById(env, id, session.id) }, 201);
}

async function joinGameLobby(request, env, session, id) {
  await expireGameLobbies(env);
  const lobby = await env.DB.prepare(
    "SELECT game_id AS gameId, format, host_id AS hostId, player_limit AS playerLimit, team_size AS teamSize, status FROM game_lobbies WHERE id = ? AND expires_at > ?"
  ).bind(id, Date.now()).first();
  if (!lobby) throw new GameRouteError(404, "LOBBY_NOT_FOUND", "Лобби не найдено или срок его действия истёк.");
  const game = GAME_BY_ID.get(lobby.gameId);
  if (game?.requiresSteam && !session.steamId) {
    throw new GameRouteError(403, "STEAM_REQUIRED", "Для Counter-Strike 2 сначала войди через Steam.");
  }
  if (lobby.status !== "open") throw new GameRouteError(409, "LOBBY_NOT_OPEN", "Состав уже собран или матч закрыт.");
  if (lobby.hostId === session.id) throw new GameRouteError(409, "ALREADY_HOST", "Ты уже создатель этого лобби.");

  const body = await parseBody(request);
  const team = body.team === "B" ? "B" : body.team === "A" ? "A" : "";
  if (!team) throw new GameRouteError(400, "INVALID_TEAM", "Выбери команду A или B.");

  try {
    await env.DB.prepare(
      "INSERT INTO game_lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, session.id, session.nickname, team, Date.now()).run();
  } catch (error) {
    const message = String(error?.message || error);
    if (message.includes("GAME_LOBBY_FULL")) throw new GameRouteError(409, "LOBBY_FULL", "В лобби больше нет свободных мест.");
    if (message.includes("GAME_TEAM_FULL")) throw new GameRouteError(409, "TEAM_FULL", "В этой команде больше нет свободных мест.");
    if (message.includes("UNIQUE constraint failed")) throw new GameRouteError(409, "ALREADY_JOINED", "Ты уже находишься в этом лобби.");
    throw error;
  }
  return gameJson({ lobby: await gameLobbyById(env, id, session.id) });
}

async function publishGameRoom(request, env, session, id) {
  const body = await parseBody(request);
  const lobby = await env.DB.prepare(
    "SELECT game_id AS gameId, status, host_id AS hostId, player_limit AS playerLimit FROM game_lobbies WHERE id = ? AND expires_at > ?"
  ).bind(id, Date.now()).first();
  if (!lobby) throw new GameRouteError(404, "LOBBY_NOT_FOUND", "Лобби не найдено.");
  if (lobby.hostId !== session.id) throw new GameRouteError(403, "NOT_HOST", "Только создатель лобби может опубликовать данные комнаты.");
  if (!["ready", "in_progress"].includes(lobby.status)) {
    throw new GameRouteError(409, "ROSTER_NOT_READY", "Сначала дождись заполнения всех мест.");
  }

  const game = GAME_BY_ID.get(lobby.gameId);
  const roomPassword = String(body.password || "").trim().slice(0, 48);
  if (game.roomType === "server" && !/^[\p{L}\p{N}_.!@#$%^&*+-]*$/u.test(roomPassword)) {
    throw new GameRouteError(400, "INVALID_ROOM_PASSWORD", "Для серверного пароля используй буквы, цифры и символы _ . ! @ # $ % ^ & * + - без пробелов и разделителей команд.");
  }
  const roomNote = String(body.note || "").trim().replace(/\s+/g, " ").slice(0, 160);
  let roomCode = "";
  let serverAddress = "";

  if (game.roomType === "server") {
    serverAddress = gameAddress(body.serverAddress);
    const occupied = await env.DB.prepare(
      "SELECT id FROM game_lobbies WHERE server_address = ? AND id != ? AND status = 'in_progress' AND expires_at > ? LIMIT 1"
    ).bind(serverAddress, id, Date.now()).first();
    if (occupied) {
      throw new GameRouteError(409, "SERVER_ALREADY_IN_MATCH", "Этот игровой сервер уже занят другим матчем в AimatcheZ.");
    }
  } else {
    roomCode = String(body.code || "").trim().replace(/\s+/g, " ").slice(0, 48);
    if (roomCode.length < 2 && !(lobby.gameId === "brawlstars" && roomNote.length >= 3)) {
      throw new GameRouteError(400, "ROOM_CODE_REQUIRED", "Укажи код комнаты или примечание о приглашении внутри игры.");
    }
  }

  try {
    await env.DB.prepare(
      "UPDATE game_lobbies SET room_code = ?, room_password = ?, server_address = ?, room_note = ?, status = 'in_progress' WHERE id = ? AND host_id = ?"
    ).bind(roomCode, roomPassword, serverAddress, roomNote, id, session.id).run();
  } catch (error) {
    const message = String(error?.message || error);
    if (message.includes("idx_game_lobbies_unique_active_server") ||
        message.includes("UNIQUE constraint failed: game_lobbies.server_address")) {
      throw new GameRouteError(409, "SERVER_ALREADY_IN_MATCH", "Этот игровой сервер уже занят другим матчем в AimatcheZ.");
    }
    throw error;
  }

  return gameJson({ lobby: await gameLobbyById(env, id, session.id) });
}

async function leaveGameLobby(env, session, id) {
  const lobby = await env.DB.prepare(
    "SELECT host_id AS hostId, status FROM game_lobbies WHERE id = ? AND " + ACTIVE_GAME_LOBBIES
  ).bind(id).first();
  if (!lobby) throw new GameRouteError(404, "LOBBY_NOT_FOUND", "Лобби не найдено или уже закрыто.");
  if (lobby.hostId === session.id) throw new GameRouteError(409, "HOST_MUST_CLOSE", "Создатель должен закрыть лобби.");
  if (lobby.status === "in_progress") throw new GameRouteError(409, "MATCH_IN_PROGRESS", "Во время матча нельзя покинуть состав. Попроси хоста закрыть лобби после игры.");
  const deleted = await env.DB.prepare(
    "DELETE FROM game_lobby_players WHERE lobby_id = ? AND player_id = ?"
  ).bind(id, session.id).run();
  if (!deleted.meta?.changes) throw new GameRouteError(404, "NOT_IN_LOBBY", "Ты не состоишь в этом лобби.");
  return gameJson({ ok: true, lobby: await gameLobbyById(env, id, session.id) });
}

async function closeGameLobby(env, session, id) {
  const result = await env.DB.prepare(
    "UPDATE game_lobbies SET status = 'closed' WHERE id = ? AND host_id = ? AND " + ACTIVE_GAME_LOBBIES
  ).bind(id, session.id).run();
  if (!result.meta?.changes) throw new GameRouteError(404, "LOBBY_NOT_FOUND", "Лобби не найдено или закрыть его нельзя.");
  return gameJson({ ok: true });
}

async function submitGameResult(request, env, session, id) {
  const body = await parseBody(request);
  const winnerTeam = body.winnerTeam === "A" || body.winnerTeam === "B" ? body.winnerTeam : "";
  if (!winnerTeam) throw new GameRouteError(400, "INVALID_WINNER", "Выбери победившую команду.");

  const lobby = await env.DB.prepare(
    "SELECT id, game_id AS gameId, format, player_limit AS playerLimit, status FROM game_lobbies WHERE id = ?"
  ).bind(id).first();
  if (!lobby || lobby.status !== "in_progress") {
    throw new GameRouteError(409, "MATCH_NOT_STARTED", "Сначала создай комнату в игре и опубликуй её данные в лобби.");
  }
  const participant = await env.DB.prepare(
    "SELECT team FROM game_lobby_players WHERE lobby_id = ? AND player_id = ?"
  ).bind(id, session.id).first();
  if (!participant) throw new GameRouteError(403, "NOT_MATCH_PLAYER", "Результат могут подтверждать только участники матча.");

  await env.DB.prepare(
    "INSERT OR IGNORE INTO game_lobby_results (lobby_id, status, created_at) VALUES (?, 'pending', ?)"
  ).bind(id, Date.now()).run();
  await env.DB.prepare(
    "INSERT INTO game_lobby_result_votes (lobby_id, player_id, winner_team, voted_at) VALUES (?, ?, ?, ?) ON CONFLICT(lobby_id, player_id) DO UPDATE SET winner_team = excluded.winner_team, voted_at = excluded.voted_at"
  ).bind(id, session.id, winnerTeam, Date.now()).run();

  const votes = await env.DB.prepare(
    "SELECT winner_team AS winnerTeam, COUNT(*) AS amount FROM game_lobby_result_votes WHERE lobby_id = ? GROUP BY winner_team"
  ).bind(id).all();
  const groups = votes.results || [];
  const totalVotes = groups.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  if (groups.length > 1) {
    await env.DB.prepare(
      "UPDATE game_lobby_results SET status = 'disputed' WHERE lobby_id = ? AND status IN ('pending', 'disputed')"
    ).bind(id).run();
    return gameJson({ status: "disputed", votes: totalVotes, required: lobby.playerLimit, message: "Игроки указали разные результаты. Измени свой голос, чтобы разрешить спор; рейтинг пока не обновлён." }, 409);
  }
  await env.DB.prepare(
    "UPDATE game_lobby_results SET status = 'pending' WHERE lobby_id = ? AND status = 'disputed'"
  ).bind(id).run();
  if (totalVotes < lobby.playerLimit) {
    return gameJson({ status: "pending", votes: totalVotes, required: lobby.playerLimit });
  }

  const claim = await env.DB.prepare(
    "UPDATE game_lobby_results SET status = 'settling' WHERE lobby_id = ? AND status = 'pending'"
  ).bind(id).run();
  if (claim.meta?.changes) {
    const rosterResult = await env.DB.prepare(
      "SELECT p.player_id AS playerId, p.team, COALESCE(r.rating, 1000) AS rating FROM game_lobby_players p LEFT JOIN game_ratings r ON r.player_id = p.player_id AND r.game_id = ? AND r.format = ? WHERE p.lobby_id = ?"
    ).bind(lobby.gameId, lobby.format, id).all();
    const roster = rosterResult.results || [];
    if (roster.length !== lobby.playerLimit) {
      await env.DB.prepare("UPDATE game_lobby_results SET status = 'disputed' WHERE lobby_id = ?").bind(id).run();
      throw new GameRouteError(409, "ROSTER_CHANGED", "Состав матча изменился. Рейтинг не обновлён.");
    }
    const teamA = roster.filter((item) => item.team === "A");
    const teamB = roster.filter((item) => item.team === "B");
    if (teamA.length !== lobby.playerLimit / 2 || teamB.length !== lobby.playerLimit / 2) {
      await env.DB.prepare("UPDATE game_lobby_results SET status = 'disputed' WHERE lobby_id = ?").bind(id).run();
      throw new GameRouteError(409, "INVALID_TEAMS", "В командах должен быть полный состав.");
    }
    const averageA = teamA.reduce((sum, item) => sum + Number(item.rating || 1000), 0) / teamA.length;
    const averageB = teamB.reduce((sum, item) => sum + Number(item.rating || 1000), 0) / teamB.length;
    const expectedA = 1 / (1 + Math.pow(10, (averageB - averageA) / 400));
    const deltaA = Math.round(32 * ((winnerTeam === "A" ? 1 : 0) - expectedA));
    const now = Date.now();
    const updates = roster.map((player) => {
      const delta = player.team === "A" ? deltaA : -deltaA;
      const won = player.team === winnerTeam;
      return env.DB.prepare(
        "INSERT INTO game_ratings (player_id, game_id, format, rating, wins, losses, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, game_id, format) DO UPDATE SET rating = MAX(0, game_ratings.rating + ?), wins = game_ratings.wins + ?, losses = game_ratings.losses + ?, updated_at = excluded.updated_at"
      ).bind(player.playerId, lobby.gameId, lobby.format, 1000 + delta, won ? 1 : 0, won ? 0 : 1, now, delta, won ? 1 : 0, won ? 0 : 1);
    });
    updates.push(env.DB.prepare(
      "UPDATE game_lobby_results SET winner_team = ?, status = 'confirmed', resolved_at = ? WHERE lobby_id = ? AND status = 'settling'"
    ).bind(winnerTeam, now, id));
    updates.push(env.DB.prepare(
      "UPDATE game_lobbies SET status = 'closed' WHERE id = ? AND status = 'in_progress'"
    ).bind(id));
    await env.DB.batch(updates);
  }

  const finalResult = await env.DB.prepare(
    "SELECT status, winner_team AS winnerTeam FROM game_lobby_results WHERE lobby_id = ?"
  ).bind(id).first();
  return gameJson({
    status: finalResult?.status || "pending",
    winnerTeam: finalResult?.winnerTeam || null,
    votes: totalVotes,
    required: lobby.playerLimit,
    ratingApplied: finalResult?.status === "confirmed"
  });
}

async function gameLeaderboard(env, request) {
  const url = new URL(request.url);
  const game = String(url.searchParams.get("game") || "");
  const format = String(url.searchParams.get("format") || "1v1");
  if (!GAME_BY_ID.has(game)) throw new GameRouteError(400, "INVALID_GAME", "Неизвестная дисциплина.");
  if (!GAME_BY_ID.get(game).formats.includes(format)) throw new GameRouteError(400, "INVALID_FORMAT", "Неверный формат ладдера.");
  const result = await env.DB.prepare(
    "SELECT s.id, s.nickname, s.avatar_url AS avatarUrl, r.rating, r.wins, r.losses FROM game_ratings r JOIN sessions s ON s.id = r.player_id WHERE r.game_id = ? AND r.format = ? ORDER BY r.rating DESC, r.wins DESC LIMIT 50"
  ).bind(game, format).all();
  return gameJson({ game, format, players: result.results || [] });
}

export async function handleGameRoutes(context) {
  const { request, env, path, method, optionalSession, requireSession } = context;
  const lobbyRoute = path.match(/^\/api\/game-lobbies\/([0-9a-f-]+)\/(join|room|leave|close|result)$/i);
  const isRoute = path === "/api/game-catalog" || path === "/api/game-lobbies" ||
    path === "/api/game-ladder" || Boolean(lobbyRoute);
  if (!isRoute) return null;

  try {
    if (path === "/api/game-catalog" && method === "GET") {
      return gameJson({ games: GAME_CATALOG });
    }
    if (path === "/api/game-lobbies" && method === "GET") {
      const viewer = await optionalSession(request, env);
      const url = new URL(request.url);
      const lobbies = await listGameLobbies(env, viewer?.id || null, url.searchParams.get("game"));
      return gameJson({ lobbies });
    }
    if (path === "/api/game-ladder" && method === "GET") {
      return await gameLeaderboard(env, request);
    }
    if (path === "/api/game-lobbies" && method === "POST") {
      const session = await requireSession(request, env);
      return await createGameLobby(request, env, session);
    }
    if (lobbyRoute && method === "POST") {
      const session = await requireSession(request, env);
      const id = lobbyRoute[1];
      switch (lobbyRoute[2].toLowerCase()) {
        case "join": return await joinGameLobby(request, env, session, id);
        case "room": return await publishGameRoom(request, env, session, id);
        case "leave": return await leaveGameLobby(env, session, id);
        case "close": return await closeGameLobby(env, session, id);
        case "result": return await submitGameResult(request, env, session, id);
        default: break;
      }
    }
    return gameError(405, "METHOD_NOT_ALLOWED", "Метод не поддерживается для этого маршрута.");
  } catch (error) {
    if (error instanceof GameRouteError) return gameError(error.status, error.code, error.message);
    if (error?.status && error?.message) return gameError(error.status, error.code || "REQUEST_FAILED", error.message);
    return gameError(500, "GAME_MATCHMAKING_ERROR", "Не удалось обработать игровой матч. Попробуй ещё раз.");
  }
}

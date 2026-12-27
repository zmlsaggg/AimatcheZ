(() => {
  "use strict";

  const API_BASE = String(window.AIMATCHEZ_API_URL || "").trim().replace(/\/+$/, "");
  const TOKEN_KEY = "aimatchez.session.token.v1";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = {
    catalog: [],
    games: new Map(),
    lobbies: [],
    filter: "all",
    selectedGame: "standoff2",
    currentJoinId: null,
    currentRoomId: null,
    sessionReady: false,
    inviteHandled: false
  };

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);

  async function api(path, options = {}) {
    if (!API_BASE) throw new Error("Адрес Cloudflare Worker не задан в config.js.");
    const headers = { "content-type": "application/json", ...(options.headers || {}) };
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) headers.authorization = "Bearer " + token;
    const response = await fetch(API_BASE + path, {
      method: options.method || "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store"
    });
    let payload = {};
    try { payload = await response.json(); } catch { /* The API may return an empty response. */ }
    if (!response.ok) {
      const error = new Error(payload.message || payload.error || "Ошибка API (" + response.status + ").");
      error.status = response.status;
      error.code = payload.error;
      throw error;
    }
    return payload;
  }

  async function waitForSession() {
    for (let attempt = 0; attempt < 180; attempt += 1) {
      if (localStorage.getItem(TOKEN_KEY) && window.AIMATCHEZ_SESSION_READY) {
        state.sessionReady = true;
        return true;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    return false;
  }

  function showToast(message, type = "success") {
    const region = $("#toast-region");
    if (!region) return;
    const node = document.createElement("div");
    node.className = "toast" + (type === "error" ? " toast-error" : "");
    node.textContent = message;
    region.append(node);
    window.setTimeout(() => node.remove(), 3900);
  }

  function openGameModal(id) {
    const backdrop = $("#modal-backdrop");
    if (!backdrop) return;
    $$(".modal", backdrop).forEach((modal) => { modal.hidden = modal.id !== id; });
    backdrop.hidden = false;
    document.body.style.overflow = "hidden";
    const first = $("#" + id + " input, #" + id + " select");
    window.setTimeout(() => first?.focus(), 35);
  }

  function closeGameModal() {
    const backdrop = $("#modal-backdrop");
    if (!backdrop) return;
    backdrop.hidden = true;
    $$(".modal", backdrop).forEach((modal) => { modal.hidden = true; });
    document.body.style.overflow = "";
    state.currentJoinId = null;
    state.currentRoomId = null;
  }

  function setError(id, message) {
    const node = $("#" + id);
    if (!node) return;
    node.textContent = message;
    node.hidden = !message;
  }

  function updateCreateGameForm() {
    const game = state.games.get($("#game-select")?.value);
    if (!game) return;
    const format = $("#game-format");
    format.innerHTML = game.formats.map((value) =>
      '<option value="' + escapeHtml(value) + '">' + escapeHtml(value) + "</option>"
    ).join("");
    $("#game-create-instructions").textContent = game.instructions;
    $("#game-create-type").textContent = game.roomLabel;
    $("#game-create-platform").textContent = game.platform;
    $("#game-create-warning").textContent = game.id === "cs2"
      ? "CS2 требует Steam и работающий снаружи Dedicated Server. AimatcheZ пока не запускает его на компьютере хоста автоматически."
      : game.roomType === "server"
        ? "Для этой дисциплины укажи адрес собственного или уже работающего игрового сервера после заполнения лобби."
        : "AimatcheZ управляет составом и приглашением. Саму приватную комнату нужно создать внутри игры.";
    $("#game-create-warning").hidden = false;
  }

  function openCreateGame(gameId) {
    if (!state.sessionReady) {
      showToast("Профиль ещё загружается. Попробуй через секунду.", "error");
      return;
    }
    const game = state.games.get(gameId);
    if (!game) return;
    if (game.requiresSteam && !window.localStorage.getItem(TOKEN_KEY)) {
      showToast("Для CS2 сначала войди через Steam.", "error");
      return;
    }
    if (game.requiresSteam && !document.querySelector("#profile-steam-login")?.hidden) {
      showToast("Для CS2 необходимо подключить Steam в профиле.", "error");
      document.querySelector("#profile-button")?.click();
      return;
    }
    state.selectedGame = gameId;
    $("#game-create-form").reset();
    $("#game-select").value = gameId;
    $("#game-lobby-title").value = "";
    setError("game-create-error", "");
    updateCreateGameForm();
    openGameModal("game-create-modal");
  }

  function lobbyStatus(lobby) {
    if (lobby.status === "in_progress") return "КОМНАТА СОЗДАНА";
    if (lobby.status === "ready") return "СОСТАВ СОБРАН";
    return "ИЩУТ ИГРОКОВ";
  }

  function playerMarkup(player) {
    const initial = String(player.name || "?").trim().charAt(0).toLocaleUpperCase("ru-RU") || "?";
    return '<span class="game-player-chip" title="' + escapeHtml(player.name) + '">' +
      '<i>' + escapeHtml(initial) + "</i><span>" + escapeHtml(player.name) + "</span>" +
      '<small>TEAM ' + escapeHtml(player.team) + "</small></span>";
  }

  function roomMarkup(lobby, game) {
    if (!lobby.isParticipant || !lobby.roomReady || !lobby.room) return "";
    const room = lobby.room;
    if (game.roomType === "server") {
      const address = String(room.serverAddress || "");
      const password = String(room.password || "");
      const command = "connect " + address + (password ? "; password " + password : "");
      const steamLink = "steam://connect/" + address + (password ? "/" + encodeURIComponent(password) : "");
      return '<div class="game-room-published"><div class="game-room-kicker">SERVER CONNECT</div>' +
        '<b>' + escapeHtml(address) + "</b>" +
        (password ? '<small>Пароль: ' + escapeHtml(password) + "</small>" : "") +
        (room.note ? '<p>' + escapeHtml(room.note) + "</p>" : "") +
        '<div class="game-room-actions"><a class="button button-primary" href="' + escapeHtml(steamLink) + '">Подключиться <span>↗</span></a>' +
        '<button type="button" class="button button-secondary" data-game-copy="' + escapeHtml(command) + '">Копировать команду</button></div></div>';
    }
    const roomCode = String(room.code || "");
    return '<div class="game-room-published"><div class="game-room-kicker">' + escapeHtml(game.roomLabel) + "</div>" +
      (roomCode ? '<b class="game-room-code">' + escapeHtml(roomCode) + "</b>" : '<b>Приглашение готово</b>') +
      (room.password ? '<small>Пароль: ' + escapeHtml(room.password) + "</small>" : "") +
      (room.note ? '<p>' + escapeHtml(room.note) + "</p>" : "") +
      (roomCode ? '<button type="button" class="button button-secondary" data-game-copy="' + escapeHtml(roomCode) + '">Копировать код комнаты</button>' : "") +
      "</div>";
  }

  function renderGameLobby(lobby) {
    const game = state.games.get(lobby.gameId);
    if (!game) return "";
    const isHost = Boolean(lobby.isHost);
    const isMember = Boolean(lobby.isParticipant);
    const filled = lobby.players.length;
    const full = filled >= lobby.playerLimit;
    const players = lobby.players.map(playerMarkup).join("");
    const roomNote = lobby.roomReady
      ? isMember ? "" : '<p class="game-room-private">Данные комнаты видны только участникам.</p>'
      : lobby.status === "ready"
        ? '<p class="game-room-private">Состав собран. Хосту осталось создать комнату в игре и опубликовать данные.</p>'
        : "";
    let actions = "";
    if (!isMember && lobby.status === "open") {
      actions = '<button type="button" class="button button-primary" data-game-join="' + escapeHtml(lobby.id) + '">Войти в матч <span>↗</span></button>';
    } else if (isHost) {
      if (full || lobby.status === "in_progress") {
        actions += '<button type="button" class="button button-secondary" data-game-room="' + escapeHtml(lobby.id) + '">' +
          (lobby.roomReady ? "Изменить данные комнаты" : game.roomType === "server" ? "Добавить адрес сервера" : "Опубликовать код комнаты") + "</button>";
      }
      actions += '<button type="button" class="game-text-action" data-game-close="' + escapeHtml(lobby.id) + '">Закрыть лобби</button>';
    } else if (isMember && lobby.status !== "in_progress") {
      actions = '<button type="button" class="button button-secondary" data-game-leave="' + escapeHtml(lobby.id) + '">Покинуть</button>';
    }
    if (isMember) {
      actions += '<button type="button" class="game-text-action" data-game-invite="' + escapeHtml(lobby.id) + '">Скопировать приглашение</button>';
    }
    let resultActions = "";
    if (isMember && lobby.status === "in_progress") {
      resultActions = '<div class="game-result-actions"><span>После игры все участники подтверждают победителя:</span>' +
        '<button type="button" data-game-result="A" data-lobby="' + escapeHtml(lobby.id) + '">Победа Team A</button>' +
        '<button type="button" data-game-result="B" data-lobby="' + escapeHtml(lobby.id) + '">Победа Team B</button></div>';
    }
    return '<article class="game-lobby-card">' +
      '<div class="game-lobby-top"><span class="game-lobby-short">' + escapeHtml(game.short) + "</span>" +
      '<span class="game-lobby-name">' + escapeHtml(game.name) + " · " + escapeHtml(lobby.format) + '</span>' +
      '<span class="game-lobby-status">' + lobbyStatus(lobby) + "</span></div>" +
      '<h3>' + escapeHtml(lobby.title || game.name + " " + lobby.format) + "</h3>" +
      '<div class="game-lobby-meta"><span>Хост: ' + escapeHtml(lobby.hostName) + "</span><span>" + filled + " / " + lobby.playerLimit + " игроков</span></div>" +
      '<div class="game-player-list">' + players + "</div>" +
      roomMarkup(lobby, game) + roomNote + resultActions +
      '<div class="game-lobby-actions">' + actions + "</div>" +
      "</article>";
  }

  function renderGameLobbies() {
    const grid = $("#game-lobby-grid");
    if (!grid) return;
    const visible = state.lobbies.filter((lobby) => state.filter === "all" || lobby.gameId === state.filter);
    $$("#game-filter [data-game-filter]").forEach((button) => {
      button.classList.toggle("active", button.dataset.gameFilter === state.filter);
    });
    $("#game-lobby-count").textContent = String(visible.length);
    if (!visible.length) {
      grid.innerHTML = '<div class="game-empty"><span>NO ACTIVE MATCHES</span><b>Пока нет открытых матчей.</b><p>Выбери дисциплину выше и создай первое лобби.</p></div>';
      return;
    }
    grid.innerHTML = visible.map(renderGameLobby).join("");
  }

  let refreshingGameLobbies = false;

  async function refreshGameLobbies() {
    if (!API_BASE || document.visibilityState === "hidden" || refreshingGameLobbies) return;
    refreshingGameLobbies = true;
    try {
      const response = await api("/api/game-lobbies");
      state.lobbies = Array.isArray(response.lobbies) ? response.lobbies : [];
      renderGameLobbies();
      handleGameInvite();
    } catch (error) {
      const grid = $("#game-lobby-grid");
      if (grid && !state.lobbies.length) {
        grid.innerHTML = '<div class="game-empty"><span>API UNAVAILABLE</span><b>Не удалось загрузить матчи.</b><p>' + escapeHtml(error.message) + "</p></div>";
      }
    } finally {
      refreshingGameLobbies = false;
    }
  }

  function handleGameInvite() {
    if (state.inviteHandled || !state.sessionReady) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get("gameJoin");
    if (!id || !state.lobbies.some((lobby) => lobby.id === id)) return;
    state.inviteHandled = true;
    url.searchParams.delete("gameJoin");
    history.replaceState(null, document.title, url.pathname + url.search + url.hash);
    showGameJoinModal(id);
  }

  function showGameJoinModal(id) {
    const lobby = state.lobbies.find((item) => item.id === id);
    if (!lobby || lobby.status !== "open" || lobby.isParticipant) return;
    const game = state.games.get(lobby.gameId);
    if (game?.requiresSteam && !$("#profile-steam-login")?.hidden) {
      showToast("Для CS2 сначала подключи Steam.", "error");
      $("#profile-button")?.click();
      return;
    }
    const countA = lobby.players.filter((player) => player.team === "A").length;
    const countB = lobby.players.filter((player) => player.team === "B").length;
    const freeA = lobby.teamSize - countA;
    const freeB = lobby.teamSize - countB;
    $("#game-join-summary").innerHTML = "<b>" + escapeHtml(lobby.title || game.name + " " + lobby.format) + "</b>" +
      "<span>" + escapeHtml(game.name) + " · " + escapeHtml(lobby.format) + " · " + lobby.players.length + "/" + lobby.playerLimit + " игроков</span>";
    $("#game-join-team").innerHTML = (freeA > 0 ? '<option value="A">Team A · свободно ' + freeA + "</option>" : "") +
      (freeB > 0 ? '<option value="B">Team B · свободно ' + freeB + "</option>" : "");
    if (!$("#game-join-team").options.length) return;
    state.currentJoinId = id;
    setError("game-join-error", "");
    openGameModal("game-join-modal");
  }

  async function createGameLobby(event) {
    event.preventDefault();
    setError("game-create-error", "");
    const submit = $("#game-create-form button[type=submit]");
    submit.disabled = true;
    try {
      const payload = await api("/api/game-lobbies", {
        method: "POST",
        body: {
          gameId: $("#game-select").value,
          format: $("#game-format").value,
          title: $("#game-lobby-title").value.trim()
        }
      });
      closeGameModal();
      await refreshGameLobbies();
      $("#games").scrollIntoView({ behavior: "smooth", block: "start" });
      showToast("Лобби создано. Поделись приглашением с соперником.");
    } catch (error) {
      setError("game-create-error", error.message);
    } finally {
      submit.disabled = false;
    }
  }

  async function joinGameLobby(event) {
    event.preventDefault();
    setError("game-join-error", "");
    if (!state.currentJoinId) return;
    const submit = $("#game-join-form button[type=submit]");
    submit.disabled = true;
    try {
      await api("/api/game-lobbies/" + encodeURIComponent(state.currentJoinId) + "/join", {
        method: "POST",
        body: { team: $("#game-join-team").value }
      });
      closeGameModal();
      await refreshGameLobbies();
      showToast("Ты занял место в матче.");
    } catch (error) {
      setError("game-join-error", error.message);
    } finally {
      submit.disabled = false;
    }
  }

  function openRoomEditor(id) {
    const lobby = state.lobbies.find((item) => item.id === id);
    if (!lobby || !lobby.isHost) return;
    const game = state.games.get(lobby.gameId);
    if (!game) return;
    if (!["ready", "in_progress"].includes(lobby.status)) {
      showToast("Сначала дождись заполнения состава.", "error");
      return;
    }
    state.currentRoomId = id;
    $("#game-room-title").textContent = "КОМНАТА · " + game.name.toUpperCase();
    $("#game-room-instructions").textContent = game.instructions;
    $("#game-room-code-fields").hidden = game.roomType !== "code";
    $("#game-room-server-fields").hidden = game.roomType !== "server";
    $("#game-room-code-label").innerHTML = game.id === "brawlstars"
      ? 'КОД TEAM UP <small>НЕОБЯЗАТЕЛЬНО · FRIENDLY BATTLE ПРИГЛАШАЕТ ЧЕРЕЗ ДРУЗЕЙ/КЛУБ</small>'
      : "КОД / ID КОМНАТЫ";
    $("#game-room-code").placeholder = game.id === "brawlstars" ? "Необязательно: код Team Up, если используете его" : "Код из игры";
    $("#game-room-note-label").innerHTML = game.id === "brawlstars"
      ? 'ПРИГЛАШЕНИЯ FRIENDLY BATTLE <small>ОБЯЗАТЕЛЬНО · КОМУ ОТПРАВЛЕНЫ</small>'
      : 'ПРИМЕЧАНИЕ ДЛЯ УЧАСТНИКОВ <small>НЕОБЯЗАТЕЛЬНО</small>';
    $("#game-room-note").required = game.id === "brawlstars";
    $("#game-room-note").placeholder = game.id === "brawlstars"
      ? "Например: пригласил Player123 и Player456 через список друзей"
      : "Например: создал Friendly Battle, отправил приглашения";
    $("#game-room-code").value = lobby.room?.code || "";
    $("#game-room-password").value = lobby.room?.password || "";
    $("#game-room-server-address").value = lobby.room?.serverAddress || "";
    $("#game-room-note").value = lobby.room?.note || "";
    setError("game-room-error", "");
    openGameModal("game-room-modal");
  }

  async function publishGameRoom(event) {
    event.preventDefault();
    setError("game-room-error", "");
    if (!state.currentRoomId) return;
    const submit = $("#game-room-form button[type=submit]");
    submit.disabled = true;
    try {
      const game = state.games.get(state.lobbies.find((item) => item.id === state.currentRoomId)?.gameId);
      const body = {
        password: $("#game-room-password").value.trim(),
        note: $("#game-room-note").value.trim()
      };
      if (game?.roomType === "server") body.serverAddress = $("#game-room-server-address").value.trim();
      else body.code = $("#game-room-code").value.trim();
      await api("/api/game-lobbies/" + encodeURIComponent(state.currentRoomId) + "/room", {
        method: "POST", body
      });
      closeGameModal();
      await refreshGameLobbies();
      showToast("Данные комнаты опубликованы только для участников.");
    } catch (error) {
      setError("game-room-error", error.message);
    } finally {
      submit.disabled = false;
    }
  }

  async function performLobbyAction(id, action, body = {}) {
    try {
      const response = await api("/api/game-lobbies/" + encodeURIComponent(id) + "/" + action, {
        method: "POST", body
      });
      await refreshGameLobbies();
      if (action === "close") showToast("Лобби закрыто.");
      else if (action === "leave") showToast("Ты покинул матч.");
      else if (action === "result") {
        if (response.status === "confirmed") showToast("Все игроки подтвердили результат. Рейтинг обновлён.");
        else showToast("Результат принят: " + response.votes + "/" + response.required + ". Ждём остальных.");
        refreshGameLeaderboard();
      }
    } catch (error) {
      showToast(error.message, "error");
      await refreshGameLobbies();
    }
  }

  async function refreshGameLeaderboard() {
    const gameId = $("#game-ladder-game")?.value;
    const format = $("#game-ladder-format")?.value;
    const list = $("#game-ladder-list");
    if (!gameId || !format || !list) return;
    list.innerHTML = '<div class="game-empty"><span>LOADING</span><b>Загружаем рейтинг…</b></div>';
    try {
      const result = await api("/api/game-ladder?game=" + encodeURIComponent(gameId) + "&format=" + encodeURIComponent(format));
      const players = Array.isArray(result.players) ? result.players : [];
      list.innerHTML = players.length ? players.map((player, index) =>
        '<article class="game-ladder-row"><span class="game-ladder-rank">' + String(index + 1).padStart(2, "0") + "</span>" +
        '<span class="game-ladder-player">' + escapeHtml(player.nickname || "Игрок") + "</span>" +
        '<span class="game-ladder-record">' + Number(player.wins || 0) + "W · " + Number(player.losses || 0) + "L</span>" +
        '<b class="game-ladder-rating">' + Number(player.rating || 1000).toLocaleString("ru-RU") + "</b></article>"
      ).join("") : '<div class="game-empty"><span>NO RESULTS</span><b>В этом ладдере пока нет результатов.</b><p>Рейтинг обновится после матча, подтверждённого всеми участниками.</p></div>';
    } catch (error) {
      list.innerHTML = '<div class="game-empty"><span>API ERROR</span><b>Рейтинг временно недоступен.</b><p>' + escapeHtml(error.message) + "</p></div>";
    }
  }

  function updateGameLadderFormats() {
    const game = state.games.get($("#game-ladder-game")?.value);
    const select = $("#game-ladder-format");
    if (!game || !select) return;
    const previous = select.value;
    select.innerHTML = game.formats.map((format) =>
      '<option value="' + escapeHtml(format) + '">' + escapeHtml(format) + "</option>"
    ).join("");
    select.value = game.formats.includes(previous) ? previous : game.formats[0];
    refreshGameLeaderboard();
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(String(text || ""));
      showToast(label || "Скопировано.");
    } catch {
      showToast("Не удалось скопировать. Разреши доступ к буферу обмена.", "error");
    }
  }

  function copyGameInvite(id) {
    const url = new URL(window.location.href);
    url.searchParams.set("gameJoin", id);
    copyText(url.href, "Ссылка на матч скопирована.");
  }

  async function initializeGames() {
    if (!API_BASE) {
      const grid = $("#game-lobby-grid");
      if (grid) grid.innerHTML = '<div class="game-empty"><span>API NOT CONFIGURED</span><b>Сначала подключи Worker в config.js.</b></div>';
      return;
    }
    await waitForSession();
    try {
      const catalog = await api("/api/game-catalog");
      state.catalog = Array.isArray(catalog.games) ? catalog.games : [];
      state.games = new Map(state.catalog.map((game) => [game.id, game]));
      $("#game-select").innerHTML = state.catalog.map((game) =>
        '<option value="' + escapeHtml(game.id) + '">' + escapeHtml(game.name) + "</option>"
      ).join("");
      updateCreateGameForm();
      $("#game-ladder-game").innerHTML = state.catalog.map((game) =>
        '<option value="' + escapeHtml(game.id) + '">' + escapeHtml(game.name) + "</option>"
      ).join("");
      updateGameLadderFormats();
      await refreshGameLobbies();
      window.setInterval(() => {
        if (document.visibilityState === "visible") refreshGameLobbies();
      }, 60000);
    } catch (error) {
      const grid = $("#game-lobby-grid");
      if (grid) grid.innerHTML = '<div class="game-empty"><span>API ERROR</span><b>Не удалось загрузить дисциплины.</b><p>' + escapeHtml(error.message) + "</p></div>";
    }
  }

  $("#game-card-grid")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-game-create]");
    if (button) openCreateGame(button.dataset.gameCreate);
  });

  $("#game-create-form")?.addEventListener("submit", createGameLobby);
  $("#game-select")?.addEventListener("change", updateCreateGameForm);
  $("#game-join-form")?.addEventListener("submit", joinGameLobby);
  $("#game-room-form")?.addEventListener("submit", publishGameRoom);
  $("#game-ladder-game")?.addEventListener("change", updateGameLadderFormats);
  $("#game-ladder-format")?.addEventListener("change", refreshGameLeaderboard);
  $("#game-filter")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-game-filter]");
    if (!button) return;
    state.filter = button.dataset.gameFilter;
    renderGameLobbies();
  });

  $("#game-lobby-grid")?.addEventListener("click", (event) => {
    const join = event.target.closest("[data-game-join]");
    const room = event.target.closest("[data-game-room]");
    const close = event.target.closest("[data-game-close]");
    const leave = event.target.closest("[data-game-leave]");
    const invite = event.target.closest("[data-game-invite]");
    const copy = event.target.closest("[data-game-copy]");
    const result = event.target.closest("[data-game-result]");
    if (join) showGameJoinModal(join.dataset.gameJoin);
    if (room) openRoomEditor(room.dataset.gameRoom);
    if (close) performLobbyAction(close.dataset.gameClose, "close");
    if (leave) performLobbyAction(leave.dataset.gameLeave, "leave");
    if (invite) copyGameInvite(invite.dataset.gameInvite);
    if (copy) copyText(copy.dataset.gameCopy, "Данные для подключения скопированы.");
    if (result) performLobbyAction(result.dataset.lobby, "result", { winnerTeam: result.dataset.gameResult });
  });

  $("#modal-backdrop")?.addEventListener("click", (event) => {
    if (event.target === $("#modal-backdrop") || event.target.closest("[data-close-modal]")) closeGameModal();
  });

  const gameNav = document.querySelector('.main-nav a[href="#games"]');
  gameNav?.addEventListener("click", () => {
    document.querySelector(".main-nav")?.classList.remove("open");
    $("#mobile-menu-button")?.setAttribute("aria-expanded", "false");
  });

  window.addEventListener("focus", refreshGameLobbies);
  initializeGames();
})();

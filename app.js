(() => {
  'use strict';

  const TOKEN_KEY = 'aimatchez.session.token.v1';
  const API_BASE = String(window.AIMATCHEZ_API_URL || '').trim().replace(/\/+$/, '');
  const POLL_INTERVAL = 60000;
  const FORMATS = {
    '1v1': { players: 2, perTeam: 1, slots: 2 },
    '2v2': { players: 4, perTeam: 2, slots: 4 }
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const state = { lobbies: [], session: null, online: false, filter: 'all', loading: false, supportAmount: 5, ladderFormat: '1v1', inviteHandled: false, serverProvider: 'community_pool', serverPool: { online: 0, freeSlots: 0, regions: [] } };
  let selectedFormat = '1v1';
  let currentJoinId = null;
  let capacityTimer = null;
  let pollTimer = null;
  let reconnectTimer = null;
  let refreshingLobbies = false;
  let refreshingServerPool = false;

  async function api(path, options = {}) {
    if (!API_BASE) throw new Error('Backend ещё не подключён. Укажи адрес Cloudflare Worker в config.js.');
    const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) headers.authorization = 'Bearer ' + token;
    const response = await fetch(API_BASE + path, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store'
    });
    let payload;
    try { payload = await response.json(); } catch { payload = {}; }
    if (!response.ok) {
      if (response.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        state.session = null;
        state.online = false;
        setConnection('offline');
      }
      const apiError = new Error(payload.message || payload.error || 'Ошибка API (' + response.status + ').');
      apiError.status = response.status;
      apiError.code = payload.error;
      throw apiError;
    }
    return payload;
  }

  function setConnection(status) {
    const label = $('#connection-state');
    const dot = $('.pulse-dot');
    const values = {
      connecting: 'CONNECTING',
      online: 'ONLINE',
      offline: API_BASE ? 'API OFFLINE' : 'API NOT SET'
    };
    if (label) label.textContent = values[status] || values.offline;
    if (dot) {
      dot.style.background = status === 'online' ? 'var(--lime)' : status === 'connecting' ? 'var(--orange)' : '#68746b';
      dot.style.boxShadow = status === 'online' ? '0 0 10px rgba(200,243,106,.55)' : 'none';
    }
    const title = $('#system-status-title');
    const note = $('#system-status-note');
    if (title) title.textContent = status === 'online' ? 'Матчмейкинг онлайн' : status === 'connecting' ? 'Подключение к матчмейкингу' : 'Backend не подключён';
    if (note) note.textContent = status === 'online' ? 'Общие лобби · Обновление каждые 15 сек.' : status === 'connecting' ? 'Подключение к общей базе данных' : 'Настрой API Worker, чтобы включить общие лобби';
  }

  function safeSteamAvatar(url) {
    if (!url) return '';
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();
      return parsed.protocol === 'https:' && (host.endsWith('steamstatic.com') || host.endsWith('akamaihd.net')) ? parsed.href : '';
    } catch { return ''; }
  }

  function avatarMarkup(url, initial, className = 'avatar') {
    const safeUrl = safeSteamAvatar(url);
    return '<span class="' + className + '">' + (safeUrl
      ? '<img src="' + escapeHtml(safeUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
      : escapeHtml(initial || '?')) + '</span>';
  }

  function updateProfileUI() {
    const user = state.session;
    window.AIMATCHEZ_SESSION_READY = Boolean(user);
    if (user) window.dispatchEvent(new Event("aimatcheZ:session-ready"));
    const nickname = user?.nickname || 'Нет профиля';
    $('#profile-name').textContent = nickname;
    const avatar = $('#profile-avatar');
    const safeUrl = safeSteamAvatar(user?.avatarUrl);
    avatar.innerHTML = safeUrl ? '<img src="' + escapeHtml(safeUrl) + '" alt="" referrerpolicy="no-referrer">' :
      escapeHtml(nickname.trim().charAt(0).toLocaleUpperCase('ru-RU') || '?');
    const linked = Boolean(user?.steamId);
    const topLogin = $('#steam-login-button');
    const profileLogin = $('#profile-steam-login');
    if (topLogin) topLogin.hidden = linked;
    if (profileLogin) profileLogin.hidden = linked;
    const accountStatus = $('#steam-account-status');
    if (accountStatus) accountStatus.textContent = linked ? 'Steam подключён · ' + nickname : 'Steam не подключён';
    $('#steam-status-dot')?.classList.toggle('connected', linked);
    const isSupporter = Boolean(user?.supporterSince);
    const badge = $('#profile-supporter-badge');
    const modalBadge = $('#supporter-status');
    if (badge) badge.hidden = !isSupporter;
    if (modalBadge) modalBadge.hidden = !isSupporter;
    const payButton = $('#supporter-pay');
    if (payButton) payButton.disabled = !linked;
    $('#rating-1v1') && ($('#rating-1v1').textContent = Number(user?.rating1v1 || 1000).toLocaleString('ru-RU'));
    $('#record-1v1') && ($('#record-1v1').textContent = (user?.wins1v1 || 0) + 'W · ' + (user?.losses1v1 || 0) + 'L');
    $('#rating-2v2') && ($('#rating-2v2').textContent = Number(user?.rating2v2 || 1000).toLocaleString('ru-RU'));
    $('#record-2v2') && ($('#record-2v2').textContent = (user?.wins2v2 || 0) + 'W · ' + (user?.losses2v2 || 0) + 'L');
    const paymentNote = $('#supporter-payment-note');
    if (paymentNote) paymentNote.textContent = isSupporter
      ? 'Ты уже Supporter. Спасибо за поддержку серверов!'
      : linked
        ? 'Добровольный взнос на аренду и поддержку игровых серверов. Значок выдаётся после подтверждения платежа.'
        : 'Войди через Steam, чтобы привязать поддержку к профилю.';
  }

  function timeAgo(timestamp) {
    const minutes = Math.max(0, Math.floor((Date.now() - Number(timestamp || Date.now())) / 60000));
    if (minutes < 1) return 'только что';
    if (minutes < 60) return minutes + ' мин. назад';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' ч. назад';
    return Math.floor(hours / 24) + ' дн. назад';
  }

  function toast(message, type = 'success') {
    const region = $('#toast-region');
    const node = document.createElement('div');
    node.className = 'toast' + (type === 'error' ? ' toast-error' : '');
    node.textContent = message;
    region.append(node);
    window.setTimeout(() => node.remove(), 3900);
  }

  function openModal(id) {
    const backdrop = $('#modal-backdrop');
    $$('.modal', backdrop).forEach((modal) => { modal.hidden = modal.id !== id; });
    backdrop.hidden = false;
    document.body.style.overflow = 'hidden';
    const firstField = $('#' + id + ' input, #' + id + ' select');
    window.setTimeout(() => firstField?.focus(), 40);
  }

  function closeModal() {
    $('#modal-backdrop').hidden = true;
    $$('.modal', $('#modal-backdrop')).forEach((modal) => { modal.hidden = true; });
    document.body.style.overflow = '';
    currentJoinId = null;
  }

  function showError(id, message) {
    const node = $('#' + id);
    node.textContent = message;
    node.hidden = false;
  }

  function clearError(id) {
    const node = $('#' + id);
    node.textContent = '';
    node.hidden = true;
  }

  function teamSlots(lobby, team) {
    const size = FORMATS[lobby.format].perTeam;
    const players = lobby.players.filter((player) => player.team === team);
    return Array.from({ length: size }, (_, index) => {
      const player = players[index];
      const isHost = player && player.id === lobby.hostId;
      if (!player) return '<span class="player-slot free-slot" aria-label="Свободно">+</span>';
      const initial = player.name.trim().charAt(0).toLocaleUpperCase('ru-RU') || '?';
      const image = safeSteamAvatar(player.avatarUrl);
      const supporterClass = player.supporterSince ? ' supporter-player-slot' : '';
      return '<span class="player-slot' + (isHost ? ' host-slot' : '') + supporterClass + '" title="' + escapeHtml(player.name) + '" aria-label="' + escapeHtml(player.name) + '">' +
        (image ? '<img src="' + escapeHtml(image) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : escapeHtml(initial)) + '</span>';
    }).join('');
  }

  function renderLobbyCard(lobby) {
    const format = FORMATS[lobby.format];
    if (!format) return '';
    const filled = lobby.players.length;
    const full = filled >= format.players || lobby.status === 'ready';
    const isHost = lobby.hostId === state.session?.id;
    const ownPlayer = lobby.players.some((player) => player.id === state.session?.id);
    const title = lobby.title || (lobby.format + ' · ' + lobby.map);
    const serverStarting = lobby.serverState === 'starting';
    const serverFailed = lobby.serverState === 'failed';
    const status = serverFailed
      ? 'СЕРВЕР НЕДОСТУПЕН'
      : serverStarting
        ? 'СЕРВЕР ЗАПУСКАЕТСЯ'
        : full ? 'СОСТАВ СОБРАН' : 'ИЩУТ ИГРОКОВ';
    const hostAvatar = avatarMarkup(lobby.hostAvatarUrl, lobby.hostName.trim().charAt(0).toLocaleUpperCase('ru-RU') || 'H');
    const hostSupporter = lobby.hostSupporterSince ? '<span class="supporter-mark" title="Поддерживает проект">★ SUPPORTER</span>' : '';
    const connectMarkup = full && ownPlayer && !serverStarting && !serverFailed
      ? '<div class="lobby-connect-actions"><a class="button button-primary" href="' + escapeHtml(lobby.connectUrl || ('steam://connect/' + lobby.serverAddress)) + '">Подключиться через Steam <span>↗</span></a><button type="button" class="copy-connect" data-copy-connect="' + escapeHtml(lobby.connectCommand || ('connect ' + lobby.serverAddress)) + '">Копировать connect</button></div>'
      : full && ownPlayer && serverStarting
        ? '<div class="match-result">Сервер запускается. Кнопка подключения появится автоматически.</div>'
        : full && ownPlayer && serverFailed
          ? '<div class="match-result disputed">Сервер не ответил. Хосту нужно проверить его панель.</div>'
          : '';
    const actionMarkup = full
      ? (ownPlayer
        ? serverStarting ? '<span class="match-ready-label">Состав собран · запускаем CS2</span>' : serverFailed ? '<span class="match-ready-label">Сервер требует проверки</span>' : '<span class="match-ready-label">Состав собран · сервер готов</span>'
        : '<button class="button button-secondary" type="button" disabled>Состав собран</button>')
      : isHost
        ? '<button class="button button-secondary" type="button" disabled>Ты хост</button>'
        : ownPlayer
          ? '<button class="button button-secondary" type="button" disabled>Ты в лобби</button>'
          : '<button class="button button-primary" type="button" data-join="' + escapeHtml(lobby.id) + '">Занять место <span>↗</span></button>';

    const inviteMarkup = ownPlayer && !full
      ? '<button type="button" data-copy-invite="' + escapeHtml(lobby.id) + '">Скопировать приглашение</button>'
      : '';
    const leaveMarkup = ownPlayer && !isHost
      ? '<div class="lobby-owner-actions"><button type="button" data-leave="' + escapeHtml(lobby.id) + '">Покинуть лобби</button></div>'
      : '';
    const ownerMarkup = isHost
      ? '<div class="lobby-owner-actions">' + inviteMarkup + '<button class="danger" type="button" data-cancel="' + escapeHtml(lobby.id) + '">' + (full ? 'Завершить матч и освободить сервер' : 'Закрыть лобби') + '</button></div>'
      : '';
    const matchResult = lobby.matchResult;
    const resultMarkup = full && ownPlayer
      ? matchResult?.status === 'confirmed'
        ? '<div class="match-result confirmed">Результат подтверждён: победила команда ' + escapeHtml(matchResult.winnerTeam) + '. ELO обновлён.</div>'
        : matchResult?.status === 'disputed'
          ? '<div class="match-result disputed">Результат оспорен. ELO не изменён.</div>'
          : '<div class="match-result-actions"><span>После игры каждый участник подтверждает победившую команду · ' + (matchResult?.votes || 0) + '/' + format.players + '</span><div><button type="button" data-result="' + escapeHtml(lobby.id) + '" data-winner="A">Победа A</button><button type="button" data-result="' + escapeHtml(lobby.id) + '" data-winner="B">Победа B</button></div></div>'
      : '';

    return '<article class="lobby-card" data-format="' + escapeHtml(lobby.format) + '">' +
      '<div class="lobby-card-top"><span class="format-badge" data-format="' + escapeHtml(lobby.format) + '">' + escapeHtml(lobby.format) + ' <span>·</span> ' + format.players + ' PLAYERS</span>' +
      '<span class="status-badge' + (full ? ' full' : '') + '"><i></i>' + status + '</span></div>' +
      '<h3>' + escapeHtml(title) + '</h3>' +
      '<div class="lobby-subline">' + escapeHtml(lobby.map) + ' <span>·</span> ' + escapeHtml(lobby.region) + '</div>' +
      '<div class="team-display"><div class="team-block"><div class="team-caption"><span>КОМАНДА A</span><b>' + lobby.players.filter((p) => p.team === 'A').length + '/' + format.perTeam + '</b></div><div class="player-slots">' + teamSlots(lobby, 'A') + '</div></div>' +
      '<div class="vs-mark">VS</div>' +
      '<div class="team-block"><div class="team-caption"><span>КОМАНДА B</span><b>' + lobby.players.filter((p) => p.team === 'B').length + '/' + format.perTeam + '</b></div><div class="player-slots">' + teamSlots(lobby, 'B') + '</div></div></div>' +
      '<div class="lobby-meta"><span><span class="meta-pin">⌖</span>' + escapeHtml(lobby.region) + '</span><span><b>' + (format.players - filled) + '</b> мест свободно</span></div>' +
      '<div class="lobby-meta"><span class="lobby-host">' + hostAvatar + 'Хост: <strong>' + escapeHtml(lobby.hostName) + '</strong>' + hostSupporter + '</span><span>' + timeAgo(lobby.createdAt) + '</span></div>' +
      '<div class="lobby-card-footer">' + actionMarkup + '</div>' + connectMarkup + resultMarkup + leaveMarkup + ownerMarkup + '</article>';
  }

  function render() {
    const lobbies = state.lobbies.filter((lobby) => Boolean(FORMATS[lobby.format]));
    const query = ($('#lobby-search')?.value || '').trim().toLocaleLowerCase('ru-RU');
    const filtered = lobbies.filter((lobby) => {
      const matchesFormat = state.filter === 'all' || lobby.format === state.filter;
      const searchable = [lobby.title, lobby.map, lobby.region, lobby.hostName, lobby.serverAddress, lobby.format].join(' ').toLocaleLowerCase('ru-RU');
      return matchesFormat && (!query || searchable.includes(query));
    });
    const sort = $('#sort-select')?.value || 'newest';
    filtered.sort((a, b) => sort === 'oldest' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt);
    const counts = {
      all: lobbies.length,
      '1v1': lobbies.filter((lobby) => lobby.format === '1v1').length,
      '2v2': lobbies.filter((lobby) => lobby.format === '2v2').length,
    };

    $('#count-all').textContent = counts.all;
    $('#count-1v1').textContent = counts['1v1'];
    $('#count-2v2').textContent = counts['2v2'];
    $('#visible-count').textContent = filtered.length;
    $('#stat-lobbies').textContent = lobbies.length;
    $('#stat-players').textContent = lobbies.reduce((sum, lobby) => sum + lobby.players.length, 0);
    $('#stat-servers').textContent = state.serverPool.online;
    $('#pool-online').textContent = state.serverPool.online;
    $('#pool-free-slots').textContent = state.serverPool.freeSlots;
    $('#pool-track-fill').style.width = Math.min(100, state.serverPool.online * 10) + '%';
    $('#pool-region-label').textContent = state.serverPool.regions.length
      ? state.serverPool.regions.map((item) => item.region + ' · ' + item.amount).join('  /  ')
      : 'Нет активных узлов';

    const grid = $('#lobby-grid');
    if (!filtered.length) {
      const isSearch = Boolean(query) || state.filter !== 'all';
      const offline = !API_BASE || !state.online;
      const heading = offline ? 'Матчмейкинг временно недоступен.' : isSearch ? 'Ничего не найдено.' : 'Пока нет лобби.';
      grid.innerHTML = '<div class="empty-state"><div class="empty-icon"><span></span><span></span><span></span><b>' + (offline ? '!' : isSearch ? '⌕' : '+') + '</b></div>' +
        '<h3>' + heading + '</h3>' +
        (offline ? '<button class="button button-secondary" type="button" id="retry-connection">Проверить подключение</button>' :
          isSearch ? '<button class="button button-secondary" type="button" data-reset-filters>Сбросить фильтры</button>' :
          '<button class="button button-secondary" id="empty-create" type="button">Создать первое лобби <span>↗</span></button>') +
        '</div>';
    } else {
      grid.innerHTML = filtered.map(renderLobbyCard).join('');
    }

    $$('.format-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.filter === state.filter));
    updateCreatePreview();
  }

  function chooseMap(map) {
    $('#map-select').value = map;
    $$('#map-picker [data-map]').forEach((button) => {
      const active = button.dataset.map === map;
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    });
    const activeTile = $('#map-picker [data-map="' + CSS.escape(map) + '"]');
    activeTile?.animate([{ transform: 'scale(.97)', opacity: .8 }, { transform: 'scale(1)', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }

  function chooseRegion(region) {
    $('#region-select').value = region;
    $$('#region-picker [data-region]').forEach((button) => {
      const active = button.dataset.region === region;
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function openCreateModal() {
    if (!state.session?.steamId) {
      toast('Для рейтингового матча сначала войди через Steam.', 'error');
      openProfileModal();
      return;
    }
    clearError('create-error');
    $('#lobby-title').value = '';
    selectedFormat = '1v1';
    $$('.format-choice').forEach((button) => button.classList.toggle('selected', button.dataset.format === selectedFormat));
    chooseMap('Mirage');
    chooseRegion('AUTO');
    updateCreatePreview();
    openModal('create-modal');
  }

  function updateCreatePreview() {
    const spec = FORMATS[selectedFormat];
    $('#reservation-format').innerHTML = selectedFormat + ' <span>·</span> ' + spec.slots + ' слота';
    $('#reservation-note').textContent = state.online
      ? 'Слоты будут зарезервированы в общей базе.'
      : 'Нет соединения с общей базой.';
    $('#reservation-slots').setAttribute('aria-label', spec.slots + ' слотов будут зарезервированы');
    $$('#reservation-slots i').forEach((slot, index) => slot.classList.toggle('reserved', index < spec.slots));
    $('#format-warning').hidden = true;
    $('#reservation-note').textContent = !state.online
      ? 'Нет соединения с общей базой.'
      : state.serverProvider === 'pingless'
        ? 'Удалённый CS2-сервер запустится автоматически. Одновременно доступен один матч.'
        : 'Сервер будет назначен автоматически из доступного пула сообщества.';
  }

  async function createLobby(event) {
    event.preventDefault();
    clearError('create-error');
    if (!state.online || !state.session) {
      showError('create-error', 'Нет подключения к серверу матчмейкинга. Проверь адрес Worker и повтори попытку.');
      return;
    }
    const body = {
      format: selectedFormat,
      map: $('#map-select').value,
      region: $('#region-select').value,
      title: $('#lobby-title').value.trim()
    };
    const submit = $('#create-form button[type="submit"]');
    submit.disabled = true;
    try {
      await api('/api/lobbies', { method: 'POST', body });
      closeModal();
      state.filter = 'all';
      $('#lobby-search').value = '';
      await refreshLobbies();
      $('#matches').scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast('Лобби опубликовано. Теперь оно видно всем посетителям сайта.');
    } catch (error) {
      showError('create-error', error.message);
    } finally {
      submit.disabled = false;
    }
  }

  function showJoinModal(id) {
    const lobby = state.lobbies.find((item) => item.id === id);
    if (!lobby) return;
    if (!state.session?.steamId) {
      toast('Для рейтингового матча сначала войди через Steam.', 'error');
      openProfileModal();
      return;
    }
    const isHost = lobby.hostId === state.session.id;
    if (isHost || lobby.players.some((player) => player.id === state.session.id)) return;
    const spec = FORMATS[lobby.format];
    if (lobby.players.length >= spec.players) return;

    currentJoinId = id;
    const freeA = spec.perTeam - lobby.players.filter((player) => player.team === 'A').length;
    const freeB = spec.perTeam - lobby.players.filter((player) => player.team === 'B').length;
    $('#join-summary').innerHTML = '<b>' + escapeHtml(lobby.title || (lobby.format + ' · ' + lobby.map)) + '</b>' +
      '<span>' + escapeHtml(lobby.format) + ' · ' + escapeHtml(lobby.map) + ' · ' + escapeHtml(lobby.region) + '</span>' +
      '<span>Сервер уже назначен. После заполнения состава появится кнопка подключения.</span>';
    $('#join-team').innerHTML = (freeA > 0 ? '<option value="A">Команда A · свободно ' + freeA + '</option>' : '') +
      (freeB > 0 ? '<option value="B">Команда B · свободно ' + freeB + '</option>' : '');
    clearError('join-error');
    openModal('join-modal');
  }

  async function joinLobby(event) {
    event.preventDefault();
    clearError('join-error');
    if (!currentJoinId) return;
    const submit = $('#join-form button[type="submit"]');
    submit.disabled = true;
    try {
      await api('/api/lobbies/' + encodeURIComponent(currentJoinId) + '/join', {
        method: 'POST', body: { team: $('#join-team').value }
      });
      closeModal();
      await refreshLobbies();
      toast('Ты занял место в общем лобби.');
    } catch (error) {
      showError('join-error', error.message);
      await refreshLobbies();
    } finally {
      submit.disabled = false;
    }
  }

  async function leaveLobby(id) {
    try {
      await api('/api/lobbies/' + encodeURIComponent(id) + '/leave', { method: 'POST', body: {} });
      await refreshLobbies();
      toast('Ты покинул лобби.');
    } catch (error) { toast(error.message, 'error'); }
  }

  async function closeLobby(id) {
    try {
      await api('/api/lobbies/' + encodeURIComponent(id) + '/close', { method: 'POST', body: {} });
      await refreshLobbies();
      toast('Лобби закрыто. Все серверные слоты освобождены.');
    } catch (error) { toast(error.message, 'error'); }
  }

  function openProfileModal() {
    if (!state.session) return toast('Сервер матчмейкинга пока не подключён.', 'error');
    $('#nickname-input').value = state.session.nickname;
    clearError('profile-error');
    openModal('profile-modal');
  }

  async function saveProfile(event) {
    event.preventDefault();
    clearError('profile-error');
    const nickname = $('#nickname-input').value.trim().replace(/\s+/g, ' ');
    if ([...nickname].length < 3 || [...nickname].length > 16 || !/^[\p{L}\p{N}_ .-]+$/u.test(nickname)) {
      showError('profile-error', 'Никнейм должен содержать 3–16 символов: буквы, цифры, пробел, точку, дефис или подчёркивание.');
      return;
    }
    try {
      const result = await api('/api/session/me', { method: 'PATCH', body: { nickname } });
      state.session = result.user;
      updateProfileUI();
      closeModal();
      await refreshLobbies();
      toast('Никнейм обновлён.');
    } catch (error) { showError('profile-error', error.message); }
  }

  async function startSteamLogin() {
    if (!state.session) return toast('Профиль ещё загружается. Попробуй снова.', 'error');
    const buttons = [$('#steam-login-button'), $('#profile-steam-login')].filter(Boolean);
    buttons.forEach((button) => { button.disabled = true; });
    try {
      const result = await api('/api/auth/steam/start', { method: 'POST', body: {} });
      if (!result.url) throw new Error('Steam не вернул адрес авторизации.');
      window.location.assign(result.url);
    } catch (error) {
      toast(error.message, 'error');
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  function consumeSteamRedirect() {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const token = params.get('steam_token');
    const error = new URLSearchParams(window.location.search).get('steam_error');
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
      history.replaceState(null, document.title, window.location.pathname + window.location.search);
    }
    if (error) {
      toast(error, 'error');
      history.replaceState(null, document.title, window.location.pathname);
    }
  }

  async function refreshProfile() {
    if (!state.online || !localStorage.getItem(TOKEN_KEY)) return;
    try {
      const result = await api('/api/session/me');
      state.session = result.user;
      updateProfileUI();
    } catch { /* The lobby refresh handles expired sessions. */ }
  }


  async function copyText(value, successMessage) {
    try {
      await navigator.clipboard.writeText(String(value || ''));
      toast(successMessage || 'Скопировано.');
    } catch {
      toast('Не удалось скопировать. Разреши доступ к буферу обмена.', 'error');
    }
  }

  function copyLobbyInvite(id) {
    const url = new URL(window.location.href);
    url.searchParams.set('join', id);
    copyText(url.href, 'Приглашение в лобби скопировано.');
  }

  function handleInviteLink() {
    if (state.inviteHandled || !state.session) return;
    const id = new URLSearchParams(window.location.search).get('join');
    if (!id || !state.lobbies.some((lobby) => lobby.id === id)) return;
    state.inviteHandled = true;
    const clean = new URL(window.location.href);
    clean.searchParams.delete('join');
    history.replaceState(null, document.title, clean.pathname + clean.search + clean.hash);
    showJoinModal(id);
  }

  async function submitMatchResult(lobbyId, winnerTeam) {
    if (!state.session?.steamId) {
      toast('Для рейтингового матча сначала войди через Steam.', 'error');
      openProfileModal();
      return;
    }
    try {
      const result = await api('/api/lobbies/' + encodeURIComponent(lobbyId) + '/result', {
        method: 'POST', body: { winnerTeam }
      });
      await Promise.all([refreshLobbies(), refreshProfile(), refreshLeaderboard()]);
      if (result.status === 'confirmed') toast('Все участники подтвердили результат. ELO обновлён.');
      else toast('Твой результат принят: ' + result.votes + '/' + result.required + '. Ждём подтверждения остальных.');
    } catch (error) {
      toast(error.message, 'error');
      await refreshLobbies();
    }
  }

  async function refreshServerPool() {
    if (!state.online || refreshingServerPool) return;
    refreshingServerPool = true;
    try {
      state.serverPool = await api('/api/servers/pool');
      state.serverPool.online = Number(state.serverPool.online || 0);
      state.serverPool.freeSlots = Number(state.serverPool.freeSlots || 0);
      state.serverPool.regions = Array.isArray(state.serverPool.regions) ? state.serverPool.regions : [];
      $('#stat-servers').textContent = state.serverPool.online;
      $('#pool-online').textContent = state.serverPool.online;
      $('#pool-free-slots').textContent = state.serverPool.freeSlots;
      $('#pool-track-fill').style.width = Math.min(100, state.serverPool.online * 10) + '%';
      $('#pool-region-label').textContent = state.serverPool.regions.length
        ? state.serverPool.regions.map((item) => item.region + ' · ' + item.amount).join('  /  ')
        : 'Нет активных узлов';
    } catch { /* Pool summary is supplemental to lobby access. */ }
    finally { refreshingServerPool = false; }
  }

  async function refreshLeaderboard() {
    if (!state.online) return;
    const list = $('#leaderboard-list');
    if (!list) return;
    try {
      const result = await api('/api/ladder?format=' + encodeURIComponent(state.ladderFormat));
      const players = Array.isArray(result.players) ? result.players : [];
      list.innerHTML = players.length ? players.map((player, index) => {
        const name = escapeHtml(player.nickname || 'Игрок');
        const avatar = avatarMarkup(player.avatarUrl, name.trim().charAt(0).toUpperCase(), 'leaderboard-avatar');
        return '<article class="leaderboard-row"><span class="leaderboard-rank">' + String(index + 1).padStart(2, '0') + '</span>' +
          avatar + '<strong>' + name + '</strong><span class="leaderboard-record">' + Number(player.wins || 0) + 'W · ' + Number(player.losses || 0) + 'L</span>' +
          '<b class="leaderboard-rating">' + Number(player.rating || 1000).toLocaleString('ru-RU') + '</b></article>';
      }).join('') : '<div class="leaderboard-empty">Пока нет игроков с подтверждёнными рейтинговыми матчами.</div>';
    } catch {
      list.innerHTML = '<div class="leaderboard-empty">Рейтинг временно недоступен.</div>';
    }
  }

  function openServerNodeModal() {
    if (!state.session) return toast('Профиль ещё загружается.', 'error');
    if (!state.session.steamId) {
      toast('Для добавления сервера сначала войди через Steam.', 'error');
      openProfileModal();
      return;
    }
    $('#server-node-form').reset();
    $('#server-node-inputs').hidden = false;
    $('#server-node-agent').hidden = true;
    clearError('server-node-error');
    openModal('server-node-modal');
  }

  async function registerServerNode(event) {
    event.preventDefault();
    clearError('server-node-error');
    const submit = $('#server-node-form button[type="submit"]');
    submit.disabled = true;
    try {
      const body = {
        name: $('#server-node-name').value.trim(),
        serverAddress: $('#server-node-address').value.trim(),
        queryPort: $('#server-node-query-port').value.trim() ? Number($('#server-node-query-port').value.trim()) : null,
        region: $('#server-node-region').value,
        maxPlayers: Number($('#server-node-slots').value)
      };
      const result = await api('/api/servers/register', { method: 'POST', body });
      const lines = [
        '$env:AIMATCHEZ_API_URL = "' + API_BASE + '"',
        '$env:AIMATCHEZ_SERVER_ID = "' + result.server.id + '"',
        '$env:AIMATCHEZ_NODE_TOKEN = "' + result.agentToken + '"',
        '$env:AIMATCHEZ_SERVER_ADDRESS = "' + result.server.serverAddress + '"',
        '$env:AIMATCHEZ_SERVER_QUERY_PORT = "' + result.server.queryPort + '"',
        'npm install',
        'npm start'
      ];
      $('#server-node-command').textContent = lines.join('\n');
      $('#server-node-inputs').hidden = true;
      $('#server-node-agent').hidden = false;
      await refreshServerPool();
      toast('Сервер зарегистрирован. Запусти агент, чтобы он появился в подборе.');
    } catch (error) {
      showError('server-node-error', error.message);
    } finally {
      submit.disabled = false;
    }
  }

  function openSupporterModal() {
    clearError('supporter-error');
    updateSupportAmount();
    openModal('supporter-modal');
  }

  function updateSupportAmount() {
    $$('[data-support-amount]').forEach((button) => {
      button.classList.toggle('selected', Number(button.dataset.supportAmount) === state.supportAmount);
    });
    const button = $('#supporter-pay');
    if (button) button.innerHTML = 'Поддержать · ' + state.supportAmount + ' USDT <span>↗</span>';
    if (button) button.disabled = !state.session?.steamId;
  }

  async function createSupporterInvoice() {
    clearError('supporter-error');
    if (!state.session?.steamId) {
      showError('supporter-error', 'Сначала войди через Steam — так значок Supporter будет привязан к твоему профилю.');
      return;
    }
    const paymentWindow = window.open('about:blank', '_blank');
    const button = $('#supporter-pay');
    button.disabled = true;
    try {
      const result = await api('/api/supporter/invoice', { method: 'POST', body: { amount: state.supportAmount } });
      const url = new URL(result.paymentUrl);
      if (url.protocol !== 'https:' || !['t.me', 'telegram.me', 'pay.crypt.bot'].includes(url.hostname)) {
        throw new Error('Платёжный провайдер вернул неожиданный адрес.');
      }
      if (paymentWindow) paymentWindow.location.href = url.href;
      else window.location.assign(url.href);
      $('#supporter-payment-note').textContent = 'Ссылка создана. Значок появится после подтверждения платежа.';
    } catch (error) {
      paymentWindow?.close();
      showError('supporter-error', error.message);
    } finally {
      button.disabled = !state.session?.steamId;
    }
  }

  async function refreshLobbies() {
    if (!state.online || document.visibilityState === 'hidden' || refreshingLobbies) return;
    refreshingLobbies = true;
    try {
      const result = await api('/api/lobbies');
      state.lobbies = Array.isArray(result.lobbies) ? result.lobbies : [];
      render();
      handleInviteLink();
    } catch (error) {
      if (state.online) {
        state.online = false;
        setConnection('offline');
        render();
        toast('Потеряно соединение с API: ' + error.message, 'error');
      }
    } finally {
      refreshingLobbies = false;
    }
  }

  async function initialize(quiet = false) {
    if (API_BASE && !reconnectTimer) {
      reconnectTimer = window.setInterval(() => {
        if (!state.online && document.visibilityState === 'visible') initialize(true);
      }, 30000);
    }
    setConnection('connecting');
    updateProfileUI();
    if (!API_BASE) {
      setConnection('offline');
      render();
      return;
    }
    try {
      let token = localStorage.getItem(TOKEN_KEY);
      if (token) {
        try {
          const result = await api('/api/session/me');
          state.session = result.user;
        } catch (error) {
          if (error.status !== 401) throw error;
          localStorage.removeItem(TOKEN_KEY);
          token = null;
        }
      }
      if (!token || !state.session) {
        const created = await api('/api/session', { method: 'POST', body: {} });
        localStorage.setItem(TOKEN_KEY, created.token);
        state.session = created.user;
      }
      const health = await api('/api/health');
      state.serverProvider = health.serverProvisioning || 'community_pool';
      state.online = true;
      setConnection('online');
      updateProfileUI();
      await refreshLobbies();
      await Promise.all([refreshServerPool(), refreshLeaderboard()]);
      if (!state.online) return;
      if (pollTimer) window.clearInterval(pollTimer);
      pollTimer = window.setInterval(() => {
        refreshLobbies();
        refreshServerPool();
      }, POLL_INTERVAL);
    } catch (error) {
      state.online = false;
      setConnection('offline');
      render();
      if (!quiet) toast('Не удалось подключить матчмейкинг: ' + error.message, 'error');
    }
  }

  function resetFilters() {
    state.filter = 'all';
    $('#lobby-search').value = '';
    render();
  }

  $('#hero-create')?.addEventListener('click', openCreateModal);
  $('#section-create').addEventListener('click', openCreateModal);
  $('#closing-create').addEventListener('click', openCreateModal);
  $('#create-form').addEventListener('submit', createLobby);
  $('#join-form').addEventListener('submit', joinLobby);
  $('#profile-form').addEventListener('submit', saveProfile);
  $('#profile-button').addEventListener('click', openProfileModal);

  $$('.format-choice').forEach((button) => {
    button.addEventListener('click', () => {
      selectedFormat = button.dataset.format;
      $$('.format-choice').forEach((choice) => choice.classList.toggle('selected', choice === button));
      updateCreatePreview();
    });
  });
  $$('.format-tab').forEach((button) => {
    button.addEventListener('click', () => {
      state.filter = button.dataset.filter;
      render();
    });
  });
  $('#lobby-search').addEventListener('input', render);
  $('#sort-select').addEventListener('change', render);
  $('#lobby-grid').addEventListener('click', (event) => {
    const createButton = event.target.closest('#empty-create');
    const retryButton = event.target.closest('#retry-connection');
    const joinButton = event.target.closest('[data-join]');
    const leaveButton = event.target.closest('[data-leave]');
    const closeButton = event.target.closest('[data-cancel]');
    const resetButton = event.target.closest('[data-reset-filters]');
    const inviteButton = event.target.closest('[data-copy-invite]');
    const connectButton = event.target.closest('[data-copy-connect]');
    const resultButton = event.target.closest('[data-result]');
    if (createButton) openCreateModal();
    if (retryButton) initialize();
    if (joinButton) showJoinModal(joinButton.dataset.join);
    if (leaveButton) leaveLobby(leaveButton.dataset.leave);
    if (closeButton) closeLobby(closeButton.dataset.cancel);
    if (resetButton) resetFilters();
    if (inviteButton) copyLobbyInvite(inviteButton.dataset.copyInvite);
    if (connectButton) copyText(connectButton.dataset.copyConnect, 'Команда подключения скопирована.');
    if (resultButton) submitMatchResult(resultButton.dataset.result, resultButton.dataset.winner);
  });
  $('#modal-backdrop').addEventListener('click', (event) => {
    if (event.target === $('#modal-backdrop') || event.target.closest('[data-close-modal]')) closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#modal-backdrop').hidden) closeModal();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (state.online) refreshLobbies();
    else if (API_BASE) initialize(true);
  });

  const mobileMenu = $('#mobile-menu-button');
  mobileMenu.addEventListener('click', () => {
    const nav = $('.main-nav');
    const isOpen = nav.classList.toggle('open');
    mobileMenu.setAttribute('aria-expanded', String(isOpen));
  });
  $$('.main-nav a').forEach((link) => link.addEventListener('click', () => {
    $('.main-nav').classList.remove('open');
    mobileMenu.setAttribute('aria-expanded', 'false');
  }));

  $('#steam-login-button')?.addEventListener('click', startSteamLogin);
  $('#profile-steam-login')?.addEventListener('click', startSteamLogin);
  $('#host-server-open')?.addEventListener('click', openServerNodeModal);
  $('#sidebar-host-server')?.addEventListener('click', openServerNodeModal);
  $('#server-node-form')?.addEventListener('submit', registerServerNode);
  $('#copy-server-node-command')?.addEventListener('click', () => copyText($('#server-node-command').textContent, 'Команды агента скопированы.'));
  $$('[data-ladder-format]').forEach((button) => button.addEventListener('click', () => {
    state.ladderFormat = button.dataset.ladderFormat;
    $$('[data-ladder-format]').forEach((item) => item.classList.toggle('active', item === button));
    refreshLeaderboard();
  }));
  $('#supporter-open')?.addEventListener('click', openSupporterModal);
  $('#supporter-pay')?.addEventListener('click', createSupporterInvoice);
  $$('[data-support-amount]').forEach((button) => button.addEventListener('click', () => {
    state.supportAmount = Number(button.dataset.supportAmount);
    updateSupportAmount();
  }));
  $$('#map-picker [data-map]').forEach((button) => button.addEventListener('click', () => chooseMap(button.dataset.map)));
  $$('#region-picker [data-region]').forEach((button) => button.addEventListener('click', () => chooseRegion(button.dataset.region)));
  window.addEventListener('focus', refreshProfile);

  consumeSteamRedirect();
  updateSupportAmount();
  initialize();
})();
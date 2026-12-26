(() => {
  'use strict';

  const TOKEN_KEY = 'aimatchez.session.token.v1';
  const API_BASE = String(window.AIMATCHEZ_API_URL || '').trim().replace(/\/+$/, '');
  const POLL_INTERVAL = 15000;
  const FORMATS = {
    '1v1': { players: 2, perTeam: 1, slots: 2 },
    '2v2': { players: 4, perTeam: 2, slots: 4 },
    '5v5': { players: 10, perTeam: 5, slots: 10 }
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const state = { lobbies: [], session: null, online: false, filter: 'all', loading: false };
  let selectedFormat = '1v1';
  let currentJoinId = null;
  let capacityTimer = null;
  let pollTimer = null;
  let reconnectTimer = null;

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
      online: 'ONLINE API',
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

  function updateProfileUI() {
    const nickname = state.session?.nickname || 'Нет профиля';
    $('#profile-name').textContent = nickname;
    $('#profile-avatar').textContent = state.session?.nickname?.trim().charAt(0).toLocaleUpperCase('ru-RU') || '?';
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
      const initial = escapeHtml(player.name.trim().charAt(0).toLocaleUpperCase('ru-RU') || '?');
      return '<span class="player-slot' + (isHost ? ' host-slot' : '') + '" title="' + escapeHtml(player.name) + '" aria-label="' + escapeHtml(player.name) + '">' + initial + '</span>';
    }).join('');
  }

  function renderLobbyCard(lobby) {
    const format = FORMATS[lobby.format];
    const filled = lobby.players.length;
    const full = filled >= format.players || lobby.status === 'ready';
    const isHost = lobby.hostId === state.session?.id;
    const ownPlayer = lobby.players.some((player) => player.id === state.session?.id);
    const title = lobby.title || (lobby.format + ' · ' + lobby.map);
    const status = full ? 'СОСТАВ СОБРАН' : 'ИЩУТ ИГРОКОВ';
    const hostAvatar = escapeHtml(lobby.hostName.trim().charAt(0).toLocaleUpperCase('ru-RU') || 'H');
    const actionMarkup = isHost
      ? '<button class="button button-secondary" type="button" disabled>Ты хост</button>'
      : ownPlayer
        ? '<button class="button button-secondary" type="button" disabled>Ты в лобби</button>'
        : full
          ? '<button class="button button-secondary" type="button" disabled>Состав собран</button>'
          : '<button class="button button-primary" type="button" data-join="' + escapeHtml(lobby.id) + '">Занять место <span>↗</span></button>';

    const leaveMarkup = ownPlayer && !isHost
      ? '<div class="lobby-owner-actions"><button type="button" data-leave="' + escapeHtml(lobby.id) + '">Покинуть лобби</button></div>'
      : '';
    const ownerMarkup = isHost
      ? '<div class="lobby-owner-actions"><button class="danger" type="button" data-cancel="' + escapeHtml(lobby.id) + '">' + (full ? 'Завершить матч и освободить сервер' : 'Закрыть лобби') + '</button></div>'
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
      '<div class="lobby-meta"><span class="lobby-host"><span class="avatar">' + hostAvatar + '</span>Хост: <strong>' + escapeHtml(lobby.hostName) + '</strong></span><span>' + timeAgo(lobby.createdAt) + '</span></div>' +
      '<div class="lobby-meta"><span>SERVER</span><span class="join-server">' + escapeHtml(lobby.serverAddress) + '</span></div>' +
      '<div class="lobby-card-footer">' + actionMarkup + '</div>' + leaveMarkup + ownerMarkup + '</article>';
  }

  function render() {
    const lobbies = state.lobbies;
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
      '5v5': lobbies.filter((lobby) => lobby.format === '5v5').length
    };

    $('#count-all').textContent = counts.all;
    $('#count-1v1').textContent = counts['1v1'];
    $('#count-2v2').textContent = counts['2v2'];
    $('#count-5v5').textContent = counts['5v5'];
    $('#visible-count').textContent = filtered.length;
    $('#stat-lobbies').textContent = lobbies.length;
    $('#stat-players').textContent = lobbies.reduce((sum, lobby) => sum + lobby.players.length, 0);
    $('#stat-5v5').innerHTML = (counts['5v5'] ? '1' : '0') + '<span class="stat-total">/1</span>';
    $('#global-state').textContent = counts['5v5'] ? '1 / 1' : '0 / 1';
    $('#global-track-fill').style.width = counts['5v5'] ? '100%' : '0%';

    const grid = $('#lobby-grid');
    if (!filtered.length) {
      const isSearch = Boolean(query) || state.filter !== 'all';
      const offline = !API_BASE || !state.online;
      const heading = offline ? 'Матчмейкинг ещё не подключён.' : isSearch ? 'Ничего не найдено.' : 'Здесь пока тихо.';
      const description = offline
        ? 'Сначала нужно развернуть API и подключить адрес Worker в config.js. После этого все посетители будут видеть общие лобби.'
        : isSearch
          ? 'Попробуй изменить фильтр или поисковый запрос.'
          : 'Создай первое лобби, укажи свой сервер и дождись соперников.';
      grid.innerHTML = '<div class="empty-state"><div class="empty-icon"><span></span><span></span><span></span><b>' + (offline ? '!' : isSearch ? '⌕' : '+') + '</b></div>' +
        '<div class="empty-kicker">' + (offline ? 'BACKEND REQUIRED' : isSearch ? 'NO RESULTS' : 'NO MATCHES YET') + '</div>' +
        '<h3>' + heading + '</h3><p>' + description + '</p>' +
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

  function openCreateModal() {
    clearError('create-error');
    $('#server-address').value = '';
    $('#lobby-title').value = '';
    selectedFormat = '1v1';
    $$('.format-choice').forEach((button) => button.classList.toggle('selected', button.dataset.format === selectedFormat));
    updateCreatePreview();
    openModal('create-modal');
  }

  function updateCreatePreview() {
    const spec = FORMATS[selectedFormat];
    $('#reservation-format').innerHTML = selectedFormat + ' <span>·</span> ' + spec.slots + ' слота';
    $('#reservation-note').textContent = state.online
      ? 'После публикации эти слоты атомарно резервируются в общей базе.'
      : 'Ожидает подключения серверной базы.';
    $('#reservation-slots').setAttribute('aria-label', spec.slots + ' слотов будут зарезервированы');
    $$('#reservation-slots i').forEach((slot, index) => slot.classList.toggle('reserved', index < spec.slots));
    $('#format-warning').hidden = !(selectedFormat === '5v5' && state.lobbies.some((lobby) => lobby.format === '5v5'));
    if (!$('#format-warning').hidden) {
      $('#format-warning').textContent = 'Глобальный слот 5v5 уже занят. Другое лобби этого формата нельзя создать до закрытия текущего.';
    }
    scheduleCapacityCheck();
  }

  function scheduleCapacityCheck() {
    window.clearTimeout(capacityTimer);
    capacityTimer = window.setTimeout(checkCapacity, 300);
  }

  async function checkCapacity() {
    const address = $('#server-address').value.trim();
    if (!state.online || !address.includes(':')) return;
    try {
      const query = new URLSearchParams({ address, format: selectedFormat });
      const capacity = await api('/api/servers/capacity?' + query.toString());
      const note = $('#reservation-note');
      note.textContent = 'На сервере занято ' + capacity.reserved + '/10 слотов. ' +
        (capacity.canFit ? 'После создания останется ' + (capacity.available - capacity.required) + ' свободно.' :
          'Недостаточно мест для выбранного формата.') +
        (selectedFormat === '5v5' && !capacity.global5v5Available ? ' Глобальный слот 5v5 занят.' : '');
      note.style.color = capacity.canFit && (selectedFormat !== '5v5' || capacity.global5v5Available) ? 'var(--lime)' : 'var(--orange-bright)';
    } catch { /* The authoritative check happens in the create transaction. */ }
  }

  async function createLobby(event) {
    event.preventDefault();
    clearError('create-error');
    if (!state.online || !state.session) {
      showError('create-error', 'Нет подключения к серверу матчмейкинга. Проверь адрес Worker и повтори попытку.');
      return;
    }
    const serverAddress = $('#server-address').value.trim();
    const body = {
      format: selectedFormat,
      serverAddress,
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
    if (!state.session) return toast('Сессия ещё не подключена.', 'error');
    const isHost = lobby.hostId === state.session.id;
    if (isHost || lobby.players.some((player) => player.id === state.session.id)) return;
    const spec = FORMATS[lobby.format];
    if (lobby.players.length >= spec.players) return;

    currentJoinId = id;
    const freeA = spec.perTeam - lobby.players.filter((player) => player.team === 'A').length;
    const freeB = spec.perTeam - lobby.players.filter((player) => player.team === 'B').length;
    $('#join-summary').innerHTML = '<b>' + escapeHtml(lobby.title || (lobby.format + ' · ' + lobby.map)) + '</b>' +
      '<span>' + escapeHtml(lobby.format) + ' · ' + escapeHtml(lobby.map) + ' · ' + escapeHtml(lobby.region) + '</span>' +
      '<span class="join-server">SERVER: ' + escapeHtml(lobby.serverAddress) + '</span>';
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

  async function refreshLobbies() {
    if (!state.online || document.visibilityState === 'hidden') return;
    try {
      const result = await api('/api/lobbies');
      state.lobbies = Array.isArray(result.lobbies) ? result.lobbies : [];
      render();
    } catch (error) {
      if (state.online) {
        state.online = false;
        setConnection('offline');
        render();
        toast('Потеряно соединение с API: ' + error.message, 'error');
      }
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
      await api('/api/health');
      state.online = true;
      setConnection('online');
      updateProfileUI();
      await refreshLobbies();
      if (!state.online) return;
      if (pollTimer) window.clearInterval(pollTimer);
      pollTimer = window.setInterval(refreshLobbies, POLL_INTERVAL);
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

  $('#hero-create').addEventListener('click', openCreateModal);
  $('#section-create').addEventListener('click', openCreateModal);
  $('#closing-create').addEventListener('click', openCreateModal);
  $('#create-form').addEventListener('submit', createLobby);
  $('#join-form').addEventListener('submit', joinLobby);
  $('#profile-form').addEventListener('submit', saveProfile);
  $('#profile-button').addEventListener('click', openProfileModal);
  $('#server-address').addEventListener('input', scheduleCapacityCheck);
  $('#server-address').addEventListener('blur', checkCapacity);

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
    if (createButton) openCreateModal();
    if (retryButton) initialize();
    if (joinButton) showJoinModal(joinButton.dataset.join);
    if (leaveButton) leaveLobby(leaveButton.dataset.leave);
    if (closeButton) closeLobby(closeButton.dataset.cancel);
    if (resetButton) resetFilters();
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

  initialize();
})();
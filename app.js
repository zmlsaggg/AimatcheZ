(() => {
  'use strict';

  const STORAGE_KEY = 'aimatcheZ.demo.lobbies.v1';
  const PROFILE_KEY = 'aimatcheZ.demo.profile.v1';
  const SERVER_CAPACITY = 10;
  const LOBBY_TTL_MS = 6 * 60 * 60 * 1000;
  const FORMATS = {
    '1v1': { players: 2, perTeam: 1, label: '1v1', slots: 2 },
    '2v2': { players: 4, perTeam: 2, label: '2v2', slots: 4 },
    '5v5': { players: 10, perTeam: 5, label: '5v5', slots: 10 }
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);

  let state = readState();
  let profile = readProfile();
  let selectedFormat = '1v1';
  let activeFilter = 'all';
  let currentJoinId = null;

  function readState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{"lobbies":[]}');
      return { lobbies: Array.isArray(parsed.lobbies) ? parsed.lobbies : [] };
    } catch {
      return { lobbies: [] };
    }
  }

  function writeState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      toast('Браузер не разрешил сохранить данные лобби.', 'error');
    }
  }

  function readProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if (saved && typeof saved.nickname === 'string' && saved.nickname.trim()) {
        return { id: String(saved.id || localId(saved.nickname)), nickname: saved.nickname };
      }
    } catch { /* use the default profile */ }
    return { id: localId('Игрок'), nickname: 'Игрок' };
  }

  function localId(nickname) {
    return 'local:' + String(nickname).trim().toLocaleLowerCase('ru-RU');
  }

  function saveProfile(nickname) {
    profile = { id: localId(nickname), nickname };
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch { /* profile remains in memory */ }
    updateProfileUI();
    render();
  }

  function cleanExpired() {
    const now = Date.now();
    const before = state.lobbies.length;
    state.lobbies = state.lobbies.filter((lobby) => Number(lobby.expiresAt || 0) > now && lobby.status !== 'closed');
    if (state.lobbies.length !== before) writeState();
  }

  function activeLobbies() {
    cleanExpired();
    return state.lobbies;
  }

  function getServerKey(address) {
    return String(address || '').trim().toLowerCase();
  }

  function getReservedSlots(address) {
    const key = getServerKey(address);
    return activeLobbies().filter((lobby) => getServerKey(lobby.serverAddress) === key)
      .reduce((sum, lobby) => sum + Number(lobby.reservedSlots || FORMATS[lobby.format]?.slots || 0), 0);
  }

  function getGlobal5v5() {
    return activeLobbies().some((lobby) => lobby.format === '5v5');
  }

  function updateProfileUI() {
    const name = $('#profile-name');
    const avatar = $('#profile-avatar');
    if (name) name.textContent = profile.nickname;
    if (avatar) avatar.textContent = profile.nickname.trim().charAt(0).toLocaleUpperCase('ru-RU') || 'И';
  }

  function timeAgo(timestamp) {
    const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    if (minutes < 1) return 'только что';
    if (minutes < 60) return minutes + ' мин. назад';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' ч. назад';
    return Math.floor(hours / 24) + ' дн. назад';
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
    const full = filled >= format.players;
    const isHost = lobby.hostId === profile.id;
    const ownPlayer = lobby.players.some((player) => player.id === profile.id);
    const title = lobby.title || (lobby.format + ' · ' + lobby.map);
    const status = full ? 'СОСТАВ СОБРАН' : 'ИЩУТ ИГРОКОВ';
    const hostAvatar = escapeHtml(lobby.hostName.trim().charAt(0).toLocaleUpperCase('ru-RU') || 'H');
    const serverText = escapeHtml(lobby.serverAddress);

    let actionMarkup = '';
    if (isHost) {
      actionMarkup = '<button class="button button-secondary" type="button" disabled>Ты хост</button>';
    } else if (ownPlayer) {
      actionMarkup = '<button class="button button-secondary" type="button" disabled>Ты в лобби</button>';
    } else if (full || lobby.status === 'ready') {
      actionMarkup = '<button class="button button-secondary" type="button" disabled>Состав собран</button>';
    } else {
      actionMarkup = '<button class="button button-primary" type="button" data-join="' + escapeHtml(lobby.id) + '">Занять место <span>↗</span></button>';
    }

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
      '<div class="lobby-meta"><span>SERVER</span><span class="join-server">' + serverText + '</span></div>' +
      '<div class="lobby-card-footer">' + actionMarkup + '</div>' + leaveMarkup + ownerMarkup + '</article>';
  }

  function render() {
    const lobbies = activeLobbies();
    const filtered = lobbies.filter((lobby) => {
      const matchesFormat = activeFilter === 'all' || lobby.format === activeFilter;
      const query = ($('#lobby-search')?.value || '').trim().toLocaleLowerCase('ru-RU');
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

    const has5v5 = counts['5v5'] > 0;
    $('#stat-5v5').innerHTML = (has5v5 ? '1' : '0') + '<span class="stat-total">/1</span>';
    $('#global-state').textContent = has5v5 ? '1 / 1' : '0 / 1';
    $('#global-track-fill').style.width = has5v5 ? '100%' : '0%';

    const grid = $('#lobby-grid');
    if (!filtered.length) {
      const isSearch = Boolean(($('#lobby-search').value || '').trim()) || activeFilter !== 'all';
      grid.innerHTML = '<div class="empty-state"><div class="empty-icon"><span></span><span></span><span></span><b>' + (isSearch ? '⌕' : '+') + '</b></div>' +
        '<div class="empty-kicker">' + (isSearch ? 'NO RESULTS' : 'NO MATCHES YET') + '</div>' +
        '<h3>' + (isSearch ? 'Ничего не найдено.' : 'Здесь пока тихо.') + '</h3>' +
        '<p>' + (isSearch ? 'Попробуй изменить фильтр или поисковый запрос.' : 'Создай первое лобби, укажи свой сервер и дождись соперников.') + '</p>' +
        (isSearch ? '<button class="button button-secondary" type="button" data-reset-filters>Сбросить фильтры</button>' : '<button class="button button-secondary" id="empty-create" type="button">Создать первое лобби <span>↗</span></button>') +
        '</div>';
    } else {
      grid.innerHTML = filtered.map(renderLobbyCard).join('');
    }

    $$('.format-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.filter === activeFilter));
    updateCreatePreview();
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

  function updateCreatePreview() {
    const format = FORMATS[selectedFormat];
    $('#reservation-format').innerHTML = selectedFormat + ' <span>·</span> ' + format.slots + ' слота';
    $('#reservation-note').textContent = 'Будет зарезервировано ' + format.slots + ' из 10 слотов на этом сервере.';
    $('#reservation-slots').setAttribute('aria-label', format.slots + ' слотов будут зарезервированы');
    $$('#reservation-slots i').forEach((slot, index) => slot.classList.toggle('reserved', index < format.slots));

    const warning = $('#format-warning');
    if (selectedFormat === '5v5' && getGlobal5v5()) {
      warning.textContent = 'Глобальный слот 5v5 уже занят. Создать ещё одно лобби этого формата нельзя, пока текущее не будет закрыто.';
      warning.hidden = false;
    } else {
      warning.hidden = true;
    }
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

  function validateAddress(value) {
    const address = value.trim();
    const match = address.match(/^(.+):(\d{1,5})$/);
    if (!match) return false;
    const host = match[1].replace(/^\[|\]$/g, '');
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || /\s/.test(host)) return false;
    if (host.includes(':')) return /^[0-9a-f:.]+$/i.test(host); // bracketed IPv6
    const octets = host.split('.');
    if (octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part))) {
      return octets.every((part) => Number(part) >= 0 && Number(part) <= 255);
    }
    if (host.toLowerCase() === 'localhost') return true;
    if (host.length > 253 || !host.includes('.')) return false;
    return host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
  }

  function createLobby(event) {
    event.preventDefault();
    clearError('create-error');
    const address = $('#server-address').value.trim();
    if (!profile.nickname || profile.nickname.length < 3) {
      showError('create-error', 'Сначала укажи игровой никнейм длиной от 3 до 16 символов.');
      return;
    }
    if (!validateAddress(address)) {
      showError('create-error', 'Проверь адрес: нужен IP или домен с портом, например 123.45.67.89:27015.');
      $('#server-address').focus();
      return;
    }

    const format = FORMATS[selectedFormat];
    if (selectedFormat === '5v5' && getGlobal5v5()) {
      showError('create-error', 'Глобальный слот 5v5 уже занят. Закрой действующее лобби, прежде чем создавать новое.');
      return;
    }

    const reserved = getReservedSlots(address);
    if (reserved + format.slots > SERVER_CAPACITY) {
      const free = SERVER_CAPACITY - reserved;
      showError('create-error', 'На этом сервере осталось ' + free + ' свободных слотов, а для формата ' + selectedFormat + ' требуется ' + format.slots + '. Выбери другой адрес или дождись освобождения мест.');
      return;
    }

    const now = Date.now();
    const customTitle = $('#lobby-title').value.trim();
    const lobby = {
      id: makeId(),
      format: selectedFormat,
      title: customTitle.slice(0, 36),
      map: $('#map-select').value,
      region: $('#region-select').value,
      serverAddress: address,
      hostId: profile.id,
      hostName: profile.nickname,
      players: [{ id: profile.id, name: profile.nickname, team: 'A', joinedAt: now }],
      reservedSlots: format.slots,
      status: 'open',
      createdAt: now,
      expiresAt: now + LOBBY_TTL_MS
    };

    state.lobbies.push(lobby);
    writeState();
    closeModal();
    activeFilter = 'all';
    $('#lobby-search').value = '';
    render();
    $('#matches').scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Лобби создано. В демо-режиме его видишь только ты.');
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'lobby-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function showJoinModal(id) {
    const lobby = activeLobbies().find((item) => item.id === id);
    if (!lobby) return;
    if (lobby.hostId === profile.id) {
      toast('Ты уже хост этого лобби.', 'error');
      return;
    }
    if (lobby.players.some((player) => player.id === profile.id)) {
      toast('Ты уже находишься в этом лобби.', 'error');
      return;
    }
    if (lobby.players.length >= FORMATS[lobby.format].players) return;

    currentJoinId = id;
    const freeA = FORMATS[lobby.format].perTeam - lobby.players.filter((p) => p.team === 'A').length;
    const freeB = FORMATS[lobby.format].perTeam - lobby.players.filter((p) => p.team === 'B').length;
    $('#join-summary').innerHTML = '<b>' + escapeHtml(lobby.title || (lobby.format + ' · ' + lobby.map)) + '</b>' +
      '<span>' + escapeHtml(lobby.format) + ' · ' + escapeHtml(lobby.map) + ' · ' + escapeHtml(lobby.region) + '</span>' +
      '<span class="join-server">SERVER: ' + escapeHtml(lobby.serverAddress) + '</span>';
    $('#join-team').innerHTML = (freeA > 0 ? '<option value="A">Команда A · свободно ' + freeA + '</option>' : '') +
      (freeB > 0 ? '<option value="B">Команда B · свободно ' + freeB + '</option>' : '');
    clearError('join-error');
    openModal('join-modal');
  }

  function joinLobby(event) {
    event.preventDefault();
    clearError('join-error');
    const lobby = activeLobbies().find((item) => item.id === currentJoinId);
    if (!lobby) {
      showError('join-error', 'Это лобби больше не доступно.');
      return;
    }
    const format = FORMATS[lobby.format];
    if (lobby.players.length >= format.players || lobby.status === 'ready') {
      showError('join-error', 'Свободных мест больше нет.');
      return;
    }
    if (lobby.players.some((player) => player.id === profile.id)) {
      showError('join-error', 'Этот профиль уже находится в лобби.');
      return;
    }
    const team = $('#join-team').value;
    const inTeam = lobby.players.filter((player) => player.team === team).length;
    if (inTeam >= format.perTeam) {
      showError('join-error', 'В этой команде больше нет свободных мест. Выбери другую.');
      return;
    }
    lobby.players.push({ id: profile.id, name: profile.nickname, team, joinedAt: Date.now() });
    if (lobby.players.length >= format.players) lobby.status = 'ready';
    writeState();
    closeModal();
    render();
    toast(lobby.status === 'ready' ? 'Состав собран. Можно подключаться к серверу хоста.' : 'Ты занял место в лобби.');
  }

  function leaveLobby(id) {
    const lobby = activeLobbies().find((item) => item.id === id);
    if (!lobby) return;
    if (lobby.hostId === profile.id) return;
    lobby.players = lobby.players.filter((player) => player.id !== profile.id);
    lobby.status = 'open';
    writeState();
    render();
    toast('Ты покинул лобби.');
  }

  function cancelLobby(id) {
    const lobby = activeLobbies().find((item) => item.id === id);
    if (!lobby || lobby.hostId !== profile.id) {
      toast('Закрыть лобби может только его хост.', 'error');
      return;
    }
    state.lobbies = state.lobbies.filter((item) => item.id !== id);
    writeState();
    render();
    toast('Лобби закрыто. Слоты сервера освобождены.');
  }

  function openProfileModal() {
    $('#nickname-input').value = profile.nickname;
    clearError('profile-error');
    openModal('profile-modal');
  }

  function saveProfileFromForm(event) {
    event.preventDefault();
    clearError('profile-error');
    const nickname = $('#nickname-input').value.trim().replace(/\s+/g, ' ');
    if (nickname.length < 3 || nickname.length > 16) {
      showError('profile-error', 'Никнейм должен содержать от 3 до 16 символов.');
      return;
    }
    if (!/^[\p{L}\p{N}_ .-]+$/u.test(nickname)) {
      showError('profile-error', 'Используй буквы, цифры, пробел, точку, дефис или подчёркивание.');
      return;
    }
    saveProfile(nickname);
    closeModal();
    toast('Профиль обновлён.');
  }

  function resetFilters() {
    activeFilter = 'all';
    $('#lobby-search').value = '';
    render();
  }

  // Main interactions
  $('#hero-create').addEventListener('click', openCreateModal);
  $('#section-create').addEventListener('click', openCreateModal);
  $('#closing-create').addEventListener('click', openCreateModal);
  $('#empty-create')?.addEventListener('click', openCreateModal);
  $('#create-form').addEventListener('submit', createLobby);
  $('#join-form').addEventListener('submit', joinLobby);
  $('#profile-form').addEventListener('submit', saveProfileFromForm);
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
      activeFilter = button.dataset.filter;
      render();
    });
  });
  $('#lobby-search').addEventListener('input', render);
  $('#sort-select').addEventListener('change', render);

  $('#lobby-grid').addEventListener('click', (event) => {
    const createButton = event.target.closest('#empty-create');
    const joinButton = event.target.closest('[data-join]');
    const leaveButton = event.target.closest('[data-leave]');
    const cancelButton = event.target.closest('[data-cancel]');
    const resetButton = event.target.closest('[data-reset-filters]');
    if (createButton) openCreateModal();
    if (joinButton) showJoinModal(joinButton.dataset.join);
    if (leaveButton) leaveLobby(leaveButton.dataset.leave);
    if (cancelButton) cancelLobby(cancelButton.dataset.cancel);
    if (resetButton) resetFilters();
  });

  $('#modal-backdrop').addEventListener('click', (event) => {
    if (event.target === $('#modal-backdrop') || event.target.closest('[data-close-modal]')) closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#modal-backdrop').hidden) closeModal();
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

  // Keep multiple tabs in this browser in sync. This is not a shared online database.
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) {
      state = readState();
      render();
    }
    if (event.key === PROFILE_KEY) {
      profile = readProfile();
      updateProfileUI();
      render();
    }
  });

  // Refresh relative timestamps and expire old demo reservations.
  window.setInterval(() => render(), 60000);

  updateProfileUI();
  render();
})();
import { formatDuration, formatTimestamp, translate } from './i18n.js';

const appMode = document.body.getAttribute('data-mode') || 'whatsapp_simulator';
const isWhatsAppSim = appMode === 'whatsapp_simulator';
const isLegacySim = appMode === 'simulator';
const hasPhoneSim = isWhatsAppSim || isLegacySim;

const state = {
  locale: 'pt-BR',
  user: null,
  activeView: 'desk',
  queue: 'all',
  department: '',
  search: '',
  conversations: [],
  departments: [],
  members: [],
  activeWorkflowDef: null,
  selectedConvId: null,
  messages: [],
  lastSeq: 0,
  notes: [],
  evidence: [],
  workflowInstance: null,
  ragAdmin: null,
  composerTab: 'reply',
  phoneOpen: false,
  ws: null,
  wsReconnectDelay: 1000,
  wsTimer: null,
  refreshPending: false
};

const $ = (id) => document.getElementById(id);

function t(key) {
  return translate(state.locale, key);
}

function applyTranslations() {
  document.documentElement.lang = state.locale;
  document.title = t('appTitle');
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  const badge = $('mode-badge');
  if (appMode === 'whatsapp_simulator') badge.textContent = t('modeWhatsAppSimulator');
  else if (appMode === 'simulator') badge.textContent = t('modeSimulator');
  else if (appMode === 'twilio') badge.textContent = t('modeTwilio');
  else {
    badge.textContent = t('modeProduction');
    badge.classList.add('prod');
  }
  if (!state.user) $('user-chip').textContent = t('notAuthenticated');
  renderDepartmentOptions();
  renderConversations();
  renderSelectedConversation();
}

async function api(path, opts = {}) {
  const { headers, ...rest } = opts;
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...rest,
    headers: { 'content-type': 'application/json', ...(headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.message || `HTTP ${res.status}`);
  }
  return data;
}

function setWsBadge(status) {
  const pill = $('ws-pill');
  const txt = $('ws-pill-text');
  pill.classList.remove('ok', 'warn');
  if (status === 'connected') {
    pill.classList.add('ok');
    txt.textContent = t('wsConnected');
  } else if (status === 'reconnecting') {
    pill.classList.add('warn');
    txt.textContent = t('wsReconnecting');
  } else {
    txt.textContent = t('wsOffline');
  }
}

function connectWs() {
  if (!state.user) return;
  if (state.user.role === 'auditor') {
    setWsBadge('offline');
    return;
  }
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/v1/ws`);
  state.ws = ws;

  ws.onopen = () => {
    state.wsReconnectDelay = 1000;
    setWsBadge('connected');
    // Reconcile state via REST cursor on connect/reconnect (T16)
    void scheduleRefresh(true);
  };

  ws.onmessage = () => {
    void scheduleRefresh(false);
  };

  ws.onclose = () => {
    state.ws = null;
    if (!state.user) return;
    setWsBadge('reconnecting');
    clearTimeout(state.wsTimer);
    state.wsTimer = setTimeout(() => {
      state.wsReconnectDelay = Math.min(state.wsReconnectDelay * 2, 10000);
      connectWs();
    }, state.wsReconnectDelay);
  };
}

function disconnectWs() {
  clearTimeout(state.wsTimer);
  if (state.ws) {
    try { state.ws.close(); } catch { /* ignore */ }
    state.ws = null;
  }
}

async function scheduleRefresh(fullReload) {
  if (!state.user || state.refreshPending) return;
  state.refreshPending = true;
  try {
    if (state.user.role !== 'auditor') {
      await loadConversations();
      if (state.selectedConvId) {
        await loadSelectedConversationDetails(fullReload);
      }
      if (state.phoneOpen && isWhatsAppSim) {
        await loadPhoneFeed();
      }
    }
    if (state.activeView === 'metrics') {
      await loadMetrics();
    }
  } finally {
    state.refreshPending = false;
  }
}

function setAuth(user) {
  state.user = user;
  if (user) {
    if (user.locale === 'pt-BR' || user.locale === 'en') {
      state.locale = user.locale;
      $('locale-select').value = user.locale;
    }
    $('login-view').classList.add('hidden');
    $('main-nav').classList.remove('hidden');
    $('logout-btn').classList.remove('hidden');
    $('ws-pill').classList.remove('hidden');
    $('user-chip').textContent = `${user.display_name} (${user.role})`;

    const canMetrics = ['supervisor', 'admin', 'auditor'].includes(user.role);
    const canAdmin = ['supervisor', 'admin'].includes(user.role);
    const canDesk = user.role !== 'auditor';
    document.querySelector('[data-view="desk"]').classList.toggle('hidden', !canDesk);
    document.querySelector('[data-view="metrics"]').classList.toggle('hidden', !canMetrics);
    document.querySelector('[data-view="admin"]').classList.toggle('hidden', !canAdmin);
    $('toggle-phone-btn').classList.toggle('hidden', !hasPhoneSim || !canDesk);

    applyTranslations();
    switchView(canDesk ? 'desk' : 'metrics');
    void bootstrapWorkspace();
    connectWs();
  } else {
    disconnectWs();
    state.conversations = [];
    state.selectedConvId = null;
    state.messages = [];
    state.notes = [];
    state.evidence = [];
    state.workflowInstance = null;
    state.phoneOpen = false;
    $('phone-drawer').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    $('desk-view').classList.add('hidden');
    $('metrics-view').classList.add('hidden');
    $('admin-view').classList.add('hidden');
    $('main-nav').classList.add('hidden');
    $('logout-btn').classList.add('hidden');
    $('ws-pill').classList.add('hidden');
    $('toggle-phone-btn').classList.add('hidden');
    applyTranslations();
  }
}

function switchView(view) {
  state.activeView = view;
  for (const btn of document.querySelectorAll('.nav-tab')) {
    btn.classList.toggle('active', btn.dataset.view === view);
  }
  $('desk-view').classList.toggle('hidden', view !== 'desk');
  $('metrics-view').classList.toggle('hidden', view !== 'metrics');
  $('admin-view').classList.toggle('hidden', view !== 'admin');
  if (view === 'metrics') void loadMetrics();
  if (view === 'admin') void loadAdminData();
}

async function bootstrapWorkspace() {
  if (!state.user || state.user.role === 'auditor') return;
  const [deptsRes, wfRes, membersRes] = await Promise.all([
    api('/v1/departments').catch(() => ({ items: [] })),
    api('/v1/workflows').catch(() => ({ active: null, items: [] })),
    ['supervisor', 'admin'].includes(state.user.role)
      ? api('/v1/admin/users').catch(() => ({ items: [] }))
      : Promise.resolve({ items: [] })
  ]);
  state.departments = deptsRes.items || [];
  state.activeWorkflowDef = wfRes.active || null;
  state.members = membersRes.items || [];
  renderDepartmentOptions();
  renderTransferSelectors();
  await loadConversations();
}

function renderDepartmentOptions() {
  const filterSel = $('dept-filter');
  const prev = filterSel.value;
  filterSel.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = t('allDepartments');
  filterSel.appendChild(allOpt);
  for (const d of state.departments) {
    const opt = document.createElement('option');
    opt.value = d.slug;
    opt.textContent = d.name;
    filterSel.appendChild(opt);
  }
  filterSel.value = prev;

  const adminDeptSel = $('admin-user-dept');
  if (adminDeptSel) {
    adminDeptSel.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = t('noDepartment');
    adminDeptSel.appendChild(none);
    for (const d of state.departments) {
      const opt = document.createElement('option');
      opt.value = d.slug;
      opt.textContent = d.name;
      adminDeptSel.appendChild(opt);
    }
  }
}

function renderTransferSelectors() {
  const deptSel = $('transfer-dept-select');
  deptSel.innerHTML = '';
  const noneDept = document.createElement('option');
  noneDept.value = '';
  noneDept.textContent = t('noDepartment');
  deptSel.appendChild(noneDept);
  for (const d of state.departments) {
    const opt = document.createElement('option');
    opt.value = d.slug;
    opt.textContent = d.name;
    deptSel.appendChild(opt);
  }

  const userSel = $('transfer-user-select');
  userSel.innerHTML = '';
  const keepQ = document.createElement('option');
  keepQ.value = '';
  keepQ.textContent = t('transferKeepQueue');
  userSel.appendChild(keepQ);
  for (const m of state.members) {
    if (!m.active || m.role === 'auditor') continue;
    const opt = document.createElement('option');
    opt.value = m.userId;
    opt.textContent = `${m.displayName} (${m.role})`;
    userSel.appendChild(opt);
  }
}

async function loadConversations() {
  const params = new URLSearchParams();
  if (state.queue !== 'all') params.set('queue', state.queue);
  if (state.department) params.set('department', state.department);
  if (state.search.trim()) params.set('search', state.search.trim());
  const qs = params.toString() ? `?${params.toString()}` : '';
  const data = await api(`/v1/conversations${qs}`);
  state.conversations = data.items || [];
  renderConversations();
  renderSelectedHeader();
}

function getSelectedConv() {
  return state.conversations.find((c) => c.id === state.selectedConvId) || null;
}

function renderConversations() {
  const ul = $('conv-list');
  const empty = $('conv-empty');
  ul.innerHTML = '';
  empty.classList.toggle('hidden', state.conversations.length > 0);

  for (const c of state.conversations) {
    const li = document.createElement('li');
    li.className = `conv-card${c.id === state.selectedConvId ? ' active' : ''}`;
    li.tabIndex = 0;

    const top = document.createElement('div');
    top.className = 'conv-card-top';
    const name = document.createElement('span');
    name.className = 'conv-name';
    name.textContent = c.contactName || c.contactIdentity || c.id.slice(0, 8);
    const stateTag = document.createElement('span');
    stateTag.className = `tag ${c.state}`;
    stateTag.textContent = t(`state${c.state}`);
    top.append(name, stateTag);

    const preview = document.createElement('div');
    preview.className = 'conv-preview';
    preview.textContent = c.lastMessagePreview || '—';

    const tags = document.createElement('div');
    tags.className = 'conv-tags';
    if (c.department) {
      const dt = document.createElement('span');
      dt.className = 'tag dept';
      dt.textContent = c.department;
      tags.appendChild(dt);
    }
    if (c.assignedUserName) {
      const at = document.createElement('span');
      at.className = 'tag';
      at.textContent = c.assignedUserName;
      tags.appendChild(at);
    }
    if (c.state === 'QUEUED') {
      const wt = document.createElement('span');
      wt.className = `tag${c.slaBreached ? ' sla-danger' : ''}`;
      wt.textContent = `${t('slaWaiting')} ${formatDuration(c.waitingSeconds, state.locale)}`;
      tags.appendChild(wt);
    }
    if (c.channelProvider === 'whatsapp' && !c.windowOpen) {
      const winTag = document.createElement('span');
      winTag.className = 'tag sla-danger';
      winTag.textContent = `24h ${t('windowClosed')}`;
      tags.appendChild(winTag);
    }

    li.append(top, preview, tags);
    const onPick = () => void selectConversation(c.id);
    li.onclick = onPick;
    li.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onPick();
      }
    };
    ul.appendChild(li);
  }
}

async function selectConversation(conversationId) {
  state.selectedConvId = conversationId;
  state.messages = [];
  state.lastSeq = 0;
  renderConversations();
  const conv = getSelectedConv();
  if (conv && state.phoneOpen && isWhatsAppSim && conv.contactIdentity) {
    $('phone-from-input').value = conv.contactIdentity;
    if (conv.contactName) $('phone-name-input').value = conv.contactName;
    void loadPhoneFeed();
  }
  await loadSelectedConversationDetails(true);
}

async function loadSelectedConversationDetails(fullReload) {
  const convId = state.selectedConvId;
  if (!convId) return;
  const after = fullReload ? 0 : state.lastSeq;
  const [msgRes, wfRes, notesRes, evRes] = await Promise.all([
    api(`/v1/conversations/${convId}/messages${after > 0 ? `?after=${after}` : ''}`),
    api(`/v1/conversations/${convId}/workflow`).catch(() => ({ item: null })),
    api(`/v1/conversations/${convId}/notes`).catch(() => ({ items: [] })),
    api(`/v1/conversations/${convId}/evidence`).catch(() => ({ items: [] }))
  ]);

  if (fullReload) {
    state.messages = msgRes.items || [];
  } else {
    // Re-fetch full when delivery statuses on prior messages might have changed
    const freshAll = await api(`/v1/conversations/${convId}/messages`);
    state.messages = freshAll.items || [];
  }
  state.lastSeq = state.messages.length > 0 ? state.messages[state.messages.length - 1].seq : 0;
  state.workflowInstance = wfRes.item || null;
  state.notes = notesRes.items || [];
  state.evidence = evRes.items || [];

  renderSelectedConversation();
}

function renderSelectedHeader() {
  const c = getSelectedConv();
  const actions = $('chat-actions');
  if (!c) {
    $('chat-title').textContent = t('selectConversation');
    $('chat-meta').textContent = '';
    actions.classList.add('hidden');
    $('composer-box').classList.add('hidden');
    $('window-banner').classList.add('hidden');
    $('unknown-banner').classList.add('hidden');
    $('contact-summary-card').classList.add('hidden');
    $('transfer-card').classList.add('hidden');
    $('workflow-card').classList.add('hidden');
    $('evidence-card').classList.add('hidden');
    $('notes-card').classList.add('hidden');
    return;
  }

  $('chat-title').textContent = c.contactName || c.contactIdentity || `Conversa ${c.id.slice(0, 8)}`;
  $('chat-meta').textContent =
    `${t(`state${c.state}`)} · Epoch ${c.epoch} · ${c.department || t('noDepartment')} · ${c.assignedUserName || t('contactUnassigned')}`;

  actions.classList.remove('hidden');
  const canResume = ['supervisor', 'admin'].includes(state.user.role);
  const isMine = c.state === 'HUMAN' && c.assignedUserId === state.user.user_id;
  const allowed = {
    claim: c.state === 'QUEUED',
    handoff: c.state === 'BOT',
    release: isMine,
    resume: isMine && canResume,
    reopen: c.state === 'CLOSED',
    close: c.state !== 'CLOSED' && (c.state !== 'HUMAN' || isMine)
  };
  for (const btn of actions.querySelectorAll('button[data-action]')) {
    const act = btn.dataset.action;
    btn.classList.toggle('hidden', !allowed[act]);
  }

  const showWindowWarn = c.channelProvider === 'whatsapp' && !c.windowOpen;
  $('window-banner').classList.toggle('hidden', !showWindowWarn);
  $('template-row').classList.toggle('hidden', !showWindowWarn);

  const hasUnknownOrFail = state.messages.some(
    (m) => m.delivery && (m.delivery.state === 'UNKNOWN' || m.delivery.state === 'FAILED' || m.delivery.failed)
  );
  $('unknown-banner').classList.toggle('hidden', !hasUnknownOrFail);

  $('composer-box').classList.remove('hidden');
  const canSendCustomer = isMine;
  $('reply-input').disabled = !canSendCustomer;
  $('reply-submit-btn').disabled = !canSendCustomer;
  $('copilot-btn').disabled = !canSendCustomer;
  $('reply-disabled-hint').classList.toggle('hidden', canSendCustomer);

  // Contact summary KV
  $('contact-summary-card').classList.remove('hidden');
  const kv = $('contact-kv');
  kv.innerHTML = '';
  const rows = [
    [t('contactPhone'), c.contactIdentity || '—'],
    [t('adminDepartment'), c.department || t('noDepartment')],
    [t('contactAssigned'), c.assignedUserName || t('contactUnassigned')],
    [t('contactWindow'), c.windowOpen ? t('windowOpen') : t('windowClosed')]
  ];
  for (const [k, v] of rows) {
    const dk = document.createElement('div');
    dk.className = 'kv-k';
    dk.textContent = k;
    const dv = document.createElement('div');
    dv.className = 'kv-v';
    dv.textContent = v;
    kv.append(dk, dv);
  }

  $('transfer-card').classList.toggle('hidden', c.state === 'CLOSED');
  $('transfer-dept-select').value = c.department || '';
  $('transfer-user-select').value = c.assignedUserId || '';
}

function formatDeliveryLabel(delivery) {
  if (!delivery) return { text: '', isErr: false };
  if (delivery.state === 'UNKNOWN') return { text: `${t('deliveryUnknown')} (${delivery.errorCode || ''})`, isErr: true };
  if (delivery.state === 'FAILED' || delivery.failed) {
    return { text: `${t('deliveryFailed')}${delivery.errorCode ? ` · ${delivery.errorCode}` : ''}`, isErr: true };
  }
  if (delivery.state === 'CANCELLED') {
    return { text: `${t('deliveryCancelled')}${delivery.errorCode ? ` · ${delivery.errorCode}` : ''}`, isErr: true };
  }
  const st = delivery.status;
  if (st === 'read') return { text: t('deliveryRead'), isErr: false };
  if (st === 'delivered') return { text: t('deliveryDelivered'), isErr: false };
  if (st === 'sent') return { text: t('deliverySent'), isErr: false };
  return { text: t('deliveryQueued'), isErr: false };
}

function renderSelectedConversation() {
  renderSelectedHeader();
  const c = getSelectedConv();
  const box = $('chat-messages');
  if (!c) return;

  box.innerHTML = '';
  for (const m of state.messages) {
    const wrap = document.createElement('div');
    wrap.className = `msg-bubble ${m.direction} ${m.actor}`;

    const head = document.createElement('div');
    head.className = 'msg-head';
    const actorSpan = document.createElement('span');
    const actorKey =
      m.actor === 'customer' ? 'actorCustomer'
        : m.actor === 'bot' ? 'actorBot'
          : m.actor === 'human' ? 'actorHuman' : 'actorSystem';
    actorSpan.textContent = `#${m.seq} · ${t(actorKey)}`;
    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTimestamp(m.createdAt, state.locale);
    head.append(actorSpan, timeSpan);

    const bodyEl = document.createElement('div');
    bodyEl.textContent = m.body;

    wrap.append(head, bodyEl);
    if (m.delivery) {
      const foot = document.createElement('div');
      foot.className = 'msg-foot';
      const del = formatDeliveryLabel(m.delivery);
      const span = document.createElement('span');
      if (del.isErr) span.className = 'err';
      span.textContent = del.text;
      foot.appendChild(span);
      wrap.appendChild(foot);
    }
    box.appendChild(wrap);
  }
  box.scrollTop = box.scrollHeight;

  renderWorkflowCard();
  renderEvidenceCard();
  renderNotesCard();
}

function renderEvidenceCard() {
  const card = $('evidence-card');
  const list = $('evidence-list');
  card.classList.remove('hidden');
  list.innerHTML = '';

  if (!state.evidence || state.evidence.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.style.fontSize = '12px';
    p.textContent = t('evidenceEmpty');
    list.appendChild(p);
    return;
  }

  for (const ev of state.evidence) {
    const item = document.createElement('div');
    item.className = 'note-item';
    item.style.background = '#eef2ff';
    item.style.borderColor = '#c7d2fe';
    const head = document.createElement('div');
    head.className = 'note-item-head';
    head.style.color = '#3730a3';
    const fname = document.createElement('span');
    const lines = ev.startLine ? ` (L${ev.startLine}${ev.endLine ? `-${ev.endLine}` : ''})` : '';
    fname.textContent = `📄 ${ev.filename}${lines}`;
    const score = document.createElement('span');
    score.textContent = `${Math.round((ev.score || 0) * 100)}%`;
    head.append(fname, score);
    const snip = document.createElement('div');
    snip.textContent = ev.snippet;
    item.append(head, snip);
    list.appendChild(item);
  }
}

function renderWorkflowCard() {
  const card = $('workflow-card');
  const form = $('workflow-edit-form');
  card.classList.remove('hidden');
  form.innerHTML = '';

  const def = state.activeWorkflowDef;
  const inst = state.workflowInstance;
  if (!def && !inst) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.style.fontSize = '12px';
    p.textContent = t('recordNoWorkflow');
    form.appendChild(p);
    return;
  }

  const fields = def?.fields || Object.keys(inst?.fields || {}).map((key) => ({ key, label: key, type: 'string', required: false }));
  const values = inst?.fields || {};

  for (const f of fields) {
    const lbl = document.createElement('label');
    lbl.className = 'field';
    const span = document.createElement('span');
    span.textContent = `${f.label}${f.required ? ' *' : ''}`;
    const input = document.createElement('input');
    input.name = f.key;
    input.type = f.type === 'integer' ? 'number' : 'text';
    input.value = values[f.key] !== null && values[f.key] !== undefined ? String(values[f.key]) : '';
    lbl.append(span, input);
    form.appendChild(lbl);
  }

  const submit = document.createElement('button');
  submit.className = 'btn btn-sm';
  submit.type = 'submit';
  submit.textContent = t('recordSave');
  form.appendChild(submit);

  const exportBar = $('workflow-export-actions');
  if (exportBar) {
    exportBar.classList.toggle('hidden', !inst);
  }
}

function renderNotesCard() {
  const card = $('notes-card');
  const list = $('notes-list');
  card.classList.remove('hidden');
  list.innerHTML = '';

  if (state.notes.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.style.fontSize = '12px';
    p.textContent = t('notesEmpty');
    list.appendChild(p);
    return;
  }

  for (const n of state.notes) {
    const item = document.createElement('div');
    item.className = 'note-item';
    const head = document.createElement('div');
    head.className = 'note-item-head';
    const a = document.createElement('span');
    a.textContent = n.authorName;
    const ts = document.createElement('span');
    ts.textContent = formatTimestamp(n.createdAt, state.locale);
    head.append(a, ts);
    const body = document.createElement('div');
    body.textContent = n.body;
    item.append(head, body);
    list.appendChild(item);
  }
}

async function loadMetrics() {
  const m = await api('/v1/metrics');
  const grid = $('metrics-grid');
  grid.innerHTML = '';
  const cards = [
    { label: t('metricBot'), value: m.countsByState.BOT, cls: 'accent' },
    { label: t('metricQueued'), value: m.countsByState.QUEUED, cls: '' },
    { label: t('metricHuman'), value: m.countsByState.HUMAN, cls: 'accent' },
    { label: t('metricClosed'), value: m.countsByState.CLOSED, cls: '' },
    { label: t('metricSlaBreached'), value: m.breachedSlaCount, cls: m.breachedSlaCount > 0 ? 'danger' : '' },
    { label: t('metricAvgWait'), value: formatDuration(m.avgWaitSeconds, state.locale), cls: '' },
    { label: t('metricOutboxUnknown'), value: m.outboxByState.UNKNOWN, cls: m.outboxByState.UNKNOWN > 0 ? 'danger' : '' },
    { label: t('metricDeliveryFailed'), value: m.deliveryFailedCount, cls: m.deliveryFailedCount > 0 ? 'danger' : '' }
  ];
  for (const card of cards) {
    const el = document.createElement('div');
    el.className = `kpi-card ${card.cls}`;
    const l = document.createElement('div');
    l.className = 'kpi-label';
    l.textContent = card.label;
    const v = document.createElement('div');
    v.className = 'kpi-val';
    v.textContent = String(card.value);
    el.append(l, v);
    grid.appendChild(el);
  }
}

async function loadAdminData() {
  const [usersRes, deptsRes, wfRes, ragRes, exportRes] = await Promise.all([
    api('/v1/admin/users').catch(() => ({ items: [] })),
    api('/v1/departments').catch(() => ({ items: [] })),
    api('/v1/workflows').catch(() => ({ active: null, items: [] })),
    api('/v1/admin/rag').catch(() => null),
    api('/v1/admin/export-destination').catch(() => null)
  ]);
  state.members = usersRes.items || [];
  state.departments = deptsRes.items || [];
  state.activeWorkflowDef = wfRes.active || null;
  state.ragAdmin = ragRes;
  state.exportAdmin = exportRes;
  renderDepartmentOptions();
  renderTransferSelectors();
  renderRagAdmin();
  renderExportAdmin();

  const uBody = $('admin-users-tbody');
  uBody.innerHTML = '';
  const isAdmin = state.user.role === 'admin';
  $('admin-user-form').classList.toggle('hidden', !isAdmin);

  for (const u of state.members) {
    const tr = document.createElement('tr');
    const cells = [u.displayName, u.email, u.role, u.department || '—', u.active ? t('adminActive') : t('adminInactive')];
    for (const val of cells) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.appendChild(td);
    }
    const actTd = document.createElement('td');
    if (isAdmin && u.userId !== state.user.user_id) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-secondary btn-sm';
      btn.type = 'button';
      btn.textContent = t('adminToggleActive');
      btn.onclick = async () => {
        await api(`/v1/admin/users/${u.userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ active: !u.active })
        });
        await loadAdminData();
      };
      actTd.appendChild(btn);
    }
    tr.appendChild(actTd);
    uBody.appendChild(tr);
  }

  const dBody = $('admin-depts-tbody');
  dBody.innerHTML = '';
  for (const d of state.departments) {
    const tr = document.createElement('tr');
    for (const val of [d.slug, d.name, String(d.slaMinutes)]) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.appendChild(td);
    }
    dBody.appendChild(tr);
  }

  if (state.activeWorkflowDef) {
    $('wf-name-input').value = state.activeWorkflowDef.name;
    $('wf-prompt-input').value = state.activeWorkflowDef.systemPrompt;
    $('wf-completion-input').value = state.activeWorkflowDef.completionMessage || '';
    $('wf-fields-input').value = JSON.stringify(state.activeWorkflowDef.fields, null, 2);
    $('wf-stages-input').value = JSON.stringify(state.activeWorkflowDef.stages || [], null, 2);
    $('wf-target-dept-input').value = state.activeWorkflowDef.targetDepartment || '';
    $('wf-handoff-dept-input').value = state.activeWorkflowDef.handoffDepartment || '';
    $('wf-export-complete-input').checked = state.activeWorkflowDef.exportOnComplete !== false;
  }
}

function renderExportAdmin() {
  const data = state.exportAdmin;
  const listEl = $('admin-export-deliveries');
  if (!data) return;
  const dest = data.destination;
  if (dest) {
    $('export-dest-name').value = dest.name || 'ERP Webhook';
    $('export-dest-url').value = dest.targetUrl || '';
    $('export-trig-complete').checked = Boolean(dest.triggerOnComplete);
    $('export-trig-handoff').checked = Boolean(dest.triggerOnHandoff);
    $('export-enabled').checked = Boolean(dest.enabled);
  }
  listEl.innerHTML = '';
  const deliveries = data.deliveries || [];
  if (deliveries.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = t('adminExportDeliveriesEmpty');
    listEl.appendChild(p);
    return;
  }
  const ul = document.createElement('ul');
  ul.className = 'conv-list';
  for (const d of deliveries) {
    const li = document.createElement('li');
    li.className = 'conv-card';
    li.style.cursor = 'default';
    li.textContent = `${d.state} · ${d.eventType} · HTTP ${d.httpStatus ?? '—'} · ${formatTimestamp(d.createdAt, state.locale)}${d.lastError ? ` (${d.lastError})` : ''}`;
    ul.appendChild(li);
  }
  listEl.appendChild(ul);
}

function renderRagAdmin() {
  const data = state.ragAdmin;
  const badge = $('rag-health-badge');
  if (!data) {
    badge.textContent = t('adminRagOffline');
    badge.className = 'tag sla-danger';
    return;
  }

  const ok = Boolean(data.health?.ok);
  badge.textContent = ok
    ? `${t('adminRagOnline')} · ${data.health.vectorsCount ?? 0} vetores`
    : t('adminRagOffline');
  badge.className = ok ? 'tag HUMAN' : 'tag sla-danger';

  const cfg = data.config;
  $('rag-enabled-input').checked = Boolean(cfg?.enabled);
  $('rag-topk-input').value = String(cfg?.topK ?? 5);
  $('rag-minscore-input').value = String(cfg?.minScore ?? 0.25);

  const sel = $('rag-collection-select');
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = t('adminRagSelectNone');
  sel.appendChild(none);
  for (const col of data.collections || []) {
    const opt = document.createElement('option');
    opt.value = col.id;
    opt.dataset.name = col.name;
    opt.textContent = `${col.name} (${col.documentCount} docs)`;
    sel.appendChild(opt);
  }
  sel.value = cfg?.collectionId || '';

  const colRef = cfg?.collectionName || cfg?.collectionId || 'piloto-etiquetas';
  $('rag-cli-hint').textContent =
    `node /home/roberto/projects/maia-rag/src/cli/index.js add ./catalogo.pdf --collection "${colRef}"`;

  const docsEl = $('rag-docs-list');
  docsEl.innerHTML = '';
  const docs = data.documents || [];
  if (docs.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = t('adminRagDocsEmpty');
    docsEl.appendChild(p);
  } else {
    const ul = document.createElement('ul');
    ul.className = 'conv-list';
    for (const d of docs) {
      const li = document.createElement('li');
      li.className = 'conv-card';
      li.style.cursor = 'default';
      li.textContent = `📄 ${d.filename} · ${d.status} (${d.chunkCount} chunks)`;
      ul.appendChild(li);
    }
    docsEl.appendChild(ul);
  }
}

async function loadPhoneFeed() {
  if (!isWhatsAppSim) return;
  const phone = $('phone-from-input').value.trim();
  const data = await api(`/v1/whatsapp-emulator/messages?phone=${encodeURIComponent(phone)}`);
  const screen = $('phone-screen');
  screen.innerHTML = '';
  for (const m of data.items || []) {
    const div = document.createElement('div');
    div.className = `wa-bubble ${m.direction === 'customer_to_business' ? 'from-customer' : 'from-business'}`;
    const body = document.createElement('div');
    body.textContent = m.body;
    const meta = document.createElement('div');
    meta.className = 'wa-meta';
    const tick = m.status === 'read' ? '✓✓' : m.status === 'delivered' ? '✓✓' : m.status === 'failed' ? '⚠' : '✓';
    meta.textContent = `${formatTimestamp(m.createdAt, state.locale)} ${m.direction === 'business_to_customer' ? tick : ''}`;
    div.append(body, meta);
    screen.appendChild(div);
  }
  screen.scrollTop = screen.scrollHeight;
}

// Event bindings
$('login-form').onsubmit = async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  const fd = new FormData(e.target);
  try {
    const user = await api('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(fd))
    });
    setAuth(user);
  } catch (err) {
    $('login-error').textContent = err.message;
  }
};

$('logout-btn').onclick = async () => {
  await api('/v1/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined);
  setAuth(null);
};

$('locale-select').onchange = async (e) => {
  state.locale = e.target.value;
  applyTranslations();
  if (state.user) {
    await api('/v1/auth/locale', { method: 'PATCH', body: JSON.stringify({ locale: state.locale }) }).catch(() => undefined);
  }
};

$('main-nav').onclick = (e) => {
  const btn = e.target.closest('button[data-view]');
  if (btn) switchView(btn.dataset.view);
};

$('queue-pills').onclick = (e) => {
  const btn = e.target.closest('button[data-queue]');
  if (!btn) return;
  state.queue = btn.dataset.queue;
  for (const p of $('queue-pills').querySelectorAll('.pill')) {
    p.classList.toggle('active', p.dataset.queue === state.queue);
  }
  void loadConversations();
};

$('dept-filter').onchange = (e) => {
  state.department = e.target.value;
  void loadConversations();
};

$('search-input').oninput = (e) => {
  state.search = e.target.value;
  void loadConversations();
};

$('refresh-btn').onclick = () => void scheduleRefresh(true);

$('chat-actions').onclick = async (e) => {
  const btn = e.target.closest('button[data-action]');
  const c = getSelectedConv();
  if (!btn || !c) return;
  const action = btn.dataset.action;
  try {
    await api(`/v1/conversations/${c.id}/${action}`, {
      method: 'POST',
      headers: { 'idempotency-key': `${action}-${c.id}-${Date.now()}` },
      body: JSON.stringify({ expected_epoch: c.epoch })
    });
    await scheduleRefresh(true);
  } catch (err) {
    alert(err.message);
  }
};

$('tab-reply').onclick = () => {
  state.composerTab = 'reply';
  $('tab-reply').classList.add('active');
  $('tab-note').classList.remove('active');
  $('composer-box').classList.remove('note-mode');
  $('reply-form').classList.remove('hidden');
  $('note-form').classList.add('hidden');
};

$('tab-note').onclick = () => {
  state.composerTab = 'note';
  $('tab-note').classList.add('active');
  $('tab-reply').classList.remove('active');
  $('composer-box').classList.add('note-mode');
  $('note-form').classList.remove('hidden');
  $('reply-form').classList.add('hidden');
};

$('copilot-btn').onclick = async () => {
  const c = getSelectedConv();
  if (!c) return;
  const btn = $('copilot-btn');
  btn.disabled = true;
  btn.textContent = t('copilotThinking');
  try {
    const res = await api(`/v1/conversations/${c.id}/suggest`, { method: 'POST', body: '{}' });
    if (res.draft) {
      $('reply-input').value = res.draft;
      $('copilot-banner').classList.remove('hidden');
    }
    if (Array.isArray(res.evidence) && res.evidence.length > 0) {
      state.evidence = res.evidence;
      renderEvidenceCard();
    }
  } catch (err) {
    alert(err.message);
  } finally {
    btn.textContent = t('copilotSuggest');
    renderSelectedHeader();
  }
};

$('reply-form').onsubmit = async (e) => {
  e.preventDefault();
  const c = getSelectedConv();
  if (!c) return;
  const body = $('reply-input').value.trim();
  if (!body) return;
  const tpl = $('template-name-input').value.trim();
  try {
    await api(`/v1/conversations/${c.id}/messages`, {
      method: 'POST',
      headers: { 'idempotency-key': `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` },
      body: JSON.stringify({
        body,
        ...(tpl ? { template_name: tpl, template_language: state.locale === 'en' ? 'en_US' : 'pt_BR' } : {})
      })
    });
    $('reply-input').value = '';
    $('template-name-input').value = '';
    $('copilot-banner').classList.add('hidden');
    await scheduleRefresh(true);
  } catch (err) {
    alert(err.message);
  }
};

$('note-form').onsubmit = async (e) => {
  e.preventDefault();
  const c = getSelectedConv();
  if (!c) return;
  const body = $('note-input').value.trim();
  if (!body) return;
  try {
    await api(`/v1/conversations/${c.id}/notes`, {
      method: 'POST',
      body: JSON.stringify({ body })
    });
    $('note-input').value = '';
    await scheduleRefresh(true);
  } catch (err) {
    alert(err.message);
  }
};

$('transfer-form').onsubmit = async (e) => {
  e.preventDefault();
  const c = getSelectedConv();
  if (!c) return;
  const department = $('transfer-dept-select').value || null;
  const assignUserId = $('transfer-user-select').value || null;
  try {
    await api(`/v1/conversations/${c.id}/transfer`, {
      method: 'POST',
      headers: { 'idempotency-key': `xfer-${c.id}-${Date.now()}` },
      body: JSON.stringify({
        expected_epoch: c.epoch,
        department,
        assign_user_id: assignUserId
      })
    });
    await scheduleRefresh(true);
  } catch (err) {
    alert(err.message);
  }
};

$('workflow-edit-form').onsubmit = async (e) => {
  e.preventDefault();
  const c = getSelectedConv();
  if (!c) return;
  const fd = new FormData(e.target);
  const fields = {};
  const defFields = state.activeWorkflowDef?.fields || [];
  const typesByKey = Object.fromEntries(defFields.map((f) => [f.key, f.type]));
  for (const [k, raw] of fd.entries()) {
    const str = String(raw).trim();
    if (!str) fields[k] = null;
    else if (typesByKey[k] === 'integer') fields[k] = Number.parseInt(str, 10);
    else fields[k] = str;
  }
  try {
    await api(`/v1/conversations/${c.id}/workflow`, {
      method: 'PATCH',
      body: JSON.stringify({ fields })
    });
    $('workflow-save-msg').textContent = t('recordSaved');
    setTimeout(() => { $('workflow-save-msg').textContent = ''; }, 3000);
    await scheduleRefresh(true);
  } catch (err) {
    alert(err.message);
  }
};

$('admin-user-form').onsubmit = async (e) => {
  e.preventDefault();
  $('admin-user-msg').textContent = '';
  const fd = new FormData(e.target);
  try {
    await api('/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        display_name: fd.get('display_name'),
        email: fd.get('email'),
        password: fd.get('password'),
        role: fd.get('role'),
        department: fd.get('department') || null
      })
    });
    e.target.reset();
    await loadAdminData();
  } catch (err) {
    $('admin-user-msg').textContent = err.message;
  }
};

$('admin-dept-form').onsubmit = async (e) => {
  e.preventDefault();
  $('admin-dept-msg').textContent = '';
  const fd = new FormData(e.target);
  try {
    await api('/v1/admin/departments', {
      method: 'POST',
      body: JSON.stringify({
        slug: fd.get('slug'),
        name: fd.get('name'),
        sla_minutes: Number(fd.get('sla_minutes'))
      })
    });
    e.target.reset();
    await loadAdminData();
  } catch (err) {
    $('admin-dept-msg').textContent = err.message;
  }
};

$('admin-rag-config-form').onsubmit = async (e) => {
  e.preventDefault();
  $('admin-rag-msg').textContent = '';
  const sel = $('rag-collection-select');
  const selectedOpt = sel.options[sel.selectedIndex];
  try {
    await api('/v1/admin/rag', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: $('rag-enabled-input').checked,
        collection_id: sel.value || null,
        collection_name: selectedOpt?.dataset?.name || null,
        top_k: Number($('rag-topk-input').value),
        min_score: Number($('rag-minscore-input').value)
      })
    });
    $('admin-rag-msg').textContent = t('adminRagSaved');
    await loadAdminData();
  } catch (err) {
    alert(err.message);
  }
};

$('admin-rag-newcol-form').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('rag-newcol-name').value.trim();
  if (!name) return;
  try {
    await api('/v1/admin/rag/collections', {
      method: 'POST',
      body: JSON.stringify({ name, bind: true })
    });
    $('rag-newcol-name').value = '';
    await loadAdminData();
  } catch (err) {
    alert(err.message);
  }
};

$('admin-rag-upload-form').onsubmit = async (e) => {
  e.preventDefault();
  $('admin-rag-upload-msg').textContent = '';
  try {
    await api('/v1/admin/rag/documents', {
      method: 'POST',
      body: JSON.stringify({
        filename: $('rag-doc-filename').value.trim(),
        content: $('rag-doc-content').value
      })
    });
    $('rag-doc-filename').value = '';
    $('rag-doc-content').value = '';
    $('admin-rag-upload-msg').textContent = t('adminRagUploaded');
    await loadAdminData();
  } catch (err) {
    alert(err.message);
  }
};

$('admin-workflow-form').onsubmit = async (e) => {
  e.preventDefault();
  $('admin-wf-msg').textContent = '';
  try {
    const fields = JSON.parse($('wf-fields-input').value);
    const rawStages = $('wf-stages-input').value.trim();
    const stages = rawStages ? JSON.parse(rawStages) : [];
    await api('/v1/admin/workflows', {
      method: 'POST',
      body: JSON.stringify({
        name: $('wf-name-input').value.trim(),
        system_prompt: $('wf-prompt-input').value,
        completion_message: $('wf-completion-input').value.trim() || null,
        fields,
        stages,
        target_department: $('wf-target-dept-input').value.trim() || null,
        handoff_department: $('wf-handoff-dept-input').value.trim() || null,
        export_on_complete: $('wf-export-complete-input').checked
      })
    });
    $('admin-wf-msg').textContent = t('adminWorkflowSaved');
    await loadAdminData();
  } catch (err) {
    alert(err.message);
  }
};

$('conv-export-json-btn').onclick = () => {
  const c = getSelectedConv();
  if (!c) return;
  window.open(`/v1/conversations/${encodeURIComponent(c.id)}/export?format=json`, '_blank', 'noopener');
};

$('conv-export-csv-btn').onclick = () => {
  const c = getSelectedConv();
  if (!c) return;
  window.open(`/v1/conversations/${encodeURIComponent(c.id)}/export?format=csv`, '_blank', 'noopener');
};

$('conv-export-push-btn').onclick = async () => {
  const c = getSelectedConv();
  if (!c) return;
  $('workflow-export-msg').textContent = '';
  try {
    await api(`/v1/conversations/${c.id}/export/push`, { method: 'POST', body: '{}' });
    $('workflow-export-msg').textContent = t('exportPushQueued');
  } catch (err) {
    alert(err.message);
  }
};

$('admin-export-form').onsubmit = async (e) => {
  e.preventDefault();
  $('admin-export-msg').textContent = '';
  try {
    const secret = $('export-dest-secret').value.trim();
    await api('/v1/admin/export-destination', {
      method: 'PUT',
      body: JSON.stringify({
        name: $('export-dest-name').value.trim(),
        target_url: $('export-dest-url').value.trim(),
        ...(secret ? { signing_secret: secret } : {}),
        trigger_on_complete: $('export-trig-complete').checked,
        trigger_on_handoff: $('export-trig-handoff').checked,
        enabled: $('export-enabled').checked
      })
    });
    $('export-dest-secret').value = '';
    $('admin-export-msg').textContent = t('adminExportSaved');
    await loadAdminData();
  } catch (err) {
    alert(err.message);
  }
};

// Phone Simulator Drawer
$('toggle-phone-btn').onclick = () => {
  state.phoneOpen = !state.phoneOpen;
  $('phone-drawer').classList.toggle('hidden', !state.phoneOpen);
  $('phone-fault-wrap').classList.toggle('hidden', !isWhatsAppSim);
  $('phone-tools').classList.toggle('hidden', !isWhatsAppSim);
  if (state.phoneOpen && isWhatsAppSim) void loadPhoneFeed();
};

$('close-phone-btn').onclick = () => {
  state.phoneOpen = false;
  $('phone-drawer').classList.add('hidden');
};

$('phone-from-input').onchange = () => {
  if (isWhatsAppSim) void loadPhoneFeed();
};

$('phone-fault-select').onchange = async (e) => {
  if (!isWhatsAppSim) return;
  await api('/v1/whatsapp-emulator/fault', {
    method: 'POST',
    body: JSON.stringify({ mode: e.target.value, one_shot: e.target.value !== 'normal' })
  }).catch(() => undefined);
};

$('phone-send-form').onsubmit = async (e) => {
  e.preventDefault();
  const body = $('phone-msg-input').value.trim();
  if (!body) return;
  const from = $('phone-from-input').value.trim();
  const name = $('phone-name-input').value.trim();
  try {
    if (isWhatsAppSim) {
      await api('/v1/whatsapp-emulator/inbound', {
        method: 'POST',
        body: JSON.stringify({ from, contact_name: name || undefined, body })
      });
    } else {
      await api('/v1/simulator/inbound', {
        method: 'POST',
        body: JSON.stringify({
          event_key: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          channel_external_number: '5511999990001',
          contact_identity: { type: 'simulator_id', value: from, display_name: name || undefined },
          body
        })
      });
    }
    $('phone-msg-input').value = '';
    setTimeout(() => void scheduleRefresh(true), 350);
  } catch (err) {
    alert(err.message);
  }
};

$('phone-expire-btn').onclick = async () => {
  const c = getSelectedConv();
  if (!c || !isWhatsAppSim) return;
  await api(`/v1/whatsapp-emulator/conversations/${c.id}/expire-window`, {
    method: 'POST',
    body: '{}'
  });
  alert(t('phoneWindowExpiredDone'));
  await scheduleRefresh(true);
};

// Bootstrap session
applyTranslations();
api('/v1/auth/me').then(setAuth).catch(() => setAuth(null));

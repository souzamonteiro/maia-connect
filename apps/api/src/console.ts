export const CONSOLE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Maia Connect — Console F1 (Simulador)</title>
  <link rel="stylesheet" href="/console.css" />
</head>
<body>
  <header class="topbar">
    <div>
      <strong>Maia Connect</strong>
      <span class="badge">SIMULADOR LOCAL (sem envio real)</span>
    </div>
    <div id="session-info" class="session-info">Não autenticado</div>
  </header>

  <main class="container">
    <section id="login-panel" class="card">
      <h2>Entrar no Tenant</h2>
      <form id="login-form" class="grid-form">
        <label>Tenant Slug <input name="tenant_slug" value="piloto" required /></label>
        <label>E-mail <input name="email" type="email" value="atendente@piloto.local" required /></label>
        <label>Senha <input name="password" type="password" required placeholder="Senha do seed local" /></label>
        <button type="submit">Entrar</button>
      </form>
      <p id="login-error" class="error"></p>
    </section>

    <section id="workspace" class="workspace hidden">
      <div class="col">
        <div class="card">
          <div class="row-between">
            <h2>Simulador Inbound</h2>
            <button id="logout-btn" class="secondary" type="button">Sair</button>
          </div>
          <form id="sim-form" class="grid-form">
            <label><span id="channel-label">Número do Canal</span> <input id="channel-input" name="channel_external_number" value="5511999990001" required /></label>
            <label><span id="contact-label">ID Simulado do Cliente</span> <input id="contact-input" name="contact_value" value="cliente-001" required /></label>
            <label>Nome do Cliente <input name="display_name" value="Maria Etiquetas" /></label>
            <label>Mensagem <textarea name="body" rows="2" required>Olá, gostaria de orçamento para 5000 etiquetas.</textarea></label>
            <button type="submit">Injetar Mensagem Simulada</button>
          </form>
          <p id="sim-status" class="muted"></p>
        </div>

        <div class="card">
          <div class="row-between">
            <h2>Conversas</h2>
            <button id="refresh-btn" class="secondary" type="button">Atualizar</button>
          </div>
          <ul id="conv-list" class="list"></ul>
        </div>
      </div>

      <div class="col wide">
        <div class="card">
          <div class="row-between">
            <h2 id="conv-title">Selecione uma conversa</h2>
            <div id="conv-actions" class="actions hidden">
              <button data-action="claim" type="button">Assumir (Claim)</button>
              <button data-action="handoff" type="button" class="secondary">Fila (Handoff)</button>
              <button data-action="release" type="button" class="secondary">Liberar</button>
              <button data-action="resume" type="button" class="secondary">Devolver p/ IA</button>
              <button data-action="close" type="button" class="danger">Fechar</button>
              <button id="expire-window-btn" type="button" class="secondary hidden">Simular Janela &gt;24h</button>
            </div>
          </div>
          <p id="conv-meta" class="muted"></p>
          <div id="messages-box" class="messages"></div>
          <form id="sim-reply-form" class="msg-form hidden">
            <input name="body" placeholder="Enviar como CLIENTE (simula WhatsApp -> Bot)..." required />
            <button type="submit" class="secondary">Enviar como Cliente</button>
          </form>
          <form id="msg-form" class="msg-form hidden" style="margin-top:8px">
            <input name="body" placeholder="Enviar como ATENDENTE humano..." required />
            <input id="template-input" name="template_name" placeholder="Template (opcional fora 24h)" class="hidden" style="max-width:210px" />
            <button type="submit">Enviar como Atendente</button>
          </form>
        </div>

        <div class="card">
          <h2>Ficha / Orçamento Coletado (Workflow)</h2>
          <pre id="workflow-box" class="muted" style="white-space:pre-wrap;margin:0">Selecione uma conversa</pre>
        </div>

        <div id="sim-outbox" class="card">
          <h2>Outbox (Simulador)</h2>
          <ul id="outbox-list" class="list compact"></ul>
        </div>
      </div>
    </section>
  </main>

  <script src="/console.js" defer></script>
</body>
</html>`;

export const CONSOLE_CSS = `* { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
body { margin: 0; background: #f4f6f8; color: #1a202c; }
.topbar { display: flex; justify-content: space-between; align-items: center; padding: 12px 20px; background: #1e293b; color: #fff; }
.badge { margin-left: 10px; padding: 3px 8px; border-radius: 4px; background: #f59e0b; color: #111; font-size: 12px; font-weight: 600; }
.session-info { font-size: 13px; color: #cbd5e1; }
.container { max-width: 1200px; margin: 20px auto; padding: 0 16px; }
.workspace { display: grid; grid-template-columns: 360px 1fr; gap: 16px; }
.workspace.hidden, .hidden { display: none !important; }
.col { display: flex; flex-direction: column; gap: 16px; }
.card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; }
h2 { margin: 0 0 12px 0; font-size: 16px; }
.grid-form { display: flex; flex-direction: column; gap: 10px; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; }
input, textarea { padding: 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 14px; }
button { padding: 8px 12px; border: 0; border-radius: 6px; background: #2563eb; color: #fff; font-weight: 600; cursor: pointer; }
button:disabled { opacity: 0.4; cursor: not-allowed; }
button.secondary { background: #e2e8f0; color: #1e293b; }
button.danger { background: #dc2626; color: #fff; }
.row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; }
.list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.list li { padding: 10px; border: 1px solid #e2e8f0; border-radius: 6px; cursor: pointer; font-size: 13px; }
.list li.active { border-color: #2563eb; background: #eff6ff; }
.messages { min-height: 220px; max-height: 360px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px; display: flex; flex-direction: column; gap: 8px; background: #f8fafc; margin-bottom: 10px; }
.msg { padding: 8px 10px; border-radius: 6px; max-width: 80%; font-size: 13px; }
.msg.inbound { align-self: flex-start; background: #fff; border: 1px solid #cbd5e1; }
.msg.outbound { align-self: flex-end; background: #dbeafe; border: 1px solid #93c5fd; }
.msg-form { display: flex; gap: 8px; }
.msg-form input { flex: 1; }
.error { color: #dc2626; font-size: 13px; margin: 8px 0 0; }
.muted { color: #64748b; font-size: 13px; margin: 6px 0; }
@media (max-width: 860px) { .workspace { grid-template-columns: 1fr; } }
`;

export const CONSOLE_JS = `const appMode = document.body.getAttribute('data-mode') || 'simulator';
const isSimulator = appMode === 'simulator';
const isWhatsAppSim = appMode === 'whatsapp_simulator';
const canInjectInbound = isSimulator || isWhatsAppSim;

if (!canInjectInbound) {
  document.getElementById('sim-form').classList.add('hidden');
}
if (isWhatsAppSim) {
  document.getElementById('channel-label').textContent = 'Phone Number ID (Meta Cloud API)';
  document.getElementById('channel-input').value = '200000000000001';
  document.getElementById('contact-label').textContent = 'WhatsApp do Cliente (E.164)';
  document.getElementById('contact-input').value = '+5511999990002';
  document.getElementById('expire-window-btn').classList.remove('hidden');
  document.getElementById('template-input').classList.remove('hidden');
}
let currentUser = null;
let selectedConv = null;

async function api(path, opts = {}) {
  const { headers, ...rest } = opts;
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...rest,
    headers: { 'content-type': 'application/json', ...(headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.message || 'Erro ' + res.status);
  return data;
}

function setAuth(user) {
  currentUser = user;
  const loginPanel = document.getElementById('login-panel');
  const workspace = document.getElementById('workspace');
  const info = document.getElementById('session-info');
  if (user) {
    loginPanel.classList.add('hidden');
    workspace.classList.remove('hidden');
    info.textContent = user.display_name + ' (' + user.role + ')';
    refreshAll();
  } else {
    loginPanel.classList.remove('hidden');
    workspace.classList.add('hidden');
    info.textContent = 'Não autenticado';
  }
}

async function refreshAll() {
  if (!currentUser) return;
  const [convs, outbox] = await Promise.all([
    api('/v1/conversations'),
    api('/v1/outbox').catch(() => ({ items: [] }))
  ]);
  const convList = document.getElementById('conv-list');
  convList.innerHTML = '';
  for (const c of convs.items) {
    const li = document.createElement('li');
    li.textContent = '[' + c.state + ' | epoch ' + c.epoch + '] ' + c.id.slice(0, 8) + ' (seq ' + c.seq + ')';
    if (selectedConv && selectedConv.id === c.id) {
      li.classList.add('active');
      selectedConv = c;
    }
    li.onclick = () => selectConversation(c);
    convList.appendChild(li);
  }
  const outboxList = document.getElementById('outbox-list');
  outboxList.innerHTML = '';
  for (const o of outbox.items) {
    const li = document.createElement('li');
    li.textContent = o.state + ' | epoch ' + o.expectedEpoch + ' | ' + (o.providerMessageId || o.id.slice(0, 8));
    outboxList.appendChild(li);
  }
  if (selectedConv) await loadMessages(selectedConv);
}

async function selectConversation(c) {
  selectedConv = c;
  document.getElementById('conv-title').textContent = 'Conversa ' + c.id.slice(0, 8);
  document.getElementById('conv-meta').textContent = 'Estado: ' + c.state + ' | Epoch: ' + c.epoch + ' | Seq: ' + c.seq;
  const actionsEl = document.getElementById('conv-actions');
  actionsEl.classList.remove('hidden');
  const allowed = {
    claim: c.state === 'QUEUED',
    handoff: c.state === 'BOT',
    release: c.state === 'HUMAN',
    resume: c.state === 'HUMAN',
    close: c.state !== 'CLOSED'
  };
  for (const btn of actionsEl.querySelectorAll('button[data-action]')) {
    btn.disabled = !allowed[btn.dataset.action];
  }
  document.getElementById('sim-reply-form').classList.toggle('hidden', !canInjectInbound || c.state === 'CLOSED');
  document.getElementById('msg-form').classList.toggle('hidden', c.state !== 'HUMAN');
  await loadMessages(c);
}

async function loadMessages(c) {
  const [data, wf] = await Promise.all([
    api('/v1/conversations/' + c.id + '/messages'),
    api('/v1/conversations/' + c.id + '/workflow').catch(() => ({ item: null }))
  ]);
  const box = document.getElementById('messages-box');
  box.innerHTML = '';
  for (const m of data.items) {
    const div = document.createElement('div');
    div.className = 'msg ' + m.direction;
    const delivery = m.delivery
      ? ' · ' + (m.delivery.status || m.delivery.state) + (m.delivery.failed ? ' · falha de entrega' : '')
        + (m.delivery.errorCode ? ' · ' + m.delivery.errorCode : '')
      : '';
    div.textContent = '#' + m.seq + ' [' + m.actor + ']: ' + m.body + delivery;
    box.appendChild(div);
  }
  const wfBox = document.getElementById('workflow-box');
  wfBox.textContent = wf.item
    ? 'Estado: ' + wf.item.state + ' (rev ' + wf.item.revision + ')\\n' + JSON.stringify(wf.item.fields, null, 2)
    : 'Sem workflow ativo';
}

document.getElementById('login-form').onsubmit = async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';
  try {
    const user = await api('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(fd))
    });
    setAuth(user);
  } catch (err) {
    errEl.textContent = err.message;
  }
};

document.getElementById('logout-btn').onclick = async () => {
  await api('/v1/auth/logout', { method: 'POST', body: '{}' });
  selectedConv = null;
  setAuth(null);
};

document.getElementById('sim-form').onsubmit = async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const statusEl = document.getElementById('sim-status');
  try {
    if (isWhatsAppSim) {
      const res = await api('/v1/whatsapp-emulator/inbound', {
        method: 'POST',
        body: JSON.stringify({
          phone_number_id: fd.get('channel_external_number'),
          from: fd.get('contact_value'),
          contact_name: fd.get('display_name') || undefined,
          body: fd.get('body')
        })
      });
      statusEl.textContent = 'Webhook Meta assinado enviado (' + res.messageId.slice(0, 14) + '). Aguardando worker...';
    } else {
      const res = await api('/v1/simulator/inbound', {
        method: 'POST',
        body: JSON.stringify({
          event_key: 'ui-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          channel_external_number: fd.get('channel_external_number'),
          contact_identity: {
            type: 'simulator_id',
            value: fd.get('contact_value'),
            display_name: fd.get('display_name') || undefined
          },
          body: fd.get('body')
        })
      });
      statusEl.textContent = 'Evento injetado (' + res.inboxId.slice(0, 8) + '). Aguardando worker...';
    }
    setTimeout(refreshAll, 350);
  } catch (err) {
    statusEl.textContent = err.message;
  }
};

document.getElementById('expire-window-btn').onclick = async () => {
  if (!selectedConv || !isWhatsAppSim) return;
  try {
    await api('/v1/whatsapp-emulator/conversations/' + selectedConv.id + '/expire-window', {
      method: 'POST',
      body: '{}'
    });
    await refreshAll();
    alert('Janela de 24h simulada como expirada (>25h). Texto livre será bloqueado; use um template.');
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('refresh-btn').onclick = refreshAll;

document.getElementById('conv-actions').onclick = async (e) => {
  const action = e.target.dataset && e.target.dataset.action;
  if (!action || !selectedConv) return;
  try {
    const updated = await api('/v1/conversations/' + selectedConv.id + '/' + action, {
      method: 'POST',
      headers: { 'idempotency-key': action + '-' + Date.now() },
      body: JSON.stringify({ expected_epoch: selectedConv.epoch })
    });
    selectedConv = updated;
    await refreshAll();
    await selectConversation(updated);
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('sim-reply-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!selectedConv) return;
  const fd = new FormData(e.target);
  const path = isWhatsAppSim
    ? '/v1/whatsapp-emulator/conversations/' + selectedConv.id + '/inbound'
    : '/v1/simulator/conversations/' + selectedConv.id + '/inbound';
  await api(path, {
    method: 'POST',
    body: JSON.stringify({ body: fd.get('body') })
  });
  e.target.reset();
  setTimeout(refreshAll, 500);
};

document.getElementById('msg-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!selectedConv) return;
  const fd = new FormData(e.target);
  const templateName = (fd.get('template_name') || '').toString().trim();
  const payload = { body: fd.get('body') };
  if (templateName) {
    payload.template_name = templateName;
    payload.template_language = 'pt_BR';
  }
  await api('/v1/conversations/' + selectedConv.id + '/messages', {
    method: 'POST',
    headers: { 'idempotency-key': 'msg-' + Date.now() },
    body: JSON.stringify(payload)
  });
  e.target.reset();
  setTimeout(refreshAll, 350);
};

api('/v1/auth/me').then(setAuth).catch(() => setAuth(null));
setInterval(() => { if (currentUser) refreshAll(); }, 3000);
`;

// State
let activeAccountId = 'default';
let accountsList = [];
let antigravityLinks = [];
let subscriptionsList = [];
let availableGroups = [];
let selectedGroupJid = '';
let activeViewerChatId = null;
let activeViewerMessages = [];

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('sseEndpointUrl').textContent = `http://${window.location.host}/sse`;
  fetchAccounts();
  fetchAntigravityLinks();
  fetchSubscriptions();
  setInterval(() => {
    fetchAccounts();
    fetchAntigravityLinks();
    fetchSubscriptions();
  }, 5000);
});

// Accounts
async function fetchAccounts() {
  try {
    const res = await fetch('/api/accounts');
    const data = await res.json();
    accountsList = data.accounts || [];

    renderAccountTabs();
    renderSearchFilterOptions();
    await fetchActiveAccountStatus();
  } catch (err) {
    console.error('Error fetching accounts:', err);
  }
}

function renderAccountTabs() {
  const container = document.getElementById('accountTabs');
  if (!container) return;
  container.innerHTML = '';

  accountsList.forEach((acc) => {
    const isActive = acc.id === activeAccountId;
    const btn = document.createElement('button');
    btn.onclick = () => selectAccount(acc.id);

    const statusDot = acc.isConnected
      ? '<span class="w-2 h-2 rounded-full bg-emerald-400"></span>'
      : '<span class="w-2 h-2 rounded-full bg-amber-400"></span>';

    btn.className = `px-3.5 py-1.5 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition ${
      isActive
        ? 'bg-emerald-600 text-white shadow-md'
        : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800'
    }`;

    btn.innerHTML = `${statusDot} <span>${escapeHtml(acc.name || acc.id)}</span>`;
    container.appendChild(btn);
  });
}

function renderSearchFilterOptions() {
  const select = document.getElementById('searchAccountFilter');
  if (!select) return;
  const currentVal = select.value;
  select.innerHTML = '<option value="all">🌐 Todas las cuentas</option>';

  accountsList.forEach((acc) => {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = `📱 ${acc.name || acc.id}`;
    select.appendChild(opt);
  });

  select.value = currentVal || 'all';
}

function selectAccount(id) {
  activeAccountId = id;
  renderAccountTabs();
  fetchActiveAccountStatus();
}

async function fetchActiveAccountStatus() {
  try {
    const activeAcc = accountsList.find(a => a.id === activeAccountId);
    const titleEl = document.getElementById('activeAccountTitle');
    if (titleEl) titleEl.textContent = `Cuenta: ${activeAcc?.name || activeAccountId}`;

    const btnDelete = document.getElementById('btnDeleteAccount');
    if (btnDelete) {
      if (activeAccountId === 'default') {
        btnDelete.classList.add('hidden');
      } else {
        btnDelete.classList.remove('hidden');
      }
    }

    const res = await fetch('/api/status?account=' + encodeURIComponent(activeAccountId));
    const data = await res.json();

    updateConnectionUi(data);
    updateStatsUi(data.stats);
    updateChatsUi(data.recentChats || []);
  } catch (err) {
    console.error('Error fetching account status:', err);
  }
}

function updateConnectionUi(data) {
  const qrContainer = document.getElementById('qrContainer');
  const userInfo = document.getElementById('userInfoContainer');
  const badge = document.getElementById('globalStatusBadge');

  if (!qrContainer || !userInfo || !badge) return;

  if (data.status === 'connected') {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-emerald-950/60 text-emerald-400 border border-emerald-800/50';
    badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-400"></span> Conectado';

    qrContainer.innerHTML = `
      <div class="text-center space-y-2">
        <div class="w-14 h-14 bg-emerald-900/30 text-emerald-400 rounded-full flex items-center justify-center mx-auto text-2xl border border-emerald-800/40">✓</div>
        <div class="text-sm font-bold text-white">WhatsApp Conectado</div>
        <div class="text-xs text-slate-400 font-mono">Sincronizando mensajes en tiempo real</div>
      </div>
    `;

    userInfo.classList.remove('hidden');
    document.getElementById('userPhone').textContent = data.user?.id ? data.user.id.split(':')[0] : 'Desconocido';
    document.getElementById('userName').textContent = data.user?.name || data.accountName || 'Usuario';
  } else if (data.status === 'qr_ready' && data.qrCodeDataUrl) {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-amber-950/60 text-amber-400 border border-amber-800/50 animate-pulse-slow';
    badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-amber-400"></span> Escanear QR';

    userInfo.classList.add('hidden');
    qrContainer.innerHTML = `
      <div class="text-center space-y-3">
        <div class="bg-white p-2.5 rounded-xl shadow-lg inline-block">
          <img src="${data.qrCodeDataUrl}" alt="QR Code" class="w-48 h-48 block">
        </div>
        <div class="text-xs text-amber-300 font-medium">Abre WhatsApp > Dispositivos vinculados y escanea el código</div>
      </div>
    `;
  } else {
    badge.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-red-950/60 text-red-400 border border-red-800/50';
    badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-red-400"></span> Desconectado';

    userInfo.classList.add('hidden');
    qrContainer.innerHTML = `
      <div class="text-center space-y-2">
        <div class="text-sm font-medium text-red-400">Desconectado</div>
        <div class="text-xs text-slate-500 font-mono">${data.lastDisconnectReason || 'Sin conexión activa'}</div>
      </div>
    `;
  }
}

function updateStatsUi(stats) {
  if (!stats) return;
  document.getElementById('statMessages').textContent = Number(stats.totalMessages || 0).toLocaleString();
  document.getElementById('statChats').textContent = Number(stats.totalChats || 0).toLocaleString();
  document.getElementById('statDbSize').textContent = stats.dbSizeFormatted || '0 MB';
}

function updateChatsUi(chats) {
  const container = document.getElementById('chatsList');
  if (!container) return;

  if (!chats || chats.length === 0) {
    container.innerHTML = '<div class="text-slate-500 text-xs py-4 text-center">No hay chats recientes sincronizados en esta cuenta.</div>';
    return;
  }

  container.innerHTML = chats.map(chat => `
    <div onclick="openChatViewer('${escapeHtml(chat.id)}', '${escapeHtml(chat.name || chat.id)}')"
      class="p-2.5 flex items-center justify-between gap-3 hover:bg-slate-950/80 rounded-xl transition cursor-pointer border border-transparent hover:border-slate-800">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="text-xs font-bold text-slate-200 truncate hover:text-emerald-400 transition">${escapeHtml(chat.name || chat.id)}</span>
          ${chat.isGroup ? '<span class="px-1.5 py-0.5 bg-slate-800 text-[10px] text-slate-400 rounded">Grupo</span>' : ''}
          ${chat.unreadCount > 0 ? `<span class="px-1.5 py-0.2 bg-emerald-600 text-[10px] text-white font-bold rounded-full">${chat.unreadCount}</span>` : ''}
        </div>
        <div class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtml(chat.lastMessageText || 'Sin mensajes')}</div>
      </div>
      <div class="text-right flex-shrink-0">
        <div class="text-[10px] text-slate-500 font-mono">
          ${chat.lastMessageTimestamp ? formatTimeAgo(chat.lastMessageTimestamp) : ''}
        </div>
        <span class="text-[10px] text-emerald-400/80 hover:text-emerald-300 font-medium">Ver chat →</span>
      </div>
    </div>
  `).join('');
}

// Interactive Live Chat Viewer
async function openChatViewer(chatId, chatTitle) {
  activeViewerChatId = chatId;
  const modal = document.getElementById('chatViewerModal');
  const titleEl = document.getElementById('chatViewerTitle');
  const jidEl = document.getElementById('chatViewerJid');
  const stream = document.getElementById('chatMessagesStream');

  titleEl.textContent = chatTitle || chatId;
  jidEl.textContent = chatId;
  modal.classList.remove('hidden');
  stream.innerHTML = '<div class="text-slate-500 text-xs py-8 text-center">Cargando mensajes del historial...</div>';

  try {
    const res = await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}&account=${encodeURIComponent(activeAccountId)}&limit=100`);
    const data = await res.json();
    activeViewerMessages = (data.messages || []).reverse(); // Oldest first
    renderChatMessages(activeViewerMessages);
  } catch (err) {
    stream.innerHTML = `<div class="text-red-400 text-xs py-8 text-center">Error al cargar mensajes: ${err.message}</div>`;
  }
}

function closeChatViewer() {
  document.getElementById('chatViewerModal').classList.add('hidden');
  activeViewerChatId = null;
}

function renderChatMessages(messages) {
  const stream = document.getElementById('chatMessagesStream');
  if (!stream) return;

  if (messages.length === 0) {
    stream.innerHTML = '<div class="text-slate-500 text-xs py-8 text-center">No hay mensajes en esta conversación.</div>';
    return;
  }

  stream.innerHTML = messages.map(m => {
    const isMe = Boolean(m.fromMe);
    const timeStr = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dateStr = new Date(m.timestamp).toLocaleDateString([], { day: '2-digit', month: '2-digit' });

    let typeBadge = '';
    if (m.type === 'audioMessage' || m.type === 'audio') {
      typeBadge = '<span class="text-emerald-300 font-mono text-[10px] mr-1">🎙️ [Audio]</span>';
    } else if (m.type === 'imageMessage' || m.type === 'image') {
      typeBadge = '<span class="text-cyan-300 font-mono text-[10px] mr-1">📷 [Foto]</span>';
    }

    return `
      <div class="flex flex-col ${isMe ? 'items-end' : 'items-start'}">
        ${!isMe && m.pushName ? `<span class="text-[10px] text-amber-400 font-semibold mb-0.5 px-1">${escapeHtml(m.pushName)}</span>` : ''}
        <div class="max-w-[80%] rounded-2xl px-3.5 py-2 shadow-md ${isMe ? 'chat-bubble-out text-emerald-50' : 'chat-bubble-in text-slate-100'}">
          <div class="text-xs whitespace-pre-wrap break-words leading-relaxed">${typeBadge}${escapeHtml(m.text || '')}</div>
          <div class="flex items-center justify-end gap-1 mt-1 text-[9px] ${isMe ? 'text-emerald-200/80' : 'text-slate-400'} font-mono">
            <span>${dateStr} ${timeStr}</span>
            ${isMe ? '<span>✓✓</span>' : ''}
          </div>
        </div>
      </div>
    `;
  }).join('');

  // Scroll to bottom
  stream.scrollTop = stream.scrollHeight;
}

function filterChatMessages(query) {
  const q = (query || '').toLowerCase().trim();
  if (!q) {
    renderChatMessages(activeViewerMessages);
    return;
  }
  const filtered = activeViewerMessages.filter(m => (m.text || '').toLowerCase().includes(q) || (m.pushName || '').toLowerCase().includes(q));
  renderChatMessages(filtered);
}

async function sendQuickReply(e) {
  e.preventDefault();
  if (!activeViewerChatId) return;
  const input = document.getElementById('quickReplyInput');
  const text = input.value.trim();
  if (!text) return;

  try {
    const res = await fetch('/api/send-message?account=' + encodeURIComponent(activeAccountId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: activeViewerChatId, text })
    });
    const data = await res.json();
    if (data.success || data.messageId) {
      input.value = '';
      activeViewerMessages.push({
        id: data.messageId || String(Date.now()),
        remoteJid: activeViewerChatId,
        fromMe: true,
        text,
        timestamp: Date.now(),
        type: 'text'
      });
      renderChatMessages(activeViewerMessages);
    }
  } catch (err) {
    alert('Error al enviar respuesta: ' + err.message);
  }
}

async function markCurrentChatAsRead() {
  if (!activeViewerChatId) return;
  try {
    await fetch('/api/mark-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: activeViewerChatId, account: activeAccountId })
    });
    await fetchActiveAccountStatus();
  } catch (err) {
    console.error('Error marking as read:', err);
  }
}

// Antigravity Bridge Health Ping Test
async function testBridgeHealth() {
  const btn = document.getElementById('btnTestBridge');
  btn.disabled = true;
  btn.innerHTML = '<span>⏳</span> <span>Probando...</span>';

  try {
    const res = await fetch('/api/antigravity-links');
    if (res.ok) {
      btn.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-emerald-950 text-emerald-400 border border-emerald-800';
      btn.innerHTML = '<span>✅</span> <span>Bridge Online</span>';
    } else {
      btn.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-red-950 text-red-400 border border-red-800';
      btn.innerHTML = '<span>❌</span> <span>Error HTTP</span>';
    }
  } catch (err) {
    btn.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-red-950 text-red-400 border border-red-800';
    btn.innerHTML = '<span>❌</span> <span>Inaccesible</span>';
  } finally {
    setTimeout(() => {
      btn.disabled = false;
      btn.className = 'hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-slate-900 hover:bg-slate-800 text-cyan-400 border border-slate-700 transition';
      btn.innerHTML = '<span>🤖</span> <span>Ping Bridge</span>';
    }, 4000);
  }
}

// Antigravity Links Management
async function fetchAntigravityLinks() {
  try {
    const res = await fetch('/api/antigravity-links');
    const data = await res.json();
    antigravityLinks = data.links || [];
    renderAntigravityLinks();
  } catch (err) {
    console.error('Error fetching antigravity links:', err);
  }
}

function renderAntigravityLinks() {
  const container = document.getElementById('antigravityLinksList');
  if (!container) return;

  if (antigravityLinks.length === 0) {
    container.innerHTML = `
      <div class="text-center py-6 border border-dashed border-slate-800 rounded-xl">
        <div class="text-slate-500 text-xs mb-2">No hay grupos de WhatsApp vinculados con Antigravity aún.</div>
        <button onclick="openAddLinkModal()" class="px-3 py-1.5 bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 text-xs font-medium rounded-lg transition border border-emerald-500/30">
          ➕ Vincular mi primer grupo
        </button>
      </div>
    `;
    return;
  }

  container.innerHTML = antigravityLinks.map(link => `
    <div class="p-3.5 bg-slate-950 rounded-xl border border-slate-800/80 hover:border-slate-700 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="space-y-1 min-w-0 flex-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs font-bold text-white flex items-center gap-1.5">
            <span>💬</span> <span>${escapeHtml(link.groupName || 'Grupo')}</span>
          </span>
          <span class="px-2 py-0.5 rounded text-[10px] font-mono ${link.isActive ? 'bg-emerald-950/60 text-emerald-400 border border-emerald-800/50' : 'bg-slate-900 text-slate-500 border border-slate-800'}">
            ${link.isActive ? '● Activo' : '○ Pausado'}
          </span>
          <span class="px-2 py-0.5 rounded text-[10px] font-mono ${link.enableProgress !== false ? 'bg-cyan-950/60 text-cyan-400 border border-cyan-800/50' : 'bg-slate-900 text-amber-500/80 border border-slate-800'}">
            ${link.enableProgress !== false ? '⚡ Progreso ON' : '🔇 Progreso Silenciado'}
          </span>
          <span class="px-2 py-0.5 rounded text-[10px] bg-slate-900 text-slate-400 border border-slate-800">
            Emisor: <strong>${escapeHtml(link.senderAccount)}</strong>
          </span>
        </div>
        <div class="text-[11px] text-slate-400 font-mono flex items-center gap-2 truncate">
          <span class="text-slate-500">Group JID:</span>
          <span class="text-slate-300 select-all">${escapeHtml(link.groupJid)}</span>
        </div>
        <div class="text-[11px] text-slate-400 font-mono flex items-center gap-2 truncate">
          <span class="text-slate-500">Conversation:</span>
          <span class="text-cyan-400 select-all font-semibold">${escapeHtml(link.conversationId)}</span>
          <button onclick="copyToClipboard('${escapeHtml(link.conversationId)}', this)" class="text-[10px] text-slate-500 hover:text-white px-1.5 py-0.5 bg-slate-900 rounded border border-slate-800 transition">
            Copiar
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2 self-end sm:self-center flex-wrap">
        <button onclick="toggleLinkProgress('${escapeHtml(link.groupJid)}', ${link.enableProgress === false})" title="${link.enableProgress !== false ? 'Silenciar avisos de progreso en este grupo' : 'Activar avisos de progreso'}" class="px-2.5 py-1 text-xs rounded-lg border transition ${link.enableProgress !== false ? 'bg-cyan-950/40 hover:bg-cyan-900/60 text-cyan-300 border-cyan-800/40' : 'bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-800'}">
          ${link.enableProgress !== false ? '⚡ Progreso ON' : '🔇 Silenciado'}
        </button>
        <button onclick="toggleLinkActive('${escapeHtml(link.groupJid)}', ${!link.isActive})" class="px-2.5 py-1 text-xs rounded-lg border transition ${link.isActive ? 'bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-800' : 'bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border-emerald-800/40'}">
          ${link.isActive ? 'Pausar' : 'Activar'}
        </button>
        <button onclick="openEditLinkModal('${escapeHtml(link.groupJid)}')" class="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs rounded-lg border border-slate-800 transition">
          Editar
        </button>
        <button onclick="deleteAntigravityLink('${escapeHtml(link.groupJid)}')" class="px-2.5 py-1 bg-red-950/30 hover:bg-red-900/50 text-red-400 text-xs rounded-lg border border-red-900/40 transition">
          Eliminar
        </button>
      </div>
    </div>
  `).join('');
}

async function loadAvailableGroups(forceSync = true) {
  const container = document.getElementById('groupsScrollList');
  if (!container) return;
  container.innerHTML = '<div class="text-slate-500 text-xs py-4 text-center">Sincronizando grupos con WhatsApp...</div>';
  try {
    let url = '/api/groups?account=all&limit=500';
    if (forceSync) url += '&sync=true';
    const res = await fetch(url);
    const data = await res.json();

    // Deduplicate by group id across accounts
    const groupMap = new Map();
    (data.groups || []).forEach(g => {
      if (!groupMap.has(g.id) || (g.lastMessageTimestamp || 0) > (groupMap.get(g.id).lastMessageTimestamp || 0)) {
        groupMap.set(g.id, g);
      }
    });
    availableGroups = Array.from(groupMap.values());

    // Sort strictly descending by lastMessageTimestamp or updated_at
    availableGroups.sort((a, b) => (b.lastMessageTimestamp || 0) - (a.lastMessageTimestamp || 0));

    filterAvailableGroups(document.getElementById('linkGroupSearch')?.value || '');
  } catch (err) {
    container.innerHTML = '<div class="text-red-400 text-xs py-4 text-center">Error cargando grupos de WhatsApp</div>';
  }
}

function filterAvailableGroups(query) {
  const container = document.getElementById('groupsScrollList');
  if (!container) return;
  const q = (query || '').toLowerCase().trim();

  const filtered = availableGroups.filter(g => {
    const name = (g.name || '').toLowerCase();
    const id = (g.id || '').toLowerCase();
    return name.includes(q) || id.includes(q);
  }).sort((a, b) => (b.lastMessageTimestamp || 0) - (a.lastMessageTimestamp || 0));

  if (filtered.length === 0) {
    container.innerHTML = '<div class="text-slate-500 text-xs py-4 text-center">No se encontraron grupos que coincidan con la búsqueda.</div>';
    return;
  }

  container.innerHTML = filtered.map(g => {
    const isSelected = g.id === selectedGroupJid;
    const timeAgo = formatTimeAgo(g.lastMessageTimestamp);
    return `
      <div onclick="selectGroupItem('${escapeHtml(g.id)}', '${escapeHtml(g.name || g.id)}')" 
        class="p-2.5 rounded-lg border transition cursor-pointer flex items-center justify-between gap-2 ${
          isSelected 
            ? 'bg-emerald-950/50 border-emerald-500 text-emerald-200' 
            : 'bg-slate-900/90 hover:bg-slate-800/90 border-slate-800/80 hover:border-slate-700'
        }">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="text-xs font-semibold ${isSelected ? 'text-emerald-300' : 'text-slate-200'} truncate">
              ${escapeHtml(g.name || g.id)}
            </span>
            ${g.unreadCount > 0 ? `<span class="px-1.5 py-0.2 bg-emerald-600 text-[10px] text-white font-bold rounded-full">${g.unreadCount}</span>` : ''}
          </div>
          <div class="text-[10px] text-slate-500 font-mono truncate mt-0.5">${escapeHtml(g.id)}</div>
        </div>
        <div class="text-right flex-shrink-0">
          <div class="text-[10px] ${g.lastMessageTimestamp ? 'text-emerald-400 font-medium' : 'text-slate-600'} font-mono">${timeAgo}</div>
          ${isSelected ? '<span class="text-[10px] text-emerald-400 font-bold block mt-0.5">✓ Seleccionado</span>' : ''}
        </div>
      </div>
    `;
  }).join('');
}

function selectGroupItem(id, name) {
  selectedGroupJid = id;
  document.getElementById('linkGroupJid').value = id;
  document.getElementById('linkGroupName').value = name;
  filterAvailableGroups(document.getElementById('linkGroupSearch')?.value || '');
}

function openAddLinkModal() {
  document.getElementById('addLinkModal').classList.remove('hidden');
  selectedGroupJid = '';
  document.getElementById('linkGroupSearch').value = '';
  document.getElementById('linkGroupJid').value = '';
  document.getElementById('linkGroupName').value = '';
  document.getElementById('linkConversationId').value = '';
  document.getElementById('linkIsActive').checked = true;
  document.getElementById('linkEnableProgress').checked = true;

  // Populate accounts dropdown
  const senderSelect = document.getElementById('linkSenderAccount');
  senderSelect.innerHTML = '';
  accountsList.forEach(acc => {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = `${acc.name || acc.id} (${acc.id === 'secundaria' ? 'Recomendado' : acc.id})`;
    if (acc.id === 'secundaria') opt.selected = true;
    senderSelect.appendChild(opt);
  });

  loadAvailableGroups();
}

function openEditLinkModal(groupJid) {
  const link = antigravityLinks.find(l => l.groupJid === groupJid);
  if (!link) return;

  openAddLinkModal();
  selectedGroupJid = link.groupJid;
  document.getElementById('linkGroupJid').value = link.groupJid;
  document.getElementById('linkGroupName').value = link.groupName;
  document.getElementById('linkConversationId').value = link.conversationId;
  document.getElementById('linkSenderAccount').value = link.senderAccount;
  document.getElementById('linkIsActive').checked = link.isActive;
  document.getElementById('linkEnableProgress').checked = link.enableProgress !== false;
}

function closeAddLinkModal() {
  document.getElementById('addLinkModal').classList.add('hidden');
}

async function saveAntigravityLinkForm(e) {
  e.preventDefault();
  const groupJid = document.getElementById('linkGroupJid').value.trim();
  const groupName = document.getElementById('linkGroupName').value.trim();
  const conversationId = document.getElementById('linkConversationId').value.trim();
  const senderAccount = document.getElementById('linkSenderAccount').value;
  const isActive = document.getElementById('linkIsActive').checked;
  const enableProgress = document.getElementById('linkEnableProgress').checked;

  if (!groupJid || !conversationId) {
    alert('Por favor ingresa el JID del grupo y el Conversation ID de Antigravity.');
    return;
  }

  try {
    const res = await fetch('/api/antigravity-links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupJid, groupName, conversationId, senderAccount, isActive, enableProgress })
    });
    const data = await res.json();
    if (data.success) {
      closeAddLinkModal();
      await fetchAntigravityLinks();
    } else {
      alert('Error al guardar vinculación: ' + data.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function toggleLinkActive(groupJid, isActive) {
  const link = antigravityLinks.find(l => l.groupJid === groupJid);
  if (!link) return;
  try {
    await fetch('/api/antigravity-links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...link, isActive })
    });
    await fetchAntigravityLinks();
  } catch (err) {
    console.error('Error toggling link active:', err);
  }
}

async function toggleLinkProgress(groupJid, enableProgress) {
  try {
    const res = await fetch('/api/antigravity-links/' + encodeURIComponent(groupJid) + '/toggle-progress', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enableProgress })
    });
    const data = await res.json();
    if (data.success) {
      await fetchAntigravityLinks();
    } else {
      alert('Error al alternar notificaciones de progreso: ' + (data.error || 'Error desconocido'));
    }
  } catch (err) {
    console.error('Error toggling link progress:', err);
  }
}

async function deleteAntigravityLink(groupJid) {
  if (!confirm(`¿Eliminar la vinculación del grupo ${groupJid}?`)) return;
  try {
    const res = await fetch('/api/antigravity-links/' + encodeURIComponent(groupJid), { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      await fetchAntigravityLinks();
    } else {
      alert('Error: ' + data.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

// Subscriptions Management
async function fetchSubscriptions() {
  try {
    const res = await fetch('/api/subscriptions');
    const data = await res.json();
    subscriptionsList = data.subscriptions || [];
    renderSubscriptions();
  } catch (err) {
    console.error('Error fetching subscriptions:', err);
  }
}

function renderSubscriptions() {
  const container = document.getElementById('subscriptionsList');
  if (!container) return;

  if (subscriptionsList.length === 0) {
    container.innerHTML = `
      <div class="text-center py-6 border border-dashed border-slate-800 rounded-xl">
        <div class="text-slate-500 text-xs mb-2">No hay suscripciones activas registradas aún.</div>
        <button onclick="openAddSubscriptionModal()" class="px-3 py-1.5 bg-cyan-600/20 text-cyan-400 hover:bg-cyan-600/30 text-xs font-medium rounded-lg transition border border-cyan-500/30">
          ➕ Suscribir a un contacto o grupo
        </button>
      </div>
    `;
    return;
  }

  container.innerHTML = subscriptionsList.map(sub => `
    <div class="p-3.5 bg-slate-950 rounded-xl border border-slate-800/80 hover:border-slate-700 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="space-y-1 min-w-0 flex-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs font-bold text-white flex items-center gap-1.5">
            <span>👤</span> <span>${escapeHtml(sub.chatName || sub.chatJid)}</span>
          </span>
          <span class="px-2 py-0.5 rounded text-[10px] font-mono ${sub.isActive ? 'bg-cyan-950/60 text-cyan-400 border border-cyan-800/50' : 'bg-slate-900 text-slate-500 border border-slate-800'}">
            ${sub.isActive ? '● Escuchando' : '○ Pausado'}
          </span>
          <span class="px-2 py-0.5 rounded text-[10px] bg-slate-900 text-slate-400 border border-slate-800">
            Responde con: <strong>${escapeHtml(sub.senderAccount)}</strong>
          </span>
        </div>
        <div class="text-[11px] text-slate-400 font-mono flex items-center gap-2 truncate">
          <span class="text-slate-500">Chat JID:</span>
          <span class="text-slate-300 select-all">${escapeHtml(sub.chatJid)}</span>
        </div>
        <div class="text-[11px] text-slate-400 font-mono flex items-center gap-2 truncate">
          <span class="text-slate-500">Notificar a Antigravity:</span>
          <span class="text-cyan-400 select-all font-semibold">${escapeHtml(sub.conversationId)}</span>
          <button onclick="copyToClipboard('${escapeHtml(sub.conversationId)}', this)" class="text-[10px] text-slate-500 hover:text-white px-1.5 py-0.5 bg-slate-900 rounded border border-slate-800 transition">
            Copiar
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2 self-end sm:self-center">
        <button onclick="toggleSubscriptionActive(${sub.id}, ${!sub.isActive})" class="px-2.5 py-1 text-xs rounded-lg border transition ${sub.isActive ? 'bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-800' : 'bg-cyan-950 hover:bg-cyan-900 text-cyan-300 border-cyan-800/40'}">
          ${sub.isActive ? 'Pausar' : 'Reanudar'}
        </button>
        <button onclick="deleteSubscription(${sub.id}, '${escapeHtml(sub.chatName || sub.chatJid)}')" class="px-2.5 py-1 bg-red-950/30 hover:bg-red-900/50 text-red-400 text-xs rounded-lg border border-red-900/40 transition">
          Eliminar
        </button>
      </div>
    </div>
  `).join('');
}

function openAddSubscriptionModal() {
  document.getElementById('addSubscriptionModal').classList.remove('hidden');
  document.getElementById('subChatJid').value = '';
  document.getElementById('subChatName').value = '';
  document.getElementById('subConversationId').value = '';
  document.getElementById('subIsActive').checked = true;

  // Populate accounts dropdown
  const senderSelect = document.getElementById('subSenderAccount');
  senderSelect.innerHTML = '';
  accountsList.forEach(acc => {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = `${acc.name || acc.id} (${acc.id === 'secundaria' ? 'Recomendado' : acc.id})`;
    if (acc.id === 'secundaria') opt.selected = true;
    senderSelect.appendChild(opt);
  });
}

function closeAddSubscriptionModal() {
  document.getElementById('addSubscriptionModal').classList.add('hidden');
}

async function saveSubscriptionForm(e) {
  e.preventDefault();
  const chatJid = document.getElementById('subChatJid').value.trim();
  const chatName = document.getElementById('subChatName').value.trim();
  const conversationId = document.getElementById('subConversationId').value.trim();
  const senderAccount = document.getElementById('subSenderAccount').value;
  const isActive = document.getElementById('subIsActive').checked;

  if (!chatJid || !conversationId) {
    alert('Por favor ingresa el JID del chat y el Conversation ID de Antigravity.');
    return;
  }

  try {
    const res = await fetch('/api/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatJid, chatName, conversationId, senderAccount, isActive })
    });
    const data = await res.json();
    if (data.success) {
      closeAddSubscriptionModal();
      await fetchSubscriptions();
    } else {
      alert('Error al guardar suscripción: ' + data.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function toggleSubscriptionActive(id, isActive) {
  try {
    await fetch(`/api/subscriptions/${id}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive })
    });
    await fetchSubscriptions();
  } catch (err) {
    console.error('Error toggling subscription:', err);
  }
}

async function deleteSubscription(id, name) {
  if (!confirm(`¿Eliminar la suscripción de "${name}"?`)) return;
  try {
    const res = await fetch(`/api/subscriptions/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      await fetchSubscriptions();
    } else {
      alert('Error: ' + data.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

// Search
async function searchHistory(e) {
  e.preventDefault();
  const q = document.getElementById('searchInput').value.trim();
  const accountFilter = document.getElementById('searchAccountFilter').value;
  const resultsDiv = document.getElementById('searchResults');

  if (!q) return;

  resultsDiv.classList.remove('hidden');
  resultsDiv.innerHTML = '<div class="text-xs text-slate-500 py-2">Buscando en SQLite FTS5...</div>';

  try {
    let url = `/api/search?q=${encodeURIComponent(q)}&limit=25`;
    if (accountFilter && accountFilter !== 'all') {
      url += `&account=${encodeURIComponent(accountFilter)}`;
    }

    const res = await fetch(url);
    const data = await res.json();

    if (!data.messages || data.messages.length === 0) {
      resultsDiv.innerHTML = '<div class="text-xs text-slate-500 py-2">No se encontraron mensajes.</div>';
      return;
    }

    resultsDiv.innerHTML = `
      <div class="text-xs text-emerald-400 font-medium mb-1">Encontrados ${data.total} mensajes:</div>
      ${data.messages.map(m => `
        <div onclick="openChatViewer('${escapeHtml(m.remoteJid)}', '${escapeHtml(m.pushName || m.remoteJid)}')" 
          class="p-2.5 bg-slate-950 hover:bg-slate-900 rounded-xl border border-slate-800 text-xs cursor-pointer transition">
          <div class="flex items-center justify-between text-[11px] text-slate-400 mb-1">
            <span class="font-medium text-slate-300 hover:text-emerald-400">${escapeHtml(m.pushName || m.remoteJid)} ${m.accountId ? `<span class="px-1 py-0.2 bg-slate-800 text-[10px] rounded ml-1">${escapeHtml(m.accountId)}</span>` : ''}</span>
            <span class="font-mono">${new Date(m.timestamp).toLocaleDateString()} ${new Date(m.timestamp).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</span>
          </div>
          <div class="text-slate-200 font-sans leading-relaxed">${escapeHtml(m.snippet || m.text)}</div>
        </div>
      `).join('')}
    `;
  } catch (err) {
    resultsDiv.innerHTML = `<div class="text-xs text-red-400 py-2">Error: ${err.message}</div>`;
  }
}

// Send Message
async function sendMessage(e) {
  e.preventDefault();
  const to = document.getElementById('sendTo').value.trim();
  const text = document.getElementById('sendText').value.trim();
  const resultDiv = document.getElementById('sendResult');

  resultDiv.classList.remove('hidden');
  resultDiv.className = 'mt-3 text-xs text-slate-400';
  resultDiv.textContent = 'Enviando mensaje desde ' + activeAccountId + '...';

  try {
    const res = await fetch('/api/send-message?account=' + encodeURIComponent(activeAccountId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, text })
    });
    const data = await res.json();

    if (data.success || data.messageId) {
      resultDiv.className = 'mt-3 text-xs text-emerald-400 font-medium';
      resultDiv.textContent = '✓ Mensaje enviado exitosamente. ID: ' + (data.messageId || 'OK');
      document.getElementById('sendText').value = '';
      setTimeout(fetchActiveAccountStatus, 1000);
    } else {
      resultDiv.className = 'mt-3 text-xs text-red-400 font-medium';
      resultDiv.textContent = '✗ Error: ' + (data.error || 'No se pudo enviar');
    }
  } catch (err) {
    resultDiv.className = 'mt-3 text-xs text-red-400 font-medium';
    resultDiv.textContent = '✗ Error de red: ' + err.message;
  }
}

// Import Chat
function handleFileSelected(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!document.getElementById('importChatName').value) {
    const cleanName = file.name
      .replace(/^Chat de WhatsApp con\s*/i, '')
      .replace(/^WhatsApp Chat with\s*/i, '')
      .replace(/\.txt$/i, '');
    document.getElementById('importChatName').value = cleanName;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    document.getElementById('importRawText').value = e.target?.result || '';
  };
  reader.readAsText(file);
}

async function importChatText(e) {
  e.preventDefault();
  const text = document.getElementById('importRawText').value;
  const chatName = document.getElementById('importChatName').value;
  const phone = document.getElementById('importPhone').value;
  const statusEl = document.getElementById('importStatus');
  const submitBtn = document.getElementById('btnImportSubmit');

  if (!text || text.trim().length === 0) {
    alert('Por favor selecciona un archivo .txt o pega el texto del chat.');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Importando...';
  statusEl.textContent = 'Procesando archivo...';

  try {
    const res = await fetch('/api/import-chat?account=' + encodeURIComponent(activeAccountId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, chatName, phone })
    });

    const data = await res.json();
    if (data.success) {
      statusEl.innerHTML = `<span class="text-emerald-400 font-bold">✅ ${data.inserted.toLocaleString()} insertados (${data.skippedDuplicates} duplicados omitidos)</span>`;
      document.getElementById('importRawText').value = '';
      fetchActiveAccountStatus();
    } else {
      statusEl.innerHTML = `<span class="text-red-400">❌ Error: ${data.error}</span>`;
    }
  } catch (err) {
    statusEl.innerHTML = `<span class="text-red-400">❌ Error de red: ${err.message}</span>`;
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Importar a SQLite';
  }
}

// Account actions
function openAddAccountModal() {
  document.getElementById('addAccountModal').classList.remove('hidden');
  document.getElementById('newAccountId').focus();
}

function closeAddAccountModal() {
  document.getElementById('addAccountModal').classList.add('hidden');
}

async function createNewAccount(e) {
  e.preventDefault();
  const id = document.getElementById('newAccountId').value.trim();
  const name = document.getElementById('newAccountName').value.trim();

  try {
    const res = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name })
    });
    const data = await res.json();
    if (data.success) {
      closeAddAccountModal();
      await fetchAccounts();
      selectAccount(id);
    } else {
      alert('Error creando cuenta: ' + data.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function deleteActiveSession() {
  if (activeAccountId === 'default') return;
  if (!confirm(`¿Estás seguro de eliminar la cuenta "${activeAccountId}" y sus credenciales?`)) return;

  try {
    const res = await fetch('/api/accounts/' + encodeURIComponent(activeAccountId), { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      activeAccountId = 'default';
      await fetchAccounts();
    } else {
      alert('Error: ' + data.error);
    }
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function restartActiveSession() {
  try {
    await fetch('/api/accounts/' + encodeURIComponent(activeAccountId) + '/restart', { method: 'POST' });
    setTimeout(fetchActiveAccountStatus, 1500);
  } catch (err) {
    console.error('Error restarting session:', err);
  }
}

// Helpers
function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function copyToClipboard(text, btn) {
  navigator.clipboard.writeText(text);
  const orig = btn.textContent;
  btn.textContent = '¡Copiado!';
  setTimeout(() => { btn.textContent = orig; }, 1500);
}

function formatTimeAgo(ts) {
  if (!ts) return 'Sin actividad';
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (isToday) return `Hoy ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `Ayer ${time}`;
  return `${d.toLocaleDateString([], { day: '2-digit', month: '2-digit' })} ${time}`;
}

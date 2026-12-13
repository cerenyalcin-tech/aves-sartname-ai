(() => {
  const teamState = {
    activeTab: "ai",
    authenticated: false,
    user: null,
    memberCount: 0,
    onlineCount: 0,
    messages: [],
    messageIds: new Set(),
    hasMoreOlder: false,
    unreadCount: 0,
    ws: null,
    wsConnected: false,
    reconnectTimer: null,
    reconnectDelay: 1500,
    pollTimer: null,
    pingTimer: null,
    sending: false,
  };

  // Tab & View Elements
  const tabAiBtn = document.getElementById("tabAiBtn");
  const tabTeamBtn = document.getElementById("tabTeamBtn");
  const tabGameBtn = document.getElementById("tabGameBtn");
  const aiView = document.getElementById("aiView");
  const teamView = document.getElementById("teamView");
  const gameView = document.getElementById("gameView");
  const teamUnreadBadge = document.getElementById("teamUnreadBadge");

  // Auth Elements (Username + Password only)
  const teamAuthPane = document.getElementById("teamAuthPane");
  const teamChatPane = document.getElementById("teamChatPane");
  const teamAuthForm = document.getElementById("teamAuthForm");
  const authUsername = document.getElementById("authUsername");
  const authPassword = document.getElementById("authPassword");
  const authErrorBox = document.getElementById("authErrorBox");
  const authSubmitBtn = document.getElementById("authSubmitBtn");

  // Chat Room Elements
  const teamConnPill = document.getElementById("teamConnPill");
  const teamMetaText = document.getElementById("teamMetaText");
  const teamLogoutBtn = document.getElementById("teamLogoutBtn");
  const teamMessagesEl = document.getElementById("teamMessages");
  const teamChatForm = document.getElementById("teamChatForm");
  const teamMessageInput = document.getElementById("teamMessageInput");
  const teamSendBtn = document.getElementById("teamSendBtn");

  const toastEl = document.getElementById("toast");
  let toastTimer = null;

  function showToast(msg, isError = false) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.toggle("error", isError);
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3400);
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleString("tr-TR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function updateUnreadBadge() {
    if (teamState.unreadCount > 0 && teamState.activeTab !== "team") {
      teamUnreadBadge.textContent = teamState.unreadCount > 99 ? "99+" : String(teamState.unreadCount);
      teamUnreadBadge.classList.remove("hidden");
    } else {
      teamUnreadBadge.classList.add("hidden");
    }
  }

  function switchTab(tab) {
    teamState.activeTab = tab;
    const isAi = tab === "ai";
    const isTeam = tab === "team";
    const isGame = tab === "game";

    tabAiBtn.classList.toggle("active", isAi);
    tabAiBtn.setAttribute("aria-selected", String(isAi));
    tabTeamBtn.classList.toggle("active", isTeam);
    tabTeamBtn.setAttribute("aria-selected", String(isTeam));
    if (tabGameBtn) {
      tabGameBtn.classList.toggle("active", isGame);
      tabGameBtn.setAttribute("aria-selected", String(isGame));
    }

    aiView.classList.toggle("hidden", !isAi);
    teamView.classList.toggle("hidden", !isTeam);
    if (gameView) {
      gameView.classList.toggle("hidden", !isGame);
    }

    if (isTeam) {
      teamState.unreadCount = 0;
      updateUnreadBadge();
      if (teamState.authenticated) {
        scrollToBottom();
      }
    }

    window.dispatchEvent(new CustomEvent("aves:tab-change", { detail: { tab } }));
  }

  tabAiBtn.addEventListener("click", () => switchTab("ai"));
  tabTeamBtn.addEventListener("click", () => switchTab("team"));
  if (tabGameBtn) {
    tabGameBtn.addEventListener("click", () => switchTab("game"));
  }

  function showAuthError(msg) {
    authErrorBox.textContent = msg;
    authErrorBox.classList.remove("hidden");
  }

  function setConnStatus(status, label) {
    teamConnPill.className = `conn-pill ${status}`;
    teamConnPill.textContent = label;
  }

  function updateMetaText() {
    const parts = [];
    if (teamState.memberCount > 0) parts.push(`${teamState.memberCount} üye`);
    if (teamState.onlineCount > 0) parts.push(`${teamState.onlineCount} çevrimiçi`);
    if (teamState.user) parts.push(`@${teamState.user.username}`);
    teamMetaText.textContent = parts.join(" • ") || "AVES Team";
  }

  // --- Message Rendering (XSS-safe: strictly textContent) ---
  function scrollToBottom() {
    teamMessagesEl.scrollTop = teamMessagesEl.scrollHeight;
  }

  function isNearBottom() {
    const threshold = 90;
    return teamMessagesEl.scrollHeight - teamMessagesEl.scrollTop - teamMessagesEl.clientHeight < threshold;
  }

  function createMessageNode(msg) {
    const isOwn = teamState.user && msg.user_id === teamState.user.id;
    const row = document.createElement("div");
    row.className = `team-msg-row ${isOwn ? "own" : "other"}`;
    row.dataset.msgId = String(msg.id);

    if (!isOwn) {
      const sender = document.createElement("div");
      sender.className = "team-msg-sender";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = msg.username;
      sender.appendChild(nameSpan);
      if (msg.role === "admin") {
        const tag = document.createElement("span");
        tag.className = "role-tag";
        tag.textContent = "Yönetici";
        sender.appendChild(tag);
      }
      row.appendChild(sender);
    }

    const bubble = document.createElement("div");
    bubble.className = "team-msg-bubble";
    bubble.textContent = msg.content;
    row.appendChild(bubble);

    const footer = document.createElement("div");
    footer.className = "team-msg-footer";

    const timeSpan = document.createElement("span");
    timeSpan.textContent = formatTime(msg.created_at);
    footer.appendChild(timeSpan);

    if (teamState.user && teamState.user.role === "admin") {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "msg-delete-btn";
      delBtn.title = "Mesajı sil";
      delBtn.textContent = "Sil";
      delBtn.addEventListener("click", () => deleteMessage(msg.id));
      footer.appendChild(delBtn);
    }

    row.appendChild(footer);
    return row;
  }

  function renderAllMessages() {
    teamMessagesEl.innerHTML = "";

    if (teamState.hasMoreOlder && teamState.messages.length > 0) {
      const olderBtn = document.createElement("button");
      olderBtn.type = "button";
      olderBtn.className = "load-older-btn";
      olderBtn.textContent = "Daha eski mesajları yükle";
      olderBtn.addEventListener("click", loadOlderMessages);
      teamMessagesEl.appendChild(olderBtn);
    }

    if (teamState.messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "team-empty";
      empty.textContent = "Henüz mesaj yok. AVES Team sohbetini sen başlat.";
      teamMessagesEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    teamState.messages.forEach((m) => frag.appendChild(createMessageNode(m)));
    teamMessagesEl.appendChild(frag);
  }

  function appendIncomingMessage(msg) {
    if (teamState.messageIds.has(msg.id)) return;
    const shouldScroll = isNearBottom() || (teamState.user && msg.user_id === teamState.user.id);

    const emptyEl = teamMessagesEl.querySelector(".team-empty");
    if (emptyEl) emptyEl.remove();

    teamState.messageIds.add(msg.id);
    teamState.messages.push(msg);
    teamMessagesEl.appendChild(createMessageNode(msg));

    if (shouldScroll) scrollToBottom();

    if (teamState.activeTab !== "team" && (!teamState.user || msg.user_id !== teamState.user.id)) {
      teamState.unreadCount += 1;
      updateUnreadBadge();
    }
  }

  function removeMessageFromUI(messageId) {
    teamState.messageIds.delete(messageId);
    teamState.messages = teamState.messages.filter((m) => m.id !== messageId);
    const el = teamMessagesEl.querySelector(`[data-msg-id="${messageId}"]`);
    if (el) el.remove();
    if (teamState.messages.length === 0) renderAllMessages();
  }

  // --- API Calls ---
  async function loadInitialMessages() {
    try {
      const res = await fetch("/api/team/messages?limit=60", { credentials: "same-origin" });
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) throw new Error("Mesajlar yüklenemedi.");
      const data = await res.json();
      teamState.messages = data.messages || [];
      teamState.messageIds = new Set(teamState.messages.map((m) => m.id));
      teamState.hasMoreOlder = teamState.messages.length >= 60;
      if (typeof data.member_count === "number") teamState.memberCount = data.member_count;
      if (typeof data.online_count === "number") teamState.onlineCount = data.online_count;
      updateMetaText();
      renderAllMessages();
      scrollToBottom();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadOlderMessages() {
    if (teamState.messages.length === 0) return;
    const oldestId = teamState.messages[0].id;
    const prevHeight = teamMessagesEl.scrollHeight;
    try {
      const res = await fetch(`/api/team/messages?limit=50&before_id=${oldestId}`, {
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const data = await res.json();
      const older = (data.messages || []).filter((m) => !teamState.messageIds.has(m.id));
      older.forEach((m) => teamState.messageIds.add(m.id));
      teamState.messages = [...older, ...teamState.messages];
      teamState.hasMoreOlder = (data.messages || []).length >= 50;
      renderAllMessages();
      teamMessagesEl.scrollTop = teamMessagesEl.scrollHeight - prevHeight;
    } catch (_err) {
      showToast("Eski mesajlar yüklenemedi.", true);
    }
  }

  async function pollNewMessages() {
    if (!teamState.authenticated || teamState.wsConnected) return;
    const lastId = teamState.messages.length > 0 ? teamState.messages[teamState.messages.length - 1].id : 0;
    try {
      const res = await fetch(`/api/team/messages?limit=50&after_id=${lastId}`, {
        credentials: "same-origin",
      });
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      (data.messages || []).forEach(appendIncomingMessage);
      if (typeof data.member_count === "number") teamState.memberCount = data.member_count;
      if (typeof data.online_count === "number") teamState.onlineCount = data.online_count;
      updateMetaText();
    } catch (_err) {}
  }

  function startPollingFallback() {
    if (teamState.pollTimer) return;
    teamState.pollTimer = setInterval(pollNewMessages, 4000);
  }

  function stopPollingFallback() {
    if (teamState.pollTimer) {
      clearInterval(teamState.pollTimer);
      teamState.pollTimer = null;
    }
  }

  // --- WebSocket Management ---
  function cleanupWebSocket() {
    clearTimeout(teamState.reconnectTimer);
    clearInterval(teamState.pingTimer);
    teamState.reconnectTimer = null;
    teamState.pingTimer = null;
    teamState.wsConnected = false;
    if (teamState.ws) {
      try {
        teamState.ws.onclose = null;
        teamState.ws.close();
      } catch (_e) {}
      teamState.ws = null;
    }
  }

  function connectWebSocket() {
    if (!teamState.authenticated) return;
    cleanupWebSocket();

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProto}//${window.location.host}/api/team/ws`;
    setConnStatus("connecting", "Bağlanıyor");

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (_err) {
      setConnStatus("polling", "Yedek Mod");
      startPollingFallback();
      return;
    }

    teamState.ws = ws;

    ws.onopen = () => {
      teamState.wsConnected = true;
      teamState.reconnectDelay = 1500;
      stopPollingFallback();
      setConnStatus("connected", "Bağlı");
      pollNewMessages();
      teamState.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "message" && data.message) {
          appendIncomingMessage(data.message);
        } else if (data.type === "message_deleted" && data.message_id) {
          removeMessageFromUI(data.message_id);
        } else if (data.type === "presence") {
          if (typeof data.member_count === "number") teamState.memberCount = data.member_count;
          if (typeof data.online_count === "number") teamState.onlineCount = data.online_count;
          updateMetaText();
        } else if (data.type === "error" && data.detail) {
          showToast(data.detail, true);
        }
      } catch (_err) {}
    };

    ws.onclose = (event) => {
      teamState.wsConnected = false;
      clearInterval(teamState.pingTimer);
      teamState.pingTimer = null;

      if (event.code === 4401) {
        handleSignedOut();
        return;
      }

      if (!teamState.authenticated) return;

      setConnStatus("polling", "Yeniden bağlanıyor");
      startPollingFallback();
      const delay = teamState.reconnectDelay;
      teamState.reconnectDelay = Math.min(teamState.reconnectDelay * 1.6, 15000);
      teamState.reconnectTimer = setTimeout(connectWebSocket, delay);
    };

    ws.onerror = () => {};
  }

  // --- Send & Delete Messages ---
  async function sendTeamMessage(content) {
    const trimmed = content.trim();
    if (!trimmed || teamState.sending) return;
    if (trimmed.length > 2000) {
      showToast("Mesaj en fazla 2000 karakter olabilir.", true);
      return;
    }

    if (teamState.ws && teamState.ws.readyState === WebSocket.OPEN) {
      teamState.ws.send(JSON.stringify({ type: "message", content: trimmed }));
      return;
    }

    teamState.sending = true;
    teamSendBtn.disabled = true;
    try {
      const res = await fetch("/api/team/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ content: trimmed }),
      });
      const data = await res.json();
      if (res.status === 401) {
        handleSignedOut();
        return;
      }
      if (!res.ok) throw new Error(data.detail || "Mesaj gönderilemedi.");
      if (data.message) appendIncomingMessage(data.message);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      teamState.sending = false;
      teamSendBtn.disabled = false;
    }
  }

  async function deleteMessage(messageId) {
    if (!window.confirm("Bu mesaj kalıcı olarak silinsin mi?")) return;
    try {
      const res = await fetch(`/api/team/messages/${messageId}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Mesaj silinemedi.");
      removeMessageFromUI(messageId);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  teamChatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = teamMessageInput.value;
    if (!val.trim()) return;
    teamMessageInput.value = "";
    autoResizeTeamInput();
    sendTeamMessage(val);
  });

  function autoResizeTeamInput() {
    teamMessageInput.style.height = "auto";
    teamMessageInput.style.height = `${Math.min(teamMessageInput.scrollHeight, 120)}px`;
  }

  teamMessageInput.addEventListener("input", autoResizeTeamInput);
  teamMessageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      teamChatForm.requestSubmit();
    }
  });

  // --- Auth Handlers ---
  function handleSignedIn(user, memberCount, onlineCount) {
    teamState.authenticated = true;
    teamState.user = user;
    if (user && user.username) {
      localStorage.setItem("aves_username", user.username);
      localStorage.setItem("aves_team_session", JSON.stringify(user));
    }
    if (typeof memberCount === "number") teamState.memberCount = memberCount;
    if (typeof onlineCount === "number") teamState.onlineCount = onlineCount;

    teamAuthPane.classList.add("hidden");
    teamChatPane.classList.remove("hidden");
    updateMetaText();

    loadInitialMessages().then(() => connectWebSocket());
  }

  function handleSignedOut() {
    cleanupWebSocket();
    stopPollingFallback();
    teamState.authenticated = false;
    teamState.user = null;
    teamState.messages = [];
    teamState.messageIds.clear();
    teamState.unreadCount = 0;
    localStorage.removeItem("aves_team_session");
    updateUnreadBadge();

    teamChatPane.classList.add("hidden");
    teamAuthPane.classList.remove("hidden");
  }

  teamAuthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    authErrorBox.classList.add("hidden");
    authSubmitBtn.disabled = true;

    try {
      const res = await fetch("/api/chat/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          username: authUsername.value.trim(),
          password: authPassword.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Giriş yapılamadı.");

      authPassword.value = "";
      showToast(data.created ? "Hesap oluşturuldu ve giriş yapıldı." : "Giriş yapıldı.");
      handleSignedIn(data.user, data.member_count, data.online_count);
    } catch (err) {
      showAuthError(err.message);
    } finally {
      authSubmitBtn.disabled = false;
    }
  });

  teamLogoutBtn.addEventListener("click", async () => {
    try {
      await fetch("/api/team/logout", { method: "POST", credentials: "same-origin" });
    } catch (_err) {}
    handleSignedOut();
    showToast("Çıkış yapıldı.");
  });

  // --- Initial Session Check ---
  async function checkSession() {
    const savedName = localStorage.getItem("aves_username");
    if (savedName && !authUsername.value) {
      authUsername.value = savedName;
    }
    try {
      const res = await fetch("/api/team/me", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.authenticated && data.user) {
        handleSignedIn(data.user, data.member_count, data.online_count);
      } else {
        localStorage.removeItem("aves_team_session");
      }
    } catch (_err) {}
  }

  checkSession();
})();

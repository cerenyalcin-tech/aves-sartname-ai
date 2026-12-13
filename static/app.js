(() => {
  const state = {
    loaded: false,
    pdfName: null,
    totalPages: 0,
    apiConfigured: true,
    busy: false,
    history: [],
    topics: [],
    teachMode: false,
    teachTopicIndex: 0,
    teachWaitingAnswer: false,
    lastTeachQuestion: "",
  };

  // DOM Elements
  const pdfStatusEl = document.getElementById("pdfStatus");
  const uploadBtn = document.getElementById("uploadBtn");
  const pdfInput = document.getElementById("pdfInput");
  const installBtn = document.getElementById("installBtn");
  const chatMessages = document.getElementById("chatMessages");
  const welcomeCard = document.getElementById("welcomeCard");
  const chatForm = document.getElementById("chatForm");
  const messageInput = document.getElementById("messageInput");
  const sendBtn = document.getElementById("sendBtn");
  const toastEl = document.getElementById("toast");
  const teachBar = document.getElementById("teachBar");
  const teachTopicLabel = document.getElementById("teachTopicLabel");
  const teachTopicSelect = document.getElementById("teachTopicSelect");
  const exitTeachBtn = document.getElementById("exitTeachBtn");
  const quickActionBtns = document.querySelectorAll(".action-card");
  const exampleBtns = document.querySelectorAll(".example-btn");

  // Source Page Modal Elements
  const pageModal = document.getElementById("pageModal");
  const pageModalTitle = document.getElementById("pageModalTitle");
  const pageModalSubtitle = document.getElementById("pageModalSubtitle");
  const pageModalBody = document.getElementById("pageModalBody");
  const closePageModal = document.getElementById("closePageModal");

  // Team Knowledge Base Modal Elements
  const knowledgeCountBadge = document.getElementById("knowledgeCountBadge");
  const knowledgeModal = document.getElementById("knowledgeModal");
  const closeKnowledgeModal = document.getElementById("closeKnowledgeModal");
  const kTabAdd = document.getElementById("kTabAdd");
  const kTabList = document.getElementById("kTabList");
  const knowledgeTabCount = document.getElementById("knowledgeTabCount");
  const knowledgeAddPane = document.getElementById("knowledgeAddPane");
  const knowledgeListPane = document.getElementById("knowledgeListPane");
  const knowledgeForm = document.getElementById("knowledgeForm");
  const knowledgeAuthorInput = document.getElementById("knowledgeAuthorInput");
  const knowledgeContentInput = document.getElementById("knowledgeContentInput");
  const knowledgeFeedback = document.getElementById("knowledgeFeedback");
  const knowledgeSaveBtn = document.getElementById("knowledgeSaveBtn");
  const knowledgeListEl = document.getElementById("knowledgeList");

  let deferredInstallPrompt = null;
  let toastTimer = null;

  // --- PWA Registration & Install Prompt ---
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.warn("Service Worker kaydı başarısız:", err);
      });
    });
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.classList.remove("hidden");
  });

  installBtn.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.add("hidden");
  });

  // --- Utilities ---
  function showToast(msg, isError = false) {
    toastEl.textContent = msg;
    toastEl.classList.toggle("error", isError);
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3600);
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatInlineMarkdown(text) {
    let html = escapeHtml(text);
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
    // Clickable [Sayfa X] blue badges
    html = html.replace(/\[Sayfa\s+([0-9,\s\-–]+)\]/gi, (_match, rawPages) => {
      const firstPage = (rawPages.match(/\d+/) || ["1"])[0];
      return `<button type="button" class="page-badge" data-page="${firstPage}" title="Sayfa ${firstPage} içeriğini görüntüle">[Sayfa ${rawPages.trim()}]</button>`;
    });
    // Distinct [Ekip Notu — ...] and [Takım Bilgisi: ...] emerald badges
    html = html.replace(
      /\[Ekip Notu\s*[—\-:]\s*([^\]]+)\]/gi,
      '<span class="team-knowledge-badge">Ekip Notu — $1</span>'
    );
    html = html.replace(
      /\[Takım Bilgisi:\s*([^\]]+)\]/gi,
      '<span class="team-knowledge-badge">Takım Bilgisi: $1</span>'
    );
    return html;
  }

  function renderMarkdown(md) {
    if (!md) return "";
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const trimmed = lines[i].trim();

      if (!trimmed) {
        i++;
        continue;
      }

      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        out.push(`<h${level}>${formatInlineMarkdown(headingMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      if (trimmed.startsWith("> ")) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith("> ")) {
          quoteLines.push(formatInlineMarkdown(lines[i].trim().slice(2)));
          i++;
        }
        out.push(`<blockquote>${quoteLines.join("<br>")}</blockquote>`);
        continue;
      }

      if (
        trimmed.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1].trim())
      ) {
        const parseRow = (rowStr) =>
          rowStr
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());

        const headers = parseRow(lines[i]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().includes("|")) {
          rows.push(parseRow(lines[i]));
          i++;
        }

        const thead = `<thead><tr>${headers
          .map((h) => `<th>${formatInlineMarkdown(h)}</th>`)
          .join("")}</tr></thead>`;
        const tbody = `<tbody>${rows
          .map(
            (r) =>
              `<tr>${r.map((c) => `<td>${formatInlineMarkdown(c)}</td>`).join("")}</tr>`
          )
          .join("")}</tbody>`;
        out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      if (/^[-*•]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          items.push(
            `<li>${formatInlineMarkdown(lines[i].trim().replace(/^[-*•]\s+/, ""))}</li>`
          );
          i++;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(
            `<li>${formatInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`
          );
          i++;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4})\s+/.test(lines[i].trim()) &&
        !/^[-*•]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim()) &&
        !lines[i].trim().startsWith("> ")
      ) {
        para.push(formatInlineMarkdown(lines[i].trim()));
        i++;
      }
      out.push(`<p>${para.join("<br>")}</p>`);
    }

    return out.join("");
  }

  // --- Clickable [Sayfa X] Modal ---
  async function openSourcePage(pageNum) {
    pageModalTitle.textContent = `Sayfa ${pageNum}`;
    pageModalSubtitle.textContent = state.pdfName || "Şartname";
    pageModalBody.textContent = "Sayfa içeriği yükleniyor...";
    pageModal.classList.remove("hidden");

    try {
      const res = await fetch(`/api/page/${pageNum}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Sayfa alınamadı.");
      pageModalTitle.textContent = `Sayfa ${data.page} / ${data.total_pages}`;
      pageModalSubtitle.textContent = data.pdf_name;
      pageModalBody.textContent = data.text;
    } catch (err) {
      pageModalBody.textContent = `Hata: ${err.message}`;
    }
  }

  closePageModal.addEventListener("click", () => pageModal.classList.add("hidden"));
  pageModal.addEventListener("click", (e) => {
    if (e.target === pageModal) pageModal.classList.add("hidden");
  });

  chatMessages.addEventListener("click", (e) => {
    const badge = e.target.closest(".page-badge");
    if (badge && badge.dataset.page) {
      openSourcePage(badge.dataset.page);
    }
  });

  function scrollToBottom() {
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    sendBtn.disabled = isBusy;
    quickActionBtns.forEach((btn) => (btn.disabled = isBusy));
  }

  function hideWelcome() {
    if (welcomeCard && !welcomeCard.classList.contains("hidden")) {
      welcomeCard.classList.add("hidden");
    }
  }

  function appendMessage(role, content, options = {}) {
    hideWelcome();
    const row = document.createElement("div");
    row.className = `msg-row ${role}${options.isError ? " error" : ""}`;

    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";

    const contentDiv = document.createElement("div");
    contentDiv.className = "msg-content";

    if (role === "user") {
      contentDiv.textContent = content;
    } else {
      contentDiv.innerHTML = renderMarkdown(content);
    }

    bubble.appendChild(contentDiv);

    if (options.actions && options.actions.length > 0) {
      const actionsWrap = document.createElement("div");
      actionsWrap.className = "inline-actions";
      options.actions.forEach((act) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = act.className || "option-btn";
        btn.textContent = act.label;
        btn.addEventListener("click", () => {
          actionsWrap.querySelectorAll("button").forEach((b) => (b.disabled = true));
          act.onClick();
        });
        actionsWrap.appendChild(btn);
      });
      bubble.appendChild(actionsWrap);
    }

    row.appendChild(bubble);
    chatMessages.appendChild(row);
    scrollToBottom();
    return row;
  }

  function appendTypingIndicator() {
    hideWelcome();
    const row = document.createElement("div");
    row.className = "msg-row assistant";
    row.innerHTML = `
      <div class="msg-bubble">
        <div class="typing-dots" aria-label="Yazıyor">
          <span></span><span></span><span></span>
        </div>
      </div>
    `;
    chatMessages.appendChild(row);
    scrollToBottom();
    return row;
  }

  // --- Status & PDF Management ---
  function updateStatusUI(status) {
    state.loaded = Boolean(status.loaded);
    state.pdfName = status.pdf_name;
    state.totalPages = status.total_pages || 0;
    state.apiConfigured = Boolean(status.api_configured);
    state.topics = status.topics || [];

    pdfStatusEl.classList.remove("loading", "warning");
    if (state.loaded) {
      pdfStatusEl.textContent = `${state.pdfName}`;
      pdfStatusEl.title = `${state.pdfName} — ${state.totalPages} sayfa`;
    } else {
      pdfStatusEl.textContent = "PDF yüklenmedi";
      pdfStatusEl.classList.add("warning");
    }

    if (!state.apiConfigured) {
      showToast("GEMINI_API_KEY ayarlı değil (.env dosyasını kontrol edin).", true);
    }

    teachTopicSelect.innerHTML = "";
    state.topics.forEach((t) => {
      const opt = document.createElement("option");
      opt.value = String(t.index);
      opt.textContent = `${t.index + 1}. ${t.title}`;
      teachTopicSelect.appendChild(opt);
    });
  }

  async function fetchStatus() {
    try {
      const res = await fetch("/api/status");
      if (!res.ok) throw new Error("Durum alınamadı");
      const data = await res.json();
      updateStatusUI(data);
    } catch (_err) {
      pdfStatusEl.textContent = "Bağlantı yok";
      pdfStatusEl.classList.add("warning");
    }
  }

  uploadBtn.addEventListener("click", () => pdfInput.click());

  pdfInput.addEventListener("change", async () => {
    const file = pdfInput.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);

    uploadBtn.disabled = true;
    pdfStatusEl.textContent = "İndeksleniyor...";

    try {
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "PDF yüklenemedi.");
      updateStatusUI(data.status);
      state.history = [];
      exitTeachMode(false);
      showToast(data.message);
      appendMessage(
        "assistant",
        `**${data.status.pdf_name}** yüklendi ve **${data.status.total_pages} sayfa** indekslendi. Artık bu şartname hakkında soru sorabilirsin.`
      );
    } catch (err) {
      showToast(err.message, true);
      await fetchStatus();
    } finally {
      uploadBtn.disabled = false;
      pdfInput.value = "";
    }
  });

  // --- Teach Mode ---
  function enterTeachMode(topicIndex) {
    state.teachMode = true;
    state.teachTopicIndex = topicIndex;
    teachBar.classList.remove("hidden");
    teachTopicSelect.value = String(topicIndex);
    const topic = state.topics[topicIndex];
    teachTopicLabel.textContent = topic
      ? `Modül ${topicIndex + 1}/${state.topics.length}`
      : "Öğretme Modu";
    messageInput.placeholder = "Cevabınızı yazın veya yukarıdan şık seçin...";
    document.querySelector('[data-action="teach"]')?.classList.add("active");
  }

  function exitTeachMode(notify = true) {
    state.teachMode = false;
    state.teachWaitingAnswer = false;
    state.lastTeachQuestion = "";
    teachBar.classList.add("hidden");
    messageInput.placeholder = "Şartname hakkında sorunuzu yazın...";
    document.querySelector('[data-action="teach"]')?.classList.remove("active");
    if (notify) showToast("Öğretme modundan çıkıldı.");
  }

  exitTeachBtn.addEventListener("click", () => exitTeachMode(true));

  teachTopicSelect.addEventListener("change", () => {
    const idx = parseInt(teachTopicSelect.value, 10);
    if (!Number.isNaN(idx) && !state.busy) requestTeachTopic(idx);
  });

  function detectChoiceButtons(text) {
    const hasA = /(?:^|\n)\s*(?:\*\*)?A[\)\.]/.test(text);
    const hasB = /(?:^|\n)\s*(?:\*\*)?B[\)\.]/.test(text);
    if (hasA && hasB) {
      const letters = ["A", "B"];
      if (/(?:^|\n)\s*(?:\*\*)?C[\)\.]/.test(text)) letters.push("C");
      if (/(?:^|\n)\s*(?:\*\*)?D[\)\.]/.test(text)) letters.push("D");
      return letters;
    }
    return [];
  }

  async function requestTeachTopic(topicIndex) {
    if (state.busy) return;
    if (!state.loaded) {
      showToast("Önce bir şartname PDF'i yükleyin.", true);
      return;
    }

    enterTeachMode(topicIndex);
    const topicTitle = state.topics[topicIndex]?.title || `Modül ${topicIndex + 1}`;
    appendMessage("user", `Beni Bilgilendir: ${topicTitle}`);

    setBusy(true);
    const typing = appendTypingIndicator();
    try {
      const res = await fetch("/api/teach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", topic_index: topicIndex }),
      });
      const data = await res.json();
      typing.remove();
      if (!res.ok) throw new Error(data.detail || "Öğretme modu yanıt veremedi.");

      state.teachWaitingAnswer = true;
      state.lastTeachQuestion = data.answer;

      const choices = detectChoiceButtons(data.answer);
      const actions = choices.map((letter) => ({
        label: letter,
        className: "option-btn",
        onClick: () => submitTeachAnswer(letter),
      }));

      appendMessage("assistant", data.answer, { actions });
    } catch (err) {
      typing.remove();
      appendMessage("assistant", `Hata: ${err.message}`, { isError: true });
    } finally {
      setBusy(false);
    }
  }

  async function submitTeachAnswer(answerText) {
    if (state.busy) return;
    appendMessage("user", answerText);
    setBusy(true);
    const typing = appendTypingIndicator();

    try {
      const res = await fetch("/api/teach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "evaluate",
          topic_index: state.teachTopicIndex,
          user_answer: answerText,
          last_question: state.lastTeachQuestion,
        }),
      });
      const data = await res.json();
      typing.remove();
      if (!res.ok) throw new Error(data.detail || "Değerlendirme yapılamadı.");

      state.teachWaitingAnswer = false;
      const actions = [];
      if (data.next_topic_index !== null && data.next_topic_index !== undefined) {
        actions.push({
          label: `Sonraki Konu: ${data.next_topic_title} →`,
          className: "next-topic-btn",
          onClick: () => requestTeachTopic(data.next_topic_index),
        });
      } else {
        actions.push({
          label: "Eğitimi Tamamla",
          className: "next-topic-btn",
          onClick: () => exitTeachMode(true),
        });
      }

      appendMessage("assistant", data.answer, { actions });
    } catch (err) {
      typing.remove();
      appendMessage("assistant", `Hata: ${err.message}`, { isError: true });
    } finally {
      setBusy(false);
    }
  }

  // --- Chat & Summary ---
  async function sendChatMessage(text) {
    const trimmed = text.trim();
    if (!trimmed || state.busy) return;

    if (!state.loaded) {
      showToast("Önce bir şartname PDF'i yükleyin.", true);
      return;
    }

    if (state.teachMode && state.teachWaitingAnswer) {
      await submitTeachAnswer(trimmed);
      return;
    }

    appendMessage("user", trimmed);
    setBusy(true);
    const typing = appendTypingIndicator();

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: trimmed,
          history: state.history.slice(-6),
        }),
      });
      const data = await res.json();
      typing.remove();
      if (!res.ok) throw new Error(data.detail || "Cevap alınamadı.");

      appendMessage("assistant", data.answer);
      state.history.push({ role: "user", content: trimmed });
      state.history.push({ role: "assistant", content: data.answer });
    } catch (err) {
      typing.remove();
      appendMessage("assistant", `Hata: ${err.message}`, { isError: true });
    } finally {
      setBusy(false);
    }
  }

  async function requestSummary() {
    if (state.busy) return;
    if (!state.loaded) {
      showToast("Önce bir şartname PDF'i yükleyin.", true);
      return;
    }

    exitTeachMode(false);
    appendMessage("user", "Şartnamenin genel özetini çıkar.");
    setBusy(true);
    const typing = appendTypingIndicator();

    try {
      const res = await fetch("/api/summary", { method: "POST" });
      const data = await res.json();
      typing.remove();
      if (!res.ok) throw new Error(data.detail || "Özet alınamadı.");

      appendMessage("assistant", data.answer);
    } catch (err) {
      typing.remove();
      appendMessage("assistant", `Hata: ${err.message}`, { isError: true });
    } finally {
      setBusy(false);
    }
  }

  // --- Team Knowledge Base ("AI'ya Öğret" + "Öğrenilenler") ---
  function formatTrDate(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr.slice(0, 10);
    return d.toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  function setKnowledgeFeedback(msg, type) {
    if (!knowledgeFeedback) return;
    if (!msg) {
      knowledgeFeedback.classList.add("hidden");
      return;
    }
    knowledgeFeedback.textContent = msg;
    knowledgeFeedback.className = `knowledge-feedback ${type}`;
  }

  function switchKnowledgeTab(tab) {
    const isAdd = tab === "add";
    kTabAdd.classList.toggle("active", isAdd);
    kTabAdd.setAttribute("aria-selected", String(isAdd));
    kTabList.classList.toggle("active", !isAdd);
    kTabList.setAttribute("aria-selected", String(!isAdd));
    knowledgeAddPane.classList.toggle("hidden", !isAdd);
    knowledgeListPane.classList.toggle("hidden", isAdd);
    if (!isAdd) {
      fetchKnowledge(true);
    }
  }

  kTabAdd.addEventListener("click", () => switchKnowledgeTab("add"));
  kTabList.addEventListener("click", () => switchKnowledgeTab("list"));

  function updateKnowledgeCount(count) {
    if (count > 0) {
      knowledgeCountBadge.textContent = `(${count})`;
      knowledgeCountBadge.classList.remove("hidden");
    } else {
      knowledgeCountBadge.classList.add("hidden");
    }
    if (knowledgeTabCount) {
      knowledgeTabCount.textContent = String(count);
    }
  }

  function renderKnowledgeList(items) {
    knowledgeListEl.innerHTML = "";
    updateKnowledgeCount(items.length);

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "team-empty";
      empty.textContent = "Henüz öğrenilen bilgi yok. Bilgi Ekle sekmesinden ilk kuralı veya saha notunu ekleyebilirsin.";
      knowledgeListEl.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const card = document.createElement("div");
      card.className = "knowledge-card";

      const textDiv = document.createElement("div");
      textDiv.className = "knowledge-card-text";
      textDiv.textContent = item.content;
      card.appendChild(textDiv);

      const footer = document.createElement("div");
      footer.className = "knowledge-card-footer";

      const pill = document.createElement("span");
      pill.className = "knowledge-author-pill";
      pill.textContent = `Öğreten: ${item.author} • ${formatTrDate(item.created_at)}`;
      footer.appendChild(pill);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "knowledge-delete-btn";
      delBtn.title = "Bilgiyi sil";
      delBtn.setAttribute("aria-label", "Bilgiyi sil");
      delBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg><span>Sil</span>`;
      delBtn.addEventListener("click", () => deleteKnowledgeItem(item.id));
      footer.appendChild(delBtn);

      card.appendChild(footer);
      knowledgeListEl.appendChild(card);
    });
  }

  async function fetchKnowledge(renderList = false) {
    try {
      const res = await fetch("/api/knowledge", { cache: "no-store" });
      if (!res.ok) throw new Error("Öğrenilen bilgiler alınamadı.");
      const data = await res.json();
      const items = data.items || [];
      if (renderList) {
        renderKnowledgeList(items);
      } else {
        updateKnowledgeCount(items.length);
      }
    } catch (err) {
      if (renderList) {
        knowledgeListEl.textContent = `Hata: ${err.message}`;
      }
    }
  }

  function openKnowledgeModal() {
    const savedName = localStorage.getItem("aves_username") || "";
    if (!knowledgeAuthorInput.value.trim() && savedName) {
      knowledgeAuthorInput.value = savedName;
    }
    setKnowledgeFeedback("", "");
    switchKnowledgeTab("add");
    knowledgeModal.classList.remove("hidden");
    fetchKnowledge(true);
  }

  async function deleteKnowledgeItem(itemId) {
    if (!window.confirm("Bu takım bilgisi AI hafızasından silinsin mi?")) return;
    try {
      const res = await fetch(`/api/knowledge/${encodeURIComponent(itemId)}`, {
        method: "DELETE",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Silinemedi.");
      showToast("Bilgi AI hafızasından silindi.");
      await fetchKnowledge(true);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  closeKnowledgeModal.addEventListener("click", () => knowledgeModal.classList.add("hidden"));
  knowledgeModal.addEventListener("click", (e) => {
    if (e.target === knowledgeModal) knowledgeModal.classList.add("hidden");
  });

  knowledgeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    setKnowledgeFeedback("", "");
    const author = knowledgeAuthorInput.value.trim();
    const content = knowledgeContentInput.value.trim();
    if (!author) {
      setKnowledgeFeedback("Lütfen adınızı girin.", "error");
      return;
    }
    if (!content) {
      setKnowledgeFeedback("Lütfen öğretilecek bilgiyi girin.", "error");
      return;
    }

    knowledgeSaveBtn.disabled = true;
    try {
      const res = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ author, content }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Kaydedilemedi.");

      localStorage.setItem("aves_username", author);
      knowledgeContentInput.value = "";
      setKnowledgeFeedback("Kaydedildi ve AI hafızasına eklendi.", "success");
      showToast("Kaydedildi ve AI hafızasına eklendi.");
      await fetchKnowledge(true);
    } catch (err) {
      setKnowledgeFeedback(`Hata: ${err.message}`, "error");
      showToast(err.message, true);
    } finally {
      knowledgeSaveBtn.disabled = false;
    }
  });

  // --- Event Listeners ---
  quickActionBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action === "summary") {
        requestSummary();
      } else if (action === "teach") {
        requestTeachTopic(state.teachMode ? state.teachTopicIndex : 0);
      } else if (action === "knowledge") {
        openKnowledgeModal();
      } else if (action === "scoring") {
        exitTeachMode(false);
        sendChatMessage(
          "Şartnamedeki puanlama sistemi, görev puanları, çarpanlar, ceza puanları ve diskalifiye kuralları nelerdir?"
        );
      } else if (action === "calendar") {
        exitTeachMode(false);
        sendChatMessage(
          "TEKNOFEST 2027 Savaşan İHA yarışma takvimi, başvuru ve rapor teslim tarihleri nelerdir?"
        );
      }
    });
  });

  exampleBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = btn.dataset.prompt;
      if (prompt) sendChatMessage(prompt);
    });
  });

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = messageInput.value;
    if (!val.trim() || state.busy) return;
    messageInput.value = "";
    autoResizeTextarea();
    sendChatMessage(val);
  });

  function autoResizeTextarea() {
    messageInput.style.height = "auto";
    messageInput.style.height = `${Math.min(messageInput.scrollHeight, 120)}px`;
  }

  messageInput.addEventListener("input", autoResizeTextarea);

  messageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm.requestSubmit();
    }
  });

  fetchStatus();
  fetchKnowledge(false);
})();

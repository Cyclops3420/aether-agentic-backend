/* ============================================================================
   AETHER — Agentic Scramjet Browser & AI Workspace
   Works standalone on localhost / OnRender AND inside Google Apps Script.
   ============================================================================ */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    BACKEND_URL: "aether_backend_url",
    MODE: "aether_mode",
    THEME: "aether_theme",
    SPLIT: "aether_split_ratio",
    SWAPPED: "aether_split_swapped",
    PROVIDER: "aether_provider",
    PINNED_MODELS: "aether_pinned_models",
    BYO_PROFILES: "aether_byo_profiles",
    CHATS: "aether_chats_v1",
    ACTIVE_CHAT: "aether_active_chat",
    BOOKMARKS: "aether_bookmarks",
    HISTORY: "aether_history",
  };

  const PYODIDE_CDN = "https://cdn.jsdelivr.net/pyodide/v0.27.2/full/";

  const BUILTIN_MODELS = [
    { id: "google-ai", name: "Google AI", dot: "dot-google", anon: true },
    { id: "qwen", name: "Qwen", dot: "dot-qwen", anon: true },
    { id: "inception", name: "Inception", dot: "dot-inception", anon: true },
    { id: "duck-ai", name: "Duck.ai (Auth)", dot: "dot-duck", anon: false },
  ];

  const QUICK_LINKS = [
    { name: "DuckDuckGo", url: "https://duckduckgo.com", badge: "DDG" },
    { name: "Duck.ai", url: "https://duck.ai", badge: "DAI" },
    { name: "Wikipedia", url: "https://en.wikipedia.org", badge: "W" },
    { name: "GitHub", url: "https://github.com", badge: "GH" },
    { name: "ChatGPT", url: "https://chatgpt.com", badge: "GPT" },
    { name: "Inception", url: "https://chat.inceptionlabs.ai", badge: "INC" },
    { name: "Qwen Chat", url: "https://chat.qwen.ai", badge: "QW" },
    { name: "MDN Docs", url: "https://developer.mozilla.org", badge: "MDN" },
  ];

  /* ==========================================================================
     STATE
     ========================================================================== */
  const isGasSandbox = location.hostname.includes("googleusercontent.com") || location.hostname.includes("script.google.com");
  const injectedBackend = typeof window.__AETHER_DEFAULT_BACKEND__ === "string" && window.__AETHER_DEFAULT_BACKEND__.startsWith("http")
    ? window.__AETHER_DEFAULT_BACKEND__
    : "";
  const defaultBackend = isGasSandbox
    ? localStorage.getItem(STORAGE_KEYS.BACKEND_URL) || injectedBackend || "https://your-aether-backend.onrender.com"
    : localStorage.getItem(STORAGE_KEYS.BACKEND_URL) || location.origin;

  const defaultByoProfiles = [
    {
      id: "byo-chatgpt",
      name: "ChatGPT (BYO)",
      url: "https://chatgpt.com",
      inputSelector: "#prompt-textarea, textarea",
      outputSelector: "[data-message-author-role='assistant']",
      sendSelector: "button[data-testid='send-button']",
      newChatSelector: "a[href='/'], button[aria-label*='New chat' i]",
    },
  ];

  const state = {
    backendUrl: defaultBackend.replace(/\/+$/, ""),
    hostReady: false,
    mode: localStorage.getItem(STORAGE_KEYS.MODE) || "agentic",
    theme: localStorage.getItem(STORAGE_KEYS.THEME) || "dark",
    splitRatio: Number(localStorage.getItem(STORAGE_KEYS.SPLIT)) || 46,
    swapped: localStorage.getItem(STORAGE_KEYS.SWAPPED) === "true",
    pinnedModels: JSON.parse(localStorage.getItem(STORAGE_KEYS.PINNED_MODELS) || '["google-ai","qwen","inception"]'),
    byoProfiles: JSON.parse(localStorage.getItem(STORAGE_KEYS.BYO_PROFILES) || JSON.stringify(defaultByoProfiles)),
    provider: localStorage.getItem(STORAGE_KEYS.PROVIDER) || "google-ai",
    editingByoId: null,
    chats: [],
    activeChatId: localStorage.getItem(STORAGE_KEYS.ACTIVE_CHAT) || null,
    tabs: [],
    activeTabId: null,
    bookmarks: JSON.parse(localStorage.getItem(STORAGE_KEYS.BOOKMARKS) || "[]"),
    history: JSON.parse(localStorage.getItem(STORAGE_KEYS.HISTORY) || "[]"),
    workspaceScope: "all",
    files: new Map(),
    diskDirHandle: null,
    pendingRequests: new Map(),
    isStreaming: false,
    abortRequested: false,
    pyodide: null,
    pyodidePromise: null,
    lastAuthTarget: null,
  };

  /* ==========================================================================
     DOM REFS
     ========================================================================== */
  const $ = (id) => document.getElementById(id);
  const workspaceEl = $("workspace");
  const chatPaneEl = $("chat-pane");
  const splitResizerEl = $("split-resizer");
  const hostFrameEl = $("scramjet-host-frame");
  const browserHomeEl = $("browser-home");
  const omniboxInput = $("omnibox-input");
  const messagesListEl = $("messages-list");
  const messagesScrollEl = $("messages-scroll");
  const chatInputEl = $("chat-input");
  const chatListEl = $("chat-list");
  const fileTreeEl = $("file-tree");
  const filesCountBadge = $("files-count-badge");

  /* ==========================================================================
     MODERN WEB GUIDANCE POLYFILLS
     ========================================================================== */
  function initModernUiFallbacks() {
    if (!("commandForElement" in HTMLButtonElement.prototype)) {
      document.addEventListener("click", (e) => {
        const btn = e.target.closest("button[command][commandfor]");
        if (!btn) return;
        const target = document.getElementById(btn.getAttribute("commandfor"));
        if (!target) return;
        const cmd = btn.getAttribute("command");
        if (cmd === "show-modal" && typeof target.showModal === "function") target.showModal();
        else if (cmd === "close" && typeof target.close === "function") target.close();
      });
    }

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e, dlg) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
        let downOut = false;
        dlg.addEventListener("pointerdown", (e) => { downOut = outside(e, dlg); });
        dlg.addEventListener("pointerup", (e) => { if (downOut && outside(e, dlg)) dlg.close(); });
      }
    }
  }

  function showToast(text) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = text;
    $("toast-region").appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }

  function uid(prefix = "id") {
    return `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36).slice(-4)}`;
  }

  function slugify(s) {
    return (s || "chat")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 28) || "chat";
  }

  /* ==========================================================================
     PROVIDER HELPERS (BUILT-IN, PINNED 3, SAVED BYO PROFILES, CONTEXT CARRYOVER)
     ========================================================================== */
  function getAllModels() {
    const byoEntries = state.byoProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      dot: "dot-byo",
      anon: false,
      isByo: true,
      profile: p,
    }));
    return [...BUILTIN_MODELS, ...byoEntries];
  }

  function getModelMeta(modelId) {
    return getAllModels().find((m) => m.id === modelId) || BUILTIN_MODELS[0];
  }

  function savePinnedAndProfiles() {
    localStorage.setItem(STORAGE_KEYS.PINNED_MODELS, JSON.stringify(state.pinnedModels));
    localStorage.setItem(STORAGE_KEYS.BYO_PROFILES, JSON.stringify(state.byoProfiles));
  }

  function togglePinModel(modelId) {
    if (state.pinnedModels.includes(modelId)) {
      if (state.pinnedModels.length <= 1) return;
      state.pinnedModels = state.pinnedModels.filter((id) => id !== modelId);
    } else {
      const next = [...state.pinnedModels, modelId];
      while (next.length > 3) next.shift();
      state.pinnedModels = next;
    }
    savePinnedAndProfiles();
    renderModelSwitcher();
  }

  function switchProvider(newModelId) {
    const chat = getActiveChat();
    const oldProvider = chat?.provider || state.provider;
    if (chat && oldProvider !== newModelId) {
      if (state.hostReady) {
        sendToHost({ type: "provider:close", chatId: chat.id, providerKey: oldProvider });
      }
      chat.provider = newModelId;
      if (chat.messages.length > 1) {
        chat.needsContextCarryover = true;
        showToast(`Switched to ${getModelMeta(newModelId).name} — history will carry over on next message.`);
      }
      saveChats();
    }
    state.provider = newModelId;
    localStorage.setItem(STORAGE_KEYS.PROVIDER, newModelId);
    renderModelSwitcher();
  }

  function renderModelSwitcher() {
    const pinnedContainer = $("pinned-providers");
    pinnedContainer.replaceChildren();

    // Always show up to 3 pinned pills; if active model isn't among pinned 3, show it as active badge on More button
    const pinnedIds = state.pinnedModels.slice(0, 3);
    for (const mid of pinnedIds) {
      const meta = getModelMeta(mid);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `provider-pill ${state.provider === mid ? "active" : ""}`;
      btn.dataset.provider = mid;
      const dot = document.createElement("span");
      dot.className = `dot ${meta.dot}`;
      btn.append(dot, document.createTextNode(meta.name));
      btn.addEventListener("click", () => switchProvider(mid));
      pinnedContainer.appendChild(btn);
    }

    const activeMeta = getModelMeta(state.provider);
    $("more-models-btn").textContent = pinnedIds.includes(state.provider)
      ? "More ▾"
      : `${activeMeta.name} ▾`;

    // Update badge & BYO strip
    $("byo-strip").hidden = !activeMeta.isByo;
    if (activeMeta.isByo) {
      const p = activeMeta.profile;
      $("anon-badge-text").textContent = "Persistent Login";
      $("anon-status-badge").style.color = "#38bdf8";
      $("byo-meta-text").textContent = `${p.name} (${p.url}) | in: ${p.inputSelector} | out: ${p.outputSelector}`;
    } else if (activeMeta.anon) {
      $("anon-badge-text").textContent = "Anonymized";
      $("anon-status-badge").style.color = "#4ade80";
    } else {
      $("anon-badge-text").textContent = "Auth Session";
      $("anon-status-badge").style.color = "#fb923c";
    }

    // Populate Models Popover
    const builtinList = $("builtin-models-list");
    builtinList.replaceChildren();
    for (const m of BUILTIN_MODELS) {
      const li = document.createElement("li");
      li.className = "pop-item";
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "pop-link";
      pick.textContent = `${state.provider === m.id ? "✓ " : ""}${m.name}`;
      pick.addEventListener("click", () => {
        switchProvider(m.id);
        $("models-popover").hidePopover?.();
      });
      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "mini-btn";
      pinBtn.textContent = state.pinnedModels.includes(m.id) ? "Pinned" : "Pin";
      pinBtn.addEventListener("click", () => togglePinModel(m.id));
      li.append(pick, pinBtn);
      builtinList.appendChild(li);
    }

    const byoList = $("byo-profiles-list");
    byoList.replaceChildren();
    for (const p of state.byoProfiles) {
      const li = document.createElement("li");
      li.className = "pop-item";
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "pop-link";
      pick.textContent = `${state.provider === p.id ? "✓ " : ""}${p.name}`;
      pick.addEventListener("click", () => {
        switchProvider(p.id);
        $("models-popover").hidePopover?.();
      });
      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "mini-btn";
      pinBtn.textContent = state.pinnedModels.includes(p.id) ? "Pinned" : "Pin";
      pinBtn.addEventListener("click", () => togglePinModel(p.id));

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "mini-btn";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => {
        openByoEditor(p.id);
        $("models-popover").hidePopover?.();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-btn";
      delBtn.textContent = "✕";
      delBtn.addEventListener("click", () => {
        if (state.byoProfiles.length <= 1) {
          showToast("Keep at least one BYO profile.");
          return;
        }
        state.byoProfiles = state.byoProfiles.filter((x) => x.id !== p.id);
        state.pinnedModels = state.pinnedModels.filter((x) => x !== p.id);
        if (state.pinnedModels.length === 0) state.pinnedModels = ["google-ai", "qwen", "inception"];
        if (state.provider === p.id) switchProvider("google-ai");
        savePinnedAndProfiles();
        renderModelSwitcher();
      });

      li.append(pick, pinBtn, editBtn, delBtn);
      byoList.appendChild(li);
    }
  }

  function getActiveByoProfile() {
    const meta = getModelMeta(state.provider);
    if (meta.isByo) return meta.profile;
    return state.byoProfiles[0];
  }

  function openByoEditor(profileId = null) {
    const profile = profileId ? state.byoProfiles.find((p) => p.id === profileId) : null;
    state.editingByoId = profile ? profile.id : null;
    $("byo-name-input").value = profile?.name || "Custom Chatbot";
    $("byo-url-input").value = profile?.url || "";
    $("byo-input-sel").value = profile?.inputSelector || "";
    $("byo-output-sel").value = profile?.outputSelector || "";
    $("byo-send-sel").value = profile?.sendSelector || "";
    $("byo-newchat-sel").value = profile?.newChatSelector || "";
    $("byo-dialog").showModal();
  }

  /* ==========================================================================
     LOCAL BROWSER FOLDER (IndexedDB Workspace + Optional Disk Sync)
     ========================================================================== */
  const WS_DB_NAME = "aether_workspace_v1";
  const WS_STORE = "files";
  let wsDbPromise = null;

  function openWsDb() {
    if (wsDbPromise) return wsDbPromise;
    wsDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(WS_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(WS_STORE)) {
          db.createObjectStore(WS_STORE, { keyPath: "path" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return wsDbPromise;
  }

  async function loadAllWorkspaceFiles() {
    const db = await openWsDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(WS_STORE, "readonly");
      const req = tx.objectStore(WS_STORE).getAll();
      req.onsuccess = () => {
        state.files.clear();
        for (const item of req.result || []) {
          state.files.set(item.path, item);
        }
        renderFileTree();
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function syncFileToDisk(filePath, content) {
    if (!state.diskDirHandle) return;
    try {
      const parts = filePath.split("/").filter(Boolean);
      let dir = state.diskDirHandle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i], { create: true });
      }
      const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await fh.createWritable();
      await writable.write(content);
      await writable.close();
    } catch (err) {
      console.warn("Disk sync skipped:", err.message);
    }
  }

  async function writeWorkspaceFile(rawPath, content, flash = true) {
    const cleanPath = normalizeWorkspacePath(rawPath);
    const entry = { path: cleanPath, content: String(content ?? ""), updatedAt: Date.now() };
    const db = await openWsDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(WS_STORE, "readwrite");
      tx.objectStore(WS_STORE).put(entry);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    state.files.set(cleanPath, entry);
    await syncFileToDisk(cleanPath, entry.content);
    renderFileTree(flash ? cleanPath : null);
    return entry;
  }

  async function deleteWorkspaceFile(rawPath) {
    const cleanPath = normalizeWorkspacePath(rawPath);
    const db = await openWsDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(WS_STORE, "readwrite");
      tx.objectStore(WS_STORE).delete(cleanPath);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    state.files.delete(cleanPath);
    renderFileTree();
  }

  async function deleteWorkspaceFolderPrefix(folderPrefix) {
    const prefix = folderPrefix.replace(/\/+$/, "") + "/";
    const toDelete = [...state.files.keys()].filter((p) => p === folderPrefix || p.startsWith(prefix));
    if (toDelete.length === 0) return 0;
    const db = await openWsDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(WS_STORE, "readwrite");
      const store = tx.objectStore(WS_STORE);
      for (const p of toDelete) {
        store.delete(p);
        state.files.delete(p);
      }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    renderFileTree();
    return toDelete.length;
  }

  function getActiveChat() {
    return state.chats.find((c) => c.id === state.activeChatId) || state.chats[0];
  }

  function normalizeWorkspacePath(p) {
    let clean = String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const chat = getActiveChat();
    if (!clean) return `${chat.folder}/untitled.txt`;
    if (clean.startsWith("Workspace/")) clean = clean.slice("Workspace/".length);
    if (!clean.includes("/") && chat) {
      clean = `${chat.folder}/${clean}`;
    }
    return clean;
  }

  function renderFileTree(flashPath = null) {
    const activeChat = getActiveChat();
    const entries = [...state.files.values()].sort((a, b) => a.path.localeCompare(b.path));
    filesCountBadge.textContent = String(entries.length);

    const folders = new Map();
    for (const chat of state.chats) {
      if (state.workspaceScope === "chat" && chat.id !== activeChat?.id) continue;
      folders.set(chat.folder, []);
    }
    for (const file of entries) {
      const slash = file.path.indexOf("/");
      const folder = slash === -1 ? "root" : file.path.slice(0, slash);
      if (state.workspaceScope === "chat" && activeChat && folder !== activeChat.folder) continue;
      if (!folders.has(folder)) folders.set(folder, []);
      folders.get(folder).push(file);
    }

    fileTreeEl.replaceChildren();
    for (const [folderName, files] of folders) {
      const isCurrent = activeChat && folderName === activeChat.folder;
      const fHeader = document.createElement("div");
      fHeader.className = `tree-folder ${isCurrent ? "is-current" : ""}`;
      const fLabel = document.createElement("span");
      fLabel.textContent = `📁 ${folderName}${isCurrent ? " (active)" : ""}`;
      const fCount = document.createElement("span");
      fCount.textContent = String(files.length);
      fHeader.append(fLabel, fCount);
      fileTreeEl.appendChild(fHeader);

      for (const f of files) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `tree-file ${flashPath === f.path ? "flash" : ""}`;
        const rel = f.path.startsWith(folderName + "/") ? f.path.slice(folderName.length + 1) : f.path;
        const nameSpan = document.createElement("span");
        nameSpan.textContent = `📄 ${rel}`;
        const sizeSpan = document.createElement("span");
        sizeSpan.style.opacity = "0.55";
        sizeSpan.style.fontSize = "10px";
        sizeSpan.textContent = `${f.content.length}b`;
        btn.append(nameSpan, sizeSpan);
        btn.addEventListener("click", () => openFileEditor(f.path));
        fileTreeEl.appendChild(btn);
      }
    }
  }

  function openFileEditor(filePath) {
    const file = state.files.get(filePath);
    if (!file) return;
    $("file-dialog-path").value = `Workspace/${file.path}`;
    $("file-dialog-path").dataset.rawPath = file.path;
    $("file-dialog-content").value = file.content;
    $("file-python-output").hidden = true;
    $("file-python-output").textContent = "";
    $("file-run-py-btn").hidden = !file.path.endsWith(".py");
    $("file-dialog").showModal();
  }

  /* ==========================================================================
     THEME, MODES & STRICT CHAT-MODE BROWSER BOUNDARY
     ========================================================================== */
  function applyTheme(theme) {
    state.theme = theme;
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
    document.documentElement.setAttribute("data-theme", theme);
  }

  function syncBrowserToolAvailability() {
    const chk = $("tool-browser-chk");
    const lbl = $("tool-browser-label");
    const txt = $("tool-browser-text");
    const isAgentic = state.mode === "agentic";
    chk.disabled = !isAgentic;
    lbl.classList.toggle("locked", !isAgentic);
    txt.textContent = isAgentic ? "Browser Control" : "Browser (Agentic only)";
  }

  function applyMode(mode, animate = true) {
    const update = () => {
      state.mode = mode;
      localStorage.setItem(STORAGE_KEYS.MODE, mode);
      document.body.setAttribute("data-mode", mode);
      document.querySelectorAll(".mode-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.modeTarget === mode);
      });
      syncBrowserToolAvailability();
    };
    if (animate && document.startViewTransition) {
      document.startViewTransition(update);
    } else {
      update();
    }
  }

  function applySplitRatio(pct) {
    const clamped = Math.max(24, Math.min(76, pct));
    state.splitRatio = clamped;
    document.documentElement.style.setProperty("--split-ratio", `${clamped}%`);
    splitResizerEl.setAttribute("aria-valuenow", String(Math.round(clamped)));
    localStorage.setItem(STORAGE_KEYS.SPLIT, String(clamped));
  }

  function initSplitter() {
    applySplitRatio(state.splitRatio);
    workspaceEl.classList.toggle("swapped", state.swapped);

    let dragging = false;
    splitResizerEl.addEventListener("pointerdown", (e) => {
      dragging = true;
      splitResizerEl.classList.add("dragging");
      workspaceEl.classList.add("is-resizing");
      splitResizerEl.setPointerCapture(e.pointerId);
    });

    splitResizerEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const rect = workspaceEl.getBoundingClientRect();
      let ratio = ((e.clientX - rect.left) / rect.width) * 100;
      if (state.swapped) ratio = 100 - ratio;
      applySplitRatio(ratio);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      splitResizerEl.classList.remove("dragging");
      workspaceEl.classList.remove("is-resizing");
    };
    splitResizerEl.addEventListener("pointerup", endDrag);
    splitResizerEl.addEventListener("pointercancel", endDrag);
    splitResizerEl.addEventListener("dblclick", () => applySplitRatio(46));
    splitResizerEl.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") applySplitRatio(state.splitRatio - 3);
      if (e.key === "ArrowRight") applySplitRatio(state.splitRatio + 3);
    });

    $("swap-split-btn").addEventListener("click", () => {
      state.swapped = !state.swapped;
      localStorage.setItem(STORAGE_KEYS.SWAPPED, String(state.swapped));
      workspaceEl.classList.toggle("swapped", state.swapped);
    });
  }

  /* ==========================================================================
     BACKEND CONNECTION & SCRAMJET HOST BRIDGE
     ========================================================================== */
  function sendToHost(cmd) {
    if (!hostFrameEl.contentWindow) return;
    hostFrameEl.contentWindow.postMessage({ __aetherCmd: true, ...cmd }, "*");
  }

  function requestFromHost(cmd, timeoutMs = 45000) {
    const requestId = uid("req");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pendingRequests.delete(requestId);
        reject(new Error("Request timed out waiting for Scramjet host."));
      }, timeoutMs);
      state.pendingRequests.set(requestId, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      sendToHost({ ...cmd, requestId });
    });
  }

  async function runBrowserAction(action, payload = {}) {
    if (state.mode !== "agentic") {
      throw new Error("BLOCKED: Browser control is disabled in Chat mode. Switch to Agentic Split mode.");
    }
    if (!state.hostReady) {
      throw new Error("Scramjet proxy host is not ready yet.");
    }
    if (action === "open") {
      const url = normalizeInputToUrl(payload.url || "https://duckduckgo.com");
      navigateActiveTab(url);
      await new Promise((r) => setTimeout(r, 1400));
      return { ok: true, data: { navigatedTo: url } };
    }
    if (action === "tabs") {
      const sub = payload.subAction || "list";
      if (sub === "list") {
        return { ok: true, data: { activeTabId: state.activeTabId, tabs: state.tabs.map((t) => ({ id: t.id, title: t.title, url: t.url })) } };
      }
      if (sub === "new") {
        const t = createTab(normalizeInputToUrl(payload.url || "aether://home"), true);
        return { ok: true, data: { createdTabId: t.id, url: t.url } };
      }
      if (sub === "switch" && payload.tabId) {
        activateTab(payload.tabId);
        return { ok: true, data: { activeTabId: payload.tabId } };
      }
      if (sub === "close" && payload.tabId) {
        closeTab(payload.tabId);
        return { ok: true, data: { closedTabId: payload.tabId } };
      }
    }
    if (action === "nav") {
      const dir = payload.dir || "reload";
      if (dir === "back") sendToHost({ type: "tab:back", tabId: state.activeTabId });
      else if (dir === "forward") sendToHost({ type: "tab:forward", tabId: state.activeTabId });
      else sendToHost({ type: "tab:reload", tabId: state.activeTabId });
      await new Promise((r) => setTimeout(r, 700));
      return { ok: true, data: { nav: dir } };
    }
    const res = await requestFromHost({ type: "browser:cmd", action, ...payload }, 25000);
    if (!res.ok) throw new Error(res.error || `Browser action ${action} failed`);
    return res;
  }

  const DEFAULT_BOOKMARKS = [
    { title: "DuckDuckGo", url: "https://duckduckgo.com" },
    { title: "Wikipedia", url: "https://en.wikipedia.org" },
    { title: "GitHub", url: "https://github.com" },
    { title: "MDN Web Docs", url: "https://developer.mozilla.org" },
  ];

  let bookmarksBarVisible = localStorage.getItem("aether.bookmarksBar") !== "false";
  const pendingScopeClears = new Set();

  function ensureChatTabs(chat) {
    if (!chat) return [];
    if (!Array.isArray(chat.browserTabs) || chat.browserTabs.length === 0) {
      const homeTab = { id: uid("tab"), url: "aether://home", title: "Home", loading: false };
      chat.browserTabs = [homeTab];
      chat.activeBrowserTabId = homeTab.id;
    } else {
      chat.browserTabs = chat.browserTabs.map((t) => ({
        id: t.id || uid("tab"),
        url: t.url || "aether://home",
        title: t.title || (t.url === "aether://home" ? "Home" : t.url || "Tab"),
        loading: false,
      }));
      if (!chat.activeBrowserTabId || !chat.browserTabs.some((t) => t.id === chat.activeBrowserTabId)) {
        chat.activeBrowserTabId = chat.browserTabs[0].id;
      }
    }
    return chat.browserTabs;
  }

  function persistActiveChatTabs() {
    const chat = getActiveChat();
    if (!chat) return;
    chat.browserTabs = state.tabs.map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title,
      loading: false,
    }));
    chat.activeBrowserTabId = state.activeTabId;
    saveChats();
  }

  function renderActiveChatBadges() {
    const chat = getActiveChat();
    const badge = $("active-chat-privacy-badge");
    const folderLabel = $("active-chat-folder-name");
    if (folderLabel && chat?.folder) {
      folderLabel.textContent = chat.folder;
    }
    if (!badge) return;
    const mode = chat?.privacyMode || "normal";
    badge.className = "privacy-badge";
    if (mode === "secure") {
      badge.classList.add("secure");
      badge.textContent = "🔒 Secure Storage";
      badge.title = "Isolated persistent Scramjet browser storage for this chat (chat AI sources remain logged in)";
    } else if (mode === "temporary") {
      badge.classList.add("temporary");
      badge.textContent = "⏱ Temporary";
      badge.title = "Isolated temporary storage & history — automatically cleared when leaving this chat";
    } else {
      badge.textContent = "Persistent";
      badge.title = "Standard shared persistent Scramjet browser storage";
    }
  }

  function makeFreshChatGreeting(privacyMode = "normal") {
    if (privacyMode === "secure") {
      return "🔒 **Secure Chat started.** Browser tabs in this chat use isolated persistent Scramjet storage separate from other chats, while your logged-in AI chat providers stay connected.";
    }
    if (privacyMode === "temporary") {
      return "⏱ **Temporary Chat started.** Browser tabs use isolated ephemeral storage. Leaving, deleting, or closing this chat immediately clears its browser storage, linked tabs, workspace files, and message history.";
    }
    return "Hello! Link an AI model above (Built-in **Qwen**, **Inception**, **Google AI Mode**, **Duck.ai**, or **Bring Your Own**), and switch between **Browser**, **Chat**, or **Agentic** split-screen anytime.";
  }

  function resetTemporaryChatData(chat) {
    if (!chat || chat.privacyMode !== "temporary") return;
    const homeTab = { id: uid("tab"), url: "aether://home", title: "Home", loading: false };
    chat.browserTabs = [homeTab];
    chat.activeBrowserTabId = homeTab.id;
    chat.goalsState = null;
    chat.needsContextCarryover = false;
    chat.messages = [
      {
        id: uid("m"),
        role: "assistant",
        provider: chat.provider || state.provider,
        text: makeFreshChatGreeting("temporary"),
        createdAt: Date.now(),
      },
    ];
  }

  function cleanupChatOnLeave(chat) {
    if (!chat || chat.privacyMode !== "temporary") return;
    if (state.hostReady) {
      sendToHost({ type: "scope:clear", scopeKey: chat.id });
      sendToHost({ type: "provider:close-chat", chatId: chat.id });
    } else {
      pendingScopeClears.add(chat.id);
    }
    resetTemporaryChatData(chat);
    deleteWorkspaceFolderPrefix(chat.folder).catch(() => {});
  }

  function reloadActiveChatTabs() {
    const chat = getActiveChat();
    if (!chat) return;
    ensureChatTabs(chat);
    state.tabs = chat.browserTabs;
    state.activeTabId = chat.activeBrowserTabId;
    const scopeKey = chat.id;
    const privacyMode = chat.privacyMode || "normal";

    if (state.hostReady) {
      for (const tab of state.tabs) {
        if (tab.url && !tab.url.startsWith("aether://")) {
          tab.loading = true;
          sendToHost({
            type: "tab:create",
            tabId: tab.id,
            url: tab.url,
            activate: tab.id === state.activeTabId,
            scopeKey,
            privacyMode,
          });
        }
      }
    }
    activateTab(state.activeTabId);
  }

  function switchActiveChat(targetChatId) {
    if (!targetChatId || targetChatId === state.activeChatId) return;
    const prevChat = getActiveChat();
    const nextChat = state.chats.find((c) => c.id === targetChatId);
    if (!nextChat) return;

    if (prevChat) {
      persistActiveChatTabs();
      if (state.hostReady) {
        sendToHost({ type: "tabs:unload-all" });
      }
      if (prevChat.privacyMode === "temporary") {
        cleanupChatOnLeave(prevChat);
        showToast("Temporary chat cleared (storage, tabs & history wiped).");
      }
    }

    state.activeChatId = nextChat.id;
    state.provider = nextChat.provider || state.provider;
    ensureChatTabs(nextChat);
    state.tabs = nextChat.browserTabs;
    state.activeTabId = nextChat.activeBrowserTabId;
    saveChats();

    renderActiveChatBadges();
    renderModelSwitcher();
    renderChatList();
    renderGoalBox();
    renderMessages();
    renderFileTree();
    reloadActiveChatTabs();
  }

  async function connectBackend() {
    const dot = $("backend-dot");
    const label = $("backend-label");
    state.backendUrl = String(state.backendUrl || "").trim().replace(/\/+$/, "");
    dot.className = "status-dot";

    const isPlaceholder =
      !state.backendUrl || state.backendUrl.includes("your-aether-backend.onrender.com");
    if (isPlaceholder) {
      dot.classList.add("error");
      label.textContent = "Set Render URL";
      showToast("Configure your deployed OnRender Backend URL in Settings.");
      const dlg = $("settings-dialog");
      if (dlg && typeof dlg.showModal === "function" && !dlg.open) {
        dlg.showModal();
      }
      return null;
    }

    const isLocal = state.backendUrl.includes("localhost") || state.backendUrl.includes("127.0.0.1");
    const maxAttempts = isLocal ? 1 : 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      label.textContent = attempt === 1 ? "Connecting..." : "Waking OnRender...";
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), isLocal ? 6000 : 20000);
        const res = await fetch(`${state.backendUrl}/api/health`, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const info = await res.json();
        dot.classList.add("online");
        label.textContent = isLocal ? "Localhost Proxy" : "OnRender Proxy";
        hostFrameEl.src = `${state.backendUrl}/scramjet-host.html`;
        return info;
      } catch {
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
    }

    dot.classList.add("error");
    label.textContent = "Backend Offline";
    showToast(`Could not reach backend at ${state.backendUrl}`);
    return null;
  }

  window.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || !msg.__aetherHost) return;

    switch (msg.type) {
      case "host:ready": {
        state.hostReady = true;
        for (const sid of pendingScopeClears) {
          sendToHost({ type: "scope:clear", scopeKey: sid });
        }
        pendingScopeClears.clear();
        const activeChat = getActiveChat();
        const scopeKey = activeChat ? activeChat.id : "default";
        const privacyMode = activeChat?.privacyMode || "normal";
        for (const tab of state.tabs) {
          if (tab.url && !tab.url.startsWith("aether://")) {
            sendToHost({
              tabId: tab.id,
              type: "tab:create",
              url: tab.url,
              activate: tab.id === state.activeTabId,
              scopeKey,
              privacyMode,
            });
          }
        }
        break;
      }

      case "host:error":
        showToast(`Scramjet error: ${msg.error}`);
        break;

      case "tab:updated": {
        const tab = state.tabs.find((t) => t.id === msg.tabId);
        if (!tab) break;
        if (msg.url) tab.url = msg.url;
        if (msg.title) tab.title = msg.title;
        tab.loading = Boolean(msg.loading);
        if (tab.id === state.activeTabId && tab.url && !tab.url.startsWith("aether://")) {
          omniboxInput.value = tab.url;
          browserHomeEl.hidden = true;
          updateBookmarkStar();
          recordHistory(tab.title, tab.url);
        }
        persistActiveChatTabs();
        renderBrowserTabs();
        break;
      }

      case "provider:inspect-changed": {
        if (msg.inspecting) {
          browserHomeEl.hidden = true;
          $("inspect-provider-name").textContent = getModelMeta(msg.providerKey || state.provider).name;
          $("inspect-banner").hidden = false;
        } else {
          $("inspect-banner").hidden = true;
          const active = state.tabs.find((t) => t.id === state.activeTabId);
          if (active && active.url === "aether://home") browserHomeEl.hidden = false;
        }
        break;
      }

      case "byo:picked": {
        const p = getActiveByoProfile();
        if (msg.role === "input") {
          p.inputSelector = msg.selector;
          $("pick-input-state").textContent = "✓";
          document.querySelector(".pick-input").classList.add("defined");
        } else if (msg.role === "output") {
          p.outputSelector = msg.selector;
          $("pick-output-state").textContent = "✓";
          document.querySelector(".pick-output").classList.add("defined");
        } else if (msg.role === "send") {
          p.sendSelector = msg.selector;
          $("pick-send-state").textContent = "✓";
          document.querySelector(".pick-send").classList.add("defined");
        } else if (msg.role === "newChat") {
          p.newChatSelector = msg.selector;
          $("pick-newchat-state").textContent = "✓";
          document.querySelector(".pick-newchat").classList.add("defined");
        }
        if (msg.url && msg.url.startsWith("http")) {
          p.url = msg.url;
        }
        savePinnedAndProfiles();
        renderModelSwitcher();
        showToast(`Captured ${msg.role} selector: ${msg.selector}`);
        break;
      }

      case "byo:picker-error":
        showToast(msg.error);
        break;

      case "byo:auth-required": {
        const pending = state.pendingRequests.get(msg.requestId);
        if (pending) {
          state.pendingRequests.delete(msg.requestId);
          pending.reject(new Error("AUTH_REQUIRED"));
        }
        state.lastAuthTarget = { chatId: msg.chatId, providerKey: msg.providerKey || state.provider, url: msg.url };
        $("auth-banner-reason").textContent = msg.reason || "Session authentication required.";
        $("auth-banner").hidden = false;
        break;
      }

      case "provider:needs-interaction": {
        const pending = state.pendingRequests.get(msg.requestId);
        if (pending) {
          state.pendingRequests.delete(msg.requestId);
          pending.reject(new Error(msg.reason || "Provider needs interactive verification"));
        }
        state.lastAuthTarget = { chatId: getActiveChat()?.id, providerKey: msg.provider, url: msg.url };
        $("auth-banner-reason").textContent = msg.reason;
        $("auth-banner").hidden = false;
        showToast(msg.reason);
        break;
      }

      case "ddg:results":
      case "browser:result": {
        const pending = state.pendingRequests.get(msg.requestId);
        if (pending) {
          state.pendingRequests.delete(msg.requestId);
          pending.resolve(msg);
        }
        break;
      }

      case "chat:status": {
        const pending = state.pendingRequests.get(msg.requestId);
        pending?.onStatus?.(msg.status);
        break;
      }

      case "chat:thinking": {
        const pending = state.pendingRequests.get(msg.requestId);
        pending?.onThinking?.(msg.thinking);
        break;
      }

      case "chat:replace": {
        const pending = state.pendingRequests.get(msg.requestId);
        pending?.onDelta?.(msg.text, msg.thinking);
        break;
      }

      case "chat:done": {
        const pending = state.pendingRequests.get(msg.requestId);
        if (pending) {
          state.pendingRequests.delete(msg.requestId);
          pending.resolve({ text: msg.text, thinking: msg.thinking || "" });
        }
        break;
      }

      case "chat:error": {
        const pending = state.pendingRequests.get(msg.requestId);
        if (pending) {
          state.pendingRequests.delete(msg.requestId);
          pending.reject(new Error(msg.error || "Unknown error"));
        }
        break;
      }

      case "anon:reset-done":
        showToast("Anonymized session & cookies cleared.");
        break;
    }
  });

  /* ==========================================================================
     IN-BROWSER PYTHON (PYODIDE WASM) + WORKSPACE SYNC + BROWSER INTERFACE
     ========================================================================== */
  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(s);
    });
  }

  async function ensurePyodide(onStatus) {
    if (state.pyodide) return state.pyodide;
    if (state.pyodidePromise) return state.pyodidePromise;

    state.pyodidePromise = (async () => {
      onStatus?.("Loading Python (Pyodide WebAssembly)...");
      await loadScriptOnce(`${PYODIDE_CDN}pyodide.js`);
      const py = await window.loadPyodide({ indexURL: PYODIDE_CDN });

      py.registerJsModule("_aether_js", {
        mode: () => state.mode,
        open: async (url) => (await runBrowserAction("open", { url })).data,
        inspect: async (maxChars = 3000) => (await runBrowserAction("inspect", { maxChars })).data,
        click: async (target) => {
          const payload = typeof target === "number" ? { elementId: target, mouseAction: "click" } : { selector: String(target), mouseAction: "click" };
          return (await runBrowserAction("mouse", payload)).data;
        },
        move_mouse: async (x, y) => (await runBrowserAction("mouse", { mouseAction: "move", x, y })).data,
        mouse: async (mouseAction, selector = "", x = null, y = null, elementId = null, deltaY = 0) =>
          (await runBrowserAction("mouse", { mouseAction, selector: selector || undefined, x, y, elementId, deltaY })).data,
        type_text: async (target, text, submit = false, clear = true) => {
          const base = typeof target === "number" ? { elementId: target } : { selector: String(target) };
          return (await runBrowserAction("keyboard", { ...base, keyAction: "type", text: String(text), submit: Boolean(submit), clear: Boolean(clear) })).data;
        },
        press_key: async (key, selector = "") =>
          (await runBrowserAction("keyboard", { keyAction: "press", key: String(key), selector: selector || undefined })).data,
        select_option: async (selector, valueOrText) =>
          (await runBrowserAction("select", { selector: String(selector), value: String(valueOrText), text: String(valueOrText) })).data,
        scroll: async (y = 500, x = 0, selector = "") =>
          (await runBrowserAction("scroll", { x, y, selector: selector || undefined })).data,
        extract: async (selector) => (await runBrowserAction("extract", { selector: String(selector) })).data,
        wait: async (ms = 1000, selector = "") =>
          (await runBrowserAction("wait", { ms, selector: selector || undefined })).data,
        tabs: async (subAction = "list", url = "", tabId = "") =>
          (await runBrowserAction("tabs", { subAction, url: url || undefined, tabId: tabId || undefined })).data,
        nav: async (dir = "reload") => (await runBrowserAction("nav", { dir })).data,
        search_ddg: async (query) => {
          const res = await requestFromHost({ type: "ddg:search", query: String(query) }, 22000);
          return res.results || [];
        },
        list_files: (prefix = "") => {
          const chat = getActiveChat();
          const pfx = prefix ? normalizeWorkspacePath(prefix) : chat.folder;
          return [...state.files.keys()].filter((p) => p.startsWith(pfx));
        },
        read_file: (path) => state.files.get(normalizeWorkspacePath(path))?.content ?? null,
        write_file: async (path, content) => {
          const e = await writeWorkspaceFile(path, content, true);
          return e.path;
        },
      });

      await py.runPythonAsync(`
import sys, types, _aether_js
def _py(v):
    return v.to_py() if hasattr(v, "to_py") else v

mod = types.ModuleType("aether_browser")
mod.mode = lambda: _aether_js.mode()
async def _open(url): return _py(await _aether_js.open(url))
async def _inspect(maxChars=3000): return _py(await _aether_js.inspect(maxChars))
async def _click(target): return _py(await _aether_js.click(target))
async def _move_mouse(x, y): return _py(await _aether_js.move_mouse(x, y))
async def _mouse(action, selector="", x=None, y=None, elementId=None, deltaY=0):
    return _py(await _aether_js.mouse(action, selector, x, y, elementId, deltaY))
async def _type_text(target, text, submit=False, clear=True):
    return _py(await _aether_js.type_text(target, text, submit, clear))
async def _press_key(key, selector=""): return _py(await _aether_js.press_key(key, selector))
async def _select_option(selector, val): return _py(await _aether_js.select_option(selector, val))
async def _scroll(y=500, x=0, selector=""): return _py(await _aether_js.scroll(y, x, selector))
async def _extract(selector): return _py(await _aether_js.extract(selector))
async def _wait(ms=1000, selector=""): return _py(await _aether_js.wait(ms, selector))
async def _tabs(subAction="list", url="", tabId=""): return _py(await _aether_js.tabs(subAction, url, tabId))
async def _nav(direction="reload"): return _py(await _aether_js.nav(direction))
async def _search_ddg(query): return _py(await _aether_js.search_ddg(query))
mod.open = _open
mod.inspect = _inspect
mod.click = _click
mod.move_mouse = _move_mouse
mod.mouse = _mouse
mod.type_text = _type_text
mod.press_key = _press_key
mod.select_option = _select_option
mod.scroll = _scroll
mod.extract = _extract
mod.wait = _wait
mod.tabs = _tabs
mod.nav = _nav
mod.search_ddg = _search_ddg
mod.list_files = lambda prefix="": _py(_aether_js.list_files(prefix))
mod.read_file = lambda path: _aether_js.read_file(path)
async def _write_file(path, content): return await _aether_js.write_file(path, content)
mod.write_file = _write_file
sys.modules["aether_browser"] = mod
`);

      state.pyodide = py;
      return py;
    })();

    return state.pyodidePromise;
  }

  function mkdirpPyFs(FS, dirPath) {
    const parts = dirPath.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur += "/" + part;
      try {
        FS.mkdir(cur);
      } catch {}
    }
  }

  function walkPyFs(FS, dirPath, out = []) {
    let entries = [];
    try {
      entries = FS.readdir(dirPath);
    } catch {
      return out;
    }
    for (const name of entries) {
      if (name === "." || name === "..") continue;
      const full = `${dirPath}/${name}`;
      const stat = FS.stat(full);
      if (FS.isDir(stat.mode)) {
        walkPyFs(FS, full, out);
      } else {
        out.push(full);
      }
    }
    return out;
  }

  async function runPythonCode({ code, file }, onStatus) {
    const py = await ensurePyodide(onStatus);
    const FS = py.FS;
    const chat = getActiveChat();

    mkdirpPyFs(FS, `/workspace/${chat.folder}`);
    for (const entry of state.files.values()) {
      const full = `/workspace/${entry.path}`;
      const parent = full.slice(0, full.lastIndexOf("/"));
      mkdirpPyFs(FS, parent);
      FS.writeFile(full, entry.content, { encoding: "utf8" });
    }

    let source = code || "";
    if (!source && file) {
      const p = normalizeWorkspacePath(file);
      const found = state.files.get(p);
      if (!found) throw new Error(`Python file not found: ${p}`);
      source = found.content;
    }

    let stdout = "";
    let stderr = "";
    py.setStdout({ batched: (line) => { stdout += line + "\n"; } });
    py.setStderr({ batched: (line) => { stderr += line + "\n"; } });

    let resultVal = "";
    let runError = null;
    try {
      await py.runPythonAsync(`import os\nos.chdir("/workspace/${chat.folder}")`);
      const res = await py.runPythonAsync(source);
      if (res !== undefined && res !== null) resultVal = String(res);
    } catch (err) {
      runError = err.message || String(err);
    }

    const changed = [];
    const fsFiles = walkPyFs(FS, "/workspace");
    for (const full of fsFiles) {
      const rel = full.replace(/^\/workspace\//, "");
      try {
        const content = FS.readFile(full, { encoding: "utf8" });
        const prev = state.files.get(rel);
        if (!prev || prev.content !== content) {
          await writeWorkspaceFile(rel, content, true);
          changed.push(rel);
        }
      } catch {}
    }

    return { stdout: stdout.trim(), stderr: stderr.trim(), result: resultVal, changed, error: runError };
  }

  /* ==========================================================================
     BROWSER TABS, NAVIGATION, HOME, BOOKMARKS & HISTORY
     ========================================================================== */
  function normalizeInputToUrl(raw) {
    const q = raw.trim();
    if (!q || q === "aether://home") return "aether://home";
    if (/^https?:\/\//i.test(q)) return q;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(q)) {
      return `https://${q}`;
    }
    return `https://duckduckgo.com/?q=${encodeURIComponent(q)}`;
  }

  function createTab(url = "aether://home", activate = true) {
    const id = uid("tab");
    const activeChat = getActiveChat();
    const scopeKey = activeChat ? activeChat.id : "default";
    const privacyMode = activeChat?.privacyMode || "normal";
    const tab = {
      id,
      url,
      title: url === "aether://home" ? "Home" : url,
      loading: false,
    };
    state.tabs.push(tab);
    if (url !== "aether://home" && state.hostReady) {
      sendToHost({ type: "tab:create", tabId: id, url, activate, scopeKey, privacyMode });
    }
    if (activate) activateTab(id);
    else {
      persistActiveChatTabs();
      renderBrowserTabs();
    }
    return tab;
  }

  function activateTab(tabId) {
    state.activeTabId = tabId;
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    $("inspect-banner").hidden = true;
    if (tab.url === "aether://home") {
      browserHomeEl.hidden = false;
      omniboxInput.value = "";
    } else {
      browserHomeEl.hidden = true;
      omniboxInput.value = tab.url;
      if (state.hostReady) sendToHost({ type: "tab:activate", tabId });
    }
    persistActiveChatTabs();
    updateBookmarkStar();
    renderBrowserTabs();
  }

  function navigateActiveTab(rawInput) {
    let tab = state.tabs.find((t) => t.id === state.activeTabId);
    if (!tab) tab = createTab("aether://home", true);
    const activeChat = getActiveChat();
    const scopeKey = activeChat ? activeChat.id : "default";
    const privacyMode = activeChat?.privacyMode || "normal";
    const url = normalizeInputToUrl(rawInput);
    tab.url = url;
    $("inspect-banner").hidden = true;
    if (url === "aether://home") {
      tab.title = "Home";
      tab.loading = false;
      browserHomeEl.hidden = false;
      omniboxInput.value = "";
      if (state.hostReady) sendToHost({ type: "tab:close", tabId: tab.id });
    } else {
      tab.title = url;
      tab.loading = true;
      browserHomeEl.hidden = true;
      omniboxInput.value = url;
      if (state.hostReady) {
        sendToHost({ type: "tab:create", tabId: tab.id, url, activate: true, scopeKey, privacyMode });
      }
      recordHistory(url, url);
    }
    persistActiveChatTabs();
    updateBookmarkStar();
    renderBrowserTabs();
  }

  function closeTab(tabId) {
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    state.tabs.splice(idx, 1);
    if (state.hostReady) sendToHost({ type: "tab:close", tabId });
    if (state.tabs.length === 0) {
      createTab("aether://home", true);
    } else if (state.activeTabId === tabId) {
      const next = state.tabs[Math.min(idx, state.tabs.length - 1)];
      activateTab(next.id);
    } else {
      persistActiveChatTabs();
      renderBrowserTabs();
    }
  }

  function renderBrowserTabs() {
    const list = $("browser-tabs-list");
    list.replaceChildren();
    for (const tab of state.tabs) {
      const el = document.createElement("div");
      el.className = `browser-tab ${tab.id === state.activeTabId ? "active" : ""}`;
      el.role = "button";
      el.tabIndex = 0;

      const titleSpan = document.createElement("span");
      titleSpan.className = "tab-title";
      titleSpan.textContent = tab.loading ? `⟳ ${tab.title}` : tab.title;

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "tab-close";
      closeBtn.textContent = "✕";
      closeBtn.setAttribute("aria-label", `Close ${tab.title}`);
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeTab(tab.id);
      });

      el.append(titleSpan, closeBtn);
      el.addEventListener("click", () => activateTab(tab.id));
      list.appendChild(el);
    }
  }

  function updateBookmarkStar() {
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
    const saved = tab && state.bookmarks.some((b) => b.url === tab.url);
    $("bookmark-star-btn").style.color = saved ? "#f59e0b" : "";
  }

  function recordHistory(title, url) {
    if (!url || !url.startsWith("http")) return;
    state.history = [{ title: title || url, url, ts: Date.now() }, ...state.history.filter((h) => h.url !== url)].slice(0, 30);
    localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(state.history));
    renderBookmarksAndHistory();
  }

  function renderBookmarksBar() {
    const bar = $("bookmarks-bar");
    const list = $("bookmarks-bar-list");
    const toggleBtn = $("toggle-bookmarks-bar-btn");
    if (!bar || !list) return;
    bar.hidden = !bookmarksBarVisible;
    if (toggleBtn) toggleBtn.classList.toggle("active", bookmarksBarVisible);
    list.replaceChildren();

    if (state.bookmarks.length === 0) {
      const empty = document.createElement("span");
      empty.className = "muted-note";
      empty.style.fontSize = "11px";
      empty.textContent = "No bookmarks yet — click ☆ or + Add";
      list.appendChild(empty);
      return;
    }

    for (const bm of state.bookmarks.slice(0, 14)) {
      const pill = document.createElement("div");
      pill.className = "bm-pill";
      pill.title = bm.url;

      const label = document.createElement("span");
      label.className = "bm-pill-label";
      label.textContent = bm.title || bm.url;
      pill.appendChild(label);

      const del = document.createElement("span");
      del.className = "bm-pill-del";
      del.textContent = "✕";
      del.title = "Remove bookmark";
      del.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.bookmarks = state.bookmarks.filter((x) => x.url !== bm.url);
        localStorage.setItem(STORAGE_KEYS.BOOKMARKS, JSON.stringify(state.bookmarks));
        updateBookmarkStar();
        renderBookmarksAndHistory();
      });
      pill.appendChild(del);

      pill.addEventListener("click", () => {
        if (state.mode === "chat") applyMode("agentic", true);
        navigateActiveTab(bm.url);
      });
      list.appendChild(pill);
    }
  }

  function renderBookmarksAndHistory() {
    renderBookmarksBar();
    const bList = $("bookmarks-list");
    const hList = $("history-list");
    bList.replaceChildren();
    hList.replaceChildren();

    if (state.bookmarks.length === 0) {
      const li = document.createElement("li");
      li.className = "muted-note";
      li.textContent = "No bookmarks yet.";
      bList.appendChild(li);
    } else {
      for (const b of state.bookmarks) {
        const li = document.createElement("li");
        li.className = "pop-item";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pop-link";
        btn.textContent = `★ ${b.title || b.url}`;
        btn.addEventListener("click", () => {
          navigateActiveTab(b.url);
          $("bookmarks-popover").hidePopover?.();
        });
        const del = document.createElement("button");
        del.type = "button";
        del.textContent = "✕";
        del.addEventListener("click", () => {
          state.bookmarks = state.bookmarks.filter((x) => x.url !== b.url);
          localStorage.setItem(STORAGE_KEYS.BOOKMARKS, JSON.stringify(state.bookmarks));
          updateBookmarkStar();
          renderBookmarksAndHistory();
        });
        li.append(btn, del);
        bList.appendChild(li);
      }
    }

    for (const h of state.history.slice(0, 12)) {
      const li = document.createElement("li");
      li.className = "pop-item";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pop-link";
      btn.textContent = h.title || h.url;
      btn.addEventListener("click", () => {
        navigateActiveTab(h.url);
        $("bookmarks-popover").hidePopover?.();
      });
      li.appendChild(btn);
      hList.appendChild(li);
    }
  }

  function initQuickLinks() {
    const container = $("quick-links");
    container.replaceChildren();
    for (const item of QUICK_LINKS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quick-tile";
      const icon = document.createElement("span");
      icon.className = "quick-icon";
      icon.textContent = item.badge;
      const lbl = document.createElement("span");
      lbl.textContent = item.name;
      btn.append(icon, lbl);
      btn.addEventListener("click", () => navigateActiveTab(item.url));
      container.appendChild(btn);
    }
  }

  /* ==========================================================================
     CHATS, DELETION, GOAL BOX & SAFE MARKDOWN RENDERING
     ========================================================================== */
  function loadChats() {
    try {
      state.chats = JSON.parse(localStorage.getItem(STORAGE_KEYS.CHATS) || "[]");
    } catch {
      state.chats = [];
    }
    for (const c of state.chats) {
      ensureChatTabs(c);
      if (c.privacyMode === "temporary") {
        resetTemporaryChatData(c);
        pendingScopeClears.add(c.id);
        deleteWorkspaceFolderPrefix(c.folder).catch(() => {});
      }
    }
    if (state.chats.length === 0) {
      createNewChat("Welcome Workspace", false, "normal");
    } else if (!state.activeChatId || !state.chats.some((c) => c.id === state.activeChatId)) {
      state.activeChatId = state.chats[0].id;
    }
    const active = getActiveChat();
    if (active) {
      ensureChatTabs(active);
      state.tabs = active.browserTabs;
      state.activeTabId = active.activeBrowserTabId;
      if (active.provider) state.provider = active.provider;
    }
    saveChats();
    renderActiveChatBadges();
    renderModelSwitcher();
    renderChatList();
    renderGoalBox();
    renderMessages();
  }

  function saveChats() {
    localStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(state.chats));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_CHAT, state.activeChatId || "");
  }

  async function createNewChat(title = "New Chat", focusInput = true, privacyMode = "normal") {
    const prevChat = getActiveChat();
    if (prevChat) {
      persistActiveChatTabs();
      if (state.hostReady) {
        sendToHost({ type: "tabs:unload-all" });
      }
      if (prevChat.privacyMode === "temporary") {
        cleanupChatOnLeave(prevChat);
      }
    }

    const id = uid("chat");
    const index = state.chats.length + 1;
    const prefix = privacyMode === "secure" ? "sec" : privacyMode === "temporary" ? "tmp" : `chat-${index}`;
    const folder = `${prefix}-${slugify(title)}-${id.slice(-4)}`;
    const homeTab = { id: uid("tab"), url: "aether://home", title: "Home", loading: false };
    const chat = {
      id,
      title,
      folder,
      privacyMode,
      provider: state.provider,
      needsContextCarryover: false,
      goalsState: null,
      browserTabs: [homeTab],
      activeBrowserTabId: homeTab.id,
      messages: [
        {
          id: uid("m"),
          role: "assistant",
          provider: state.provider,
          text:
            privacyMode === "normal"
              ? `Workspace folder **\`Workspace/${folder}/\`** created.\n\n- **Isolated AI Tab**: This chat runs in its own fresh AI conversation thread (and carries full context if you switch models mid-chat).\n- **Files, Exploration & Python**: Create, edit, search folders/files, and run Python (Pyodide).\n- **Agentic Split Mode**: Full browser mouse/keyboard/selection/tabs automation, visual AI cursor, Goal Box, and Subagents.`
              : makeFreshChatGreeting(privacyMode),
          createdAt: Date.now(),
        },
      ],
    };
    state.chats.unshift(chat);
    state.activeChatId = id;
    state.tabs = chat.browserTabs;
    state.activeTabId = chat.activeBrowserTabId;
    saveChats();
    await writeWorkspaceFile(
      `${folder}/README.md`,
      `# ${title}\n\nDedicated folder for ${privacyMode} chat \`${id}\`.\nCreated: ${new Date().toISOString()}\n`,
      false
    );
    renderActiveChatBadges();
    renderChatList();
    renderGoalBox();
    renderMessages();
    renderFileTree();
    activateTab(state.activeTabId);
    if (focusInput) chatInputEl.focus();
    return chat;
  }

  async function deleteChat(chatId) {
    const idx = state.chats.findIndex((c) => c.id === chatId);
    if (idx === -1) return;
    const target = state.chats[idx];
    const wasActive = state.activeChatId === chatId;
    if (state.hostReady) {
      if (wasActive) sendToHost({ type: "tabs:unload-all" });
      sendToHost({ type: "provider:close-chat", chatId });
      if (target.privacyMode === "secure" || target.privacyMode === "temporary") {
        sendToHost({ type: "scope:clear", scopeKey: target.id });
      }
    } else if (target.privacyMode === "secure" || target.privacyMode === "temporary") {
      pendingScopeClears.add(target.id);
    }
    state.chats.splice(idx, 1);
    const deletedCount = await deleteWorkspaceFolderPrefix(target.folder);

    if (state.chats.length === 0) {
      await createNewChat("New Chat", false, "normal");
    } else {
      if (wasActive) {
        const next = state.chats[Math.min(idx, state.chats.length - 1)];
        state.activeChatId = next.id;
        state.provider = next.provider || state.provider;
        ensureChatTabs(next);
        state.tabs = next.browserTabs;
        state.activeTabId = next.activeBrowserTabId;
      }
      saveChats();
      renderActiveChatBadges();
      renderModelSwitcher();
      renderChatList();
      renderGoalBox();
      renderMessages();
      renderFileTree();
      if (wasActive) reloadActiveChatTabs();
    }
    showToast(`Deleted "${target.title}" and ${deletedCount} workspace file(s).`);
  }

  function renderGoalBox() {
    const box = $("goal-box");
    const chat = getActiveChat();
    const gs = chat?.goalsState;
    if (!gs || !Array.isArray(gs.goals) || gs.goals.length === 0) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.classList.toggle("collapsed", Boolean(gs.collapsed));
    $("goal-toggle-btn").textContent = gs.collapsed ? "Expand" : "Collapse";
    $("goal-box-title").textContent = gs.title || "Active Mission";

    const doneCount = gs.goals.filter((g) => g.status === "done").length;
    const total = gs.goals.length;
    $("goal-box-counter").textContent = `${doneCount} / ${total}`;
    $("goal-progress-fill").style.width = `${Math.round((doneCount / total) * 100)}%`;

    const list = $("goal-list");
    list.replaceChildren();
    const icons = { pending: "○", in_progress: "◐", done: "✓", failed: "✕" };
    for (const g of gs.goals) {
      const li = document.createElement("li");
      li.className = `goal-row ${g.status || "pending"}`;
      const icon = document.createElement("span");
      icon.className = "goal-status-icon";
      icon.textContent = icons[g.status] || "○";
      const txt = document.createElement("span");
      txt.textContent = g.text;
      li.append(icon, txt);
      if (g.note) {
        const note = document.createElement("span");
        note.className = "goal-note";
        note.textContent = g.note;
        li.appendChild(note);
      }
      list.appendChild(li);
    }
  }

  function renderChatList() {
    chatListEl.replaceChildren();
    const active = getActiveChat();
    if (active) $("active-chat-folder-name").textContent = active.folder;
    for (const c of state.chats) {
      const li = document.createElement("li");
      li.className = `chat-item ${c.id === state.activeChatId ? "active" : ""}`;
      const meta = document.createElement("div");
      meta.className = "chat-item-meta";
      const t = document.createElement("span");
      t.className = "chat-item-title";
      t.textContent = c.title;
      const sub = document.createElement("span");
      sub.className = "chat-item-sub";
      sub.textContent = `${getModelMeta(c.provider || "google-ai").name} · ${c.folder}`;
      meta.append(t, sub);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "chat-delete-btn";
      delBtn.title = "Delete chat and its folder files";
      delBtn.setAttribute("aria-label", `Delete ${c.title}`);
      delBtn.textContent = "🗑";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteChat(c.id);
      });

      li.append(meta, delBtn);
      if (c.privacyMode === "secure" || c.privacyMode === "temporary") {
        const pill = document.createElement("span");
        pill.className = "privacy-badge " + c.privacyMode;
        pill.textContent = c.privacyMode === "secure" ? "🔒" : "⏱";
        pill.title = c.privacyMode === "secure" ? "Secure isolated storage" : "Temporary ephemeral chat";
        li.appendChild(pill);
      }
      li.addEventListener("click", () => switchActiveChat(c.id));
      chatListEl.appendChild(li);
    }
  }

  function renderSafeMarkdownInto(container, text) {
    container.replaceChildren();
    const parts = String(text || "").split(/(```[\s\S]*?```)/g);
    for (const part of parts) {
      if (part.startsWith("```") && part.endsWith("```")) {
        const inner = part.slice(3, -3);
        const nl = inner.indexOf("\n");
        const lang = (nl !== -1 ? inner.slice(0, nl).trim() : "code").toLowerCase();
        const code = nl !== -1 ? inner.slice(nl + 1) : inner;

        const block = document.createElement("div");
        block.className = "code-block";
        const head = document.createElement("div");
        head.className = "code-head";
        const langSpan = document.createElement("span");
        langSpan.textContent = lang || "code";

        const actions = document.createElement("div");
        actions.className = "code-actions";
        if (lang === "python" || lang === "py") {
          const runBtn = document.createElement("button");
          runBtn.type = "button";
          runBtn.className = "mini-btn accent";
          runBtn.textContent = "▶ Run";
          runBtn.addEventListener("click", async () => {
            let outEl = block.querySelector(".py-inline-out");
            if (!outEl) {
              outEl = document.createElement("pre");
              outEl.className = "py-inline-out";
              block.appendChild(outEl);
            }
            outEl.textContent = "Running Python...";
            try {
              const res = await runPythonCode({ code });
              outEl.textContent = [res.stdout, res.stderr ? `STDERR:\n${res.stderr}` : "", res.error ? `ERROR:\n${res.error}` : "", res.result ? `=> ${res.result}` : ""].filter(Boolean).join("\n") || "(no output)";
            } catch (err) {
              outEl.textContent = `ERROR: ${err.message}`;
            }
          });
          actions.appendChild(runBtn);
        }

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "mini-btn";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", () => {
          navigator.clipboard?.writeText(code);
          copyBtn.textContent = "Copied!";
          setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
        });
        actions.appendChild(copyBtn);
        head.append(langSpan, actions);
        const pre = document.createElement("pre");
        const codeEl = document.createElement("code");
        codeEl.textContent = code;
        pre.appendChild(codeEl);
        block.append(head, pre);
        container.appendChild(block);
      } else {
        const paras = part.split(/\n{2,}/);
        for (const para of paras) {
          if (!para.trim()) continue;
          const p = document.createElement("p");
          const tokens = para.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\))/g);
          for (const tok of tokens) {
            if (!tok) continue;
            if (tok.startsWith("**") && tok.endsWith("**")) {
              const b = document.createElement("strong");
              b.textContent = tok.slice(2, -2);
              p.appendChild(b);
            } else if (tok.startsWith("`") && tok.endsWith("`")) {
              const c = document.createElement("code");
              c.textContent = tok.slice(1, -1);
              p.appendChild(c);
            } else {
              const linkMatch = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
              if (linkMatch) {
                const a = document.createElement("a");
                a.href = linkMatch[2];
                a.textContent = linkMatch[1];
                a.style.color = "var(--accent-2)";
                a.addEventListener("click", (e) => {
                  e.preventDefault();
                  if (state.mode === "chat") {
                    showToast("Browser navigation is disabled in Chat mode. Switch to Agentic Split.");
                    return;
                  }
                  navigateActiveTab(linkMatch[2]);
                });
                p.appendChild(a);
              } else {
                p.appendChild(document.createTextNode(tok));
              }
            }
          }
          container.appendChild(p);
        }
      }
    }
  }

  function renderMessages() {
    const chat = getActiveChat();
    messagesListEl.replaceChildren();
    if (!chat) return;

    for (const msg of chat.messages) {
      const wrap = document.createElement("article");
      wrap.className = `msg ${msg.role}`;
      wrap.dataset.msgId = msg.id;

      const roleEl = document.createElement("div");
      roleEl.className = "msg-role";
      const labelName = msg.provider ? getModelMeta(msg.provider).name : getModelMeta(state.provider).name;
      roleEl.textContent = msg.role === "user" ? "You" : `Aether (${msg.provider === "workspace" || msg.provider === "pyodide" || msg.provider === "scramjet-ddg" ? msg.provider : labelName})`;
      wrap.appendChild(roleEl);

      if (msg.toolEvents?.length) {
        for (const te of msg.toolEvents) {
          const card = document.createElement("div");
          card.className = `tool-card ${te.kind ? "kind-" + te.kind : ""}`;
          const head = document.createElement("div");
          head.className = "tool-card-head";
          head.textContent = `${te.icon || "⚡"} ${te.title}`;
          const body = document.createElement("div");
          body.className = "tool-card-body";
          body.textContent = te.summary;
          card.append(head, body);
          wrap.appendChild(card);
        }
      }

      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";

      if (msg.thinking) {
        const det = document.createElement("details");
        det.className = "thinking-box";
        const sum = document.createElement("summary");
        sum.textContent = "Reasoning";
        const body = document.createElement("div");
        body.textContent = msg.thinking;
        det.append(sum, body);
        bubble.appendChild(det);
      }

      const contentBox = document.createElement("div");
      if (msg.pending && !msg.text) {
        const dots = document.createElement("div");
        dots.className = "typing-dots";
        dots.innerHTML = "<span></span><span></span><span></span>";
        const st = document.createElement("div");
        st.className = "muted-note";
        st.textContent = msg.status || "Thinking...";
        contentBox.append(dots, st);
      } else {
        renderSafeMarkdownInto(contentBox, msg.text);
      }
      bubble.appendChild(contentBox);
      wrap.appendChild(bubble);
      messagesListEl.appendChild(wrap);
    }
    messagesScrollEl.scrollTop = messagesScrollEl.scrollHeight;
  }

  /* ==========================================================================
     REFINED SYSTEM PROMPT (PLAIN-TEXT TOOLING, MUST USE APPLICABLE TOOLS,
     FOLDER EXPLORATION, RUN UNTIL DONE, CONTEXT CARRYOVER)
     ========================================================================== */
  function buildConversationCarryover(chat) {
    const prior = chat.messages.slice(0, -1).slice(-12);
    if (prior.length === 0) return "";
    const formatted = prior
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${(m.text || "").slice(0, 1200)}`)
      .join("\n\n");
    return `[PREVIOUS CONVERSATION CONTEXT CARRIED OVER AFTER MODEL SWITCH]\n${formatted}\n[END CONTEXT]\n`;
  }

  function buildToolPrompt(userText, includeSystemPrompt, allowedSet = null, carryoverText = "") {
    const isAgentic = state.mode === "agentic";
    const filesEnabled = allowedSet ? allowedSet.has("files") : $("tool-files-chk").checked;
    const pythonEnabled = allowedSet ? allowedSet.has("python") : $("tool-python-chk").checked;
    const ddgEnabled = allowedSet ? (allowedSet.has("ddg") || allowedSet.has("search_ddg")) : $("tool-ddg-chk").checked;
    const subagentsEnabled = allowedSet ? allowedSet.has("subagents") : $("tool-subagent-chk").checked;
    const persistentEnabled = $("tool-persistent-chk").checked;
    const browserEnabled = isAgentic && (allowedSet ? allowedSet.has("browser") : $("tool-browser-chk").checked);

    const anyTools = filesEnabled || pythonEnabled || ddgEnabled || subagentsEnabled || browserEnabled;
    if (!anyTools) return carryoverText ? `${carryoverText}\nUser: ${userText}` : userText;
    if (!includeSystemPrompt) return carryoverText ? `${carryoverText}\nUser: ${userText}` : userText;

    const chat = getActiveChat();
    const lines = [
      `Client Macro Bridge (Active Folder: Workspace/${chat.folder} | Mode: ${isAgentic ? "Agentic Split — Browser Enabled" : "Chat Only — Browser Disabled"})`,
      "",
      "HOW THIS APP WORKS (IMPORTANT):",
      "- My client app watches your plain-text reply for command tags formatted like: [[TOOL:tool_name {\"arg\":\"value\"}]]",
      "- You do NOT need any built-in function-calling or direct file/browser access yourself. Just output the plain-text tag on its own line, and my app executes it locally and sends back [Tool Results].",
      "- Whenever a tool below helps fulfill my request, DO NOT say you cannot access files/web/browser—you MUST output the exact [[TOOL:...]] tag(s) in plain text so my app runs them for me.",
      "- Example to write a file: [[TOOL:write_file {\"path\":\"hello.txt\",\"content\":\"hi\"}]]",
      "",
      "1. GOAL BOX:",
      `- For multi-step tasks, start by setting goals: [[TOOL:set_goals {"title":"Task","goals":[{"id":"g1","text":"Step 1","status":"in_progress"},{"id":"g2","text":"Step 2","status":"pending"}]}]]`,
      `- Update progress: [[TOOL:update_goal {"id":"g1","status":"done","note":"done"}]]`,
    ];

    if (persistentEnabled) {
      lines.push(
        `- PERSISTENT EXECUTION MODE (ACTIVE): Keep working autonomously step-by-step using tools and updating the Goal Box until EVERY goal is finished and verified. Do NOT stop early or ask the user to continue while goals remain unfinished.`
      );
    }

    if (filesEnabled) {
      lines.push(
        "",
        "### 2. LOCAL WORKSPACE FOLDER & EXPLORATION TOOLS:",
        `- [[TOOL:list_folders {"path":""}]] — explore all folders & subfolders in Workspace with file counts`,
        `- [[TOOL:list_files {"path":"","recursive":true}]] — get all files inside a folder (omit path for active chat folder, or pass \"Workspace\" for all)`,
        `- [[TOOL:search_files {"query":"keyword","path":""}]] — search filenames and file contents across folders`,
        `- [[TOOL:file_stat {"path":"file.txt"}]] — inspect file size, line count, modified time, and preview`,
        `- [[TOOL:read_file {"path":"file.txt"}]] — read full file contents`,
        `- [[TOOL:write_file {"path":"file.txt","content":"..."}]] — create or overwrite file in ${chat.folder}`,
        `- [[TOOL:edit_file {"path":"file.txt","search":"old","replace":"new"}]] — edit an existing file`,
        `- [[TOOL:delete_file {"path":"file.txt"}]] — delete a file`
      );
    }

    if (pythonEnabled) {
      lines.push(
        "",
        "### 3. IN-BROWSER PYTHON (Pyodide WebAssembly):",
        `- [[TOOL:run_python {"code":"import os; print(os.listdir())"}]] or {"file":"script.py"}`,
        `- Working directory is /workspace/${chat.folder}/ (all local workspace files are mounted & synced back automatically — use Python to compile, test, parse, build, or verify outputs).`,
        isAgentic && browserEnabled
          ? `- Python Browser Interface (\`import aether_browser\`): await aether_browser.open(url), await aether_browser.inspect(), await aether_browser.click(eid_or_sel), await aether_browser.move_mouse(x, y), await aether_browser.type_text(eid_or_sel, text, submit=True), await aether_browser.press_key(key), await aether_browser.select_option(sel, val), await aether_browser.scroll(y), await aether_browser.extract(sel), await aether_browser.tabs("list"|"new"|"switch"|"close", url, tabId), await aether_browser.nav("back"|"forward"|"reload"), await aether_browser.search_ddg(q).`
          : `- NOTE: aether_browser browser-control methods are LOCKED in Chat mode; use Python only for computation & local files.`
      );
    }

    if (ddgEnabled) {
      lines.push(
        "",
        "### 4. HEADLESS DUCKDUCKGO WEB SEARCH (Scramjet):",
        `- [[TOOL:search_ddg {"query":"search terms"}]] — searches DuckDuckGo headlessly through Scramjet and returns live titles, URLs, and snippets.`
      );
    }

    if (browserEnabled) {
      lines.push(
        "",
        "### 5. FULL SCRAMJET BROWSER CONTROL (AGENTIC MODE):",
        `You control a real live browser pane with visual AI cursor, mouse, keyboard, tabs, and DOM inspection:`,
        `- [[TOOL:browser_open {"url":"https://..."}]] — navigate active tab`,
        `- [[TOOL:browser_tabs {"subAction":"list"|"new"|"switch"|"close","url":"...","tabId":"..."}]] — inspect or manage browser tabs`,
        `- [[TOOL:browser_nav {"dir":"back"|"forward"|"reload"}]] — browser history navigation`,
        `- [[TOOL:browser_inspect {"maxChars":3000}]] — inspect current URL, title, viewport, scroll, visibleText, and indexed interactive elements [{eid, tag, type, text, selector, rect}]`,
        `- [[TOOL:browser_hover {"elementId":0}]] — hover over an element to reveal menus/tooltips`,
        `- [[TOOL:browser_mouse {"mouseAction":"click","elementId":0}]] — mouseAction: "move" | "click" | "dblclick" | "rightclick" | "down" | "up" | "wheel"; target via elementId, selector, or {x, y}`,
        `- [[TOOL:browser_keyboard {"keyAction":"type","elementId":1,"text":"hello","submit":true,"clear":true}]] — keyAction: "type" | "press" | "keydown" | "keyup", key ("Enter","Tab","Escape","ArrowDown",...)`,
        `- [[TOOL:browser_select {"selector":"select#id","value":"...","text":"..."}]] — select dropdown option or custom option`,
        `- [[TOOL:browser_scroll {"y":500}]] or {"selector":"#section"} — scroll page or element`,
        `- [[TOOL:browser_extract {"selector":".result"}]] — extract structured text/href/value from elements`,
        `- [[TOOL:browser_wait {"ms":1500}]] or {"selector":".ready"} — wait for page changes`
      );
    } else {
      lines.push(
        "",
        "### 5. BROWSER ACCESS POLICY:",
        `- STRICT: You are in CHAT MODE. Browser navigation, mouse/keyboard emulation, and DOM inspection are DISABLED. Never call browser_* or open_url tools.`
      );
    }

    if (subagentsEnabled) {
      lines.push(
        "",
        "### 6. SUBAGENTS:",
        `- [[TOOL:spawn_subagent {"role":"Researcher","task":"Specific sub-task","tools":["search_ddg","files","python"]}]] — spawns an independent worker subagent with its own tool loop and returns its findings.`
      );
    }

    if (carryoverText) lines.push("", carryoverText);
    lines.push("", `User Request: ${userText}`);
    return lines.join("\n");
  }

  function extractToolCalls(text) {
    const calls = [];
    const re = /\[\[TOOL:([a-z_]+)\s+(\{[\s\S]*?\})\]\]/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      try {
        calls.push({ name: m[1], args: JSON.parse(m[2]), raw: m[0] });
      } catch {}
    }
    return calls;
  }

  async function runSubagentLoop(call, parentMsg) {
    const role = call.args.role || "Worker";
    const task = call.args.task || "";
    const reqTools = new Set(Array.isArray(call.args.tools) ? call.args.tools : ["files", "ddg", "python"]);
    if (state.mode !== "agentic") reqTools.delete("browser");

    const cardState = {
      kind: "subagent",
      icon: "🤖",
      title: `Subagent: ${role}`,
      summary: `Running task: ${task}`,
    };
    parentMsg.toolEvents.push(cardState);
    renderMessages();

    const subHistory = [];
    let prompt = buildToolPrompt(task, true, reqTools);
    let finalOut = "";

    for (let step = 0; step < 5; step++) {
      if (state.abortRequested) break;
      cardState.summary = `Step ${step + 1}: querying ${getModelMeta(state.provider).name}...`;
      renderMessages();

      const res = await sendProviderTurn(prompt, subHistory, { status: "", thinking: "", text: "" }, true);
      const reply = res.text || "";
      const subCalls = extractToolCalls(reply);
      if (subCalls.length === 0) {
        finalOut = reply;
        break;
      }
      const outs = [];
      for (const sc of subCalls) {
        if (sc.name === "spawn_subagent") {
          outs.push("[Nested subagent skipped]");
          continue;
        }
        const tr = await executeToolCall(sc, parentMsg, true);
        outs.push(`[${sc.name}] ${tr.summary}`);
      }
      prompt = `[Tool Results]\n${outs.join("\n\n")}\n\nSummarize your final findings concisely for the parent agent.`;
    }

    cardState.summary = finalOut ? `Completed:\n${finalOut.slice(0, 380)}` : "Completed without output.";
    renderMessages();
    return {
      title: `Subagent (${role}) Report`,
      summary: finalOut || "(no report)",
      skipCard: true,
    };
  }

  async function executeToolCall(call, assistantMsg, fromSubagent = false) {
    const chat = getActiveChat();

    const isBrowserTool = call.name === "open_url" || call.name.startsWith("browser_");
    if (isBrowserTool && state.mode !== "agentic") {
      return {
        kind: "browser",
        icon: "⛔",
        title: `Blocked in Chat Mode: ${call.name}`,
        summary: "Browser control is strictly disabled in Chat mode. Switch to Agentic Split mode.",
      };
    }

    switch (call.name) {
      case "set_goals": {
        chat.goalsState = {
          title: call.args.title || "Active Mission",
          collapsed: false,
          goals: (call.args.goals || []).map((g, i) => ({
            id: g.id || `g${i + 1}`,
            text: g.text || String(g),
            status: g.status || (i === 0 ? "in_progress" : "pending"),
            note: g.note || "",
          })),
        };
        saveChats();
        renderGoalBox();
        return {
          title: `Goals Set: ${chat.goalsState.title}`,
          summary: chat.goalsState.goals.map((g) => `[${g.status}] ${g.id}: ${g.text}`).join("\n"),
        };
      }

      case "update_goal": {
        if (chat.goalsState?.goals) {
          const target = chat.goalsState.goals.find((g) => g.id === call.args.id);
          if (target) {
            if (call.args.status) target.status = call.args.status;
            if (call.args.note !== undefined) target.note = call.args.note;
            if (target.status === "done" && !chat.goalsState.goals.some((g) => g.status === "in_progress")) {
              const next = chat.goalsState.goals.find((g) => g.status === "pending");
              if (next) next.status = "in_progress";
            }
            saveChats();
            renderGoalBox();
          }
        }
        return {
          title: `Goal Updated (${call.args.id} → ${call.args.status})`,
          summary: call.args.note || "Updated.",
        };
      }

      case "search_ddg": {
        const q = call.args.query || "";
        const res = await requestFromHost({ type: "ddg:search", query: q }, 22000);
        const formatted = (res.results || [])
          .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
          .join("\n\n");
        return {
          title: `DuckDuckGo Search (Scramjet): "${q}"`,
          summary: formatted || "No results returned.",
        };
      }

      case "list_folders": {
        const rawPfx = String(call.args.path || "").replace(/^Workspace\/?/i, "").replace(/^\/+|\/+$/g, "");
        const counts = new Map();
        for (const c of state.chats) counts.set(c.folder, 0);
        for (const p of state.files.keys()) {
          if (rawPfx && !p.startsWith(rawPfx)) continue;
          const folder = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "(root)";
          counts.set(folder, (counts.get(folder) || 0) + 1);
        }
        const summary = [...counts.entries()].map(([f, n]) => `📁 ${f}/ (${n} files)`).join("\n");
        return {
          title: `List Folders`,
          summary: summary || "(no folders)",
        };
      }

      case "list_files": {
        const rawP = String(call.args.path || "").trim();
        const showAll = rawP === "Workspace" || rawP === "/" || rawP === "*";
        const prefix = showAll ? "" : rawP ? normalizeWorkspacePath(rawP) : chat.folder;
        const recursive = call.args.recursive !== false;
        const hits = [...state.files.values()]
          .filter((f) => {
            if (prefix && !f.path.startsWith(prefix)) return false;
            if (!recursive && prefix) {
              const rel = f.path.slice(prefix.length).replace(/^\/+/, "");
              if (rel.includes("/")) return false;
            }
            return true;
          })
          .map((f) => `${f.path} (${f.content.length} bytes)`);
        return {
          title: `List Files (${prefix || "Workspace"})`,
          summary: hits.length ? hits.join("\n") : "(empty folder)",
        };
      }

      case "search_files": {
        const q = String(call.args.query || "").toLowerCase();
        const rawP = String(call.args.path || "").replace(/^Workspace\/?/i, "");
        const matches = [];
        for (const f of state.files.values()) {
          if (rawP && !f.path.startsWith(rawP)) continue;
          const nameHit = f.path.toLowerCase().includes(q);
          const idx = f.content.toLowerCase().indexOf(q);
          if (nameHit || idx !== -1) {
            const snippet = idx !== -1 ? f.content.slice(Math.max(0, idx - 40), idx + 100).replace(/\n/g, " ") : "(filename match)";
            matches.push(`${f.path}: ${snippet}`);
          }
        }
        return {
          title: `Search Files: "${call.args.query}"`,
          summary: matches.length ? matches.join("\n") : "No matching files.",
        };
      }

      case "file_stat": {
        const p = normalizeWorkspacePath(call.args.path);
        const f = state.files.get(p);
        if (!f) return { title: `Stat: ${p}`, summary: "File not found." };
        const lines = f.content.split("\n").length;
        return {
          title: `Stat: ${p}`,
          summary: JSON.stringify({ path: f.path, bytes: f.content.length, lines, updatedAt: new Date(f.updatedAt).toISOString(), preview: f.content.slice(0, 200) }, null, 2),
        };
      }

      case "read_file": {
        const p = normalizeWorkspacePath(call.args.path);
        const f = state.files.get(p);
        return {
          title: `Read File: ${p}`,
          summary: f ? f.content : `File not found: ${p}`,
        };
      }

      case "write_file": {
        const p = normalizeWorkspacePath(call.args.path);
        await writeWorkspaceFile(p, call.args.content || "", true);
        return {
          title: `Wrote File: ${p}`,
          summary: `Saved ${(call.args.content || "").length} chars to Workspace/${p}`,
        };
      }

      case "edit_file": {
        const p = normalizeWorkspacePath(call.args.path);
        const f = state.files.get(p);
        if (!f) return { title: `Edit Failed: ${p}`, summary: "File not found." };
        if (!f.content.includes(call.args.search)) {
          return { title: `Edit Failed: ${p}`, summary: "Search string not found in file." };
        }
        const next = f.content.replace(call.args.search, call.args.replace || "");
        await writeWorkspaceFile(p, next, true);
        return {
          title: `Edited File: ${p}`,
          summary: `Updated Workspace/${p} (${next.length} chars)`,
        };
      }

      case "delete_file": {
        const p = normalizeWorkspacePath(call.args.path);
        await deleteWorkspaceFile(p);
        return {
          title: `Deleted File: ${p}`,
          summary: `Removed Workspace/${p}`,
        };
      }

      case "run_python": {
        const pyRes = await runPythonCode(call.args, (st) => {
          if (assistantMsg && !fromSubagent) {
            assistantMsg.status = st;
            renderMessages();
          }
        });
        const parts = [];
        if (pyRes.stdout) parts.push(`STDOUT:\n${pyRes.stdout}`);
        if (pyRes.stderr) parts.push(`STDERR:\n${pyRes.stderr}`);
        if (pyRes.error) parts.push(`ERROR:\n${pyRes.error}`);
        if (pyRes.result) parts.push(`RETURN: ${pyRes.result}`);
        if (pyRes.changed.length) parts.push(`SYNCED FILES: ${pyRes.changed.join(", ")}`);
        return {
          kind: "python",
          icon: "🐍",
          title: `Python (Pyodide${call.args.file ? `: ${call.args.file}` : ""})`,
          summary: parts.join("\n") || "(completed with no output)",
        };
      }

      case "open_url":
      case "browser_open": {
        const res = await runBrowserAction("open", { url: call.args.url });
        return {
          kind: "browser",
          icon: "🌐",
          title: `Browser Open: ${res.data.navigatedTo}`,
          summary: `Navigated Scramjet tab to ${res.data.navigatedTo}`,
        };
      }

      case "browser_tabs": {
        const res = await runBrowserAction("tabs", call.args);
        return {
          kind: "browser",
          icon: "🗂",
          title: `Browser Tabs (${call.args.subAction || "list"})`,
          summary: JSON.stringify(res.data, null, 2),
        };
      }

      case "browser_nav": {
        const res = await runBrowserAction("nav", call.args);
        return {
          kind: "browser",
          icon: "🧭",
          title: `Browser Nav (${call.args.dir || "reload"})`,
          summary: JSON.stringify(res.data),
        };
      }

      case "browser_inspect": {
        const res = await runBrowserAction("inspect", call.args);
        return {
          kind: "browser",
          icon: "🔍",
          title: `Browser Inspect (${res.data.url})`,
          summary: JSON.stringify(res.data, null, 2).slice(0, 3800),
        };
      }

      case "browser_hover": {
        const res = await runBrowserAction("hover", call.args);
        return {
          kind: "browser",
          icon: "👆",
          title: `Browser Hover`,
          summary: JSON.stringify(res.data),
        };
      }

      case "browser_mouse": {
        const res = await runBrowserAction("mouse", call.args);
        return {
          kind: "browser",
          icon: "🖱",
          title: `Mouse ${call.args.mouseAction || "click"}`,
          summary: JSON.stringify(res.data),
        };
      }

      case "browser_keyboard": {
        const res = await runBrowserAction("keyboard", call.args);
        return {
          kind: "browser",
          icon: "⌨",
          title: `Keyboard ${call.args.keyAction || "type"}`,
          summary: JSON.stringify(res.data),
        };
      }

      case "browser_select": {
        const res = await runBrowserAction("select", call.args);
        return {
          kind: "browser",
          icon: "☑",
          title: `Select Option`,
          summary: JSON.stringify(res.data),
        };
      }

      case "browser_scroll": {
        const res = await runBrowserAction("scroll", call.args);
        return {
          kind: "browser",
          icon: "↕",
          title: `Scroll Viewport`,
          summary: JSON.stringify(res.data),
        };
      }

      case "browser_extract": {
        const res = await runBrowserAction("extract", call.args);
        return {
          kind: "browser",
          icon: "📋",
          title: `Extract (${call.args.selector})`,
          summary: JSON.stringify(res.data, null, 2).slice(0, 2800),
        };
      }

      case "browser_wait": {
        const res = await runBrowserAction("wait", call.args);
        return {
          kind: "browser",
          icon: "⏱",
          title: `Browser Wait`,
          summary: JSON.stringify(res.data),
        };
      }

      case "spawn_subagent": {
        return await runSubagentLoop(call, assistantMsg);
      }

      default:
        return { title: `Unknown tool ${call.name}`, summary: "Skipped." };
    }
  }

  async function handleSlashCommand(text) {
    const chat = getActiveChat();
    if (text.startsWith("/py ") || text.startsWith("/python ")) {
      const code = text.replace(/^\/(py|python)\s+/, "");
      const assistantMsg = { id: uid("m"), role: "assistant", provider: "pyodide", text: "", toolEvents: [], pending: true, status: "Running Python (Pyodide)...", createdAt: Date.now() };
      chat.messages.push(assistantMsg);
      renderMessages();
      const res = await executeToolCall({ name: "run_python", args: { code } }, assistantMsg);
      assistantMsg.pending = false;
      assistantMsg.toolEvents.push(res);
      assistantMsg.text = `Python execution finished:\n\`\`\`\n${res.summary}\n\`\`\``;
      saveChats();
      renderMessages();
      return true;
    }
    if (text.startsWith("/search ")) {
      const query = text.slice(8).trim();
      const assistantMsg = { id: uid("m"), role: "assistant", provider: "scramjet-ddg", text: "", toolEvents: [], pending: true, status: `Searching DuckDuckGo via headless Scramjet for "${query}"...`, createdAt: Date.now() };
      chat.messages.push(assistantMsg);
      renderMessages();
      const res = await executeToolCall({ name: "search_ddg", args: { query } }, assistantMsg);
      assistantMsg.pending = false;
      assistantMsg.toolEvents.push(res);
      assistantMsg.text = `Headless Scramjet DuckDuckGo results for **${query}**:\n\n${res.summary}`;
      saveChats();
      renderMessages();
      return true;
    }
    if (text.startsWith("/ls")) {
      const res = await executeToolCall({ name: "list_files", args: { path: text.slice(3).trim() } });
      chat.messages.push({ id: uid("m"), role: "assistant", provider: "workspace", text: "```\n" + res.summary + "\n```", toolEvents: [res], createdAt: Date.now() });
      saveChats();
      renderMessages();
      return true;
    }
    if (text.startsWith("/read ")) {
      const res = await executeToolCall({ name: "read_file", args: { path: text.slice(6).trim() } });
      chat.messages.push({ id: uid("m"), role: "assistant", provider: "workspace", text: "```\n" + res.summary + "\n```", toolEvents: [res], createdAt: Date.now() });
      saveChats();
      renderMessages();
      return true;
    }
    if (text.startsWith("/write ")) {
      const nl = text.indexOf("\n");
      const filePath = (nl === -1 ? text.slice(7) : text.slice(7, nl)).trim();
      const content = nl === -1 ? "" : text.slice(nl + 1);
      const res = await executeToolCall({ name: "write_file", args: { path: filePath, content } });
      chat.messages.push({ id: uid("m"), role: "assistant", provider: "workspace", text: `Saved **\`Workspace/${normalizeWorkspacePath(filePath)}\`**.`, toolEvents: [res], createdAt: Date.now() });
      saveChats();
      renderMessages();
      return true;
    }
    if (text.startsWith("/open ")) {
      const url = text.slice(6).trim();
      const res = await executeToolCall({ name: "open_url", args: { url } });
      const msgTxt = state.mode === "agentic"
        ? `Navigated Scramjet browser to [${url}](${normalizeInputToUrl(url)}).`
        : `⛔ ${res.summary}`;
      chat.messages.push({ id: uid("m"), role: "assistant", provider: "browser", text: msgTxt, toolEvents: [res], createdAt: Date.now() });
      saveChats();
      renderMessages();
      return true;
    }
    return false;
  }

  async function sendProviderTurn(prompt, history, assistantMsg, silent = false) {
    const requestId = uid("req");
    const chat = getActiveChat();
    const meta = getModelMeta(state.provider);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pendingRequests.delete(requestId);
        reject(new Error("Provider timed out."));
      }, 65000);

      state.pendingRequests.set(requestId, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); },
        onStatus: (st) => {
          assistantMsg.status = st;
          if (!silent) renderMessages();
        },
        onThinking: (th) => {
          assistantMsg.thinking = th;
          if (!silent) renderMessages();
        },
        onDelta: (txt, th) => {
          assistantMsg.text = txt;
          if (th) assistantMsg.thinking = th;
          if (!silent) renderMessages();
        },
      });

      if (meta.isByo) {
        const p = meta.profile;
        sendToHost({
          type: "byo:send",
          requestId,
          chatId: chat.id,
          providerKey: p.id,
          url: p.url,
          inputSelector: p.inputSelector,
          outputSelector: p.outputSelector,
          sendSelector: p.sendSelector,
          newChatSelector: p.newChatSelector,
          prompt,
        });
      } else {
        sendToHost({
          type: "provider:send",
          requestId,
          chatId: chat.id,
          provider: state.provider,
          prompt,
          history,
        });
      }
    });
  }

  async function submitChatMessage(rawText) {
    const text = rawText.trim();
    if (!text || state.isStreaming) return;

    const isLocalSlash = /^\/(ls|read|write|py|python)\b/.test(text);
    if (!isLocalSlash && !state.hostReady) {
      showToast("Scramjet engine is still booting — check Settings if backend is offline.");
      return;
    }

    const chat = getActiveChat();
    if (chat.title === "New Chat" || chat.title === "Welcome Workspace") {
      chat.title = text.slice(0, 34);
      renderChatList();
    }

    chat.messages.push({ id: uid("m"), role: "user", text, createdAt: Date.now() });
    saveChats();
    renderMessages();

    if (await handleSlashCommand(text)) return;

    state.isStreaming = true;
    state.abortRequested = false;
    $("stop-agent-btn").hidden = false;

    const assistantMsg = {
      id: uid("m"),
      role: "assistant",
      provider: state.provider,
      text: "",
      thinking: "",
      toolEvents: [],
      pending: true,
      status: "Connecting...",
      createdAt: Date.now(),
    };
    chat.messages.push(assistantMsg);
    renderMessages();

    try {
      const userTurnCount = chat.messages.filter((m) => m.role === "user").length;
      const includeSys = userTurnCount === 1 || Boolean(chat.needsContextCarryover);
      const carryover = chat.needsContextCarryover ? buildConversationCarryover(chat) : "";
      let currentPrompt = buildToolPrompt(text, includeSys, null, carryover);
      chat.needsContextCarryover = false;

      const persistent = $("tool-persistent-chk").checked;
      const maxSteps = persistent ? 25 : 8;
      let nudgedIncompleteGoals = false;

      for (let step = 0; step < maxSteps; step++) {
        if (state.abortRequested) {
          assistantMsg.text = (assistantMsg.text || "") + "\n\n*(Stopped by user)*";
          break;
        }
        const result = await sendProviderTurn(currentPrompt, chat.messages, assistantMsg);
        const reply = result.text || "";
        const calls = extractToolCalls(reply);

        if (calls.length === 0) {
          // If Run Until Done is enabled and Goal Box still has unfinished goals, nudge once
          const hasUnfinishedGoals = Boolean(
            persistent &&
            !nudgedIncompleteGoals &&
            chat.goalsState?.goals?.some((g) => g.status === "pending" || g.status === "in_progress")
          );
          if (hasUnfinishedGoals) {
            nudgedIncompleteGoals = true;
            assistantMsg.status = "Continuing unfinished goals...";
            renderMessages();
            currentPrompt = "You still have pending or in_progress goals in the Goal Box. Continue executing them using plain-text [[TOOL:...]] tags and update_goal until all goals are done.";
            continue;
          }
          assistantMsg.text = reply;
          assistantMsg.thinking = result.thinking || assistantMsg.thinking;
          break;
        }

        const outputs = [];
        for (const call of calls) {
          if (state.abortRequested) break;
          assistantMsg.status = `Running ${call.name}...`;
          renderMessages();
          const toolRes = await executeToolCall(call, assistantMsg);
          if (!toolRes.skipCard) assistantMsg.toolEvents.push(toolRes);
          outputs.push(`[Tool ${call.name} Result]\n${toolRes.summary}`);
        }
        assistantMsg.text = "";
        assistantMsg.status = "Continuing task...";
        renderMessages();
        currentPrompt = `[Tool Results]\n${outputs.join("\n\n")}\n\nContinue with your next plain-text [[TOOL:...]] call, or provide your final answer if all goals are done.`;
      }
    } catch (err) {
      if (err.message === "AUTH_REQUIRED") {
        assistantMsg.text = "Authentication required — click **Re-Sign In** in the banner above to sign in inside the live Scramjet tab.";
      } else {
        assistantMsg.text = `⚠ ${err.message}`;
      }
    } finally {
      assistantMsg.pending = false;
      state.isStreaming = false;
      state.abortRequested = false;
      $("stop-agent-btn").hidden = true;
      saveChats();
      renderMessages();
    }
  }

  /* ==========================================================================
     EVENT WIRING
     ========================================================================== */
  function bindEvents() {
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => applyMode(btn.dataset.modeTarget));
    });

    $("theme-toggle-btn").addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
    });

    $("toggle-sidebar-btn").addEventListener("click", () => {
      chatPaneEl.classList.toggle("sidebar-collapsed");
    });
    document.querySelectorAll(".sidebar-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.sideTab;
        document.querySelectorAll(".sidebar-tab").forEach((t) => t.classList.toggle("active", t === tab));
        $("panel-chats").classList.toggle("active", target === "chats");
        $("panel-files").classList.toggle("active", target === "files");
      });
    });

    $("scope-all-btn").addEventListener("click", () => {
      state.workspaceScope = "all";
      $("scope-all-btn").classList.add("active");
      $("scope-chat-btn").classList.remove("active");
      renderFileTree();
    });
    $("scope-chat-btn").addEventListener("click", () => {
      state.workspaceScope = "chat";
      $("scope-chat-btn").classList.add("active");
      $("scope-all-btn").classList.remove("active");
      renderFileTree();
    });

    $("new-chat-btn").addEventListener("click", () => createNewChat("New Chat", true, "normal"));
    if ($("new-secure-chat-btn")) {
      $("new-secure-chat-btn").addEventListener("click", () => createNewChat("Secure Chat", true, "secure"));
    }
    if ($("new-temp-chat-btn")) {
      $("new-temp-chat-btn").addEventListener("click", () => createNewChat("Temp Chat", true, "temporary"));
    }

    $("goal-toggle-btn").addEventListener("click", () => {
      const chat = getActiveChat();
      if (!chat?.goalsState) return;
      chat.goalsState.collapsed = !chat.goalsState.collapsed;
      saveChats();
      renderGoalBox();
    });
    $("goal-clear-btn").addEventListener("click", () => {
      const chat = getActiveChat();
      if (!chat) return;
      chat.goalsState = null;
      saveChats();
      renderGoalBox();
    });

    $("stop-agent-btn").addEventListener("click", () => {
      state.abortRequested = true;
      showToast("Stopping agent after current step...");
    });

    // Workspace file operations
    $("new-file-btn").addEventListener("click", async () => {
      const name = prompt("New file name (relative to current chat folder or Workspace/path):", "script.py");
      if (!name) return;
      const starter = name.endsWith(".py") ? `# ${name}\nprint("Hello from Aether Python!")\n` : `# ${name}\n\n`;
      const entry = await writeWorkspaceFile(name, starter, true);
      openFileEditor(entry.path);
    });

    $("new-folder-btn").addEventListener("click", async () => {
      const name = prompt("New folder name inside current chat folder:", "assets");
      if (!name) return;
      const chat = getActiveChat();
      await writeWorkspaceFile(`${chat.folder}/${slugify(name)}/.keep`, "", true);
      showToast(`Created folder ${chat.folder}/${slugify(name)}/`);
    });

    $("upload-file-btn").addEventListener("click", () => $("hidden-file-input").click());
    $("hidden-file-input").addEventListener("change", async (e) => {
      const chat = getActiveChat();
      for (const file of e.target.files || []) {
        const content = await file.text();
        await writeWorkspaceFile(`${chat.folder}/${file.name}`, content, true);
      }
      e.target.value = "";
      showToast("Uploaded to chat folder.");
    });

    $("link-disk-btn").addEventListener("click", async () => {
      if (!window.showDirectoryPicker) {
        showToast("File System Access API is unavailable in this iframe — files stay persisted in IndexedDB.");
        return;
      }
      try {
        state.diskDirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
        for (const f of state.files.values()) {
          await syncFileToDisk(f.path, f.content);
        }
        $("link-disk-btn").textContent = "Disk Synced ✓";
        showToast("Synced Workspace to local disk folder!");
      } catch {}
    });

    $("file-run-py-btn").addEventListener("click", async () => {
      const rawPath = $("file-dialog-path").dataset.rawPath;
      const code = $("file-dialog-content").value;
      await writeWorkspaceFile(rawPath, code, true);
      const out = $("file-python-output");
      out.hidden = false;
      out.textContent = "Running Python (Pyodide)...";
      try {
        const res = await runPythonCode({ code });
        out.textContent = [res.stdout, res.stderr ? `STDERR:\n${res.stderr}` : "", res.error ? `ERROR:\n${res.error}` : "", res.result ? `=> ${res.result}` : ""].filter(Boolean).join("\n") || "(completed with no output)";
      } catch (err) {
        out.textContent = `ERROR: ${err.message}`;
      }
    });

    $("file-save-btn").addEventListener("click", async () => {
      const rawPath = $("file-dialog-path").dataset.rawPath;
      await writeWorkspaceFile(rawPath, $("file-dialog-content").value, true);
      $("file-dialog").close();
      showToast(`Saved ${rawPath}`);
    });

    $("file-delete-btn").addEventListener("click", async () => {
      const rawPath = $("file-dialog-path").dataset.rawPath;
      await deleteWorkspaceFile(rawPath);
      $("file-dialog").close();
      showToast(`Deleted ${rawPath}`);
    });

    $("file-download-btn").addEventListener("click", () => {
      const rawPath = $("file-dialog-path").dataset.rawPath;
      const blob = new Blob([$("file-dialog-content").value], { type: "text/plain" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = rawPath.split("/").pop() || "file.txt";
      a.click();
    });

    // Provider Inspection, New AI Chat & Reset
    $("inspect-provider-btn").addEventListener("click", () => {
      if (state.mode === "chat") applyMode("agentic");
      const chat = getActiveChat();
      const meta = getModelMeta(state.provider);
      sendToHost({
        type: "provider:inspect",
        chatId: chat.id,
        providerKey: state.provider,
        customUrl: meta.isByo ? meta.profile.url : null,
      });
    });

    $("hide-inspect-btn").addEventListener("click", () => {
      sendToHost({ type: "provider:hide-inspect" });
    });

    $("provider-new-chat-btn").addEventListener("click", () => {
      const chat = getActiveChat();
      const meta = getModelMeta(state.provider);
      sendToHost({
        type: "provider:new-chat",
        chatId: chat.id,
        providerKey: state.provider,
        customUrl: meta.isByo ? meta.profile.url : null,
        newChatSelector: meta.isByo ? meta.profile.newChatSelector : null,
      });
      showToast(`Started fresh ${meta.name} thread for this chat.`);
    });

    $("reset-anon-btn").addEventListener("click", () => {
      sendToHost({ type: "anon:reset" });
    });

    // BYO Profiles & Picker
    $("new-byo-profile-btn").addEventListener("click", () => {
      $("models-popover").hidePopover?.();
      openByoEditor(null);
    });

    $("byo-config-modal-btn").addEventListener("click", () => {
      openByoEditor(getActiveByoProfile().id);
    });

    $("byo-open-picker-btn").addEventListener("click", () => {
      if (state.mode === "chat") applyMode("agentic");
      $("byo-picker-bar").hidden = false;
      const active = state.tabs.find((t) => t.id === state.activeTabId);
      if (!active || active.url === "aether://home") {
        navigateActiveTab(getActiveByoProfile().url || "https://chatgpt.com");
      }
    });

    $("byo-bar-toggle-btn").addEventListener("click", () => {
      $("byo-picker-bar").hidden = !$("byo-picker-bar").hidden;
    });

    $("byo-close-bar-btn").addEventListener("click", () => {
      $("byo-picker-bar").hidden = true;
    });

    $("byo-use-chat-btn").addEventListener("click", () => {
      const p = getActiveByoProfile();
      switchProvider(p.id);
      $("byo-picker-bar").hidden = true;
      showToast(`Linked ${p.name}! Send a message to run in a hidden Scramjet tab.`);
    });

    document.querySelectorAll(".pick-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const active = state.tabs.find((t) => t.id === state.activeTabId);
        if (!active || active.url === "aether://home") {
          showToast("Navigate to your chatbot site first!");
          return;
        }
        sendToHost({ type: "byo:start-picker", tabId: active.id, role: btn.dataset.pickRole });
        showToast(`Click the ${btn.dataset.pickRole} element in the page (Esc to cancel).`);
      });
    });

    $("save-byo-btn").addEventListener("click", () => {
      const name = $("byo-name-input").value.trim() || "Custom Chatbot";
      const url = $("byo-url-input").value.trim();
      const inputSelector = $("byo-input-sel").value.trim();
      const outputSelector = $("byo-output-sel").value.trim();
      const sendSelector = $("byo-send-sel").value.trim();
      const newChatSelector = $("byo-newchat-sel").value.trim();

      if (state.editingByoId) {
        const target = state.byoProfiles.find((p) => p.id === state.editingByoId);
        if (target) {
          Object.assign(target, { name, url, inputSelector, outputSelector, sendSelector, newChatSelector });
        }
      } else {
        const newProf = { id: uid("byo"), name, url, inputSelector, outputSelector, sendSelector, newChatSelector };
        state.byoProfiles.push(newProf);
        switchProvider(newProf.id);
      }
      savePinnedAndProfiles();
      renderModelSwitcher();
      $("byo-dialog").close();
      showToast(`Saved BYO configuration: ${name}`);
    });

    $("auth-resignin-btn").addEventListener("click", () => {
      if (state.mode === "chat") applyMode("agentic");
      const target = state.lastAuthTarget || { chatId: getActiveChat().id, providerKey: state.provider };
      const meta = getModelMeta(target.providerKey);
      sendToHost({
        type: "provider:inspect",
        chatId: target.chatId || getActiveChat().id,
        providerKey: target.providerKey,
        customUrl: meta.isByo ? meta.profile.url : target.url,
      });
      $("auth-banner").hidden = true;
      showToast("Sign in inside the inspected tab, then click Done / Hide Tab.");
    });
    $("auth-dismiss-btn").addEventListener("click", () => ($("auth-banner").hidden = true));

    chatInputEl.addEventListener("input", () => {
      chatInputEl.style.height = "auto";
      chatInputEl.style.height = `${Math.min(chatInputEl.scrollHeight, 140)}px`;
    });
    chatInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        $("composer-form").requestSubmit();
      }
    });
    $("composer-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = chatInputEl.value;
      chatInputEl.value = "";
      chatInputEl.style.height = "auto";
      submitChatMessage(val);
    });

    $("new-tab-btn").addEventListener("click", () => createTab("aether://home", true));
    $("nav-back-btn").addEventListener("click", () => sendToHost({ type: "tab:back", tabId: state.activeTabId }));
    $("nav-fwd-btn").addEventListener("click", () => sendToHost({ type: "tab:forward", tabId: state.activeTabId }));
    $("nav-reload-btn").addEventListener("click", () => sendToHost({ type: "tab:reload", tabId: state.activeTabId }));
    $("nav-home-btn").addEventListener("click", () => navigateActiveTab("aether://home"));
    $("omnibox-form").addEventListener("submit", (e) => {
      e.preventDefault();
      navigateActiveTab(omniboxInput.value);
    });
    $("home-search-form").addEventListener("submit", (e) => {
      e.preventDefault();
      navigateActiveTab($("home-search-input").value);
      $("home-search-input").value = "";
    });
    function toggleBookmarkActiveTab() {
      const tab = state.tabs.find((t) => t.id === state.activeTabId);
      if (!tab || tab.url === "aether://home") {
        showToast("Navigate to a website first to bookmark it.");
        return;
      }
      const exists = state.bookmarks.some((b) => b.url === tab.url);
      if (exists) state.bookmarks = state.bookmarks.filter((b) => b.url !== tab.url);
      else state.bookmarks.unshift({ title: tab.title || tab.url, url: tab.url });
      localStorage.setItem(STORAGE_KEYS.BOOKMARKS, JSON.stringify(state.bookmarks));
      updateBookmarkStar();
      renderBookmarksAndHistory();
    }

    $("bookmark-star-btn").addEventListener("click", toggleBookmarkActiveTab);
    if ($("add-bookmark-quick-btn")) {
      $("add-bookmark-quick-btn").addEventListener("click", toggleBookmarkActiveTab);
    }
    if ($("toggle-bookmarks-bar-btn")) {
      $("toggle-bookmarks-bar-btn").addEventListener("click", () => {
        bookmarksBarVisible = !bookmarksBarVisible;
        localStorage.setItem("aether.bookmarksBar", bookmarksBarVisible ? "true" : "false");
        renderBookmarksBar();
      });
    }

    window.addEventListener("beforeunload", () => {
      const active = getActiveChat();
      if (active?.privacyMode === "temporary") {
        cleanupChatOnLeave(active);
        saveChats();
      }
    });

    $("setting-backend-url").value = state.backendUrl;
    $("test-backend-btn").addEventListener("click", async () => {
      const url = $("setting-backend-url").value.trim().replace(/\/+$/, "");
      $("backend-test-result").textContent = "Testing...";
      try {
        const r = await fetch(`${url}/api/health`);
        const d = await r.json();
        $("backend-test-result").textContent = d.ok ? `Connected! Wisp: ${d.wispUrl}` : "Unexpected response";
      } catch (err) {
        $("backend-test-result").textContent = `Failed: ${err.message}`;
      }
    });
    $("save-settings-btn").addEventListener("click", () => {
      const url = $("setting-backend-url").value.trim().replace(/\/+$/, "");
      if (!url) return;
      state.backendUrl = url;
      localStorage.setItem(STORAGE_KEYS.BACKEND_URL, url);
      $("settings-dialog").close();
      connectBackend();
    });
  }

  /* ==========================================================================
     BOOTSTRAP
     ========================================================================== */
  async function init() {
    initModernUiFallbacks();
    applyTheme(state.theme);
    applyMode(state.mode, false);
    initSplitter();
    initQuickLinks();
    renderBookmarksAndHistory();

    bindEvents();
    await loadAllWorkspaceFiles();
    loadChats();
    if (localStorage.getItem(STORAGE_KEYS.BOOKMARKS) === null && state.bookmarks.length === 0) {
      state.bookmarks = [...DEFAULT_BOOKMARKS];
      localStorage.setItem(STORAGE_KEYS.BOOKMARKS, JSON.stringify(state.bookmarks));
    }
    renderBookmarksAndHistory();
    if (!state.tabs.length) {
      createTab("aether://home", true);
    } else {
      activateTab(state.activeTabId);
    }
    await connectBackend();
  }

  init();
})();

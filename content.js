// 内容脚本：1) 划词 → 选区上方悬浮喇叭图标 → 点击朗读/停止
//           2) 整页正文朗读（分段流式）→ 段落高亮 + 右下角迷你控制条 + 点段落跳读
(() => {
  if (window.__edgeTtsReaderInstalled) return;
  window.__edgeTtsReaderInstalled = true;

  // 清理旧实例（扩展更新后残留的 host）
  document
    .querySelectorAll("edge-tts-reader-host")
    .forEach((el) => el.remove());

  const host = document.createElement("edge-tts-reader-host");
  host.style.cssText =
    "all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647;";
  const root = host.attachShadow({ mode: "closed" });
  // 用 constructed stylesheet（adoptedStyleSheets）而不是 <style>，
  // 不受页面 CSP style-src 限制，页面样式也进不来
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
      :host { all: initial; }
      #btn {
        position: fixed; display: none; align-items: center; justify-content: center;
        width: 32px; height: 32px; padding: 0; margin: 0; border: none; border-radius: 50%;
        background: #2563eb; color: #fff; cursor: pointer;
        box-shadow: 0 2px 8px rgba(0, 0, 0, .28);
        outline: none;
      }
      #btn:hover { background: #1d4ed8; }
      #btn:focus-visible { box-shadow: 0 0 0 2px #fff, 0 0 0 4px #2563eb; }
      #btn.show { display: flex; }
      #btn svg { width: 18px; height: 18px; display: block; pointer-events: none; }
      #btn .stop { display: none; }
      #btn.playing .play { display: none; }
      #btn.playing .stop { display: block; }
      #toast {
        position: fixed; display: none; max-width: 260px; padding: 6px 10px; border-radius: 6px;
        background: rgba(20, 20, 20, .92); color: #fff;
        font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
        box-shadow: 0 2px 8px rgba(0, 0, 0, .3); pointer-events: none; white-space: normal;
      }
      #bar {
        position: fixed; right: 20px; bottom: 20px; display: none; align-items: center; gap: 2px;
        padding: 6px 10px; border-radius: 999px; border: 1px solid #e5e7eb; background: #fff;
        box-shadow: 0 4px 16px rgba(0, 0, 0, .18); color: #1f2328;
        font: 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      #bar.show { display: flex; }
      #bar button {
        display: flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; padding: 0; margin: 0; border: none; border-radius: 50%;
        background: transparent; color: inherit; cursor: pointer; outline: none;
      }
      #bar button:hover, #bar button:focus-visible { background: rgba(37, 99, 235, .12); color: #2563eb; }
      #bar svg { width: 16px; height: 16px; display: block; pointer-events: none; }
      #bar #barToggle .icoPlay { display: none; }
      #bar #barToggle.paused .icoPause { display: none; }
      #bar #barToggle.paused .icoPlay { display: block; }
      #barInfo { margin-left: 6px; min-width: 44px; text-align: center; color: #6b7280; font-variant-numeric: tabular-nums; }
      @media (prefers-color-scheme: dark) {
        #bar { background: #1f232a; border-color: #2e3440; color: #e6e8eb; }
        #barInfo { color: #9aa1ac; }
      }
  `);
  root.adoptedStyleSheets = [sheet];
  root.innerHTML = `
    <button id="btn" type="button" aria-label="朗读选中文字" title="朗读选中文字">
      <svg class="play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"></polygon>
        <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
        <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
      </svg>
      <svg class="stop" viewBox="0 0 24 24" fill="currentColor">
        <rect x="6" y="6" width="12" height="12" rx="2"></rect>
      </svg>
    </button>
    <div id="toast" role="status"></div>
    <div id="bar" role="group" aria-label="整页朗读控制">
      <button id="barPrev" type="button" title="上一段">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"></path></svg>
      </button>
      <button id="barToggle" type="button" title="暂停">
        <svg class="icoPause" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"></path></svg>
        <svg class="icoPlay" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>
      </button>
      <button id="barNext" type="button" title="下一段">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"></path></svg>
      </button>
      <button id="barStop" type="button" title="停止">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h12v12H6z"></path></svg>
      </button>
      <span id="barInfo"></span>
    </div>
  `;
  document.documentElement.append(host);
  const btn = root.getElementById("btn");
  const toast = root.getElementById("toast");
  const bar = root.getElementById("bar");
  const barPrev = root.getElementById("barPrev");
  const barToggle = root.getElementById("barToggle");
  const barNext = root.getElementById("barNext");
  const barStop = root.getElementById("barStop");
  const barInfo = root.getElementById("barInfo");

  const MIN_LEN = 2;
  const MAX_LEN = 8000;
  const BTN_SIZE = 32;
  const GAP = 8;
  const MARGIN = 8;

  let selectedText = "";
  let anchorRange = null;
  let playing = false;
  let playingText = "";
  let lastError = "";
  let debounceTimer = 0;
  let toastTimer = 0;
  let dragging = false;

  // ---------------- 划词图标 ----------------

  function anchorRect(range) {
    const rects = [...range.getClientRects()].filter(
      (r) => r.width > 0 && r.height > 0
    );
    return rects[0] || range.getBoundingClientRect();
  }

  function place() {
    if (!anchorRange || !btn.classList.contains("show")) return;
    try {
      const r = anchorRect(anchorRange);
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      if (r.bottom < 0 || r.top > vh) {
        hide();
        return;
      }
      let top = r.top - BTN_SIZE - GAP; // 优先在选区上方
      if (top < MARGIN) top = r.bottom + GAP; // 顶部放不下 → 翻到下方
      if (top + BTN_SIZE > vh - MARGIN) {
        top = Math.max(MARGIN, vh - BTN_SIZE - MARGIN);
      }
      let left = r.left + r.width / 2 - BTN_SIZE / 2;
      left = Math.min(Math.max(MARGIN, left), vw - BTN_SIZE - MARGIN);
      btn.style.top = `${top}px`;
      btn.style.left = `${left}px`;
      // 某些页面在 html/祖先上有 transform/zoom 等，fixed 坐标会被扭曲；
      // 以目标视口坐标为准做闭环校正（按渲染缩放比例换算），保证图标真的落在选区正上方
      const targetLeft = left;
      const targetTop = top;
      for (let i = 0; i < 3; i++) {
        const br = btn.getBoundingClientRect();
        const dx = targetLeft - br.left;
        const dy = targetTop - br.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) break;
        const scale = br.width > 0 ? br.width / BTN_SIZE : 1;
        left += dx / scale;
        top += dy / scale;
        btn.style.left = `${left}px`;
        btn.style.top = `${top}px`;
      }
    } catch {
      hide();
    }
  }

  function show() {
    btn.classList.add("show");
    place();
  }

  function hide() {
    btn.classList.remove("show");
  }

  function updateButton() {
    const isPlayingThis = playing && playingText === selectedText;
    btn.classList.toggle("playing", isPlayingThis);
    const label = isPlayingThis ? "点击停止朗读" : "朗读选中文字";
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }

  function showToast(text) {
    toast.textContent = text;
    toast.style.display = "block";
    const vw = document.documentElement.clientWidth;
    let left, top;
    if (btn.classList.contains("show")) {
      const r = btn.getBoundingClientRect();
      left = Math.min(Math.max(MARGIN, r.left), vw - 268);
      top = Math.max(MARGIN, r.bottom + 6);
    } else {
      left = Math.max(MARGIN, (vw - 260) / 2);
      top = 16;
    }
    toast.style.left = `${left}px`;
    toast.style.top = `${top}px`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.style.display = "none";
    }, 3000);
  }

  function onSelectionSettled() {
    if (dragging) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      selectedText = "";
      anchorRange = null;
      hide();
      return;
    }
    const text = sel.toString().trim();
    if (text.length < MIN_LEN || text.length > MAX_LEN) {
      selectedText = "";
      anchorRange = null;
      hide();
      return;
    }
    const anchorNode = sel.anchorNode;
    const el =
      anchorNode && anchorNode.nodeType === 1
        ? anchorNode
        : anchorNode?.parentElement;
    if (el && (el.closest?.("input, textarea, select") || el.isContentEditable)) {
      hide();
      return;
    }
    selectedText = text;
    anchorRange = sel.getRangeAt(0).cloneRange();
    updateButton();
    show();
  }

  async function startSingleSpeak(text) {
    if (queue.active) sendCtl("stop");
    selectedText = text;
    playing = true;
    playingText = text;
    updateButton();
    try {
      const res = await chrome.runtime.sendMessage({ type: "PLAY", text });
      if (res && !res.ok) {
        playing = false;
        updateButton();
        showToast("朗读失败：" + res.error);
      }
    } catch (err) {
      playing = false;
      updateButton();
      showToast("朗读失败：" + (err?.message || err));
    }
  }

  // 图标点击：未播放 → 开始朗读；正在播放同一段 → 停止
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault(); // 保住选区、避免抢焦点
    e.stopPropagation();
  });
  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedText) return;
    if (playing && playingText === selectedText) {
      playing = false;
      updateButton();
      chrome.runtime.sendMessage({ type: "STOP" }).catch(() => {});
      return;
    }
    startSingleSpeak(selectedText);
  });

  // ---------------- 整页正文朗读（queue 模式） ----------------

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CANVAS", "NAV", "HEADER", "FOOTER",
    "ASIDE", "FORM", "BUTTON", "SELECT", "OPTION", "TEXTAREA", "INPUT", "IFRAME",
    "AUDIO", "VIDEO", "TEMPLATE", "DIALOG",
  ]);
  const BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DETAILS", "DD", "DIV", "DL",
    "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3",
    "H4", "H5", "H6", "HEADER", "HGROUP", "HR", "LI", "MAIN", "NAV", "OL", "P",
    "PRE", "SECTION", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL",
  ]);
  const SKIP_ROLES = /^(navigation|banner|contentinfo|complementary|search|menu|menubar|toolbar|dialog|alert|status)$/;

  const queue = {
    active: false,
    els: [],
    index: 0,
    total: 0,
    state: "idle",
    qid: null,
  };
  let highlighted = null;
  let highlightedIdx = -1;
  const styleBackup = new Map();

  function norm(s) {
    return String(s || "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isSkipped(el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hidden) return true;
    if (el.getAttribute("aria-hidden") === "true") return true;
    const role = el.getAttribute("role");
    if (role && SKIP_ROLES.test(role)) return true;
    try {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return true;
    } catch {}
    return false;
  }

  function directText(el) {
    let s = "";
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += n.nodeValue;
      else if (
        n.nodeType === 1 &&
        !SKIP_TAGS.has(n.tagName) &&
        !BLOCK_TAGS.has(n.tagName)
      )
        s += n.textContent || "";
    }
    return norm(s);
  }

  function keepSegment(el, text) {
    if (text.length < 2) return false;
    if (text.length > 12000) return false;
    if (text.length < 150) {
      let aLen = 0;
      for (const a of el.querySelectorAll("a")) aLen += (a.innerText || "").length;
      if (aLen / text.length > 0.6) return false;
    }
    return true;
  }

  function pickRoot() {
    const sels = [
      "article", "main", "[role='main']", ".rich_media_content",
      ".article-content", ".post-content", ".entry-content", ".markdown-body",
      "#content", "#main", ".article", ".content",
    ];
    let best = null;
    let bestLen = 0;
    for (const sel of sels) {
      let list;
      try {
        list = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of list) {
        if (el.closest("edge-tts-reader-host")) continue;
        if (isSkipped(el)) continue;
        const len = (el.innerText || "").trim().length;
        if (len > bestLen) {
          bestLen = len;
          best = el;
        }
      }
    }
    return best && bestLen >= 300 ? best : document.body;
  }

  function collectSegments() {
    const rootEl = pickRoot();
    const segs = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (segs.length >= 600) return;
        if (child.tagName === "EDGE-TTS-READER-HOST") continue;
        if (isSkipped(child)) continue;
        let hasBlock = false;
        for (const c of child.children) {
          if (!isSkipped(c) && BLOCK_TAGS.has(c.tagName)) {
            hasBlock = true;
            break;
          }
        }
        if (!hasBlock) {
          const text = norm(child.innerText || child.textContent || "");
          if (keepSegment(child, text)) segs.push({ el: child, text });
        } else {
          const own = directText(child);
          if (own.length >= 2 && keepSegment(child, own)) {
            segs.push({ el: child, text: own });
          }
          walk(child);
        }
      }
    };
    walk(rootEl);
    return segs;
  }

  function saveElStyle(el) {
    if (styleBackup.has(el)) return;
    styleBackup.set(el, {
      outline: [el.style.getPropertyValue("outline"), el.style.getPropertyPriority("outline")],
      offset: [
        el.style.getPropertyValue("outline-offset"),
        el.style.getPropertyPriority("outline-offset"),
      ],
    });
  }

  function restoreHighlight() {
    if (highlighted) {
      const b = styleBackup.get(highlighted);
      if (b) {
        if (b.outline[0]) highlighted.style.setProperty("outline", b.outline[0], b.outline[1]);
        else highlighted.style.removeProperty("outline");
        if (b.offset[0])
          highlighted.style.setProperty("outline-offset", b.offset[0], b.offset[1]);
        else highlighted.style.removeProperty("outline-offset");
      }
      styleBackup.delete(highlighted);
    }
    highlighted = null;
    highlightedIdx = -1;
  }

  function highlightCurrent() {
    const el = queue.els[queue.index];
    if (el === highlighted) return;
    restoreHighlight();
    if (!el) return;
    highlighted = el;
    highlightedIdx = queue.index;
    saveElStyle(el);
    el.style.setProperty("outline", "2px solid rgba(37, 99, 235, .6)", "important");
    el.style.setProperty("outline-offset", "3px", "important");
    try {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {}
  }

  function showBar() {
    bar.classList.add("show");
  }
  function hideBar() {
    bar.classList.remove("show");
  }

  function setBarState(state, index, total) {
    barToggle.classList.toggle("paused", state === "paused");
    barToggle.title = state === "paused" ? "继续" : "暂停";
    barInfo.textContent = total ? `${Math.min(index + 1, total)} / ${total}` : "";
  }

  function sendCtl(action, extra = {}) {
    return chrome.runtime
      .sendMessage({ type: "QUEUE_CTL", action, ...extra })
      .catch(() => {});
  }

  function btnRect(el) {
    const r = el.getBoundingClientRect();
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  }

  function endQueueUI() {
    queue.active = false;
    queue.state = "idle";
    queue.qid = null;
    restoreHighlight();
    hideBar();
    for (const el of queue.els) {
      try {
        el.removeAttribute("data-ets-seg");
      } catch {}
    }
    queue.els = [];
    queue.index = 0;
    queue.total = 0;
  }

  function startPageRead() {
    if (window.top !== window) return; // 只在顶层 frame 执行
    const segs = collectSegments();
    if (segs.length === 0) {
      showToast("没找到可朗读的正文");
      return;
    }
    if (queue.active) sendCtl("stop");
    queue.els = segs.map((s) => s.el);
    queue.els.forEach((el, i) => {
      try {
        el.setAttribute("data-ets-seg", String(i));
      } catch {}
    });
    queue.active = true;
    queue.index = 0;
    queue.total = segs.length;
    queue.state = "loading";
    queue.qid = `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    showBar();
    setBarState("loading", 0, segs.length);
    chrome.runtime
      .sendMessage({
        type: "QUEUE_START",
        segments: segs.map((s) => s.text),
        index: 0,
        qid: queue.qid,
      })
      .then((res) => {
        if (res && !res.ok) {
          showToast("朗读失败：" + res.error);
          endQueueUI();
        }
      })
      .catch((e) => {
        showToast("朗读失败：" + (e?.message || e));
        endQueueUI();
      });
  }

  function handleQueueState(msg) {
    if (msg.qid && queue.qid && msg.qid !== queue.qid) return; // 旧队列的状态
    if (msg.state === "idle") {
      if (msg.error) showToast("朗读失败：" + msg.error);
      endQueueUI();
      return;
    }
    queue.active = true;
    if (msg.total != null) queue.total = msg.total;
    const idx = msg.index != null ? msg.index : queue.index;
    const idxChanged = idx !== queue.index;
    queue.index = idx;
    queue.state = msg.state;
    // 单段划词播放被队列取代
    if (playing) {
      playing = false;
      updateButton();
    }
    showBar();
    setBarState(msg.state, queue.index, queue.total);
    if (idxChanged || highlightedIdx !== queue.index) highlightCurrent();
  }

  barPrev.addEventListener("click", () => sendCtl("prev"));
  barToggle.addEventListener("click", () =>
    sendCtl(queue.state === "paused" ? "resume" : "pause")
  );
  barNext.addEventListener("click", () => sendCtl("next"));
  barStop.addEventListener("click", () => sendCtl("stop"));

  // 点击段落 → 从该段开始朗读（朗读进行中或暂停时生效；忽略链接/按钮等交互元素）
  document.addEventListener(
    "click",
    (e) => {
      if (!queue.active) return;
      if (e.composedPath().includes(host)) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest("a, button, input, textarea, select, label, summary, [role='button'], [contenteditable='true']"))
        return;
      const el = t.closest("[data-ets-seg]");
      if (!el) return;
      const idx = Number(el.getAttribute("data-ets-seg"));
      if (Number.isFinite(idx)) sendCtl("jump", { index: idx });
    },
    false
  );

  function readCurrentSelection() {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    if (text.length < MIN_LEN) return; // 右键菜单只在有选区时出现，静默忽略
    startSingleSpeak(text);
  }

  // ---------------- 消息 ----------------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === "READ_PAGE") {
      startPageRead();
      return;
    }
    if (msg.type === "READ_SELECTION") {
      readCurrentSelection();
      return;
    }
    if (msg.type === "STATUS") {
      const b = btn.getBoundingClientRect();
      sendResponse({
        shown: btn.classList.contains("show"),
        playing,
        selectedText: selectedText.slice(0, 40),
        playingText: playingText.slice(0, 40),
        lastError,
        btnTop: btn.style.top,
        btnLeft: btn.style.left,
        btnRect: { top: b.top, left: b.left, width: b.width, height: b.height },
        queue: {
          active: queue.active,
          index: queue.index,
          total: queue.total,
          state: queue.state,
          qid: queue.qid,
          els: queue.els.length,
        },
        barShown: bar.classList.contains("show"),
        highlightedIdx,
        barInfo: barInfo.textContent,
        barBtns: {
          prev: btnRect(barPrev),
          toggle: btnRect(barToggle),
          next: btnRect(barNext),
          stop: btnRect(barStop),
        },
      });
      return;
    }
    if (msg.type !== "STATE") return;
    if (msg.mode === "queue") {
      if (msg.ctx === "page" || !msg.ctx) handleQueueState(msg);
      return;
    }
    playing = !!msg.playing;
    if (msg.error) {
      lastError = msg.error;
      showToast("朗读失败：" + msg.error);
    }
    updateButton();
  });

  // 选区变化（鼠标/键盘/触摸都触发）
  document.addEventListener("selectionchange", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(onSelectionSettled, 200);
  });

  // 拖动选择期间不显示；松手后再判定
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.composedPath().includes(host)) return;
      dragging = true;
      hide();
    },
    true
  );
  document.addEventListener(
    "pointerup",
    (e) => {
      if (e.composedPath().includes(host)) return;
      if (dragging) {
        dragging = false;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(onSelectionSettled, 0);
      }
    },
    true
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        hide();
        if (queue.active) sendCtl("stop");
      }
    },
    true
  );

  // 滚动/窗口变化时跟随选区重新定位（capture 才能捕获嵌套滚动容器）
  window.addEventListener(
    "scroll",
    () => requestAnimationFrame(place),
    { passive: true, capture: true }
  );
  window.addEventListener(
    "resize",
    () => requestAnimationFrame(place),
    { passive: true }
  );
})();

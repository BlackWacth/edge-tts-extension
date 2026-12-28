// 内容脚本：监听划词 → 在选区上方显示悬浮喇叭图标 → 点击让后台朗读/停止。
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
  `;
  document.documentElement.append(host);
  const btn = root.getElementById("btn");
  const toast = root.getElementById("toast");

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
    playing = true;
    playingText = selectedText;
    updateButton();
    try {
      const res = await chrome.runtime.sendMessage({
        type: "PLAY",
        text: selectedText,
      });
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
  });

  // 后台/offscreen 的播放状态回报；也支持 SW 查询当前状态（调试用）
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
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
      });
      return;
    }
    if (msg.type !== "STATE") return;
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
      if (e.key === "Escape") hide();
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

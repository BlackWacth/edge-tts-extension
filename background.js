// Service Worker：消息路由 + 按需创建 offscreen 文档（MV3 下 SW 不能直接播放音频）
// + 用 declarativeNetRequest 会话规则把本扩展发出的 WebSocket 握手 UA 改成 Edge。
const SYNTHESIS_HOST = "api.msedgeservices.com";
const EDGE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const UA_RULE_ID = 1;
const DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural";

let lastTabId = null; // 当前网页播放（划词/整页）所属的 tab，用于回传 STATE
let creating = null;

// Edge TTS 网关只认 Edge 的 User-Agent（Chrome 自带 UA 会被 403），
// 且规则只匹配本扩展自己（initiatorDomains = 扩展 id）发往网关的 websocket 请求。
// 会话规则在浏览器关闭/扩展更新时会被清空，所以启动时和 onInstalled 都要重装。
async function installHeaderRule() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [UA_RULE_ID],
    addRules: [
      {
        id: UA_RULE_ID,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            { header: "User-Agent", operation: "set", value: EDGE_USER_AGENT },
          ],
        },
        condition: {
          requestDomains: [SYNTHESIS_HOST],
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ["websocket"],
        },
      },
    ],
  });
}

const ruleReady = installHeaderRule().catch((e) =>
  console.error("installHeaderRule failed:", e)
);

// 安装/更新后把 content.js 补注入到已经打开的标签页，不用用户手动刷新
async function injectIntoExistingTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  for (const tab of tabs) {
    if (tab.id == null) continue;
    const url = tab.url || tab.pendingUrl || "";
    if (url && !/^(https?|file):/i.test(url)) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["content.js"],
      });
    } catch {
      // 无法注入的页面（chrome://、商店、PDF 等）直接跳过
    }
  }
}

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "read-selection",
      title: "朗读选中的文字",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: "read-page",
      title: "朗读本页正文",
      contexts: ["page"],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  installHeaderRule().catch(() => {});
  injectIntoExistingTabs();
  createMenus();
});
chrome.runtime.onStartup.addListener(() => {
  installHeaderRule().catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === "read-selection") {
    chrome.tabs.sendMessage(tab.id, { type: "READ_SELECTION" }).catch(() => {});
  } else if (info.menuItemId === "read-page") {
    chrome.tabs.sendMessage(tab.id, { type: "READ_PAGE" }).catch(() => {});
  }
});

async function ensureOffscreen() {
  const url = chrome.runtime.getURL("offscreen.html");
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url],
  });
  if (existing.length > 0) return;
  if (creating) {
    await creating;
    return;
  }
  creating = chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification: "生成并播放朗读音频",
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

async function readSettings() {
  const { rate, voice } = await chrome.storage.sync.get({
    rate: 1,
    voice: DEFAULT_VOICE,
  });
  return {
    rate: Number(rate) > 0 ? Number(rate) : 1,
    voice: voice || DEFAULT_VOICE,
  };
}

async function toOffscreen(payload) {
  await ruleReady;
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: "offscreen", ...payload });
}

// 设置页改速度 → 实时转发给 offscreen（播放中无需重新合成）
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes.rate) return;
  const v = Number(changes.rate.newValue);
  if (!(v > 0)) return;
  chrome.runtime
    .sendMessage({ target: "offscreen", type: "RATE", rate: v })
    .catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  // 扩展页（设置页/粘贴页等 chrome-extension:// 页面）打开的 tab 也有 sender.tab，
  // 所以不能只看 sender.tab 判断是不是来自网页内容脚本
  const senderUrl = sender.url || sender.tab?.url || "";
  const ctx = senderUrl.startsWith("chrome-extension://") ? "ext" : "page";
  const fromPage = ctx === "page";
  if (fromPage && sender.tab?.id != null) lastTabId = sender.tab.id;

  // 单段划词朗读 / 停止
  if (msg.type === "PLAY" || msg.type === "STOP") {
    (async () => {
      try {
        const { rate, voice } = await readSettings();
        await toOffscreen({
          type: msg.type,
          text: msg.text,
          rate,
          voice,
          ctx,
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true; // 异步响应
  }

  // 设置页「试听」：用指定音色/速度播一句示例
  if (msg.type === "PREVIEW") {
    (async () => {
      try {
        await toOffscreen({
          type: "PLAY",
          text: msg.text,
          rate: Number(msg.rate) > 0 ? Number(msg.rate) : 1,
          voice: msg.voice || DEFAULT_VOICE,
          ctx: "ext",
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }

  // 长文分段朗读开始（整页正文 / 粘贴长文）
  if (msg.type === "QUEUE_START") {
    (async () => {
      try {
        const { rate, voice } = await readSettings();
        await toOffscreen({
          type: "QUEUE_START",
          segments: msg.segments,
          index: Number(msg.index) || 0,
          rate,
          voice,
          qid: msg.qid || null,
          ctx,
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }

  // 队列控制：pause / resume / next / prev / jump / stop
  if (msg.type === "QUEUE_CTL") {
    (async () => {
      try {
        await toOffscreen({
          type: "QUEUE_CTL",
          action: msg.action,
          index: msg.index,
          ctx,
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }

  // offscreen 的播放状态回报：只转发给网页内容脚本（扩展页自己直接监听 runtime 消息）
  if (msg.type === "STATE") {
    if (msg.ctx === "page" && lastTabId != null) {
      chrome.tabs.sendMessage(lastTabId, msg).catch(() => {});
    }
  }
});

// Service Worker：消息路由 + 按需创建 offscreen 文档（MV3 下 SW 不能直接播放音频）
// + 用 declarativeNetRequest 会话规则把本扩展发出的 WebSocket 握手 UA 改成 Edge。
const SYNTHESIS_HOST = "api.msedgeservices.com";
const EDGE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const UA_RULE_ID = 1;

let lastTabId = null;
let creating = null;
let isPreview = false; // 当前播放是否来自设置页「试听」
const DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural";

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

chrome.runtime.onInstalled.addListener(() => {
  installHeaderRule().catch(() => {});
  injectIntoExistingTabs();
});
chrome.runtime.onStartup.addListener(() => {
  installHeaderRule().catch(() => {});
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
      justification: "生成并播放划词朗读音频",
    })
    .finally(() => {
      creating = null;
    });
  await creating;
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

// 点击工具栏图标打开设置页
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === "PLAY" || msg.type === "STOP") {
    if (sender.tab?.id != null) lastTabId = sender.tab.id;
    isPreview = false;
    (async () => {
      try {
        await ruleReady;
        await ensureOffscreen();
        // offscreen 文档只能访问 chrome.runtime，storage 里的速度/音色由这里读好带过去
        const { rate, voice } = await chrome.storage.sync.get({
          rate: 1,
          voice: DEFAULT_VOICE,
        });
        await chrome.runtime.sendMessage({
          target: "offscreen",
          type: msg.type,
          text: msg.text,
          rate: Number(rate) > 0 ? Number(rate) : 1,
          voice: voice || DEFAULT_VOICE,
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
    isPreview = true;
    (async () => {
      try {
        await ruleReady;
        await ensureOffscreen();
        await chrome.runtime.sendMessage({
          target: "offscreen",
          type: "PLAY",
          text: msg.text,
          rate: Number(msg.rate) > 0 ? Number(msg.rate) : 1,
          voice: msg.voice || DEFAULT_VOICE,
        });
        sendResponse({ ok: true });
      } catch (e) {
        isPreview = false;
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }

  if (msg.type === "STATE") {
    // 试听的状态只给设置页（它自己监听 runtime 消息），不回传给网页里的内容脚本
    if (isPreview) {
      if (!msg.playing) isPreview = false;
      return;
    }
    if (lastTabId != null) {
      chrome.tabs
        .sendMessage(lastTabId, {
          type: "STATE",
          playing: msg.playing,
          error: msg.error,
        })
        .catch(() => {});
    }
  }
});

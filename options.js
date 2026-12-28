const DEFAULT_RATE = 1;
const DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural";
const VOICES_URL =
  "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const SAMPLE_TEXT = "你好，这是划词朗读的音色试听，现在听到的就是所选音色。";

// 中文音色的中文名（下拉框显示用）；不在此表的中文音色直接显示 ShortName
const ZH_NAMES = {
  "zh-CN-XiaoxiaoNeural": "晓晓 · 女 · 温暖",
  "zh-CN-XiaoyiNeural": "晓伊 · 女 · 活泼",
  "zh-CN-YunxiNeural": "云希 · 男 · 阳光",
  "zh-CN-YunjianNeural": "云健 · 男 · 激情解说",
  "zh-CN-YunyangNeural": "云扬 · 男 · 专业播音",
  "zh-CN-YunxiaNeural": "云夏 · 男 · 童声",
  "zh-CN-liaoning-XiaobeiNeural": "晓北 · 女 · 东北话",
  "zh-CN-shaanxi-XiaoniNeural": "晓妮 · 女 · 陕西话",
  "zh-HK-HiuGaaiNeural": "曉佳 · 女 · 粤语",
  "zh-HK-HiuMaanNeural": "曉蔓 · 女 · 粤语",
  "zh-HK-WanLungNeural": "雲龍 · 男 · 粤语",
  "zh-TW-HsiaoChenNeural": "曉臻 · 女 · 台湾国语",
  "zh-TW-HsiaoYuNeural": "曉雨 · 女 · 台湾国语",
  "zh-TW-YunJheNeural": "雲哲 · 男 · 台湾国语",
};
const FALLBACK_ZH = Object.keys(ZH_NAMES);

const $ = (id) => document.getElementById(id);
const slider = $("rate");
const rateVal = $("rateVal");
const resetBtn = $("reset");
const resetVoiceBtn = $("resetVoice");
const voiceSel = $("voice");
const previewBtn = $("preview");
const showAll = $("showAll");
const voiceHint = $("voiceHint");
const HINT_DEFAULT = voiceHint.textContent;

// 页面底部显示扩展版本号（取自 manifest）
$("version").textContent = `划词朗读 (Edge TTS) · v${chrome.runtime.getManifest().version}`;

let allVoices = FALLBACK_ZH.map((id) => ({
  id,
  label: ZH_NAMES[id] || id,
  zh: true,
  locale: "zh-CN",
}));
let currentVoice = DEFAULT_VOICE;
let previewing = false;
let expectPreview = false;
let hintTimer = 0;

function renderRate(v) {
  rateVal.textContent = `${Number(v).toFixed(2)}x`;
}

function buildVoiceOptions() {
  const list = showAll.checked ? allVoices : allVoices.filter((v) => v.zh);
  voiceSel.innerHTML = "";
  for (const v of list) {
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = v.label;
    voiceSel.appendChild(opt);
  }
  // 保证当前选中的音色一定在列表里
  if (![...voiceSel.options].some((o) => o.value === currentVoice)) {
    const opt = document.createElement("option");
    opt.value = currentVoice;
    opt.textContent = ZH_NAMES[currentVoice] || currentVoice;
    voiceSel.appendChild(opt);
  }
  voiceSel.value = currentVoice;
}

async function loadRemoteVoices() {
  try {
    const res = await fetch(VOICES_URL, { cache: "no-store" });
    if (!res.ok) return;
    const arr = await res.json();
    if (!Array.isArray(arr) || arr.length === 0) return;
    const mapped = arr.map((v) => {
      const id = v.ShortName;
      const locale = v.Locale || "";
      return {
        id,
        label: ZH_NAMES[id] || id,
        zh: locale.startsWith("zh"),
        locale,
      };
    });
    // 中文排前面，其余按 locale/名称排序
    mapped.sort(
      (a, b) =>
        Number(b.zh) - Number(a.zh) ||
        a.locale.localeCompare(b.locale) ||
        a.id.localeCompare(b.id)
    );
    // 远端缺的中文回退项补齐
    for (const id of FALLBACK_ZH) {
      if (!mapped.some((v) => v.id === id)) {
        mapped.push({ id, label: ZH_NAMES[id], zh: true, locale: "zh-CN" });
      }
    }
    allVoices = mapped;
    buildVoiceOptions();
  } catch {
    // 网络失败就继续用内置中文列表
  }
}

function updatePreviewBtn() {
  previewBtn.textContent = previewing ? "停止试听" : "试听";
}

function showVoiceHint(text, isError) {
  voiceHint.textContent = text;
  voiceHint.classList.toggle("error", !!isError);
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    voiceHint.textContent = HINT_DEFAULT;
    voiceHint.classList.remove("error");
  }, 4000);
}

// ---- 速度 ----
chrome.storage.sync.get(
  { rate: DEFAULT_RATE, voice: DEFAULT_VOICE },
  ({ rate, voice }) => {
    const r = Number(rate) > 0 ? Number(rate) : DEFAULT_RATE;
    slider.value = String(r);
    renderRate(r);
    currentVoice = voice || DEFAULT_VOICE;
    buildVoiceOptions();
  }
);

slider.addEventListener("input", () => {
  const v = Number(slider.value);
  renderRate(v);
  chrome.storage.sync.set({ rate: v });
});

resetBtn.addEventListener("click", () => {
  slider.value = String(DEFAULT_RATE);
  renderRate(DEFAULT_RATE);
  chrome.storage.sync.set({ rate: DEFAULT_RATE });
});

// ---- 音色 ----
voiceSel.addEventListener("change", () => {
  currentVoice = voiceSel.value;
  chrome.storage.sync.set({ voice: currentVoice });
  showVoiceHint(
    `已选择：${ZH_NAMES[currentVoice] || currentVoice}，点击「试听」或下次划词生效`
  );
});

showAll.addEventListener("change", buildVoiceOptions);

resetVoiceBtn.addEventListener("click", () => {
  currentVoice = DEFAULT_VOICE;
  buildVoiceOptions();
  chrome.storage.sync.set({ voice: DEFAULT_VOICE });
  showVoiceHint(`已恢复默认音色：${ZH_NAMES[DEFAULT_VOICE] || DEFAULT_VOICE}`);
});

// ---- 试听 ----
previewBtn.addEventListener("click", async () => {
  if (previewing) {
    previewing = false;
    expectPreview = false;
    updatePreviewBtn();
    chrome.runtime.sendMessage({ type: "STOP" }).catch(() => {});
    return;
  }
  const rate = Number(slider.value) || DEFAULT_RATE;
  previewing = true;
  expectPreview = true;
  updatePreviewBtn();
  try {
    const res = await chrome.runtime.sendMessage({
      type: "PREVIEW",
      text: SAMPLE_TEXT,
      voice: voiceSel.value,
      rate,
    });
    if (res && !res.ok) throw new Error(res.error || "后台拒绝");
  } catch (e) {
    previewing = false;
    expectPreview = false;
    updatePreviewBtn();
    showVoiceHint("试听失败：" + (e?.message || e), true);
  }
});

// 播放状态回报（来自 offscreen，经 background 广播）；只关心单段试听，忽略长文队列
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "STATE" || msg.mode === "queue") return;
  if (msg.ctx && msg.ctx !== "ext") return;
  if (msg.playing) {
    // 只关心自己发起的试听，忽略网页划词朗读的状态
    if (!expectPreview && !previewing) return;
    previewing = true;
  } else {
    previewing = false;
    expectPreview = false;
  }
  if (msg.error) showVoiceHint("播放失败：" + msg.error, true);
  updatePreviewBtn();
});

loadRemoteVoices();

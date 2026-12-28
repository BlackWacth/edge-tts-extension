const $ = (id) => document.getElementById(id);
const ta = $("text");
const btnStart = $("start");
const btnPause = $("pause");
const btnStop = $("stop");
const statusEl = $("status");
const metaEl = $("meta");

let running = false;
let paused = false;
let qid = null;

$("ver").textContent = `划词朗读 (Edge TTS) · v${chrome.runtime.getManifest().version}`;

function setStatus(text, isError) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", !!isError);
}

function updateButtons() {
  btnStart.disabled = running;
  btnPause.disabled = !running;
  btnStop.disabled = !running;
  btnPause.textContent = paused ? "继续" : "暂停";
}

async function refreshMeta() {
  const { rate, voice } = await chrome.storage.sync.get({
    rate: 1,
    voice: "zh-CN-XiaoxiaoNeural",
  });
  metaEl.textContent = `当前音色 ${voice} · 速度 ${Number(rate).toFixed(2)}x（可在设置页修改）`;
}
refreshMeta();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && (changes.rate || changes.voice)) refreshMeta();
});

// 按换行分段；超过 600 字的段按句切到约 400 字
function splitForQueue(text) {
  const paras = String(text || "")
    .replace(/\r/g, "")
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const p of paras) {
    if (p.length <= 600) {
      out.push(p);
      continue;
    }
    const sents = p.match(/[^。！？!?；;.]+[。！？!?；;.]*/g) || [p];
    let buf = "";
    for (const s of sents.map((x) => x.trim()).filter(Boolean)) {
      if (buf && (buf + s).length > 400) {
        out.push(buf);
        buf = "";
      }
      buf += s;
    }
    if (buf) out.push(buf);
  }
  return out;
}

btnStart.addEventListener("click", async () => {
  const segs = splitForQueue(ta.value);
  if (segs.length === 0) {
    setStatus("请先粘贴文字", true);
    return;
  }
  qid = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    const res = await chrome.runtime.sendMessage({
      type: "QUEUE_START",
      segments: segs,
      index: 0,
      qid,
    });
    if (res && !res.ok) throw new Error(res.error || "后台拒绝");
    running = true;
    paused = false;
    updateButtons();
    setStatus(`共 ${segs.length} 段，准备开始…`);
  } catch (e) {
    setStatus("启动失败：" + (e?.message || e), true);
  }
});

btnPause.addEventListener("click", () => {
  chrome.runtime
    .sendMessage({ type: "QUEUE_CTL", action: paused ? "resume" : "pause" })
    .catch(() => {});
});

btnStop.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "QUEUE_CTL", action: "stop" }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "STATE" || msg.mode !== "queue" || msg.ctx !== "ext") return;
  if (msg.qid && qid && msg.qid !== qid) return;
  if (msg.state === "idle") {
    running = false;
    paused = false;
    updateButtons();
    setStatus(msg.error ? "朗读失败：" + msg.error : "朗读结束", !!msg.error);
    return;
  }
  running = true;
  paused = msg.state === "paused";
  updateButtons();
  if (msg.state === "loading") {
    setStatus(`正在合成 第 ${msg.index + 1} / ${msg.total} 段…`);
  } else {
    setStatus(`正在朗读 第 ${msg.index + 1} / ${msg.total} 段${paused ? "（已暂停）" : ""}`);
  }
});

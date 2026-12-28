// Offscreen 文档：Edge TTS 合成 + Audio 播放（MV3 下 service worker 不能直接播放音频）。
// 两种模式：
//   single —— 单段朗读（划词图标 / 设置页试听）
//   queue  —— 长文按段流式朗读（整页正文 / 粘贴长文）：播一段、预取下一段
import { synthText, DEFAULT_VOICE, safeVoice } from "./tts.js";

let audio = null;
let audioUrl = null;

// ---- single 模式 ----
let singleAbort = null;
let singleCtx = "page";

let currentVoice = null;

// ---- queue 模式 ----
// q = null 表示当前没有进行中的队列
let q = null;
let lastQueue = { i: 0, total: 0, ctx: "page", qid: null }; // 队列结束后用于发 idle 状态

function killAudio() {
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio = null;
  }
  if (audioUrl) {
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
  }
}

function startAudio(bytes, rate, onDone) {
  killAudio();
  audioUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
  audio = new Audio(audioUrl);
  audio.playbackRate = rate > 0 ? rate : 1;
  audio.onended = () => {
    killAudio();
    onDone && onDone();
  };
  audio.onerror = () => {
    killAudio();
    onDone && onDone("音频播放失败");
  };
}

// ---------------- single ----------------

function emitSingle(playing, error) {
  chrome.runtime
    .sendMessage({
      type: "STATE",
      ctx: singleCtx,
      mode: "single",
      playing,
      paused: false,
      state: playing ? "playing" : "idle",
      error,
    })
    .catch(() => {});
}

function stopSingle() {
  if (singleAbort) {
    singleAbort.abort();
    singleAbort = null;
  }
  killAudio();
}

async function playSingle(text, rate, voice, ctx) {
  stopQueue();
  stopSingle();
  singleCtx = ctx || "page";
  singleAbort = new AbortController();
  const signal = singleAbort.signal;
  const useVoice = safeVoice(voice);
  currentVoice = useVoice;
  try {
    const bytes = await synthText(text, useVoice, signal);
    if (signal.aborted) return;
    startAudio(bytes, Number(rate) || 1, (err) => {
      if (singleAbort && singleAbort.signal === signal) emitSingle(false, err);
    });
    await audio.play();
    if (signal.aborted) return;
    emitSingle(true);
  } catch (e) {
    if (e?.name === "AbortError") return;
    stopSingle();
    emitSingle(false, e?.message || String(e));
  }
}

// ---------------- queue ----------------

function queueSnapshot(extra = {}) {
  if (q) {
    return {
      type: "STATE",
      ctx: q.ctx,
      mode: "queue",
      qid: q.qid,
      state: q.state,
      playing: q.state === "playing",
      paused: q.state === "paused",
      index: q.i,
      total: q.segs.length,
      ...extra,
    };
  }
  return {
    type: "STATE",
    ctx: lastQueue.ctx,
    mode: "queue",
    qid: lastQueue.qid,
    state: "idle",
    playing: false,
    paused: false,
    index: lastQueue.i,
    total: lastQueue.total,
    ...extra,
  };
}

function emitQueue(extra = {}) {
  chrome.runtime.sendMessage(queueSnapshot(extra)).catch(() => {});
}

function stopQueue() {
  if (!q) return;
  lastQueue = { i: q.i, total: q.segs.length, ctx: q.ctx, qid: q.qid };
  q.abort.abort();
  q = null;
  killAudio();
  emitQueue();
}

/** 取某段的合成结果（同一段并发/预取只发一次请求；失败后移除允许重试） */
function segPromise(my, i) {
  let p = my.cache.get(i);
  if (!p) {
    p = synthText(my.segs[i], my.voice, my.abort.signal);
    my.cache.set(i, p);
    p.catch(() => {
      if (my.cache.get(i) === p) my.cache.delete(i);
    });
  }
  return p;
}

function prefetchNext(my) {
  const ni = my.i + 1;
  if (ni >= my.segs.length || my.cache.has(ni)) return;
  segPromise(my, ni).catch(() => {});
}

function failQueue(my, message) {
  lastQueue = { i: my.i, total: my.segs.length, ctx: my.ctx, qid: my.qid };
  my.abort.abort();
  q = null;
  killAudio();
  emitQueue({ error: message });
}

async function playQueueSegment() {
  const my = q;
  if (!my) return;
  const i = my.i;
  if (my.state !== "paused") {
    my.state = "loading";
    emitQueue();
  }
  let bytes;
  try {
    bytes = await segPromise(my, i);
  } catch (e) {
    if (e?.name === "AbortError" || q !== my) return;
    failQueue(my, e?.message || String(e));
    return;
  }
  if (q !== my) return;
  my.cache.delete(i);
  startAudio(bytes, my.rate, (err) => {
    if (q !== my) return;
    if (err) {
      failQueue(my, err);
      return;
    }
    my.i += 1;
    if (my.i >= my.segs.length) {
      // 全部读完
      lastQueue = {
        i: my.segs.length,
        total: my.segs.length,
        ctx: my.ctx,
        qid: my.qid,
      };
      my.abort.abort();
      q = null;
      emitQueue();
      return;
    }
    playQueueSegment();
  });
  if (my.state === "paused") {
    // 合成期间被暂停：audio 已就绪但不播，等 resume
    return;
  }
  try {
    await audio.play();
  } catch (e) {
    if (q !== my) return;
    failQueue(my, "音频播放失败");
    return;
  }
  if (q !== my) return;
  my.state = "playing";
  emitQueue();
  prefetchNext(my);
}

function queueStart(segments, index, rate, voice, ctx, qid) {
  stopQueue();
  stopSingle();
  singleCtx = ctx || "page";
  const list = (segments || [])
    .map((s) => String(s || "").trim())
    .filter((s) => s.length > 0);
  if (list.length === 0) return;
  const c = ctx || "page";
  const i = Math.min(Math.max(0, Number(index) || 0), list.length - 1);
  q = {
    segs: list,
    i,
    state: "loading",
    cache: new Map(),
    voice: safeVoice(voice),
    rate: Number(rate) > 0 ? Number(rate) : 1,
    ctx: c,
    qid: qid || null,
    abort: new AbortController(),
  };
  currentVoice = q.voice;
  lastQueue = { i, total: list.length, ctx: c, qid: q.qid };
  emitQueue();
  playQueueSegment();
}

function queueControl(action, value) {
  if (action === "stop") {
    stopQueue();
    return;
  }
  if (!q) return;
  if (action === "pause") {
    if (q.state === "playing") {
      if (audio) audio.pause();
      q.state = "paused";
      emitQueue();
    } else if (q.state === "loading") {
      q.state = "paused";
      emitQueue();
    }
    return;
  }
  if (action === "resume") {
    if (q.state !== "paused") return;
    if (audio) {
      audio
        .play()
        .then(() => {
          if (q) {
            q.state = "playing";
            emitQueue();
          }
        })
        .catch(() => {});
    } else {
      // 合成还没回来：改回 loading，playQueueSegment 的 await 返回后会继续播
      q.state = "loading";
      emitQueue();
    }
    return;
  }
  if (action === "next" || action === "prev" || action === "jump") {
    let ni =
      action === "next"
        ? q.i + 1
        : action === "prev"
          ? q.i - 1
          : Number(value);
    if (!Number.isFinite(ni)) return;
    ni = Math.min(Math.max(0, Math.floor(ni)), q.segs.length - 1);
    if (action !== "jump" && ni === q.i) return;
    q.i = ni;
    killAudio();
    playQueueSegment();
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return;
  if (msg.type === "PLAY") {
    playSingle(msg.text, Number(msg.rate) || 1, msg.voice || DEFAULT_VOICE, msg.ctx || "page");
    sendResponse({ ok: true });
  } else if (msg.type === "STOP") {
    stopQueue();
    stopSingle();
    emitSingle(false);
    sendResponse({ ok: true });
  } else if (msg.type === "QUEUE_START") {
    queueStart(msg.segments, msg.index || 0, msg.rate, msg.voice, msg.ctx, msg.qid);
    sendResponse({ ok: true });
  } else if (msg.type === "QUEUE_CTL") {
    queueControl(msg.action, msg.index);
    sendResponse({ ok: true });
  } else if (msg.type === "RATE") {
    // 设置页改速度时实时生效（播放中无需重新合成）
    const v = Number(msg.rate);
    if (audio && v > 0) audio.playbackRate = v;
    if (q && v > 0) q.rate = v;
    sendResponse({ ok: true });
  } else if (msg.type === "STATUS") {
    // 供调试/测试查询当前播放状态
    sendResponse({
      hasAudio: !!audio,
      paused: audio ? audio.paused : null,
      currentTime: audio ? audio.currentTime : null,
      duration: audio && Number.isFinite(audio.duration) ? audio.duration : null,
      rate: audio ? audio.playbackRate : null,
      voice: currentVoice,
      queue: q
        ? { index: q.i, total: q.segs.length, state: q.state, qid: q.qid }
        : null,
    });
  }
});

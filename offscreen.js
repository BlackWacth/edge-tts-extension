// Offscreen 文档：负责合成音频（Edge TTS WebSocket）与播放（Audio 元素，可变速）。
import { synthText, DEFAULT_VOICE, safeVoice } from "./tts.js";

let audio = null;
let audioUrl = null;
let abortCtrl = null;
let currentVoice = null;

function cleanup() {
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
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

function notify(playing, error) {
  chrome.runtime.sendMessage({ type: "STATE", playing, error }).catch(() => {});
}

async function play(text, rate, voice) {
  cleanup();
  abortCtrl = new AbortController();
  const { signal } = abortCtrl;
  const useVoice = safeVoice(voice);
  currentVoice = useVoice;
  try {
    const bytes = await synthText(text, useVoice, signal);
    if (signal.aborted) return;
    audioUrl = URL.createObjectURL(
      new Blob([bytes], { type: "audio/mpeg" })
    );
    audio = new Audio(audioUrl);
    audio.playbackRate = rate > 0 ? rate : 1;
    audio.onended = () => {
      cleanup();
      notify(false);
    };
    audio.onerror = () => {
      cleanup();
      notify(false, "音频播放失败");
    };
    await audio.play();
    if (signal.aborted) return;
    notify(true);
  } catch (e) {
    if (e?.name === "AbortError") return;
    cleanup();
    notify(false, e?.message || String(e));
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return;
  if (msg.type === "PLAY") {
    play(msg.text, Number(msg.rate) || 1, msg.voice || DEFAULT_VOICE);
    sendResponse({ ok: true });
  } else if (msg.type === "STOP") {
    cleanup();
    notify(false);
    sendResponse({ ok: true });
  } else if (msg.type === "RATE") {
    // 设置页改速度时实时生效（播放中无需重新合成）
    const v = Number(msg.rate);
    if (audio && v > 0) audio.playbackRate = v;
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
    });
  }
});

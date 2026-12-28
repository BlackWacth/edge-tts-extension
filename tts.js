// Edge TTS 浏览器客户端：走微软 Edge "大声朗读" 的 CETO WebSocket 网关，无需 API key。
// 协议要点：
//  - 2026-10 起旧网关 speech.platform.bing.com 拒绝所有握手（403），Edge 已迁到 api.msedgeservices.com；
//  - 凭据放 query：Ocp-Apim-Subscription-Key + Sec-MS-GEC v2 令牌 + Sec-MS-GEC-Version；
//  - 网关只认 Edge 的 User-Agent（浏览器自带 UA 会被 403），扩展在 background 用
//    declarativeNetRequest 会话规则改写本扩展发出的 WebSocket 握手 UA（见 background.js）；
//  - 连接后先发 speech.config，再发 ssml，服务端以二进制帧返回 MP3，最后以文本帧 Path:turn.end 结束。

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WSS_URL =
  "wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1";
const SEC_MS_GEC_VERSION = "2-143.0.3650.75";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
export const DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural";
const MAX_CHUNK = 1200;
const CONNECT_ATTEMPTS = 4; // 网关会随机拒绝约 1/3 的握手，未收到音频前自动重试
const RETRY_DELAY_MS = 250;

// ---- Sec-MS-GEC v2 令牌（算法同 rany2/edge-tts#492 / readest edgeTTS.ts）----
// 消息 = 57 字节前缀 "Copyright (C) Microsoft Corporation. All rights reserved."
//        + Windows ticks（5 分钟取整）+ TrustedClientToken
// 令牌 = hex(CS64 校验和) + "-" + hex(SHA-256(消息))
const WIN_EPOCH_OFFSET = 11644473600;
const GEC_PREFIX_WORDS = [
  0x79706f43, 0x68676972, 0x43282074, 0x694d2029, 0x736f7263, 0x2074666f,
  0x70726f43, 0x7461726f, 0x2e6e6f69, 0x6c6c4120, 0x67697220, 0x20737468,
  0x65736572, 0x64657672, 0x0000002e,
];
const GEC_PREFIX_LENGTH = 57;

const toHex = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();

const rol16 = (x) => ((x << 16) | (x >>> 16)) >>> 0;

// 小端 32 位字，零填充到偶数个字
const toWords = (bytes) => {
  const padded = new Uint8Array(Math.ceil(bytes.length / 8) * 8);
  padded.set(bytes);
  const view = new DataView(padded.buffer);
  return Array.from({ length: padded.length / 4 }, (_, i) =>
    view.getUint32(i * 4, true)
  );
};

// CS64 的两条链
const cs64WordSwap = (words, a, b) => {
  let acc = 0;
  let last = 0;
  for (let i = 0; i < words.length; i += 2) {
    const x = words[i];
    const y = words[i + 1];
    let t = rol16(
      (Math.imul(rol16(x), 0xef0569fb) + Math.imul(x, a)) >>> 0
    );
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    acc = (acc + Math.imul(rol16(q), 0xc3efea97) + q) >>> 0;
    t = rol16(
      (Math.imul(rol16(y), 0xc31713db) + Math.imul(y, b)) >>> 0
    );
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    last = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    acc = (acc + last) >>> 0;
  }
  return [last, acc];
};

const cs64Reversible = (words, a, b) => {
  let state = 0;
  let acc = 0;
  for (let i = 0; i < words.length; i += 2) {
    state = Math.imul(state + words[i], a) >>> 0;
    for (const c of [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83]) {
      state = Math.imul(rol16(state), c) >>> 0;
    }
    let t = Math.imul(words[i + 1] + state, b) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = rol16(Math.imul(rol16(t), 0xd38396ff) >>> 0);
    acc = (acc + state) >>> 0;
    state = Math.imul(rol16(Math.imul(t, 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [state, acc];
};

/** 生成 Sec-MS-GEC v2 令牌（导出仅供测试比对） */
export async function generateSecMsGec(nowMs = Date.now()) {
  let sec = BigInt(Math.floor(nowMs / 1000) + WIN_EPOCH_OFFSET);
  sec -= sec % 300n; // 向下取整到 5 分钟
  const ticksStr = (sec * 10000000n).toString();
  const suffix = new TextEncoder().encode(
    `${ticksStr}${TRUSTED_CLIENT_TOKEN}`
  );
  const data = new Uint8Array(GEC_PREFIX_LENGTH + suffix.length);
  const view = new DataView(data.buffer);
  GEC_PREFIX_WORDS.forEach((word, i) => view.setUint32(i * 4, word, true));
  data.set(suffix, GEC_PREFIX_LENGTH);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", data)
  );
  const words = toWords(data);
  const [key0, key1] = toWords(digest);
  const a = (key0 | 1) >>> 0;
  const b = (key1 | 1) >>> 0;
  const [s0, s1] = cs64WordSwap(words, a, b);
  const [r0, r1] = cs64Reversible(words, a, b);
  const cs64 = new DataView(new ArrayBuffer(8));
  cs64.setUint32(0, s0 ^ r0, true);
  cs64.setUint32(4, s1 ^ r1, true);
  return `${toHex(new Uint8Array(cs64.buffer))}-${toHex(digest)}`;
}

function escapeXml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** 按句子边界把长文本切成 ≤ maxLen 的片段，避免单次请求过大 */
export function splitText(text, maxLen = MAX_CHUNK) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const punct = "。！？!?；;.\n";
  const out = [];
  let rest = clean;
  while (rest.length > maxLen) {
    const head = rest.slice(0, maxLen);
    let cut = -1;
    for (let i = head.length - 1; i >= Math.floor(maxLen * 0.5); i--) {
      if (punct.includes(head[i])) {
        cut = i + 1;
        break;
      }
    }
    if (cut === -1) cut = maxLen;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

const VOICE_RE = /^[a-z]{2,3}-[A-Za-z0-9-]{2,40}$/;
/** 校验音色名（防止把任意字符串拼进 SSML），不合法则回退默认音色 */
export function safeVoice(voice) {
  return typeof voice === "string" && VOICE_RE.test(voice)
    ? voice
    : DEFAULT_VOICE;
}

/** 单次合成一个片段，返回 MP3 字节 */
async function synthChunkOnce(text, voice = DEFAULT_VOICE, signal) {
  const useVoice = safeVoice(voice);
  const secMsGec = await generateSecMsGec();
  const connectionId = crypto.randomUUID().replace(/-/g, "");
  const params = new URLSearchParams({
    "Ocp-Apim-Subscription-Key": TRUSTED_CLIENT_TOKEN,
    "Sec-MS-GEC": secMsGec,
    "Sec-MS-GEC-Version": SEC_MS_GEC_VERSION,
    ConnectionId: connectionId,
  });
  const url = `${WSS_URL}?${params}`;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const audioChunks = [];
    let settled = false;

    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      try {
        ws.close();
      } catch {}
      if (err) {
        err.audioDelivered = audioChunks.length > 0;
        reject(err);
      } else resolve(data);
    };
    const onAbort = () => finish(new DOMException("aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort);

    ws.onopen = () => {
      const ts = new Date().toString();
      const config = [
        `X-Timestamp:${ts}`,
        "Content-Type:application/json; charset=utf-8",
        "Path:speech.config",
        "",
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: "false",
                  wordBoundaryEnabled: "false",
                },
                outputFormat: OUTPUT_FORMAT,
              },
            },
          },
        }),
      ].join("\r\n");
      ws.send(config);

      const requestId = crypto.randomUUID().replace(/-/g, "");
      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
        `<voice name='${useVoice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>` +
        `${escapeXml(text)}</prosody></voice></speak>`;
      const message = [
        `X-RequestId:${requestId}`,
        "Content-Type:application/ssml+xml",
        `X-Timestamp:${ts}Z`,
        "Path:ssml",
        "",
        ssml,
      ].join("\r\n");
      ws.send(message);
    };

    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        if (e.data.includes("Path:turn.end")) {
          finish(null, concatBytes(audioChunks));
        } else if (e.data.includes("Path:error")) {
          finish(new Error("Edge TTS 服务返回错误"));
        }
        return;
      }
      // 二进制帧：2 字节头长度 + 头部文本 + 音频数据
      const buf = e.data;
      if (buf.byteLength < 2) return;
      const headerLen = new DataView(buf).getUint16(0);
      const header = new TextDecoder().decode(
        new Uint8Array(buf, 2, headerLen)
      );
      if (header.includes("Path:audio")) {
        audioChunks.push(new Uint8Array(buf, 2 + headerLen));
      }
    };
    ws.onerror = () =>
      finish(
        new Error(
          "WebSocket 连接失败（可能是网关拒绝握手或 UA 改写未生效）"
        )
      );
    ws.onclose = (ev) => {
      if (!settled) finish(new Error(`连接提前关闭 (code ${ev.code})`));
    };
  });
}

/** 合成单个片段：握手被网关随机拒绝时（未收到任何音频）自动重试 */
async function synthChunk(text, voice = DEFAULT_VOICE, signal) {
  let lastErr;
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
    try {
      return await synthChunkOnce(text, voice, signal);
    } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) throw e;
      lastErr = e;
      if (e?.audioDelivered) throw e; // 已收到音频就不重试，避免重复朗读
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
    }
  }
  throw lastErr;
}

/** 合成整段文本（自动分片后拼接为一个 MP3），返回 Uint8Array */
export async function synthText(text, voice = DEFAULT_VOICE, signal) {
  const useVoice = safeVoice(voice);
  const chunks = splitText(text);
  if (chunks.length === 0) throw new Error("没有可朗读的文本");
  const parts = [];
  for (const chunk of chunks) {
    const bytes = await synthChunk(chunk, useVoice, signal);
    if (bytes.byteLength === 0) throw new Error("服务返回了空音频");
    parts.push(bytes);
  }
  return concatBytes(parts);
}

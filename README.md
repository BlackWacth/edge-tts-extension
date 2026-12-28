# 划词朗读 (Edge TTS) — Chrome 扩展

选中网页文字 → 选区上方出现蓝色喇叭图标 → 点击在线合成并朗读 → 再次点击停止。
支持**整页正文朗读**（自动分段、边合成边播、段落高亮 + 右下角控制条 + 点段落跳读）和**粘贴长文朗读**（独立页面）；设置页可选音色（14 个中文音色 + 全部 300+ 语言，带「试听」按钮）并调播放速度（0.5x–3x，播放中实时生效）。

## 安装（加载已解压的扩展程序）

1. 打开 `chrome://extensions/`，右上角开启「开发者模式」
2. 点击「加载已解压的扩展程序」，选择本目录（含 `manifest.json` 的文件夹）
3. 建议把扩展图标固定到工具栏：点击图标弹出面板（朗读本页正文 / 朗读选中的文字 / 粘贴长文朗读 / 设置）

要求 Chrome ≥ 116（用到 `chrome.offscreen`）。

> v1.0.1 起：安装/更新后会把内容脚本自动补注入到已打开的标签页（无需手动刷新）；
> 支持 iframe 内划词；对 html/祖先带 `transform`/`zoom` 的页面做了图标位置闭环校正。

## 使用

- 在任意网页选中文字（≥2 个字），选区上方 8px 处出现喇叭图标（顶部放不下时翻到选区下方）
- 点击图标开始朗读（图标变为停止方块），再次点击停止
- 按 Esc 或点击页面空白处隐藏图标
- **整页正文朗读**：点工具栏图标 →「朗读本页正文」，或在页面空白处右键 →「朗读本页正文」
  - 自动提取正文并按段落切分，逐段合成播放（先播第 1 段，同时预取下一段）
  - 当前段落蓝色 outline 高亮并自动滚动到视线内；点击任意段落从该段开始读
  - 页面右下角出现迷你控制条：上一段 / 暂停·继续 / 下一段 / 停止 + 进度（如 `3 / 28`）
  - Esc 或「停止」结束；网页选中的文字仍可用悬浮图标单段朗读（会先停掉整页朗读）
- **粘贴长文朗读**：点工具栏图标 →「粘贴长文朗读」打开独立页面，粘贴文字 → 开始朗读 / 暂停·继续 / 停止；按换行分段，超长段自动按句切到约 400 字
- **右键菜单**：「朗读选中的文字」「朗读本页正文」
- 设置页：音色下拉框（默认列 14 个中文音色，勾选「显示全部语言」列 309 个），选中即自动保存，旁边有「试听」按钮和「恢复默认音色（晓晓）」按钮；速度滑块自动保存，播放中拖动实时变速
- 本地 `file://` 页面需在 `chrome://extensions` → 本扩展「详情」里打开「允许访问文件网址」

## 架构

```
content.js      划词 → Shadow DOM 悬浮图标；整页朗读（正文提取/段落高亮/控制条/点段跳读）
background.js   消息路由；按需创建 offscreen；右键菜单；用 declarativeNetRequest
                会话规则把本扩展发往网关的 WebSocket 握手 UA 改成 Edge
offscreen.js    合成（tts.js）+ Audio 播放：single 单段 / queue 分段队列（预取下一段）
tts.js          Edge TTS 客户端：Sec-MS-GEC v2 令牌 + WebSocket 协议
options.html    设置页（音色下拉+试听、速度滑块，chrome.storage.sync）
popup.html      工具栏面板（朗读本页/选中文字、粘贴长文朗读、设置）
paste.html      粘贴长文朗读页（textarea + 开始/暂停/停止）
```

## 关键实现说明

- **在线 TTS**：微软 Edge「大声朗读」CETO 网关
  `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1`，无需 API key。
  凭据放在 query：`Ocp-Apim-Subscription-Key`（公开常量）+ `Sec-MS-GEC`（v2 令牌，
  `<CS64>-<SHA256>`，随 5 分钟时间窗变化）+ `Sec-MS-GEC-Version=2-143.0.3650.75`。
- **UA 限制**：网关只认 Edge 的 User-Agent，Chrome 自带 UA 会 403。扩展在 background 安装
  一条 `declarativeNetRequest` 会话规则（`resourceTypes: ["websocket"]`，
  `initiatorDomains: [扩展 id]`），只改写本扩展自己发往网关的握手 UA。
- **旧网关已废**：`speech.platform.bing.com/.../readaloud/edge/v1` 2026-10 起一律 403；
  旧 v1 令牌（纯 SHA-256）同样 403。
- **网关随机拒连**：约 1/3 握手会被随机拒绝，未收到音频前自动重试最多 4 次。
- **offscreen 文档限制**：只能访问 `chrome.runtime`，读不到 `chrome.storage`，
  所以速度由 background 读好随消息传入。
- **图标定位**：锚定 `range.getClientRects()` 第一行矩形；优先选区上方 8px、放不下翻下方、横向 clamp；再用按钮实际 `getBoundingClientRect()` 做 3 次闭环校正（按渲染宽度/32 求缩放），
  修正 html/祖先 `transform`/`zoom` 导致的 fixed 坐标偏移。
- **安装后已开标签页**：`onInstalled` 时用 `chrome.scripting.executeScript` 把 content.js 补注入所有 `http/https/file` 标签页（需 `scripting` 权限 + `<all_urls>` host 权限）；content script 有 `window.__edgeTtsReaderInstalled` 幂等保护。
- **iframe**：`all_frames: true`，图标显示在各自 frame 视口内。
- **默认语音**：`zh-CN-XiaoxiaoNeural`（中文女声·晓晓），MP3 24kHz 48kbps。
- **选音色**：`voice` 存 `chrome.storage.sync.voice`，background 发 PLAY 时与 rate 一起传下去，offscreen 调 `synthText(text, voice)`；音色名在 `tts.js` 用 `safeVoice()` 按 `^[a-z]{2,3}-[A-Za-z0-9-]{2,40}$` 校验后才拼进 SSML（防注入），不合法回退默认音色。
- **音色列表**：设置页直接 `fetch` `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=…`（host_permissions 已含该域名，扩展页不受 CORS 限制），失败则用内置 14 个中文音色回退；中文音色带中文名（晓晓/云希/…）。
- **试听**：设置页发 `{type:"PREVIEW", text, voice, rate}` → background 转给 offscreen 播；offscreen `STATUS` 额外返回 `voice`、`queue` 便于排查。
- **长文队列（queue 模式）**：消息 `QUEUE_START {segments, index, qid}` / `QUEUE_CTL {action: pause|resume|next|prev|jump|stop, index}`。offscreen 维护队列：按段 `synthText`，当前段开始播后立刻预取下一段（cache 里存 Promise，同一段不会重复请求）；播完 `onended` 自动推进；`state: loading | playing | paused | idle`。暂停在合成中也能生效（合成完先就绪不播，等 resume）。
- **ctx（page/ext）+ qid**：offscreen 的 STATE 广播带 `ctx`（"page" 网页内容脚本 / "ext" 扩展页）与 `qid`（每次队列开始的随机 id）。background 只把 `ctx=page` 的状态转发给内容脚本；设置页/粘贴页自己监听 runtime 消息并按 `mode`/`ctx`/`qid` 过滤旧队列消息。注意：**扩展页开在 tab 里也有 `sender.tab`**，要用 `sender.url` 是否 `chrome-extension://` 判断来源，不能用 `sender.tab` 判断。
- **正文提取（content.js）**：优先取 `article / main / [role=main] / .rich_media_content / .post-content / .markdown-body …` 中文本最多的容器（≥300 字），否则 `body`；递归找「叶子块」（不含块级子元素的元素）取文本，跳过 `script/style/nav/header/footer/aside/form/button` 等、`aria-hidden`、`display:none`、`visibility:hidden`、链接占比 >60% 的短块；非叶块若有直接文本也收一段（处理 `li` 里带嵌套列表）。最多 600 段。每个段落元素打 `data-ets-seg` 便于点击跳段。
- **高亮**：给当前段元素 inline `outline: 2px solid rgba(37,99,235,.6)`（先备份原值，切换/结束后还原），并 `scrollIntoView({block:"center", behavior:"smooth"})`；不改页面其它样式。
- **点段落跳读**：document 上 click 监听，仅队列激活时生效；`closest("a,button,input,textarea,select,label,summary,[role=button],[contenteditable]")` 内的点击不拦。
- **单段朗读**：按句切分（≤1200 字/片）顺序合成后拼接为一个 MP3 再播放。

## 排错

| 现象 | 原因/处理 |
|---|---|
| 提示「朗读失败：WebSocket 连接失败」 | 网关拒连（随机，重试已内置）或 UA 规则未生效：`chrome://extensions` 重新加载扩展；检查是否有其他扩展改写 UA |
| 一直 403 / 无法连接 | 微软接口或令牌算法变更，需更新 `tts.js` 的令牌/版本号 |
| 图标不出现 | ① 先确认 `chrome://extensions` 里本扩展已启用且无报错；② 选中文字需 ≥2 字，输入框/可编辑区域内不触发；③ `chrome://`、扩展商店、PDF 阅读器等页面 Chrome 不允许注入脚本；④ 旧版本装的扩展请「重新加载」一次（1.0.1 会自动补注入已开标签页）；⑤ 本地文件需打开「允许访问文件网址」 |
| 图标位置不对 | 1.0.1 已对 transform/zoom 页面做闭环校正；若仍偏，重新加载扩展并刷新页面 |
| 没声音 | 检查系统音量/输出设备；先在设置页确认速度正常 |
| 「朗读本页正文」提示没找到正文 | 页面正文容器识别不到（如全图/纯 canvas/阅读器）；可改用粘贴长文朗读；`chrome://`、扩展商店、PDF 阅读器不支持注入 |
| 整页朗读点 popup 没反应 | 此页是旧版本注入的内容脚本 → 刷新页面一次（或到 `chrome://extensions` 点刷新后重开） |

## 调试接口

- `background` 收到 `{type:"STATUS"}` 不处理；内容脚本与 offscreen 各自响应
  `{type:"STATUS"}`（offscreen 需带 `target:"offscreen"`），返回当前播放状态，仅供排查。

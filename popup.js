const $ = (id) => document.getElementById(id);
const hint = $("hint");
$("ver").textContent = `v${chrome.runtime.getManifest().version}`;

function showHint(text, isError) {
  hint.textContent = text;
  hint.classList.toggle("error", !!isError);
}

async function sendToActiveTab(msg, okText) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, msg);
    showHint(okText);
    setTimeout(() => window.close(), 600);
  } catch {
    showHint("当前页面不支持（chrome://、扩展商店、PDF 等无法注入）", true);
  }
}

$("btnPage").addEventListener("click", () =>
  sendToActiveTab({ type: "READ_PAGE" }, "已开始朗读本页正文")
);
$("btnSel").addEventListener("click", () =>
  sendToActiveTab({ type: "READ_SELECTION" }, "已开始朗读选中文字")
);
$("btnPaste").addEventListener("click", () =>
  chrome.tabs.create({ url: chrome.runtime.getURL("paste.html") })
);
$("btnSettings").addEventListener("click", () => chrome.runtime.openOptionsPage());

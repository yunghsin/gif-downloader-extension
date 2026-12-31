// GIF 下載器 — 背景服務
// 1) 透過 webRequest 監聽所有頁面請求，記下 Content-Type 為 image/gif 或 video/* 的資源
//    （能抓到 JS 動態載入、iframe 內、隱藏元素、以及網址沒有副檔名的圖／影片）
// 2) 代為呼叫 chrome.downloads 完成下載（含 data URL / blob 轉存）

const MEM = new Map(); // tabId -> Map<url, item>
const KEY = (tabId) => 'gifs_' + tabId;

const VIDEO_MIME = /^(video\/mp4|video\/webm|video\/quicktime|video\/x-m4v)/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)([?#]|$)/i;
const STREAM_MANIFEST = /\.(m3u8|mpd)([?#]|$)/i;

function memOf(tabId) {
  let m = MEM.get(tabId);
  if (!m) {
    m = new Map();
    MEM.set(tabId, m);
  }
  return m;
}

// 回傳 'gif' | 'video' | null
function classify(mime, url) {
  const t = String(mime || '').toLowerCase();
  if (STREAM_MANIFEST.test(url)) return null; // 串流清單無法直接當檔案下載
  if (t.includes('image/gif')) return 'gif';
  if (/\.gif([?#]|$)/i.test(url)) return 'gif';
  if (VIDEO_MIME.test(t)) return 'video';
  if (VIDEO_EXT.test(url) && !t.startsWith('image/')) return 'video';
  return null;
}

async function remember(tabId, url, size, type) {
  if (tabId == null || tabId < 0) return;
  if (!url || !/^https?:/i.test(url)) return;
  const clean = url.split('#')[0];
  const m = memOf(tabId);
  const exist = m.get(clean);
  if (exist) {
    if (size && !exist.size) exist.size = size;
    return;
  }
  const item = { url: clean, size: size || 0, type, kind: 'net', ts: Date.now() };
  m.set(clean, item);
  try {
    const k = KEY(tabId);
    const bag = (await chrome.storage.session.get(k))[k] || {};
    bag[clean] = item;
    await chrome.storage.session.set({ [k]: bag });
  } catch (e) {
    // storage.session 不可用時忽略，記憶體仍有效
  }
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.statusCode >= 400) return;
    const headers = details.responseHeaders || [];
    let type = '';
    let len = 0;
    let partial = false;
    for (const h of headers) {
      const n = h.name.toLowerCase();
      if (n === 'content-type') type = String(h.value || '').toLowerCase();
      else if (n === 'content-length') len = parseInt(h.value, 10) || 0;
      else if (n === 'content-range') partial = true;
    }
    const kind = classify(type, details.url);
    if (!kind) return;
    // 分段請求的 Content-Length 只是片段長度，不能當檔案大小
    if (partial || details.statusCode === 206) len = 0;
    remember(details.tabId, details.url, len, kind);
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// 主頁面換頁時清空該分頁的舊紀錄
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) {
    MEM.delete(tabId);
    chrome.storage.session.remove(KEY(tabId)).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  MEM.delete(tabId);
  chrome.storage.session.remove(KEY(tabId)).catch(() => {});
});

// 下載落點：GIF 放在「下載圖片」根目錄，影片歸到「下載圖片/影片」
function folderOf(type) {
  return type === 'video' ? '下載圖片/影片' : '下載圖片';
}

function sanitize(name) {
  return String(name || 'media')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

function extOf(item) {
  if (item.type === 'video') {
    const m = String(item.url || '').match(VIDEO_EXT);
    if (m) return '.' + m[1].toLowerCase();
    return '.mp4';
  }
  return '.gif';
}

function fileNameFrom(item, index) {
  let base = 'media';
  try {
    const u = new URL(item.url);
    const segs = u.pathname.split('/').filter(Boolean);
    base = decodeURIComponent(segs[segs.length - 1] || 'media');
  } catch (e) {
    base = 'media';
  }
  base = sanitize(base.replace(/\.[a-z0-9]{2,5}$/i, '')) || 'media';
  const folder = folderOf(item.type);
  const suffix = index ? `_${index}` : '';
  return `${folder}/${base}${suffix}${extOf(item)}`;
}

async function getGifs(tabId) {
  const merged = new Map();
  try {
    const k = KEY(tabId);
    const bag = (await chrome.storage.session.get(k))[k] || {};
    for (const it of Object.values(bag)) merged.set(it.url, it);
  } catch (e) {}
  const m = MEM.get(tabId);
  if (m) for (const [u, it] of m) merged.set(u, it);
  return [...merged.values()];
}

async function handle(msg, sender) {
  const tabId = msg.tabId != null ? msg.tabId : sender.tab && sender.tab.id;

  if (msg.type === 'getGifs') {
    return { ok: true, items: await getGifs(tabId) };
  }

  if (msg.type === 'clear') {
    MEM.delete(tabId);
    await chrome.storage.session.remove(KEY(tabId)).catch(() => {});
    return { ok: true };
  }

  if (msg.type === 'download' || msg.type === 'downloadData') {
    const url = msg.type === 'download' ? msg.url : msg.dataUrl;
    if (!url) return { ok: false, error: '缺少下載位址' };
    const meta = { url: msg.url || url, type: msg.mediaType || 'gif' };
    const filename = msg.filename || fileNameFrom(meta, msg.index || 1);
    try {
      const id = await chrome.downloads.download({
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: false
      });
      return { ok: true, id };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  if (msg.type === 'openInTab') {
    await chrome.tabs.create({ url: msg.url, active: true });
    return { ok: true };
  }

  return { ok: false, error: '未知指令：' + msg.type };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});

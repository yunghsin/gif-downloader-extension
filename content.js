// GIF 下載器 — 內容腳本
// 掃描目前頁面（含 iframe）中的動圖與短影片：
// <img>、<picture><source>、懶加載屬性、CSS background-image、
// <video>/<source> 的 src 與 currentSrc、<a href> 直連影音檔、<link rel=preload>。
// blob: 資源會在下載時即時轉成 data URL 交由背景下載。

const LAZY_ATTRS = [
  'data-src', 'data-original', 'data-gif', 'data-lazy-src',
  'data-lazy', 'data-original-src', 'data-url', 'data-image',
  'data-video-src', 'data-mp4', 'data-video'
];

const MEDIA_EXT = /\.(gif|mp4|webm|mov|m4v)([?#].*)?$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)([?#].*)?$/i;
const STREAM_MANIFEST = /\.(m3u8|mpd)([?#].*)?$/i;

function normalize(raw) {
  if (!raw) return null;
  let u = String(raw).trim();
  if (!u) return null;
  if (u.startsWith('//')) u = location.protocol + u;
  if (/^data:/i.test(u)) return u;
  if (/^\s*(https?|blob):/i.test(u)) return u;
  if (/^(javascript|mailto|tel|about):/i.test(u)) return null;
  try {
    return new URL(u, document.baseURI).href;
  } catch (e) {
    return null;
  }
}

function typeOf(u) {
  if (!u) return null;
  if (STREAM_MANIFEST.test(u)) return null;
  if (/^data:image\/gif/i.test(u)) return 'gif';
  if (/^data:video\//i.test(u)) return 'video';
  if (VIDEO_EXT.test(u)) return 'video';
  if (/\.gif([?#].*)?$/i.test(u)) return 'gif';
  if (/^blob:/i.test(u)) return 'blob'; // 內容未知，交由下載時判斷
  return null;
}

function createBag() {
  return new Map();
}

function addTo(bag, raw, extra) {
  const u = normalize(raw);
  if (!u) return null;
  const t = typeOf(u);
  if (!t) return null;
  let item = bag.get(u);
  if (!item) {
    item = {
      url: u,
      type: t === 'video' ? 'video' : 'gif',
      kind: /^blob:/i.test(u) ? 'blob' : (/^data:/i.test(u) ? 'data' : 'http'),
      w: 0,
      h: 0,
      source: 'dom'
    };
    bag.set(u, item);
  }
  if (extra) {
    for (const k of Object.keys(extra)) {
      if (extra[k]) item[k] = extra[k];
    }
  }
  return item;
}

function scanImages(bag) {
  for (const img of document.querySelectorAll('img')) {
    const src = img.currentSrc || img.src;
    const wh = { w: img.naturalWidth || 0, h: img.naturalHeight || 0 };
    addTo(bag, src, { ...wh, source: 'img' });

    const srcset = img.getAttribute('srcset');
    if (srcset) {
      for (const part of srcset.split(',')) {
        addTo(bag, part.trim().split(/\s+/)[0], { source: 'img' });
      }
    }
    for (const attr of LAZY_ATTRS) {
      const v = img.getAttribute(attr);
      if (v) addTo(bag, v, { source: 'lazy' });
    }
    const pic = img.closest('picture');
    if (pic) {
      for (const s of pic.querySelectorAll('source')) {
        const ss = s.getAttribute('srcset');
        if (ss) for (const part of ss.split(',')) addTo(bag, part.trim().split(/\s+/)[0], { source: 'picture' });
      }
    }
  }
}

function scanVideos(bag) {
  for (const v of document.querySelectorAll('video')) {
    const wh = { w: v.videoWidth || 0, h: v.videoHeight || 0 };
    const dur = v.duration && isFinite(v.duration) ? Math.round(v.duration) : 0;
    const meta = { source: 'video', ...wh, dur };
    addTo(bag, v.currentSrc, meta);
    addTo(bag, v.getAttribute('src'), meta);
    for (const s of v.querySelectorAll('source')) {
      addTo(bag, s.getAttribute('src'), meta);
      addTo(bag, s.getAttribute('data-src'), meta);
    }
    // 常見的 JS 播放器會把真實來源塞在屬性裡
    for (const attr of ['data-src', 'data-video-src', 'data-mp4', 'data-video', 'data-url']) {
      const val = v.getAttribute(attr);
      if (val) addTo(bag, val, meta);
    }
  }
  // 直連影音檔的超連結
  for (const a of document.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href && MEDIA_EXT.test(href)) addTo(bag, href, { source: 'link' });
  }
}

function scanLinks(bag) {
  const sel = 'link[rel~="preload"][as="image"], link[rel~="preload"][as="video"], link[rel~="icon"], meta[property="og:image"], meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"]';
  for (const el of document.querySelectorAll(sel)) {
    const v = el.getAttribute('href') || el.getAttribute('content');
    if (v) addTo(bag, v, { source: 'head' });
  }
}

const URL_RE = /url\((['"]?)([^'")]+)\1\)/gi;

function scanCssBackgrounds(bag) {
  const all = document.querySelectorAll('body *');
  const heavy = all.length > 6000;
  const targets = heavy
    ? document.querySelectorAll('[style*="url("], [class*="bg"], [class*="background"]')
    : all;

  for (const el of targets) {
    let bg = '';
    if (heavy) {
      bg = el.style.backgroundImage || '';
      if (!bg) {
        try { bg = getComputedStyle(el).backgroundImage; } catch (e) { bg = ''; }
      }
    } else {
      try { bg = getComputedStyle(el).backgroundImage; } catch (e) { bg = ''; }
    }
    if (!bg || bg === 'none' || bg.indexOf('url(') === -1) continue;
    URL_RE.lastIndex = 0;
    let m;
    while ((m = URL_RE.exec(bg))) addTo(bag, m[2], { source: 'css' });
  }
}

function scanCssRules(bag) {
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    if (!rules) continue;
    const walk = (list) => {
      for (const r of list) {
        if (r.cssRules) { walk(r.cssRules); continue; }
        const txt = r.cssText || '';
        if (!/\.(gif|mp4|webm)/i.test(txt)) continue;
        URL_RE.lastIndex = 0;
        let m;
        while ((m = URL_RE.exec(txt))) addTo(bag, m[2], { source: 'stylesheet' });
      }
    };
    walk(rules);
  }
}

// 頁面實際載入過的資源（能補到 JS 動態插入、且不在 DOM 上的檔案）
function scanPerformance(bag) {
  try {
    const entries = performance.getEntriesByType('resource') || [];
    for (const e of entries) {
      if (!e.name || !/^https?:/i.test(e.name)) continue;
      if (!MEDIA_EXT.test(e.name)) continue;
      addTo(bag, e.name, { source: 'network' });
    }
  } catch (e) {}
}

function scan() {
  const bag = createBag();
  try { scanImages(bag); } catch (e) {}
  try { scanVideos(bag); } catch (e) {}
  try { scanLinks(bag); } catch (e) {}
  try { scanCssBackgrounds(bag); } catch (e) {}
  try { scanCssRules(bag); } catch (e) {}
  try { scanPerformance(bag); } catch (e) {}

  const items = [...bag.values()].map((it) => ({ ...it, frame: location.href }));
  window.__gifScan = items;
  return items;
}

async function toDataUrl(url, maxBytes) {
  const limit = maxBytes || 40 * 1024 * 1024;
  const resp = await fetch(url);
  const blob = await resp.blob();
  if (blob.size > limit) return { ok: false, error: '檔案過大（' + Math.round(blob.size / 1048576) + ' MB）' };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  const type = blob.type || 'image/gif';
  return {
    ok: true,
    dataUrl: 'data:' + type + ';base64,' + btoa(bin),
    size: blob.size,
    mime: type
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'scan') {
    let items = [];
    try { items = scan(); } catch (e) { items = []; }
    sendResponse({ ok: true, items, href: location.href, count: items.length });
    return false;
  }

  if (msg.type === 'toDataUrl') {
    toDataUrl(msg.url, msg.maxBytes)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'ping') {
    sendResponse({ ok: true, href: location.href });
    return false;
  }
});

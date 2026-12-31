// GIF 下載器 — 彈出視窗邏輯（v1.1：支援影片、分批渲染、修正 CDN 防盜鏈縮圖）

const $ = (id) => document.getElementById(id);

const PAGE_SIZE = 48;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)([?#]|$)/i;

const state = {
  tabId: null,
  pageUrl: '',
  frames: [],
  items: [],
  view: [],
  shown: 0,
  type: 'all',
  busy: false
};

let toastTimer = null;

function toast(msg, isErr) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast' + (isErr ? ' err' : ''); }, 2400);
}

function fmtSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function fmtDur(sec) {
  if (!sec || !isFinite(sec)) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^(media\d*|scontent|video|cdn|static)\./i, '').replace(/^www\./, '');
  } catch (e) {
    return 'media';
  }
}

// 檔名：跳過 200 / 480w / 200x200 這種尺寸段；真的取不到就用網域命名
function baseNameOf(it) {
  const url = typeof it === 'string' ? it : it.url;
  try {
    const u = new URL(url);
    let segs = u.pathname.split('/').filter(Boolean);
    while (segs.length > 1 && /^\d{2,4}(w|x\d+)?(\.\w+)?$/i.test(segs[segs.length - 1])) {
      segs.pop();
    }
    let last = decodeURIComponent(segs[segs.length - 1] || '');
    last = last.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[\\/:*?"<>|\s]+/g, '_');
    if (!last || /^\d+$/.test(last)) {
      return sanitize(hostOf(url));
    }
    // CDN 的長雜湊（如 IG 影片）取前段較好辨識
    if (last.length > 24) last = last.slice(0, 16);
    return sanitize(last);
  } catch (e) {
    return 'media';
  }
}

function sanitize(s) {
  return String(s || 'media').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'media';
}

function extOf(it) {
  if (it.type !== 'video') return '.gif';
  const m = String(it.url || '').match(VIDEO_EXT);
  return m ? '.' + m[1].toLowerCase() : '.mp4';
}

// ---------- 檔名與下載路徑 ----------

const FOLDER = { gif: '下載圖片', video: '下載圖片/影片' };

// 改過的名字存在 storage.local，跨次開彈窗、跨瀏覽器重啟都還在
const NAME_KEY = 'custom_names_v1';
const NAME_LIMIT = 500;

async function readNameMap() {
  try {
    const r = await chrome.storage.local.get(NAME_KEY);
    const m = r && r[NAME_KEY];
    return m && typeof m === 'object' ? m : {};
  } catch (e) {
    return {};
  }
}

async function writeName(url, name) {
  if (!url) return;
  try {
    const map = await readNameMap();
    if (name) map[url] = { n: name, ts: Date.now() };
    else delete map[url];

    const keys = Object.keys(map);
    if (keys.length > NAME_LIMIT) {
      keys.sort((a, b) => (map[a].ts || 0) - (map[b].ts || 0));
      for (const k of keys.slice(0, keys.length - NAME_LIMIT)) delete map[k];
    }
    await chrome.storage.local.set({ [NAME_KEY]: map });
  } catch (e) {}
}

async function applySavedNames(items) {
  const map = await readNameMap();
  if (!map || !Object.keys(map).length) return 0;
  let hit = 0;
  for (const it of items) {
    const bare = it.url.split('#')[0];
    const rec = map[it.url] || map[bare];
    if (rec && rec.n) {
      it.customName = rec.n;
      hit++;
    }
  }
  return hit;
}

function folderOf(it) {
  return it.type === 'video' ? FOLDER.video : FOLDER.gif;
}

function cleanName(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

// 畫面上看到的檔名（不含副檔名）：有自訂名就優先
function displayNameOf(it) {
  const custom = cleanName(it.customName);
  return custom || baseNameOf(it);
}

// 給使用者看的完整相對路徑，例如「下載圖片\cat.gif」
function pathOf(it) {
  return `${folderOf(it).replace(/\//g, '\\')}\\${displayNameOf(it)}${extOf(it)}`;
}

// 交給 chrome.downloads 的路徑（以 / 當目錄分隔）
function downloadPathOf(it) {
  return `${folderOf(it)}/${displayNameOf(it)}${extOf(it)}`;
}

function shorten(text, n) {
  if (!text) return '';
  return text.length > n ? text.slice(0, n) + '…' : text;
}

// ---------- 取得頁面媒體 ----------

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function triggerScan(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'scan' });
  } catch (e) {
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
      await new Promise((r) => setTimeout(r, 150));
      await chrome.tabs.sendMessage(tabId, { type: 'scan' });
    } catch (e2) {
      // 受限頁面無法注入
    }
  }
}

async function collectFromFrames(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => ({ href: location.href, items: (window.__gifScan || []) })
    });
    return (results || [])
      .filter((r) => r && r.result)
      .map((r) => ({ frameId: r.frameId, href: r.result.href, items: r.result.items || [] }));
  } catch (e) {
    return [];
  }
}

function normalizeItems(frames, netItems) {
  const map = new Map();

  for (const f of frames) {
    for (const it of f.items) {
      const key = it.url.split('#')[0];
      map.set(key, {
        ...it,
        type: it.type || (it.kind === 'blob' ? 'gif' : 'gif'),
        frameId: f.frameId,
        frame: f.href
      });
    }
  }

  for (const it of netItems) {
    const key = it.url.split('#')[0];
    const cur = map.get(key);
    if (cur) {
      if (!cur.size && it.size) cur.size = it.size;
      if (it.type) cur.type = it.type;
      cur.fromNetwork = true;
    } else {
      map.set(key, {
        url: it.url,
        type: it.type || 'gif',
        kind: 'net',
        w: 0, h: 0,
        size: it.size || 0,
        source: 'network',
        fromNetwork: true,
        frameId: null,
        frame: ''
      });
    }
  }

  return [...map.values()];
}

async function loadAll() {
  $('list').innerHTML = '<div class="empty">掃描中…</div>';

  const tab = await getActiveTab();
  if (!tab) {
    $('list').innerHTML = '<div class="empty">沒有可用的分頁。</div>';
    return;
  }
  state.tabId = tab.id;
  state.pageUrl = tab.url || '';

  $('pageInfo').title = state.pageUrl;
  $('pageInfo').textContent = shorten(tab.title || state.pageUrl, 60) || '目前分頁';

  await triggerScan(tab.id);
  await new Promise((r) => setTimeout(r, 300));
  state.frames = await collectFromFrames(tab.id);

  let netItems = [];
  try {
    const res = await chrome.runtime.sendMessage({ type: 'getGifs', tabId: tab.id });
    if (res && res.ok) netItems = res.items || [];
  } catch (e) {}

  state.items = normalizeItems(state.frames, netItems);
  await applySavedNames(state.items);
  render();
}

// ---------- 篩選與渲染 ----------

function currentView() {
  const q = $('q').value.trim().toLowerCase();
  let list = state.items.slice();

  if (state.type !== 'all') {
    list = list.filter((it) => (it.type || 'gif') === state.type);
  }

  if (q) {
    list = list.filter((it) => {
      const name = displayNameOf(it).toLowerCase();
      return name.includes(q) || it.url.toLowerCase().includes(q);
    });
  }

  const sort = $('sort').value;
  if (sort === 'size') list.sort((a, b) => (b.size || 0) - (a.size || 0));
  else if (sort === 'sizeAsc') list.sort((a, b) => (a.size || 0) - (b.size || 0));
  else if (sort === 'name') list.sort((a, b) => baseNameOf(a).localeCompare(baseNameOf(b)));
  else list.sort((a, b) => (b.w * b.h || 0) - (a.w * a.h || 0));

  return list;
}

function cardHtml(it, idx) {
  const name = shorten(displayNameOf(it), 24);
  const isVideo = it.type === 'video';
  const dims = it.w && it.h ? `${it.w}×${it.h}` : '';
  const size = fmtSize(it.size);
  const dur = isVideo ? fmtDur(it.dur) : '';
  const tag = isVideo
    ? '影片'
    : (it.kind === 'blob' ? 'blob' : (it.kind === 'data' ? 'data' : (it.source === 'network' ? '串流' : it.source === 'css' ? 'css' : it.source === 'lazy' ? '懶載入' : 'img')));

  const canPreview = it.kind !== 'blob' && it.kind !== 'net' ? true : it.kind !== 'blob';
  let thumb;
  if (!canPreview) {
    thumb = `<div class="noimg">blob 資源<br>下載後可檢視</div>`;
  } else if (isVideo) {
    // 影片用 <video> 取首幀；no-referrer 避開 CDN 的防盜鏈
    thumb = `<video class="thumbimg" src="${escapeAttr(it.url)}" preload="metadata" muted playsinline
               referrerpolicy="no-referrer"></video>
             <div class="noimg" style="display:none">無法預覽</div>
             <span class="playicon">▶</span>`;
  } else {
    thumb = `<img class="thumbimg" src="${escapeAttr(it.url)}" loading="lazy" alt=""
               referrerpolicy="no-referrer">
             <div class="noimg" style="display:none">無法預覽</div>`;
  }

  return `
  <div class="card" data-idx="${idx}">
    <div class="thumb">${thumb}</div>
    <div class="meta">
      <div class="name">
        <span class="nametext" title="${escapeAttr(it.url)}">${escapeHtml(name)}</span>
        <button class="rename" data-act="rename" title="改檔名">✎</button>
      </div>
      <div class="path" title="${escapeAttr(pathOf(it))}">${escapeHtml(pathOf(it))}</div>
      <div class="info">
        <span class="tag${isVideo ? ' vid' : ''}">${escapeHtml(tag)}</span>
        ${dims ? `<span>${dims}</span>` : ''}
        ${dur ? `<span>${dur}</span>` : ''}
        ${size ? `<span>${size}</span>` : ''}
      </div>
      <div class="acts">
        <button class="dl" data-act="dl" data-idx="${idx}">下載</button>
        <button data-act="open" data-idx="${idx}">開啟</button>
        <button data-act="copy" data-idx="${idx}">複製</button>
      </div>
    </div>
  </div>`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeAttr(s) { return escapeHtml(s); }

// 縮圖載入失敗 → 換成文字；影片取首幀
function bindThumbs(fromIndex) {
  const cards = $('list').querySelectorAll('.card');
  for (const card of cards) {
    const idx = Number(card.dataset.idx);
    if (idx < fromIndex) continue;
    const media = card.querySelector('.thumbimg');
    if (!media) continue;
    const fallback = () => {
      media.style.display = 'none';
      const alt = card.querySelector('.noimg');
      if (alt) alt.style.display = 'block';
      const p = card.querySelector('.playicon');
      if (p) p.style.display = 'none';
    };
    media.addEventListener('error', fallback, { once: true });
    if (media.tagName === 'VIDEO') {
      media.addEventListener('loadedmetadata', () => {
        try { media.currentTime = 0.1; } catch (e) {}
      }, { once: true });
      media.addEventListener('loadeddata', () => {
        const p = card.querySelector('.playicon');
        if (p) p.style.display = 'none';
      }, { once: true });
      // 影片下載失敗（多數是防盜鏈或需要登入）時不顯示破圖
      setTimeout(() => {
        if (media.readyState === 0 && media.networkState === 3) fallback();
      }, 4000);
    }
  }
}

function render() {
  state.view = currentView();
  state.shown = 0;

  const list = $('list');
  list.innerHTML = '';

  $('countBadge').textContent = String(state.items.length);
  updateTypeCounts();

  if (!state.view.length) {
    list.innerHTML = emptyHtml();
    updateFooter();
    return;
  }
  appendBatch();
  updateFooter();
}

function emptyHtml() {
  const restricted = /^(chrome|edge|about|chrome-extension|devtools):/i.test(state.pageUrl);
  if (restricted) {
    return `<div class="empty">目前分頁屬於瀏覽器內建頁面，無法掃描。<br>請切換到一般網頁後再試。</div>`;
  }
  if (state.items.length) {
    const label = state.type === 'video' ? '影片' : (state.type === 'gif' ? 'GIF' : '項目');
    return `<div class="empty">沒有符合條件的${label}。<br>試試切換左上角的分類或清除搜尋字。</div>`;
  }
  return `<div class="empty">這個頁面沒有找到動圖或影片。<br>若內容是捲動後才載入，<br>請先捲動頁面再按「重新掃描」。</div>`;
}

function appendBatch() {
  const list = $('list');
  const start = state.shown;
  const end = Math.min(start + PAGE_SIZE, state.view.length);
  if (start >= end) return;

  list.insertAdjacentHTML('beforeend', state.view.slice(start, end).map((it, i) => cardHtml(it, start + i)).join(''));
  state.shown = end;
  bindThumbs(start);
  updateFooter();
}

function updateTypeCounts() {
  const gif = state.items.filter((x) => (x.type || 'gif') !== 'video').length;
  const vid = state.items.length - gif;
  $('nAll').textContent = String(state.items.length);
  $('nGif').textContent = String(gif);
  $('nVid').textContent = String(vid);
}

function updateFooter() {
  const total = state.view.length;
  $('downloadAll').disabled = !total || state.busy;
  $('hint').textContent = !total
    ? ''
    : (state.shown < total ? `已顯示 ${state.shown} / ${total}，往下捲動載入更多` : `共 ${total} 個`);
}

// ---------- 下載 ----------

async function downloadItem(it) {
  if (state.busy) return;
  state.busy = true;
  $('downloadAll').disabled = true;

  try {
    const filename = downloadPathOf(it);
    let res;

    if (it.kind === 'blob') {
      const frameId = it.frameId != null ? it.frameId : (state.frames[0] && state.frames[0].frameId);
      const conv = await chrome.tabs.sendMessage(
        state.tabId,
        { type: 'toDataUrl', url: it.url },
        frameId != null ? { frameId } : {}
      );
      if (!conv || !conv.ok) throw new Error(conv && conv.error ? conv.error : '無法讀取 blob 內容');
      res = await chrome.runtime.sendMessage({
        type: 'downloadData', dataUrl: conv.dataUrl, filename, url: it.url, mediaType: it.type
      });
    } else {
      res = await chrome.runtime.sendMessage({
        type: 'download', url: it.url, filename, mediaType: it.type
      });
    }

    if (!res || !res.ok) throw new Error(res && res.error ? res.error : '下載失敗');
    toast('開始下載：' + pathOf(it));
  } catch (e) {
    toast('下載失敗：' + (e && e.message ? e.message : e), true);
  } finally {
    state.busy = false;
    $('downloadAll').disabled = !state.view.length;
  }
}

async function downloadAll() {
  const list = state.view.slice();
  if (!list.length) return;
  toast(`開始下載 ${list.length} 個項目…`);
  for (const it of list) {
    await downloadItem(it);
    await new Promise((r) => setTimeout(r, 200));
  }
}

// ---------- 改檔名 ----------

function renderNameCell(card, it) {
  const nameEl = card.querySelector('.name');
  if (!nameEl) return;
  nameEl.innerHTML = `
    <span class="nametext" title="${escapeAttr(it.url)}">${escapeHtml(shorten(displayNameOf(it), 24))}</span>
    <button class="rename" data-act="rename" title="改檔名">✎</button>`;
  const p = card.querySelector('.path');
  if (p) {
    p.textContent = pathOf(it);
    p.title = pathOf(it);
  }
}

function startRename(card, it) {
  if (!card || card.classList.contains('editing')) return;
  const nameEl = card.querySelector('.name');
  if (!nameEl) return;

  const cur = displayNameOf(it);
  card.classList.add('editing');
  nameEl.innerHTML = `<input class="rename-input" type="text" maxlength="80" spellcheck="false" value="${escapeAttr(cur)}">`;
  const inp = nameEl.querySelector('input');
  inp.focus();
  inp.select();

  let done = false;
  const commit = (save) => {
    if (done) return;
    done = true;
    card.classList.remove('editing');
    if (save) {
      const v = cleanName(inp.value);
      if (v && v !== baseNameOf(it)) {
        it.customName = v;
        writeName(it.url, v);
      } else {
        delete it.customName;
        writeName(it.url, '');
      }
    }
    renderNameCell(card, it);
    if (save) toast('檔名：' + displayNameOf(it) + extOf(it) + '（已記住）');
  };

  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(true); }
    else if (e.key === 'Escape') { e.preventDefault(); commit(false); }
  });
  inp.addEventListener('blur', () => commit(true));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) {}
    document.body.removeChild(ta);
    return ok;
  }
}

// ---------- 事件 ----------

$('list').addEventListener('click', (ev) => {
  const card = ev.target.closest('.card');
  if (!card) return;
  const it = state.view[Number(card.dataset.idx)];
  if (!it) return;

  const btn = ev.target.closest('button[data-act]');
  if (btn) {
    const act = btn.dataset.act;
    if (act === 'dl') downloadItem(it);
    else if (act === 'rename') startRename(card, it);
    else if (act === 'open') chrome.runtime.sendMessage({ type: 'openInTab', url: it.url });
    else if (act === 'copy') {
      copyText(it.url).then((ok) => toast(ok ? '已複製連結' : '複製失敗', !ok));
    }
    return;
  }

  // 點縮圖也能改名
  if (ev.target.closest('.thumb')) startRename(card, it);
});

// 捲動到底自動載入更多（避免一次渲染數百張圖拖垮彈窗）
$('list').addEventListener('scroll', () => {
  const el = $('list');
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) appendBatch();
});

$('types').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-type]');
  if (!btn) return;
  state.type = btn.dataset.type;
  for (const b of $('types').querySelectorAll('button')) {
    b.classList.toggle('on', b === btn);
  }
  $('list').scrollTop = 0;
  render();
});

$('downloadAll').addEventListener('click', downloadAll);

$('copyAll').addEventListener('click', async () => {
  const list = state.view;
  if (!list.length) return toast('沒有可複製的連結', true);
  const ok = await copyText(list.map((x) => x.url).join('\n'));
  toast(ok ? `已複製 ${list.length} 個連結` : '複製失敗', !ok);
});

$('rescan').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'clear', tabId: state.tabId }).catch(() => {});
  await loadAll();
  toast('已重新掃描');
});

$('clear').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'clear', tabId: state.tabId }).catch(() => {});
  state.items = [];
  state.frames = [];
  render();
  toast('已清空本頁紀錄');
});

$('q').addEventListener('input', render);
$('sort').addEventListener('change', render);

loadAll().catch((e) => {
  $('list').innerHTML = '<div class="empty">載入失敗：' + escapeHtml(e && e.message ? e.message : e) + '</div>';
});

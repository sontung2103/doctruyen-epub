/* Đọc EPUB — ứng dụng chính */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

const THEMES = {
  light: { bg: '#ffffff', fg: '#1f2421', link: '#2f5d50' },
  sepia: { bg: '#f4ecd8', fg: '#5b4636', link: '#8a5a2b' },
  dark: { bg: '#22262a', fg: '#d8dadc', link: '#7cc4ad' },
  black: { bg: '#000000', fg: '#c8c8c8', link: '#7cc4ad' },
};
const HL = { yellow: '#ffe066', green: '#8ce99a', blue: '#74c0fc', pink: '#faa2c1' };

const DEFAULTS = { theme: 'light', flow: 'paginated', fontSize: 110, fontFamily: '', lineHeight: 1.6, pageWidth: 900, justify: true, twoPage: false, adFilter: true, adWords: '' };
const adWords = () => settings.adWords.split('\n');
const settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('settings') || '{}'));
const saveSettings = () => localStorage.setItem('settings', JSON.stringify(settings));

const state = { rec: null, book: null, rendition: null, loc: null, annotations: [], toc: [], sel: null, filter: 'all' };

/* ---------- Tiện ích ---------- */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600);
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function showView(id) { $$('.view').forEach(v => v.classList.toggle('active', v.id === id)); }
function applyAppTheme() {
  document.body.dataset.theme = settings.theme;
  document.body.classList.toggle('flow-scrolled', settings.flow === 'scrolled');
  document.documentElement.style.setProperty('--page-width', settings.pageWidth + 'px');
  document.querySelector('meta[name=theme-color]').content = THEMES[settings.theme].bg;
}

/* ================= THƯ VIỆN ================= */
const coverUrls = new Map();
async function renderLibrary() {
  let books = await DB.getBooks();
  const q = $('#libSearch').value.trim().toLowerCase();
  if (q) books = books.filter(b => (b.title + ' ' + b.author).toLowerCase().includes(q));
  const sort = $('#libSort').value;
  books.sort({
    recent: (a, b) => (b.lastRead || b.added) - (a.lastRead || a.added),
    added: (a, b) => b.added - a.added,
    title: (a, b) => a.title.localeCompare(b.title, 'vi'),
    author: (a, b) => (a.author || '').localeCompare(b.author || '', 'vi'),
  }[sort]);
  const grid = $('#bookGrid');
  grid.innerHTML = '';
  $('#emptyLib').style.display = books.length || q ? 'none' : 'block';
  for (const b of books) {
    if (b.cover && !coverUrls.has(b.id)) coverUrls.set(b.id, URL.createObjectURL(b.cover));
    const el = document.createElement('div');
    el.className = 'book'; el.tabIndex = 0;
    const pct = Math.round((b.percent || 0) * 100);
    el.innerHTML = `
      <div class="cover">${coverUrls.has(b.id) ? `<img src="${coverUrls.get(b.id)}" alt="">` : esc(b.title)}</div>
      <button class="del" title="Xóa khỏi thư viện">✕</button>
      <div class="t">${esc(b.title)}</div>
      <div class="a">${esc(b.author || 'Không rõ tác giả')}${b.lastRead ? ` · ${pct}%` : ''}</div>
      <div class="bar"><i style="width:${pct}%"></i></div>`;
    el.onclick = e => { if (!e.target.closest('.del')) openBook(b.id); };
    el.onkeydown = e => { if (e.key === 'Enter') openBook(b.id); };
    el.querySelector('.del').onclick = async () => {
      if (!confirm(`Xóa "${b.title}" cùng toàn bộ ghi chú của sách này?`)) return;
      await DB.deleteBook(b.id); renderLibrary(); toast('Đã xóa sách');
    };
    grid.appendChild(el);
  }
}

async function importFiles(files) {
  const list = [...files].filter(f => /\.epub$/i.test(f.name) || f.type === 'application/epub+zip');
  if (!list.length) { toast('Vui lòng chọn file .epub'); return; }
  const existing = await DB.getBooks();
  let ok = 0;
  for (const f of list) {
    toast(`Đang thêm: ${f.name}`);
    try {
      const buf = await f.arrayBuffer();
      const book = ePub(buf);
      await book.ready;
      const m = book.packaging.metadata || {};
      const title = (m.title || f.name.replace(/\.epub$/i, '')).trim();
      const author = (m.creator || '').trim();
      if (existing.some(b => b.title === title && b.author === author && b.size === f.size)) {
        toast(`"${title}" đã có trong thư viện`); book.destroy(); continue;
      }
      let cover = null;
      try {
        const url = await book.coverUrl();
        if (url) cover = await (await fetch(url)).blob();
      } catch {}
      book.destroy();
      await DB.addBook({ id: uid(), title, author, cover, size: f.size, added: Date.now(), lastRead: 0, percent: 0, cfi: null, locations: null }, buf);
      ok++;
    } catch (e) {
      console.error(e); toast(`Không đọc được file ${f.name}`);
    }
  }
  if (ok) toast(`Đã thêm ${ok} sách`);
  renderLibrary();
}

$('#fileInput').onchange = e => { importFiles(e.target.files); e.target.value = ''; };
$('#libSearch').oninput = debounce(renderLibrary, 200);
$('#libSort').onchange = () => { localStorage.setItem('libSort', $('#libSort').value); renderLibrary(); };
$('#libSort').value = localStorage.getItem('libSort') || 'recent';

let dragDepth = 0;
window.addEventListener('dragenter', e => { if ($('#library').classList.contains('active') && e.dataTransfer.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  if ($('#library').classList.contains('active') && e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
});

/* ================= TRÌNH ĐỌC ================= */
function readerCss() {
  const t = THEMES[settings.theme];
  const ff = settings.fontFamily;
  return `
    html, body { background: ${t.bg} !important; color: ${t.fg} !important; }
    body { font-size: ${settings.fontSize}% !important; line-height: ${settings.lineHeight} !important;
      ${ff ? `font-family: ${ff} !important;` : ''} -webkit-text-size-adjust: none; }
    body * { color: inherit !important; background-color: transparent !important; line-height: inherit !important;
      ${ff ? 'font-family: inherit !important;' : ''} }
    a, a * { color: ${t.link} !important; }
    p, li, blockquote { text-align: ${settings.justify ? 'justify' : 'start'} !important; }
    img, svg, video { max-width: 100% !important; height: auto; }
    ::selection { background: rgba(116,192,252,.45); }
  `;
}
function injectCss(contents) {
  const doc = contents.document;
  let st = doc.getElementById('ux-style');
  if (!st) { st = doc.createElement('style'); st.id = 'ux-style'; doc.head.appendChild(st); }
  st.textContent = readerCss();
}

async function openBook(id) {
  const rec = await DB.getBook(id);
  const buf = await DB.getFile(id);
  if (!rec || !buf) { toast('Không tìm thấy sách'); return; }
  closeBook();
  state.rec = rec;
  state.book = ePub(buf);
  showView('reader');
  $('#bookTitle').textContent = rec.title;
  $('#chapterTitle').textContent = '';
  $('#progressText').textContent = 'Đang mở…';
  $('#progress').disabled = true;
  await state.book.ready;
  state.toc = state.book.navigation ? state.book.navigation.toc : [];
  renderToc();
  state.annotations = await DB.getAnnotations(id);
  renderNotes();
  await createRendition(rec.cfi);
  setupLocations();
  rec.lastRead = Date.now(); DB.putBook(rec);
}

function closeBook() {
  TTS.stop();
  hideSelection();
  closePanels();
  if (state.rendition) { try { state.rendition.destroy(); } catch {} }
  if (state.book) { try { state.book.destroy(); } catch {} }
  Object.assign(state, { rec: null, book: null, rendition: null, loc: null, annotations: [], toc: [], sel: null });
  $('#viewer').innerHTML = '';
  $('#searchResults').innerHTML = ''; $('#searchStatus').textContent = ''; $('#searchInput').value = '';
}

async function createRendition(cfi) {
  if (state.rendition) { try { state.rendition.destroy(); } catch {} }
  $('#viewer').innerHTML = '';
  const scrolled = settings.flow === 'scrolled';
  const r = state.book.renderTo('viewer', {
    width: '100%', height: '100%',
    flow: scrolled ? 'scrolled' : 'paginated',
    manager: scrolled ? 'continuous' : 'default',
    spread: settings.twoPage ? 'auto' : 'none',
    minSpreadWidth: 900,
    allowScriptedContent: false,
  });
  state.rendition = r;

  r.hooks.content.register(contents => {
    if (settings.adFilter) AdFilter.clean(contents.document, adWords());
    injectCss(contents);
    const doc = contents.document;
    // Vuốt để lật trang
    let sx = 0, sy = 0;
    doc.addEventListener('touchstart', e => { sx = e.changedTouches[0].screenX; sy = e.changedTouches[0].screenY; }, { passive: true });
    doc.addEventListener('touchend', e => {
      if (settings.flow === 'scrolled') return;
      const dx = e.changedTouches[0].screenX - sx, dy = e.changedTouches[0].screenY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && doc.getSelection().isCollapsed) dx < 0 ? next() : prev();
    }, { passive: true });
    doc.addEventListener('selectionchange', () => { if (doc.getSelection().isCollapsed) setTimeout(() => { if (doc.getSelection().isCollapsed) hideSelection(); }, 200); });
  });
  r.on('keydown', onKey);
  r.on('relocated', onRelocated);
  r.on('selected', (cfiRange, contents) => { state.sel = { cfiRange, contents }; $('#selectionBar').hidden = false; });

  await r.display(cfi || undefined).catch(() => r.display());
  state.annotations.filter(a => a.type === 'highlight').forEach(addHighlightMark);
}

function addHighlightMark(a) {
  try {
    state.rendition.annotations.highlight(a.cfi, { id: a.id }, () => editAnnotation(a), 'hl', {
      fill: HL[a.color] || HL.yellow, 'fill-opacity': '0.4', 'mix-blend-mode': 'multiply',
    });
  } catch (e) { console.warn(e); }
}

function setupLocations() {
  const book = state.book, rec = state.rec;
  const done = () => {
    if (book !== state.book) return;
    $('#progress').disabled = false;
    if (state.loc) onRelocated(state.loc);
  };
  if (rec.locations) { book.locations.load(rec.locations); done(); return; }
  $('#progressText').textContent = 'Đang tính số trang…';
  book.locations.generate(1200).then(() => {
    if (book !== state.book) return;
    rec.locations = book.locations.save();
    DB.putBook(rec); done();
  });
}

function flatToc(items = state.toc, depth = 0, out = []) {
  for (const it of items) { out.push({ ...it, depth }); if (it.subitems && it.subitems.length) flatToc(it.subitems, depth + 1, out); }
  return out;
}
function chapterFor(href) {
  if (!href) return null;
  const base = href.split('#')[0];
  const flat = flatToc();
  return flat.find(t => t.href.split('#')[0] === base) || flat.find(t => base.endsWith(t.href.split('#')[0]) || t.href.split('#')[0].endsWith(base)) || null;
}

const saveProgress = debounce(() => { if (state.rec) DB.putBook(state.rec); }, 800);
function onRelocated(loc) {
  state.loc = loc;
  if (!loc || !loc.start) return;
  const rec = state.rec, book = state.book;
  rec.cfi = loc.start.cfi; rec.lastRead = Date.now();
  const ch = chapterFor(loc.start.href);
  $('#chapterTitle').textContent = ch ? ch.label.trim() : '';
  $$('#tocList a').forEach(a => a.classList.toggle('current', ch && a.dataset.href === ch.href));
  let text = '';
  const d = loc.start.displayed;
  if (settings.flow !== 'scrolled' && d && d.total) text = `Trang ${d.page}/${d.total} của chương`;
  if (book.locations.length()) {
    const p = loc.atEnd ? 1 : book.locations.percentageFromCfi(loc.start.cfi);
    rec.percent = p;
    $('#progress').value = Math.round(p * 1000);
    text += (text ? ' · ' : '') + Math.round(p * 100) + '%';
  }
  $('#progressText').textContent = text;
  $('#bookmarkBtn').classList.toggle('active', !!bookmarkHere());
  saveProgress();
}

function next() { state.rendition && state.rendition.next(); }
function prev() { state.rendition && state.rendition.prev(); }
function onKey(e) {
  if (!state.rendition || !$('#reader').classList.contains('active')) return;
  if (document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName)) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && settings.flow !== 'scrolled')) { e.preventDefault && e.preventDefault(); next(); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault && e.preventDefault(); prev(); }
  else if (e.key === 'Escape') closePanels();
}
document.addEventListener('keydown', onKey);
$('#nextBtn').onclick = next;
$('#prevBtn').onclick = prev;
$('#backBtn').onclick = () => { if (state.rec) DB.putBook(state.rec); closeBook(); showView('library'); renderLibrary(); };
$('#progress').onchange = e => {
  const cfi = state.book.locations.cfiFromPercentage(e.target.value / 1000);
  if (cfi) state.rendition.display(cfi);
  closePanels();
};

/* ---------- Panels ---------- */
function openPanel(id) {
  closePanels();
  $('#' + id).classList.add('open'); $('#scrim').classList.add('show');
  if (id === 'searchPanel') setTimeout(() => $('#searchInput').focus(), 200);
  if (id === 'tocPanel') { const c = $('#tocList a.current'); if (c) c.scrollIntoView({ block: 'center' }); }
}
function closePanels() { $$('.panel').forEach(p => p.classList.remove('open')); $('#scrim').classList.remove('show'); }
$$('[data-panel]').forEach(b => b.onclick = () => openPanel(b.dataset.panel));
$$('.panel .close').forEach(b => b.onclick = closePanels);
$('#scrim').onclick = closePanels;

/* ---------- Mục lục ---------- */
function renderToc() {
  const build = items => '<ul>' + items.map(it =>
    `<li><a href="#" data-href="${esc(it.href)}">${esc(it.label.trim())}</a>${it.subitems && it.subitems.length ? build(it.subitems) : ''}</li>`).join('') + '</ul>';
  $('#tocList').innerHTML = state.toc.length ? build(state.toc) : '<p class="muted">Sách không có mục lục.</p>';
}
$('#tocList').onclick = e => {
  const a = e.target.closest('a'); if (!a) return;
  e.preventDefault(); state.rendition.display(a.dataset.href); closePanels();
};

/* ---------- Tìm kiếm ---------- */
let searchToken = 0;
$('#searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim(); if (!q) return;
  const my = ++searchToken, book = state.book;
  const box = $('#searchResults'); box.innerHTML = '';
  let count = 0;
  const items = book.spine.spineItems;
  for (let i = 0; i < items.length; i++) {
    if (my !== searchToken || book !== state.book) return;
    $('#searchStatus').textContent = `Đang tìm… (${i + 1}/${items.length} phần)`;
    const item = items[i];
    try {
      await item.load(book.load.bind(book));
      const res = item.find(q);
      item.unload();
      const ch = chapterFor(item.href);
      for (const r of res) {
        if (count >= 300) break;
        if (settings.adFilter && AdFilter.isAd(r.excerpt.trim(), adWords())) continue;
        count++;
        const div = document.createElement('div'); div.className = 'result';
        const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        div.innerHTML = `<div class="ch">${esc(ch ? ch.label.trim() : '')}</div>` + esc(r.excerpt).replace(re, m => `<mark>${m}</mark>`);
        div.onclick = () => {
          state.rendition.display(r.cfi).then(() => {
            try { state.rendition.annotations.remove(state.lastSearchCfi, 'highlight'); } catch {}
            state.lastSearchCfi = r.cfi;
            state.rendition.annotations.highlight(r.cfi, {}, null, 'search', { fill: '#ff922b', 'fill-opacity': '0.45' });
            setTimeout(() => { try { state.rendition.annotations.remove(r.cfi, 'highlight'); } catch {} }, 4000);
          });
          if (window.innerWidth < 800) closePanels();
        };
        box.appendChild(div);
      }
    } catch (err) { console.warn(err); }
    if (count >= 300) break;
  }
  $('#searchStatus').textContent = count ? `Tìm thấy ${count}${count >= 300 ? '+' : ''} kết quả` : 'Không tìm thấy kết quả nào';
};

/* ---------- Tô sáng & ghi chú ---------- */
function hideSelection() { $('#selectionBar').hidden = true; state.sel = null; }
function clearDocSelection() { try { state.sel.contents.window.getSelection().removeAllRanges(); } catch {} }

async function rangeText(cfi) {
  try { const r = await state.book.getRange(cfi); return r ? r.toString().replace(/\s+/g, ' ').trim() : ''; } catch { return ''; }
}
async function createHighlight(color, withNote) {
  if (!state.sel) return;
  const { cfiRange } = state.sel;
  const text = await rangeText(cfiRange);
  const ch = chapterFor(state.loc && state.loc.start.href);
  const a = { id: uid(), bookId: state.rec.id, type: 'highlight', cfi: cfiRange, text, color, note: '', chapter: ch ? ch.label.trim() : '', created: Date.now() };
  clearDocSelection(); hideSelection();
  if (withNote) { const note = await askNote(text, ''); if (note === null) return; a.note = note; }
  state.annotations.push(a);
  await DB.putAnnotation(a);
  addHighlightMark(a);
  renderNotes();
  toast(withNote ? 'Đã lưu ghi chú' : 'Đã tô sáng');
}
$$('#selectionBar .swatch').forEach(b => b.onclick = () => createHighlight(b.dataset.color, false));
$('#selNote').onclick = () => createHighlight('yellow', true);
$('#selCopy').onclick = async () => {
  const t = await rangeText(state.sel.cfiRange);
  try { await navigator.clipboard.writeText(t); toast('Đã chép'); } catch { toast('Không chép được'); }
  clearDocSelection(); hideSelection();
};
$('#selSpeak').onclick = () => {
  const { cfiRange, contents } = state.sel;
  clearDocSelection(); hideSelection();
  showTtsBar(true);
  TTS.start({ cfi: cfiRange, contents });
};
$('#selClose').onclick = () => { clearDocSelection(); hideSelection(); };

function askNote(quote, text) {
  return new Promise(res => {
    const d = $('#noteDialog');
    $('#noteQuote').textContent = quote || '';
    $('#noteQuote').style.display = quote ? '' : 'none';
    $('#noteText').value = text || '';
    d.returnValue = '';
    d.onclose = () => res(d.returnValue === 'ok' ? $('#noteText').value.trim() : null);
    d.showModal();
    $('#noteText').focus();
  });
}
async function editAnnotation(a) {
  const note = await askNote(a.text, a.note);
  if (note === null) return;
  a.note = note; await DB.putAnnotation(a); renderNotes(); toast('Đã cập nhật ghi chú');
}
async function deleteAnnotation(a) {
  if (!confirm('Xóa mục này?')) return;
  await DB.deleteAnnotation(a.id);
  state.annotations = state.annotations.filter(x => x.id !== a.id);
  if (a.type === 'highlight') { try { state.rendition.annotations.remove(a.cfi, 'highlight'); } catch {} }
  renderNotes(); onRelocated(state.loc);
}

function cfiSort(list) { const C = new ePub.CFI(); return list.slice().sort((a, b) => { try { return C.compare(a.cfi, b.cfi); } catch { return 0; } }); }
function renderNotes() {
  const box = $('#notesList'); box.innerHTML = '';
  const list = cfiSort(state.annotations.filter(a => state.filter === 'all' || a.type === state.filter));
  if (!list.length) { box.innerHTML = '<p class="muted">Chưa có mục nào. Bôi đen chữ trong sách để tô sáng/ghi chú, hoặc bấm 🔖 để đánh dấu trang.</p>'; return; }
  for (const a of list) {
    const div = document.createElement('div'); div.className = 'note';
    div.style.setProperty('--hl', HL[a.color] || '#adb5bd');
    div.innerHTML = `<div class="ch">${a.type === 'bookmark' ? '🔖 ' : ''}${esc(a.chapter || '')} · ${new Date(a.created).toLocaleDateString('vi-VN')}</div>
      <div class="quote">${esc((a.text || '').slice(0, 300))}</div>
      ${a.note ? `<div class="txt">${esc(a.note)}</div>` : ''}
      <div class="acts">${a.type === 'highlight' ? '<button class="icon small edit" title="Sửa ghi chú">✎</button>' : ''}<button class="icon small rm" title="Xóa">🗑</button></div>`;
    div.onclick = e => {
      if (e.target.closest('.edit')) return editAnnotation(a);
      if (e.target.closest('.rm')) return deleteAnnotation(a);
      state.rendition.display(a.cfi); if (window.innerWidth < 800) closePanels();
    };
    box.appendChild(div);
  }
}
$$('#notesPanel .tab').forEach(t => t.onclick = () => {
  $$('#notesPanel .tab').forEach(x => x.classList.toggle('active', x === t));
  state.filter = t.dataset.filter; renderNotes();
});
$('#exportNotes').onclick = () => {
  const list = cfiSort(state.annotations);
  if (!list.length) { toast('Chưa có ghi chú để xuất'); return; }
  let out = `${state.rec.title}${state.rec.author ? ' — ' + state.rec.author : ''}\nXuất ngày ${new Date().toLocaleString('vi-VN')}\n\n`;
  for (const a of list) {
    out += `[${a.type === 'bookmark' ? 'Đánh dấu' : 'Tô sáng'}] ${a.chapter || ''}\n“${a.text}”\n${a.note ? 'Ghi chú: ' + a.note + '\n' : ''}\n`;
  }
  const url = URL.createObjectURL(new Blob([out], { type: 'text/plain;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: `Ghi chu - ${state.rec.title}.txt` });
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
};

/* ---------- Đánh dấu trang ---------- */
function bookmarkHere() {
  const loc = state.loc; if (!loc || !loc.start) return null;
  const C = new ePub.CFI();
  return state.annotations.find(a => {
    if (a.type !== 'bookmark') return false;
    try { return C.compare(a.cfi, loc.start.cfi) >= 0 && C.compare(a.cfi, loc.end.cfi) <= 0; } catch { return false; }
  });
}
$('#bookmarkBtn').onclick = async () => {
  const ex = bookmarkHere();
  if (ex) {
    await DB.deleteAnnotation(ex.id);
    state.annotations = state.annotations.filter(a => a.id !== ex.id);
    toast('Đã bỏ đánh dấu trang');
  } else {
    const loc = state.loc;
    let text = '';
    try {
      const r = await state.book.getRange(loc.start.cfi);
      const n = r.startContainer;
      text = (n.nodeType === 3 ? n.nodeValue.slice(r.startOffset) : n.textContent).replace(/\s+/g, ' ').trim().slice(0, 140);
    } catch {}
    const ch = chapterFor(loc.start.href);
    const a = { id: uid(), bookId: state.rec.id, type: 'bookmark', cfi: loc.start.cfi, text: text || $('#progressText').textContent, chapter: ch ? ch.label.trim() : '', created: Date.now() };
    state.annotations.push(a); await DB.putAnnotation(a);
    toast('Đã đánh dấu trang');
  }
  renderNotes(); onRelocated(state.loc);
};

/* ---------- Cài đặt hiển thị ---------- */
function syncSettingsUI() {
  $$('[data-theme-set]').forEach(b => b.classList.toggle('sel', b.dataset.themeSet === settings.theme));
  $$('[data-flow]').forEach(b => b.classList.toggle('sel', b.dataset.flow === settings.flow));
  $('#fontSize').value = settings.fontSize; $('#fontSizeVal').textContent = settings.fontSize + '%';
  $('#fontFamily').value = settings.fontFamily;
  $('#lineHeight').value = settings.lineHeight; $('#lineHeightVal').textContent = (+settings.lineHeight).toFixed(1);
  $('#pageWidth').value = settings.pageWidth; $('#pageWidthVal').textContent = settings.pageWidth + 'px';
  $('#justify').checked = settings.justify; $('#twoPage').checked = settings.twoPage;
  $('#adFilter').checked = settings.adFilter; $('#adWords').value = settings.adWords;
}
// Áp dụng kiểu chữ vào các chương đang hiển thị rồi giữ nguyên vị trí đọc
const relayout = debounce(async () => {
  if (!state.rendition) return;
  const cfi = state.loc && state.loc.start.cfi;
  state.rendition.getContents().forEach(injectCss);
  state.rendition.resize();
  if (cfi) await state.rendition.display(cfi);
  TTS.resync();
}, 250);
async function rebuild() {
  if (!state.rendition) return;
  const cfi = state.loc && state.loc.start.cfi;
  await createRendition(cfi);
  TTS.resync();
}
function change(key, val, mode = 'relayout') {
  settings[key] = val; saveSettings(); applyAppTheme(); syncSettingsUI();
  if (mode === 'rebuild') rebuild(); else relayout();
}
$$('[data-theme-set]').forEach(b => b.onclick = () => change('theme', b.dataset.themeSet));
$$('[data-flow]').forEach(b => b.onclick = () => { if (settings.flow !== b.dataset.flow) change('flow', b.dataset.flow, 'rebuild'); });
$('#fontSize').oninput = e => change('fontSize', +e.target.value);
$('#fontDec').onclick = () => change('fontSize', Math.max(70, settings.fontSize - 10));
$('#fontInc').onclick = () => change('fontSize', Math.min(220, settings.fontSize + 10));
$('#fontFamily').onchange = e => change('fontFamily', e.target.value);
$('#lineHeight').oninput = e => change('lineHeight', +e.target.value);
$('#pageWidth').oninput = e => change('pageWidth', +e.target.value);
$('#justify').onchange = e => change('justify', e.target.checked);
$('#twoPage').onchange = e => change('twoPage', e.target.checked, 'rebuild');
$('#adFilter').onchange = e => change('adFilter', e.target.checked, 'rebuild');
$('#adWords').onchange = e => change('adWords', e.target.value, 'rebuild');

/* ---------- Đọc to ---------- */
function showTtsBar(show) { $('#ttsBar').hidden = !show; $('#ttsBtn').classList.toggle('active', show); }
function fillVoices() {
  const vs = TTS.getVoices(), sel = $('#ttsVoice');
  sel.innerHTML = '<option value="online">🌐 Giọng trực tuyến (cần mạng)</option>' +
    vs.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  sel.value = TTS.voiceURI;
  return vs;
}
TTS.init({
  rendition: () => state.rendition,
  book: () => state.book,
  flow: () => settings.flow,
  toast,
  meta: () => ({
    title: state.rec && state.rec.title,
    chapter: $('#chapterTitle').textContent,
    cover: state.rec && state.rec.cover ? (coverUrls.get(state.rec.id) || (coverUrls.set(state.rec.id, URL.createObjectURL(state.rec.cover)), coverUrls.get(state.rec.id))) : null,
  }),
  onState: () => { $('#ttsPlay').textContent = TTS.playing && !TTS.paused ? '⏸' : '▶'; },
  onTimer: ms => {
    $('#ttsTimerLeft').textContent = ms > 0 ? `còn ${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}` : '';
    if (ms === 0) $('#ttsTimer').value = '0';
  },
});
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = fillVoices;
let warnedVoice = false;
$('#ttsBtn').onclick = () => {
  if (!TTS.supported) { toast('Trình duyệt này không hỗ trợ đọc to'); return; }
  if (!$('#ttsBar').hidden) { TTS.stop(); showTtsBar(false); return; }
  const vs = fillVoices();
  if (!warnedVoice && !vs.some(v => /^vi/i.test(v.lang))) {
    warnedVoice = true;
    toast('Máy chưa có giọng tiếng Việt — đang dùng giọng trực tuyến (cần mạng)');
  }
  $('#ttsRate').value = String(TTS.rate);
  showTtsBar(true);
  TTS.start();
};
$('#ttsPlay').onclick = () => TTS.toggle();
$('#ttsStop').onclick = () => { TTS.stop(); showTtsBar(false); };
$('#ttsPrev').onclick = () => TTS.skip(-1);
$('#ttsNext').onclick = () => TTS.skip(1);
$('#ttsRate').onchange = e => TTS.setRate(+e.target.value);
$('#ttsVoice').onchange = e => TTS.setVoice(e.target.value);
$('#ttsTimer').onchange = e => TTS.setTimer(e.target.value);

/* ================= PWA ================= */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('#installBtn').hidden = false; });
$('#installBtn').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('#installBtn').hidden = true; };
window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; toast('Đã cài ứng dụng'); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(console.warn);

// Mở file EPUB trực tiếp từ hệ điều hành (khi đã cài PWA)
if ('launchQueue' in window) {
  launchQueue.setConsumer(async p => {
    if (!p.files || !p.files.length) return;
    const files = await Promise.all(p.files.map(h => h.getFile()));
    await importFiles(files);
  });
}
window.addEventListener('beforeunload', () => { if (state.rec) DB.putBook(state.rec); });

/* Khởi động */
applyAppTheme(); syncSettingsUI(); renderLibrary();
if (typeof ePub === 'undefined') toast('Không tải được thư viện đọc EPUB — hãy kết nối mạng ở lần mở đầu tiên');
navigator.storage && navigator.storage.persist && navigator.storage.persist();

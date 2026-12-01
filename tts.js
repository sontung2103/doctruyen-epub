// Đọc to (Text-to-Speech) bằng Web Speech API, tô sáng câu đang đọc và tự lật trang
const TTS = (() => {
  const synth = window.speechSynthesis;
  let app = null;
  let sentences = [], idx = 0, sectionIndex = -1, contents = null;
  let playing = false, paused = false, token = 0, lastCfi = null;
  let rate = parseFloat(localStorage.getItem('ttsRate')) || 1;
  let voiceURI = localStorage.getItem('ttsVoice') || '';
  let timerEnd = 0, timerTick = null, stopAtChapterEnd = false;

  const supported = true;
  // Giọng trực tuyến: phát file âm thanh từ dịch vụ đọc của Google Dịch (cần mạng)
  const ONLINE = 'online';
  const PREFETCH = 5;            // số câu tải trước
  const pool = new Map();        // url -> Audio đã tải trước
  let current = null;            // Audio đang phát
  let onlineDown = false;        // giọng trực tuyến đang lỗi → tạm dùng giọng trên máy
  let waitingNet = false;        // đang chờ có mạng lại để đọc tiếp
  const onlineUrl = t => 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=vi&q=' + encodeURIComponent(t);
  const hasViVoice = () => !!synth && synth.getVoices().some(v => /^vi/i.test(v.lang));
  const wantOnline = () => voiceURI === ONLINE || !synth || (!voiceURI && !hasViVoice()) ||
    (voiceURI && voiceURI !== ONLINE && !synth.getVoices().some(v => v.voiceURI === voiceURI) && !hasViVoice());
  const useOnline = () => wantOnline() && !(onlineDown && hasViVoice());

  function getAudio(url, fresh) {
    let a = pool.get(url);
    if (!a || fresh) { a = new Audio(); a.preload = 'auto'; a.src = url; pool.set(url, a); }
    return a;
  }
  // Tải trước vài câu phía sau, bỏ các câu đã qua
  function prefetch() {
    const want = new Set();
    for (let j = idx; j < Math.min(sentences.length, idx + PREFETCH); j++) chunk(sentences[j].text).forEach(p => want.add(onlineUrl(p)));
    want.forEach(u => getAudio(u));
    for (const [u, a] of pool) if (!want.has(u) && a !== current) { a.removeAttribute('src'); pool.delete(u); }
  }
  // Phát một đoạn, tự thử lại tối đa 3 lần khi lỗi mạng
  async function playUrl(url, my) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (my !== token) return 'cancel';
      const a = getAudio(url, attempt > 0);
      current = a; a.playbackRate = rate; a.preservesPitch = true;
      try { a.currentTime = 0; } catch {}
      const r = await new Promise(res => {
        let dog;
        // Không có tiến triển trong 8 giây (mạng treo) → coi như lỗi
        const kick = () => { clearTimeout(dog); dog = setTimeout(() => { if (my === token) { a.pause(); done('fail'); } }, 8000); };
        const done = v => { clearTimeout(dog); a.ontimeupdate = a.onended = a.onerror = null; res(v); };
        a.ontimeupdate = kick; kick();
        a.onended = () => done('ok'); a.onerror = () => done('fail');
        a.play().catch(err => done(err && err.name === 'NotAllowedError' ? 'blocked' : 'fail'));
      });
      if (r === 'ok' || r === 'blocked') return r;
      if (my !== token) return 'cancel';
      await new Promise(res => setTimeout(res, 800 * (attempt + 1)));
    }
    return 'fail';
  }

  // Âm thanh im lặng chạy nền để điện thoại không ngắt khi tắt màn hình
  let keep = null;
  function silentUrl() {
    const n = 8000, b = new ArrayBuffer(44 + n), v = new DataView(b);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    w(36, 'data'); v.setUint32(40, n, true);
    for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
    return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
  }
  function keepAlive(on) {
    if (on) {
      if (!keep) { keep = new Audio(silentUrl()); keep.loop = true; keep.volume = 0.01; }
      keep.play().catch(() => {});
    } else if (keep) keep.pause();
  }

  // Nút điều khiển trên màn hình khóa / thanh thông báo
  function media() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const m = (app.meta && app.meta()) || {};
    try {
      ms.metadata = playing ? new MediaMetadata({
        title: m.chapter || m.title || 'Đọc EPUB', artist: m.title || '', album: 'Đọc EPUB',
        artwork: m.cover ? [{ src: m.cover, sizes: '512x512' }] : [{ src: 'icon.svg', sizes: '512x512', type: 'image/svg+xml' }],
      }) : null;
      ms.playbackState = playing ? (paused ? 'paused' : 'playing') : 'none';
    } catch {}
  }
  function setupMedia() {
    if (!('mediaSession' in navigator)) return;
    const h = (n, f) => { try { navigator.mediaSession.setActionHandler(n, f); } catch {} };
    h('play', () => { waitingNet = false; playing ? resume() : start(); });
    h('pause', () => { waitingNet = false; pause(); });
    h('stop', () => stop());
    h('nexttrack', () => skip(1));
    h('previoustrack', () => skip(-1));
    h('seekforward', () => skip(3));
    h('seekbackward', () => skip(-3));
  }
  function notify() { app.onState(); media(); }
  // Chia câu dài thành các đoạn ≤ 180 ký tự (giới hạn của dịch vụ)
  function chunk(text) {
    const out = []; let rest = text;
    while (rest.length > 180) {
      let cut = Math.max(rest.lastIndexOf(',', 180), rest.lastIndexOf(':', 180), rest.lastIndexOf(' ', 180));
      if (cut < 60) cut = 180;
      out.push(rest.slice(0, cut + 1).trim()); rest = rest.slice(cut + 1);
    }
    if (rest.trim()) out.push(rest.trim());
    return out;
  }
  function cancelAll() { if (synth) synth.cancel(); if (current) current.pause(); }
  const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|TD|TH|DT|DD|PRE|FIGCAPTION|SECTION|ARTICLE|ASIDE|BODY|TR|TABLE)$/;
  const SENT = /[^.!?…;。！？]+(?:[.!?…;。！？]+["'”’»)\]]*|$)\s*/g;

  function getVoices() {
    const vs = synth ? synth.getVoices() : [];
    return vs.slice().sort((a, b) => (/^vi/i.test(b.lang) - /^vi/i.test(a.lang)) || a.name.localeCompare(b.name));
  }
  function pickVoice() {
    const vs = getVoices();
    return vs.find(v => v.voiceURI === voiceURI) || vs.find(v => /^vi/i.test(v.lang)) || null;
  }

  // Tách văn bản trong một chương thành các câu kèm Range
  function collect(c) {
    const d = c.document;
    const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT, {
      acceptNode: n => n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    });
    const groups = []; let cur = null;
    for (let n; (n = walker.nextNode());) {
      if (n.parentElement.closest('script,style,rt,rp')) continue;
      let b = n.parentElement;
      while (b && !BLOCK.test(b.tagName)) b = b.parentElement;
      if (!cur || cur.block !== b) { cur = { block: b, nodes: [], text: '' }; groups.push(cur); }
      cur.nodes.push({ node: n, start: cur.text.length });
      cur.text += n.nodeValue;
    }
    const out = [];
    for (const g of groups) {
      SENT.lastIndex = 0; let m;
      while ((m = SENT.exec(g.text))) {
        const txt = m[0].replace(/\s+/g, ' ').trim();
        if (!txt || !/[\p{L}\p{N}]/u.test(txt)) continue;
        const r = d.createRange();
        setPoint(r, 'setStart', g, m.index);
        setPoint(r, 'setEnd', g, m.index + m[0].length);
        out.push({ text: txt, range: r });
      }
    }
    return out;
  }
  function setPoint(r, fn, g, off) {
    for (let i = g.nodes.length - 1; i >= 0; i--) {
      const it = g.nodes[i];
      if (off >= it.start) { r[fn](it.node, Math.min(off - it.start, it.node.nodeValue.length)); return; }
    }
  }

  function contentsFor(index) {
    const cs = app.rendition().getContents();
    return cs.find(c => c.sectionIndex === index) || cs[0];
  }
  function load(c) {
    contents = c; sectionIndex = c ? c.sectionIndex : -1;
    sentences = c ? collect(c) : [];
    injectStyle(c);
  }
  function injectStyle(c) {
    if (!c || c.document.getElementById('tts-style')) return;
    const st = c.document.createElement('style');
    st.id = 'tts-style';
    st.textContent = '::highlight(tts){background-color:rgba(255,196,0,.45);}';
    c.document.head.appendChild(st);
  }
  function findIndex(cfi) {
    if (!cfi || !contents) return 0;
    try {
      const r = contents.range(cfi);
      if (!r) return 0;
      const i = sentences.findIndex(s => s.range.comparePoint(r.startContainer, r.startOffset) !== 1);
      return i < 0 ? sentences.length : i;
    } catch { return 0; }
  }

  function highlight(range) {
    const win = range.startContainer.ownerDocument.defaultView;
    if (win && win.CSS && win.CSS.highlights && win.Highlight) win.CSS.highlights.set('tts', new win.Highlight(range));
  }
  function clearHighlight() {
    try {
      app.rendition().getContents().forEach(c => c.window.CSS && c.window.CSS.highlights && c.window.CSS.highlights.delete('tts'));
    } catch {}
  }
  function follow(s) {
    const r = app.rendition();
    if (app.flow() === 'scrolled') {
      const el = s.range.startContainer.parentElement;
      const fr = el.ownerDocument.defaultView.frameElement;
      const top = fr.getBoundingClientRect().top + s.range.getBoundingClientRect().top;
      if (top < 80 || top > window.innerHeight - 160) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    const loc = r.currentLocation();
    if (!loc || !loc.start) return;
    const C = new ePub.CFI();
    if (loc.start.index !== sectionIndex || C.compare(s.cfi, loc.end.cfi) > 0 || C.compare(s.cfi, loc.start.cfi) < 0) {
      r.display(s.cfi);
    }
  }

  function speak() {
    if (!playing || paused) return;
    if (idx >= sentences.length) return nextSection();
    const s = sentences[idx];
    try { s.cfi = s.cfi || contents.cfiFromRange(s.range); } catch {}
    lastCfi = s.cfi;
    const my = ++token;
    try { highlight(s.range); } catch {}
    try { if (s.cfi) follow(s); } catch {}
    if (useOnline()) return speakOnline(s, my);
    speakLocal(chunk(s.text), 0, my);
  }

  // Đọc bằng giọng trên máy. Chống các lỗi khiến trình duyệt "im lặng":
  //  - giữ tham chiếu utterance (tránh bị thu gom bộ nhớ → không bao giờ báo onend)
  //  - chia câu dài (Chrome tự ngắt sau ~15 giây)
  //  - canh giờ: quá lâu không báo xong thì tự đọc tiếp
  let utter = null, localDog = null;
  function speakLocal(parts, k, my) {
    clearTimeout(localDog);
    if (my !== token || !playing || paused) return;
    if (k >= parts.length) { idx++; return speak(); }
    const u = new SpeechSynthesisUtterance(parts[k]);
    utter = u;
    const v = pickVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'vi-VN';
    u.rate = rate;
    let finished = false;
    const next = () => { if (finished) return; finished = true; clearTimeout(localDog); if (my === token) setTimeout(() => speakLocal(parts, k + 1, my), 30); };
    u.onend = next;
    u.onerror = e => { if (e.error === 'interrupted' || e.error === 'canceled') { if (my === token && playing && !paused) next(); return; } next(); };
    // Thời gian tối đa hợp lý cho đoạn này; quá thời gian mà máy không còn nói → đi tiếp
    const limit = (parts[k].length * 120 / rate) + 6000;
    let extra = 0;
    const watch = () => {
      localDog = setTimeout(() => {
        if (finished || my !== token) return;
        if (synth.speaking && !synth.paused && extra++ < 2) return watch(); // có thể vẫn đang nói, chờ thêm chút
        synth.cancel(); next();
      }, limit);
    };
    if (synth.paused) synth.resume();
    synth.speak(u);
    watch();
  }

  async function speakOnline(s, my) {
    prefetch();
    for (const p of chunk(s.text)) {
      const r = await playUrl(onlineUrl(p), my);
      if (r === 'cancel') return;
      if (r === 'blocked') { pause(); app.toast('Bấm ▶ để tiếp tục đọc'); return; }
      if (r === 'fail') return onlineFailed(my);
    }
    if (my !== token || !playing || paused) return;
    idx++; speak();
  }
  function onlineFailed(my) {
    if (my !== token) return;
    if (hasViVoice()) {
      onlineDown = true;
      app.toast('Mạng chập chờn — tạm chuyển sang giọng trên máy');
      speak(); return;
    }
    pause(); waitingNet = true;
    app.toast('Mất kết nối — sẽ tự đọc tiếp khi có mạng');
    const again = () => {
      window.removeEventListener('online', again); clearInterval(poll);
      if (waitingNet && playing && paused) { waitingNet = false; resume(); }
    };
    window.addEventListener('online', again);
    const poll = setInterval(() => { if (!waitingNet) clearInterval(poll); else if (navigator.onLine) again(); }, 15000);
  }

  async function nextSection() {
    if (stopAtChapterEnd) { stop(); app.toast('Đã dừng đọc: hết chương'); return; }
    const book = app.book();
    let next = book.spine.get(sectionIndex + 1);
    while (next && next.linear === false) next = book.spine.get(next.index + 1);
    if (!next) { stop(); app.toast('Đã đọc hết sách'); return; }
    const my = ++token;
    try { await app.rendition().display(next.href); } catch (e) { console.warn(e); }
    if (my !== token || !playing) return;
    let c = contentsFor(next.index);
    // Chương mới chưa dựng xong → chờ thêm một chút
    for (let t = 0; t < 20 && (!c || c.sectionIndex !== next.index); t++) {
      await new Promise(r => setTimeout(r, 150));
      if (my !== token || !playing) return;
      c = contentsFor(next.index);
    }
    if (!c || c.sectionIndex !== next.index) { sectionIndex = next.index; sentences = []; idx = 0; return speak(); }
    load(c);
    idx = 0;
    onlineDown = false; // sang chương mới thì thử lại giọng trực tuyến
    setTimeout(media, 500);
    speak();
  }

  function start(opts = {}) {
    if (!supported) { app.toast('Trình duyệt không hỗ trợ đọc to'); return; }
    token++; cancelAll(); clearHighlight();
    const r = app.rendition();
    const loc = r.currentLocation();
    const c = opts.contents || contentsFor(loc && loc.start ? loc.start.index : 0);
    load(c);
    idx = findIndex(opts.cfi || (loc && loc.start && loc.start.cfi));
    playing = true; paused = false; onlineDown = false; waitingNet = false;
    keepAlive(true); notify();
    speak();
  }
  function stop() {
    playing = false; paused = false; waitingNet = false; token++;
    cancelAll(); keepAlive(false);
    clearHighlight();
    setTimer(0);
    notify();
  }
  function pause() { if (!playing) return; paused = true; token++; cancelAll(); keepAlive(false); notify(); }
  function resume() { if (!playing) return; paused = false; keepAlive(true); notify(); speak(); }
  function toggle() { waitingNet = false; if (!playing) start(); else if (paused) resume(); else pause(); }
  function skip(d) {
    if (!playing) return;
    token++; cancelAll();
    idx = Math.max(0, Math.min(sentences.length, idx + d));
    if (!paused) speak();
  }
  // Gọi khi chương bị dựng lại (đổi cỡ chữ, kiểu đọc…) để đọc tiếp đúng chỗ
  function resync() {
    if (!playing) return;
    const wasPaused = paused, cfi = lastCfi;
    start({ cfi });
    if (wasPaused) pause();
  }

  function setRate(v) { rate = v; localStorage.setItem('ttsRate', v); if (playing && !paused) skip(0); }
  function setVoice(uri) { voiceURI = uri; localStorage.setItem('ttsVoice', uri); if (playing && !paused) skip(0); }
  function setTimer(val) {
    clearInterval(timerTick); timerTick = null; timerEnd = 0; stopAtChapterEnd = false;
    if (val === 'chapter') stopAtChapterEnd = true;
    else if (+val > 0) {
      timerEnd = Date.now() + val * 60000;
      timerTick = setInterval(() => {
        if (Date.now() >= timerEnd) { stop(); app.toast('Hết giờ hẹn — đã dừng đọc'); }
        app.onTimer(Math.max(0, timerEnd - Date.now()));
      }, 1000);
    }
    app.onTimer(timerEnd ? timerEnd - Date.now() : (stopAtChapterEnd ? -1 : 0));
  }

  return {
    supported, init: a => { app = a; setupMedia(); }, getVoices, start, stop, toggle, skip, resync,
    setRate, setVoice, setTimer,
    get rate() { return rate; }, get voiceURI() { return useOnline() ? ONLINE : ((pickVoice() || {}).voiceURI || ''); },
    get playing() { return playing; }, get paused() { return paused; },
  };
})();

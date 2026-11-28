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
  const audio = new Audio(); audio.preservesPitch = true;
  const preload = new Audio(); preload.preload = 'auto';
  const onlineUrl = t => 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=vi&q=' + encodeURIComponent(t);
  const hasViVoice = () => !!synth && synth.getVoices().some(v => /^vi/i.test(v.lang));
  const useOnline = () => voiceURI === ONLINE || !synth || (!voiceURI && !hasViVoice()) ||
    (voiceURI && voiceURI !== ONLINE && !synth.getVoices().some(v => v.voiceURI === voiceURI) && !hasViVoice());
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
  function cancelAll() { if (synth) synth.cancel(); audio.pause(); }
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
    highlight(s.range);
    if (s.cfi) follow(s);
    if (useOnline()) return speakOnline(s, my);
    const u = new SpeechSynthesisUtterance(s.text);
    const v = pickVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'vi-VN';
    u.rate = rate;
    u.onend = () => { if (my !== token || !playing || paused) return; idx++; speak(); };
    u.onerror = e => {
      if (my !== token || e.error === 'interrupted' || e.error === 'canceled') return;
      idx++; setTimeout(speak, 50);
    };
    synth.speak(u);
  }

  async function speakOnline(s, my) {
    const parts = chunk(s.text);
    try {
      for (let i = 0; i < parts.length; i++) {
        if (my !== token) return;
        audio.src = onlineUrl(parts[i]);
        audio.playbackRate = rate;
        // Tải trước đoạn kế tiếp để đọc liền mạch
        const nx = parts[i + 1] || (sentences[idx + 1] && chunk(sentences[idx + 1].text)[0]);
        if (nx) preload.src = onlineUrl(nx);
        await new Promise((res, rej) => {
          audio.onended = res; audio.onerror = () => rej(new Error('audio'));
          audio.play().catch(rej);
        });
      }
    } catch (e) {
      if (my !== token) return;
      stop();
      app.toast(navigator.onLine ? 'Không phát được giọng trực tuyến, hãy thử lại sau' : 'Giọng trực tuyến cần có mạng');
      return;
    }
    if (my !== token || !playing || paused) return;
    idx++; speak();
  }

  async function nextSection() {
    if (stopAtChapterEnd) { stop(); app.toast('Đã dừng đọc: hết chương'); return; }
    const book = app.book();
    let next = book.spine.get(sectionIndex + 1);
    while (next && next.linear === false) next = book.spine.get(next.index + 1);
    if (!next) { stop(); app.toast('Đã đọc hết sách'); return; }
    const my = ++token;
    await app.rendition().display(next.href);
    if (my !== token || !playing) return;
    load(contentsFor(next.index));
    idx = 0;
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
    playing = true; paused = false;
    app.onState();
    speak();
  }
  function stop() {
    playing = false; paused = false; token++;
    cancelAll();
    clearHighlight();
    setTimer(0);
    app.onState();
  }
  function pause() { if (!playing) return; paused = true; token++; cancelAll(); app.onState(); }
  function resume() { if (!playing) return; paused = false; app.onState(); speak(); }
  function toggle() { if (!playing) start(); else if (paused) resume(); else pause(); }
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
    supported, init: a => { app = a; }, getVoices, start, stop, toggle, skip, resync,
    setRate, setVoice, setTimer,
    get rate() { return rate; }, get voiceURI() { return useOnline() ? ONLINE : ((pickVoice() || {}).voiceURI || ''); },
    get playing() { return playing; }, get paused() { return paused; },
  };
})();

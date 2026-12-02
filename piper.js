// Giọng đọc AI ngoại tuyến (Piper) chạy ngay trong trình duyệt.
// Tải mô hình giọng 1 lần, lưu vào bộ nhớ của trình duyệt (OPFS), sau đó đọc không cần mạng.
const Piper = (() => {
  const HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/vi/vi_VN/';
  const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
  const PH = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
  // Chỉ giọng vais1000 có đủ dấu thanh tiếng Việt (vivos, 25hours thiếu dấu thanh nên đọc sai giọng điệu)
  const VOICES = {
    'vais1000-medium': { path: 'vais1000/medium/vi_VN-vais1000-medium.onnx', name: 'Giọng AI tiếng Việt (vais1000)', mb: 63 },
  };
  const sessions = {};
  let libs = null;

  function loadScript(src) {
    return new Promise((res, rej) => {
      if (document.querySelector(`script[src="${src}"]`)) return res();
      const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Không tải được ' + src));
      document.head.appendChild(s);
    });
  }
  async function ensureLibs() {
    if (!libs) libs = (async () => {
      await Promise.all([loadScript(ORT + 'ort.min.js'), loadScript(PH + '.js')]);
      ort.env.wasm.wasmPaths = ORT;
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    })();
    return libs;
  }

  // ---- Lưu file vào bộ nhớ trình duyệt ----
  async function dir() { return (await navigator.storage.getDirectory()).getDirectoryHandle('piper-vi', { create: true }); }
  const fname = url => url.split('/').pop();
  async function readCached(url) {
    try { return await (await (await dir()).getFileHandle(fname(url))).getFile(); } catch { return null; }
  }
  async function writeCached(url, blob) {
    const fh = await (await dir()).getFileHandle(fname(url), { create: true });
    const w = await fh.createWritable(); await w.write(blob); await w.close();
  }
  async function download(url, onProgress) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Tải thất bại (' + r.status + ')');
    const total = +(r.headers.get('Content-Length') || 0);
    const reader = r.body.getReader(); const parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      parts.push(value); got += value.length;
      onProgress && onProgress(got, total);
    }
    return new Blob(parts);
  }
  async function getFile(url, onProgress) {
    let f = await readCached(url);
    if (f) return f;
    f = await download(url, onProgress);
    await writeCached(url, f);
    return f;
  }

  async function isDownloaded(id) {
    const v = VOICES[id];
    return !!(await readCached(HF + v.path)) && !!(await readCached(HF + v.path + '.json'));
  }
  async function remove(id) {
    const d = await dir(), v = VOICES[id];
    for (const u of [HF + v.path, HF + v.path + '.json']) { try { await d.removeEntry(fname(u)); } catch {} }
    delete sessions[id];
  }

  // Tải (nếu cần) và nạp mô hình vào bộ nhớ
  async function load(id, onProgress) {
    if (sessions[id]) return sessions[id];
    await ensureLibs();
    const v = VOICES[id];
    const cfg = JSON.parse(await (await getFile(HF + v.path + '.json')).text());
    const model = await getFile(HF + v.path, onProgress);
    const session = await ort.InferenceSession.create(await model.arrayBuffer(), { executionProviders: ['wasm'] });
    return (sessions[id] = { cfg, session });
  }

  // Chuyển chữ thành âm vị bằng espeak-ng. Gộp nhiều câu vào 1 lần chạy vì mỗi lần khởi động mất ~1 giây.
  const phCache = new Map();
  async function prepare(id, texts) {
    await ensureLibs();
    const voice = (await load(id)).cfg.espeak.voice;
    const todo = [...new Set(texts.map(t => t.trim()).filter(t => t && !phCache.has(t)))];
    if (!todo.length) return;
    const lines = [];
    const mod = await createPiperPhonemize({
      print: l => lines.push(l), printErr: l => console.warn(l),
      locateFile: f => f.endsWith('.wasm') ? PH + '.wasm' : f.endsWith('.data') ? PH + '.data' : f,
    });
    mod.callMain(['-l', voice, '--input', JSON.stringify(todo.map(text => ({ text }))), '--espeak_data', '/espeak-ng-data']);
    lines.forEach((l, i) => { try { phCache.set(todo[i], JSON.parse(l).phonemes); } catch {} });
    if (phCache.size > 3000) [...phCache.keys()].slice(0, 1000).forEach(k => phCache.delete(k));
  }
  async function phonemize(id, text) {
    if (!phCache.has(text)) await prepare(id, [text]);
    return phCache.get(text) || [];
  }

  // Tạo âm thanh cho một câu. speed: 1 = bình thường, 1.5 = nhanh hơn
  async function synth(id, text, speed = 1) {
    const { cfg, session } = await load(id);
    // Ghép mã âm theo bảng của chính mô hình: ^ _ (âm _)… $
    const map = cfg.phoneme_id_map, ph = await phonemize(id, text.trim());
    const ids = [...map['^'], ...map['_']];
    for (const p of ph) if (map[p]) ids.push(...map[p], ...map['_']);
    ids.push(...map['$']);
    const inf = cfg.inference;
    const feeds = {
      input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale / speed, inf.noise_w]), [3]),
    };
    if (Object.keys(cfg.speaker_id_map || {}).length) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
    const out = await session.run(feeds);
    return { samples: out.output.data, sampleRate: cfg.audio.sample_rate };
  }

  return { VOICES, isDownloaded, load, remove, prepare, synth };
})();

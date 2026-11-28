// Ẩn các dòng quảng cáo do nơi làm ebook chèn vào (chữ ký, "Đọc thêm truyện hay tại…", link web…)
const AdFilter = (() => {
  const PHRASES = [
    'đọc thêm truyện', 'truyện hay tại', 'đọc truyện tại', 'đọc truyện online', 'truyện được đăng tại',
    'được đăng tải tại', 'nguồn:', 'nguồn truyện', 'ebook được làm', 'ebook được tạo', 'tạo ebook',
    'làm ebook', 'convert by', 'converter:', 'edit by', 'biên tập:', 'chúc các bạn đọc truyện vui',
    'ủng hộ nhóm dịch', 'tải ebook', 'download ebook', 'theo dõi fanpage', 'like fanpage',
  ];
  const DOMAIN = /\b[\w-]+(\.[\w-]+)*\.(com|net|org|vn|info|me|io|xyz|cc|tv|club|top|site|online)(\.vn)?\b/i;
  const URL_RE = /(https?:\/\/|www\.)/i;
  const BLOCKS = 'p,div,span,a,h1,h2,h3,h4,h5,h6,li,center,small,font,section,aside,footer';

  function textOf(el) { return (el.textContent || '').replace(/\s+/g, ' ').trim(); }

  function isAd(t, extra) {
    if (!t || t.length > 220) return false;
    const low = t.toLowerCase();
    if (extra.some(k => k && low.includes(k))) return true;
    if (PHRASES.some(k => low.includes(k))) return true;
    // Dòng ngắn chỉ chứa tên miền / đường link
    if ((URL_RE.test(t) || DOMAIN.test(t)) && t.length < 120) return true;
    return false;
  }

  // Trả về số phần tử đã ẩn
  function clean(doc, extraWords = []) {
    const body = doc.body; if (!body) return 0;
    const extra = extraWords.map(s => s.trim().toLowerCase()).filter(Boolean);
    const brands = new Set();
    let removed = 0;
    // Duyệt từ trong ra ngoài để chỉ xóa phần tử nhỏ nhất chứa quảng cáo
    const els = [...body.querySelectorAll(BLOCKS)].reverse();
    for (const el of els) {
      if (!el.isConnected || el.querySelector('img,svg,image')) continue;
      const t = textOf(el);
      if (!isAd(t, extra)) continue;
      // Chỉ xóa khi phần tử này là "cả dòng" chứ không phải một đoạn văn dài có nhắc tới tên miền
      const parent = el.parentElement;
      const target = (parent && parent !== body && textOf(parent) === t) ? parent : el;
      const m = t.match(DOMAIN);
      if (m) brands.add(m[0].split('.')[0].toLowerCase());
      target.remove(); removed++;
    }
    // Xóa chữ ký trùng tên thương hiệu vừa phát hiện (vd "DTV-EBOOK")
    if (brands.size) {
      for (const el of [...body.querySelectorAll(BLOCKS)].reverse()) {
        if (!el.isConnected) continue;
        const t = textOf(el).toLowerCase();
        if (t.length && t.length < 40 && [...brands].some(b => t === b || t.replace(/[^\p{L}\p{N}-]/gu, '') === b)) { el.remove(); removed++; }
      }
    }
    // Chữ ký thường đặt trong class "signature"/"footerlink"
    body.querySelectorAll('.signature,.footerlink,.ads,.advert,.quangcao').forEach(el => {
      if (textOf(el).length < 120) { el.remove(); removed++; }
    });
    return removed;
  }
  return { clean, isAd };
})();

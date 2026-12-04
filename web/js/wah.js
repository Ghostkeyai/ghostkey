// Lapisan "wah" UI v2 untuk halaman utama: latar sinematik hero, dinding data live (grafik Ghost Credit 48 jam
// yang tergambar + titik "now" + pita putaran terbaru), pita nama model asli, kartu miring berkilau, tombol magnet,
// dan wordmark raksasa di footer. Semua angka dari API publik situs; tidak ada angka hiasan.
import { api, esc, usd, int } from '/js/common.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FINE = matchMedia('(pointer: fine)').matches;
const hh = (hour) => String(new Date(hour * 3.6e6).getUTCHours()).padStart(2, '0') + ':00';

// ---------- 1. Latar sinematik hero (paralaks halus mengikuti kursor & gulir) ----------
function heroWorld(models = []) {
  const hero = $('.hero');
  if (!hero || $('.hero-world')) return;
  // Lapisan PALING BAWAH (anak body, z 0) di belakang hantu 3D & konten. Animasi HANYA di talang kiri & kanan
  // (di luar lebar konten), jadi tidak pernah menimpa judul atau maskot.
  //  Kiri "IN": potongan permintaan naik; di garis filter GHOSTKEY, potongan identitas (wallet/IP/device/user) pecah
  //  jadi piksel, hanya QUESTION yang lolos.  Kanan "OUT": struk turun; di garis cek, tiap baris dapat cap ✓.
  const w = document.createElement('div');
  w.className = 'hero-world'; w.setAttribute('aria-hidden', 'true');
  w.innerHTML = '<canvas class="hw-code"></canvas>';
  document.body.prepend(w);
  const cv = $('canvas', w), g = cv.getContext('2d');
  const DPR = Math.min(2, devicePixelRatio || 1);
  let W = 0, H = 0, gut = 0, ok = false;
  let FONT = '400 9px Silkscreen, monospace', FONT2 = '400 10px "IBM Plex Mono", monospace';
  const place = () => {
    const r = hero.getBoundingClientRect(), wrap = $('.wrap', hero)?.getBoundingClientRect();
    w.style.top = `${Math.max(0, r.top + scrollY)}px`; w.style.height = `${r.height}px`;
    W = w.clientWidth; H = w.clientHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); cv.style.width = W + 'px'; cv.style.height = H + 'px';
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    gut = wrap ? Math.floor(wrap.left) - 14 : 0;       // lebar talang kiri (= kanan)
    ok = gut >= 96;                                      // terlalu sempit → tidak digambar sama sekali
    const big = gut >= 220;
    FONT = `400 ${big ? 10 : 9}px Silkscreen, monospace`; FONT2 = `400 ${big ? 12 : 10}px "IBM Plex Mono", monospace`;
  };
  place(); addEventListener('resize', place); setTimeout(place, 900);

  const sample = (arr) => arr[(Math.random() * arr.length) | 0];
  const ids = models.filter((m) => !/guard|embed|moderat|-exp/i.test(m.id)).map((m) => m.id.split('/').pop()).filter((x) => x && x.length <= 18);
  const hex = () => Array.from({ length: 4 }, () => '0123456789abcdef'[(Math.random() * 16) | 0]).join('');
  const IN = [
    () => ({ k: 'WALLET', v: `0x${hex()}…${hex()}`, bad: true }), () => ({ k: 'IP', v: `${10 + ((Math.random() * 200) | 0)}.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}`, bad: true }),
    () => ({ k: 'DEVICE', v: sample(['iPhone 15', 'Pixel 9', 'MacBook', 'Galaxy S25', 'ThinkPad']), bad: true }), () => ({ k: 'USER', v: `id_${hex()}`, bad: true }),
    () => ({ k: 'QUESTION', v: '▮▮▮▮▮▮', bad: false }), () => ({ k: 'QUESTION', v: '▮▮▮▮', bad: false }),
  ];
  const OUT = [
    () => ({ k: 'MODEL', v: ids.length ? sample(ids) : 'deepseek-v4-flash' }), () => ({ k: 'ZDR', v: 'true' }),
    () => ({ k: 'COST', v: `$0.000${100 + ((Math.random() * 899) | 0)}`, gold: true }), () => ({ k: 'MATCH', v: 'OpenRouter' }),
    () => ({ k: 'GEN', v: `gen-${hex()}…` }), () => ({ k: 'STORED', v: 'no text' }),
  ];
  const chips = [], bits = [];
  let lastL = 0, lastR = 0;
  const filterY = () => H * 0.5, checkY = () => H * 0.52;
  function spawn(side, t, y0) {
    // di atas garis filter hanya QUESTION yang boleh terlihat (identitas sudah dibuang)
    let d = side === 'L' ? sample(IN)() : sample(OUT)();
    if (side === 'L' && y0 != null && y0 < filterY()) d = IN[4]();
    const x = side === 'L' ? 12 + Math.random() * Math.max(0, gut - 150) : W - gut + 4 + Math.random() * Math.max(0, gut - 150);
    chips.push({ side, ...d, x, y: y0 ?? (side === 'L' ? H + 20 : -24), sp: 0.7 + Math.random() * 0.5, born: t, passed: y0 != null && (side === 'L' ? y0 < filterY() : y0 > checkY()), stamp: y0 != null && side === 'R' && y0 > checkY() ? 1 : 0 });
  }
  function chip(c, a) {
    g.font = FONT; const kw = g.measureText(c.k).width; g.font = FONT2;
    if (c.fit == null) {   // potong nilai supaya chip muat di talang (sekali per chip)
      let v = c.v; const room = gut - 34 - kw;
      while (v.length > 2 && g.measureText(v).width > room) v = v.slice(0, -2) + '…';
      c.fit = v;
    }
    const vw = g.measureText(c.fit).width;
    const wd = Math.min(gut - 20, 16 + kw + vw), h = 20;
    const col = c.side === 'L' ? (c.bad ? '238,242,239' : '159,240,200') : (c.gold ? '255,210,122' : '159,240,200');
    g.fillStyle = `rgba(10,12,11,${0.82 * a})`; g.fillRect(c.x, c.y, wd, h);
    g.strokeStyle = `rgba(${col},${0.35 * a})`; g.lineWidth = 1; g.strokeRect(c.x + 0.5, c.y + 0.5, wd - 1, h - 1);
    g.fillStyle = `rgba(${col},${0.55 * a})`; g.font = FONT; g.fillText(c.k, c.x + 6, c.y + 13.5);
    g.fillStyle = `rgba(${col},${0.95 * a})`; g.font = FONT2; g.fillText(c.fit, c.x + 10 + kw, c.y + 14);
    if (c.stamp) { g.fillStyle = `rgba(159,240,200,${Math.min(1, c.stamp) * a})`; g.font = FONT; g.fillText('✓', c.x + wd + 5, c.y + 14); }
    c.w = wd; c.h = h;
  }
  function shatter(c) {   // potongan identitas pecah jadi kotak piksel yang berhamburan lalu padam
    for (let yy = 0; yy < c.h; yy += 3) for (let xx = 0; xx < c.w; xx += 3) {
      if (Math.random() < 0.55) bits.push({ x: c.x + xx, y: c.y + yy, vx: (Math.random() - 0.5) * 1.6, vy: -0.4 - Math.random() * 1.4, life: 1, c: Math.random() < 0.3 ? '159,240,200' : '238,242,239' });
    }
  }
  function rails() {
    const fy = filterY(), cy = checkY();
    g.font = FONT;
    // garis filter kiri
    g.fillStyle = 'rgba(159,240,200,.55)';
    for (let x = 10; x < gut - 4; x += 6) g.fillRect(x, fy, 3, 1);
    g.fillStyle = 'rgba(159,240,200,.7)'; g.fillText('GHOSTKEY FILTER', 12, fy - 6);
    g.fillStyle = 'rgba(143,154,148,.55)'; g.fillText('IN', 12, 18);
    // garis cek kanan
    g.fillStyle = 'rgba(255,210,122,.45)';
    for (let x = W - gut + 4; x < W - 10; x += 6) g.fillRect(x, cy, 3, 1);
    g.fillStyle = 'rgba(255,210,122,.7)'; const lbl = 'RECEIPT CHECK'; g.fillText(lbl, W - 12 - g.measureText(lbl).width, cy - 6);
    g.fillStyle = 'rgba(143,154,148,.55)'; g.fillText('OUT', W - 12 - g.measureText('OUT').width, 18);
  }
  let last = 0, vis = true;
  new IntersectionObserver(([e]) => { vis = e.isIntersecting; }).observe(hero);
  const frame = (t) => {
    requestAnimationFrame(frame);
    if (!vis || !ok || t - last < 33) return;
    last = t;
    g.clearRect(0, 0, W, H);
    rails();
    if (t - lastL > 900 + Math.random() * 700) { spawn('L', t); lastL = t; }
    if (t - lastR > 1100 + Math.random() * 800) { spawn('R', t); lastR = t; }
    const fy = filterY(), cy = checkY();
    for (let i = chips.length - 1; i >= 0; i--) {
      const c = chips[i];
      if (c.side === 'L') {
        c.y -= c.sp * 1.6;
        if (!c.passed && c.y < fy) { c.passed = true; if (c.bad) { chip(c, 1); shatter(c); chips.splice(i, 1); continue; } }
        const a = Math.min(1, (H + 20 - c.y) / 80) * Math.min(1, c.y / 120);
        if (c.y < -30) { chips.splice(i, 1); continue; }
        chip(c, Math.max(0, a));
      } else {
        c.y += c.sp * 1.3;
        if (!c.passed && c.y > cy) { c.passed = true; c.stamp = 0.01; }
        if (c.stamp && c.stamp < 1) c.stamp += 0.08;
        const a = Math.min(1, (c.y + 24) / 80) * Math.min(1, (H - c.y) / 120);
        if (c.y > H + 30) { chips.splice(i, 1); continue; }
        chip(c, Math.max(0, a));
      }
    }
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i]; b.x += b.vx; b.y += b.vy; b.vy += 0.03; b.life -= 0.035;
      if (b.life <= 0) { bits.splice(i, 1); continue; }
      g.fillStyle = `rgba(${b.c},${(b.life * 0.8).toFixed(3)})`; g.fillRect(b.x, b.y, 2, 2);
    }
  };
  if (REDUCE) { place(); if (ok) rails(); return; }
  // isi talang sejak awal supaya tidak kosong saat halaman dibuka
  for (let k = 0; k < 7; k++) { spawn('L', 0, H * (0.15 + k * 0.12)); spawn('R', 0, H * (0.06 + k * 0.13)); }
  requestAnimationFrame(frame);
}

// ---------- 2. Dinding data live ----------
function liveWall(ledger, stats) {
  const anchor = $('#how');
  if (!anchor || $('#live')) return;
  const rows = (Array.isArray(ledger) ? ledger : []).filter((h) => h.status === 'posted').sort((a, b) => a.hour - b.hour).slice(-48);
  const sec = document.createElement('section');
  sec.className = 'sec live-wall'; sec.id = 'live';
  // angka besar = total sejak launch dari /api/stats; cadangan: jumlah jam yang tampil
  const allTime = stats && Number.isFinite(Number(stats.holderCreditPaidUsd));
  const total = allTime ? Number(stats.holderCreditPaidUsd) : rows.reduce((a, h) => a + Number(h.distributedUsd || 0), 0);
  const totalNote = allTime ? `to holders since launch, across ${int(stats.hoursPosted)} posted hours` : `to holders in the last ${rows.length} hours`;
  const last = rows.at(-1);
  sec.innerHTML = `<div class="wrap">
    <div class="lw-head">
      <div><span class="kicker">Live · Ghost Credit</span><h2 class="h2">Every hour, <span class="px">paid and posted.</span></h2></div>
      <div class="lw-big"><b data-roll="${total.toFixed(2)}">$0.00</b><span>${totalNote}</span></div>
    </div>
    <div class="lw-chart" id="lw-chart"></div>
    <div class="lw-meta"><span><i class="now"></i>Last run ${last ? `${hh(last.hour)} UTC · ${usd(last.distributedUsd, { min: 2, max: 2 })} to ${int(last.entries)} wallets` : '—'}</span><a class="link" href="/token#ledger">Open the ledger →</a></div>
  </div>
  <div class="ribbon" aria-label="Latest Ghost Credit runs"><div class="rb-track">${ribbonItems(rows)}${ribbonItems(rows)}</div></div>`;
  anchor.before(sec);
  drawChart($('#lw-chart', sec), rows);
  const io = new IntersectionObserver(([e], o) => {
    if (!e.isIntersecting) return; o.disconnect();
    sec.classList.add('in');
    rollUp($('[data-roll]', sec));
  }, { threshold: 0.25 });
  io.observe(sec);
}
function ribbonItems(rows) {
  return rows.slice(-14).reverse().map((h) => `<span class="rb-it"><b>${hh(h.hour)} UTC</b>${usd(h.distributedUsd, { min: 2, max: 2 })} → ${int(h.entries)} wallets<i>root posted ✓</i></span>`).join('');
}
function rollUp(el) {
  if (!el) return;
  const to = Number(el.dataset.roll), t0 = performance.now(), dur = REDUCE ? 0 : 1600;
  const step = (t) => { const k = dur ? Math.min(1, (t - t0) / dur) : 1, e = 1 - Math.pow(1 - k, 4); el.textContent = usd(to * e, { min: 2, max: 2 }); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function drawChart(box, rows) {
  if (!rows.length) { box.innerHTML = '<p class="hint">No hours posted yet.</p>'; return; }
  const W = 1200, H = 260, P = 8;
  const max = Math.max(...rows.map((h) => Number(h.distributedUsd || 0)), 0.01);
  const x = (i) => P + (i / Math.max(1, rows.length - 1)) * (W - 2 * P);
  const y = (v) => H - 24 - (v / max) * (H - 48);
  const pts = rows.map((h, i) => [x(i), y(Number(h.distributedUsd || 0))]);
  // kurva halus (Catmull-Rom → Bezier)
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${Math.min(H - 24, c1[1]).toFixed(1)} ${c2[0].toFixed(1)},${Math.min(H - 24, c2[1]).toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  const area = `${d} L${pts.at(-1)[0].toFixed(1)},${H - 24} L${pts[0][0].toFixed(1)},${H - 24} Z`;
  const lp = pts.at(-1);
  const ticks = rows.map((h, i) => (i % 8 === 0 || i === rows.length - 1) ? `<text x="${x(i).toFixed(1)}" y="${H - 4}" text-anchor="${i === 0 ? 'start' : i === rows.length - 1 ? 'end' : 'middle'}">${hh(h.hour)}</text>` : '').join('');
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Ghost Credit paid per hour, last ${rows.length} hours">
    <defs><linearGradient id="lwg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#9ff0c8" stop-opacity=".28"/><stop offset="1" stop-color="#9ff0c8" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${H - 24}" y2="${H - 24}" class="base"/>
    <path class="area" d="${area}" fill="url(#lwg)"/>
    <path class="line" d="${d}" pathLength="1"/>
    <g class="ticks">${ticks}</g>
    <circle class="pulse" cx="${lp[0].toFixed(1)}" cy="${lp[1].toFixed(1)}" r="6"/><circle class="dot" cx="${lp[0].toFixed(1)}" cy="${lp[1].toFixed(1)}" r="4"/>
  </svg><div class="lw-tip" hidden></div>`;
  // tooltip: jam terdekat dari kursor
  const svg = $('svg', box), tip = $('.lw-tip', box);
  box.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width * W;
    let i = 0, best = 1e9; pts.forEach((p, j) => { const dd = Math.abs(p[0] - fx); if (dd < best) { best = dd; i = j; } });
    const h = rows[i];
    tip.hidden = false;
    tip.style.left = `${(pts[i][0] / W) * 100}%`; tip.style.top = `${(pts[i][1] / H) * 100}%`;
    tip.innerHTML = `<b>${usd(h.distributedUsd, { min: 2, max: 2 })}</b><span>${hh(h.hour)} UTC · ${int(h.entries)} wallets</span>`;
  });
  box.addEventListener('pointerleave', () => { tip.hidden = true; });
}

// ---------- 3. Pita nama model asli ----------
function modelRibbon(models) {
  const anchor = $('#how');
  if (!anchor || !models?.length || $('.model-ribbon')) return;
  const names = models.map((m) => m.name).filter(Boolean);
  const half = Math.ceil(names.length / 2);
  const row = (list) => list.map((n) => `<span>${esc(n)}</span>`).join('<i>·</i>');
  const el = document.createElement('div');
  el.className = 'model-ribbon'; el.setAttribute('aria-label', `${names.length} models live`);
  el.innerHTML = `<div class="mr-row"><div class="mr-track">${row(names.slice(0, half))}<i>·</i>${row(names.slice(0, half))}</div></div>
    <div class="mr-row rev"><div class="mr-track">${row(names.slice(half))}<i>·</i>${row(names.slice(half))}</div></div>`;
  anchor.before(el);
}

// ---------- 4. Efek mikro: kartu miring berkilau, tombol magnet ----------
function tiltCards() {
  if (REDUCE || !FINE) return;
  $$('.step, .pbox:not(.try), .keytag').forEach((c) => {
    c.classList.add('tilt');
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect(), px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
      c.style.setProperty('--rx', `${((0.5 - py) * 5).toFixed(2)}deg`);
      c.style.setProperty('--ry', `${((px - 0.5) * 6).toFixed(2)}deg`);
      c.style.setProperty('--gx', `${(px * 100).toFixed(1)}%`); c.style.setProperty('--gy', `${(py * 100).toFixed(1)}%`);
    });
    c.addEventListener('pointerleave', () => { c.style.setProperty('--rx', '0deg'); c.style.setProperty('--ry', '0deg'); });
  });
}
function magnet() {
  if (REDUCE || !FINE) return;
  $$('.hero-cta .btn, .kt-buy').forEach((b) => {
    b.classList.add('magnet');
    b.addEventListener('pointermove', (e) => {
      const r = b.getBoundingClientRect();
      b.style.transform = `translate(${((e.clientX - r.left - r.width / 2) * 0.18).toFixed(1)}px, ${((e.clientY - r.top - r.height / 2) * 0.28).toFixed(1)}px)`;
    });
    b.addEventListener('pointerleave', () => { b.style.transform = ''; });
  });
}

// ---------- 5b. Senter di wordmark footer (2 Des) ----------
// Tulisan nyaris tak terlihat; cahaya lembut mengikuti kursor dan "menyingkap" hurufnya (seperti senter mencari hantu).
// Tanpa kursor (HP / kursor di luar): cahaya melintas pelan sendiri. Hanya jalan saat terlihat; reduced-motion = diam di tengah.
function torch(w) {
  const sp = $('span', w); if (!sp) return;
  const set = (x, y) => { sp.style.setProperty('--mx', `${x.toFixed(1)}px`); sp.style.setProperty('--my', `${y.toFixed(1)}px`); };
  const box = () => sp.getBoundingClientRect();
  if (REDUCE) { const r = box(); set(r.width / 2, r.height / 2); return; }
  let hover = false, seen = false, raf = 0, t0 = performance.now(), cx = 0, cy = 0, tx = 0, ty = 0;
  w.addEventListener('pointermove', (e) => { const r = box(); hover = true; tx = e.clientX - r.left; ty = e.clientY - r.top; });
  w.addEventListener('pointerleave', () => { hover = false; });
  const tick = (now) => {
    raf = 0; if (!seen) return;
    const r = box();
    if (!hover) { const k = ((now - t0) / 9000) % 1, s = 0.5 - 0.5 * Math.cos(k * Math.PI * 2); tx = r.width * (0.08 + 0.84 * s); ty = r.height * (0.45 + 0.12 * Math.sin(k * Math.PI * 4)); }
    cx += (tx - cx) * 0.08; cy += (ty - cy) * 0.08;            // mengejar dengan halus (tanpa patah-patah)
    set(cx, cy);
    raf = requestAnimationFrame(tick);
  };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen && !raf) raf = requestAnimationFrame(tick); }).observe(w);
}

// ---------- 5. Wordmark raksasa di footer ----------
function footerMark() {
  const f = $('#foot');
  if (!f) return;
  const add = () => {
    if ($('.wordmark', f)) return;
    const w = document.createElement('div');
    w.className = 'wordmark'; w.setAttribute('aria-hidden', 'true');
    w.innerHTML = '<span>GHOSTKEY</span>';
    f.append(w);
    torch(w);
  };
  if (f.children.length) add(); else new MutationObserver((_, o) => { if (f.children.length) { o.disconnect(); add(); } }).observe(f, { childList: true });
}

export async function mountWah() {
  document.documentElement.classList.add('wah');
  footerMark();
  const [ledger, stats, models] = await Promise.all([
    api('/api/ledger?limit=48').catch(() => []), api('/api/stats').catch(() => null), api('/api/models').catch(() => []),
  ]);
  // 2 Des: talang kode di kiri-kanan hero (heroWorld), kartu miring (tiltCards) dan tombol magnet dimatikan — terlalu ramai
  void heroWorld; void tiltCards; void magnet;
  liveWall(ledger, stats);
  modelRibbon(models);
}

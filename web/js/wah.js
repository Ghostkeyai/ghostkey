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
function heroWorld() {
  const hero = $('.hero');
  if (!hero || $('.hero-world', hero)) return;
  if ($('.hero-world')) return;
  // Lapisan PALING BAWAH (anak body, z 0): di belakang hantu 3D (#companion, z 1) dan konten (main, z 2).
  // Kalau ditaruh di dalam .hero (main), gambar ini menutupi hantu sehingga hantu tampak pudar/tembus.
  const w = document.createElement('div');
  w.className = 'hero-world'; w.setAttribute('aria-hidden', 'true');
  w.innerHTML = '<img src="/img/hero-world.jpg" alt="" decoding="async"><i class="hw-fade"></i><i class="hw-grain"></i>';
  document.body.prepend(w);
  const place = () => { const r = hero.getBoundingClientRect(); w.style.top = `${Math.max(0, r.top + scrollY - 60)}px`; w.style.height = `${r.height + 60}px`; };
  place(); addEventListener('resize', place); setTimeout(place, 800);
  if (REDUCE) return;
  let mx = 0, my = 0, x = 0, y = 0;
  addEventListener('pointermove', (e) => { mx = e.clientX / innerWidth - 0.5; my = e.clientY / innerHeight - 0.5; }, { passive: true });
  const img = $('img', w);
  const tick = () => {
    x += (mx - x) * 0.04; y += (my - y) * 0.04;
    const s = Math.min(1, scrollY / 900);
    img.style.transform = `translate3d(${(-x * 18).toFixed(2)}px, ${(-y * 12 + s * 60).toFixed(2)}px, 0) scale(${(1.06 + s * 0.04).toFixed(4)})`;
    w.style.opacity = String(1 - s * 0.7);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- 2. Dinding data live ----------
function liveWall(ledger, stats) {
  const anchor = $('#how');
  if (!anchor || $('#live')) return;
  const rows = (Array.isArray(ledger) ? ledger : []).filter((h) => h.status === 'posted').sort((a, b) => a.hour - b.hour).slice(-48);
  const sec = document.createElement('section');
  sec.className = 'sec live-wall'; sec.id = 'live';
  const total = rows.reduce((a, h) => a + Number(h.distributedUsd || 0), 0);
  const last = rows.at(-1);
  sec.innerHTML = `<div class="wrap">
    <div class="lw-head">
      <div><span class="kicker">Live · Ghost Credit</span><h2 class="h2">Every hour, <span class="px">paid and posted.</span></h2></div>
      <div class="lw-big"><b data-roll="${total.toFixed(2)}">$0.00</b><span>to holders in the last ${rows.length} hours</span></div>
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
  };
  if (f.children.length) add(); else new MutationObserver((_, o) => { if (f.children.length) { o.disconnect(); add(); } }).observe(f, { childList: true });
}

export async function mountWah() {
  document.documentElement.classList.add('wah');
  heroWorld();
  footerMark();
  const [ledger, stats, models] = await Promise.all([
    api('/api/ledger?limit=48').catch(() => []), api('/api/stats').catch(() => null), api('/api/models').catch(() => []),
  ]);
  liveWall(ledger, stats);
  modelRibbon(models);
  tiltCards();
  magnet();
}

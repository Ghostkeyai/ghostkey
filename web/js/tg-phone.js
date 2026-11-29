// HP 3D untuk bagian Telegram di beranda (three.js): bingkai logam grafit (PBR + pantulan ruangan),
// kaca depan mengkilap, tombol samping, dan layar = kanvas 2D yang memutar ulang sesi asli 30 Nov
// (haiku Claude → terjemahan DeepSeek) berulang. HP sedikit miring, melayang, dan mengikuti kursor.
// Tanpa WebGL / gagal muat → mockup HTML tetap tampil (tidak disembunyikan).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- isi layar (sesi asli) ----------
const Q1 = 'Write a 3-line haiku about a ghost who keeps secrets.';
const A1 = [[['Beneath the old eaves,']], [['the ghost folds each whispered vow']], [['into the dark moon']]];
const F1 = 'Claude Haiku 5.5 · $0.00002 · 9 free left';
const Q2 = 'Translate "not your keys, not your coins" into Spanish, French and Japanese.';
const A2 = [[['• '], ['Spanish:', 1], [' «No tus llaves, no tus monedas»']], [['• '], ['French:', 1], [' «Pas tes clés, pas tes pièces»']], [['• '], ['Japanese:', 1], [' 「君の鍵じゃない、君のコインじゃない」']]];
const F2 = 'DeepSeek V4 Flash · $0.00002 · 8 free left';
const KB = ['Receipt ↗', 'Model', 'New chat'];
const T = { q1Type: 0.3, q1Send: 2.0, a1: 2.3, a1s: 3.1, a1f: 4.2, q2Type: 5.6, q2Send: 8.0, a2: 8.3, a2s: 9.1, a2f: 10.4, loop: 16 };
const MSGS = [
  { at: -1, hello: 1 },
  { at: T.q1Send, me: 1, text: Q1 },
  { at: T.a1, lines: A1, s: T.a1s, f: T.a1f, foot: F1, kb: 1, model: 'Claude Haiku 5.5' },
  { at: T.q2Send, me: 1, text: Q2 },
  { at: T.a2, lines: A2, s: T.a2s, f: T.a2f, foot: F2, kb: 1, model: 'DeepSeek V4 Flash' },
];

// ---------- kanvas layar ----------
const LW = 390, LH = 846;            // satuan logis (seukuran layar HP)
const SANS = 'Sora, "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif';
function screenPainter(cv, avatar) {
  const g = cv.getContext('2d');
  const k = cv.width / LW;
  const CHAT_TOP = 116, CHAT_BOT = LH - 84, BW = 304;
  const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
  const font = (w, px, it) => `${it ? 'italic ' : ''}${w} ${px}px ${SANS}`;
  // potong teks bergaya jadi baris (kata; huruf CJK per karakter)
  function wrap(runs, max, px) {
    const toks = [];
    for (const [txt, b] of runs) for (const part of txt.split(/(\s+)/)) {
      if (!part) continue;
      if (/[　-鿿]/.test(part)) for (const ch of part) toks.push([ch, b]); else toks.push([part, b]);
    }
    const lines = [[]]; let w = 0;
    for (const [t, b] of toks) {
      g.font = font(b ? 600 : 300, px); const tw = g.measureText(t).width;
      if (w + tw > max && w > 0 && !/^\s+$/.test(t)) { lines.push([]); w = 0; }
      if (w === 0 && /^\s+$/.test(t)) continue;
      lines.at(-1).push([t, b, tw]); w += tw;
    }
    return lines;
  }
  function layout(m, t) {
    // → { h, draw(y) }
    const px = 15, lh = 21, pad = 12;
    if (m.hello) {
      const ls = [[['Connected.', 1], [' 10 free messages left.']], [['Model: '], ['Claude Haiku 5.5', 1], ['. Just type to start.']]].flatMap((r) => wrap(r, BW - pad * 2, px));
      const h = ls.length * lh + 18;
      return { h: h + 8, draw(y, a) {
        g.globalAlpha = a; g.fillStyle = '#1b211f'; rr(12, y, BW, h, [17, 17, 17, 6]); g.fill();
        ls.forEach((l, i) => { let x = 12 + pad; for (const [tx, b, tw] of l) { g.font = font(b ? 600 : 300, px); g.fillStyle = '#eef2ef'; g.fillText(tx, x, y + 9 + 15 + i * lh); x += tw; } });
        g.globalAlpha = 1;
      } };
    }
    if (m.me) {
      const ls = wrap([[m.text]], BW - pad * 2, px);
      const w = Math.min(BW, Math.max(...ls.map((l) => l.reduce((a, x) => a + x[2], 0))) + pad * 2 + 4);
      const h = ls.length * lh + 18;
      return { h: h + 8, draw(y, a) {
        g.globalAlpha = a; g.fillStyle = '#2c6a51'; rr(LW - 12 - w, y, w, h, [17, 17, 6, 17]); g.fill();
        g.fillStyle = '#ffffff'; ls.forEach((l, i) => { let x = LW - 12 - w + pad; for (const [tx, , tw] of l) { g.font = font(300, px); g.fillText(tx, x, y + 9 + 15 + i * lh); x += tw; } });
        g.globalAlpha = 1;
      } };
    }
    let lines, foot = null, kb = false;
    if (t < m.s) lines = [[[`${m.model} is thinking…`, 0, 0]]];
    else {
      const n = t >= m.f ? m.lines.length : Math.min(m.lines.length, 1 + Math.floor((t - m.s) / ((m.f - m.s) / m.lines.length)));
      lines = m.lines.slice(0, n).flatMap((r) => wrap(r, BW - pad * 2, px));
      if (t >= m.f) { foot = m.foot; kb = !!m.kb; }
    }
    const thinking = t < m.s, streaming = !thinking && t < m.f;
    const w = BW, hText = lines.length * lh, hFoot = foot ? 28 : 0, h = hText + hFoot + 18, hKb = kb ? 42 : 0;
    return { h: h + hKb + 8, draw(y, a) {
      g.globalAlpha = a; g.fillStyle = '#1b211f'; rr(12, y, w, h, [17, 17, 17, 6]); g.fill();
      lines.forEach((l, i) => { let x = 12 + pad; for (const [tx, b, tw] of l) {
        g.font = thinking ? font(300, px, 1) : font(b ? 600 : 300, px); g.fillStyle = thinking ? '#93a09a' : '#eef2ef';
        g.fillText(tx, x, y + 9 + 15 + i * lh); x += tw || g.measureText(tx).width; }
        if (streaming && i === lines.length - 1 && Math.floor(t * 3) % 2 === 0) { g.fillStyle = '#9ff0c8'; g.fillRect(x + 3, y + 9 + 3 + i * lh, 7, 16); } });
      if (foot) { g.font = font(300, 12.5, 1); g.fillStyle = '#93a09a'; g.fillText(foot, 12 + pad, y + 9 + hText + 20); }
      if (kb) { const bw = (w - 8) / 3; KB.forEach((s, i) => { const x = 12 + i * (bw + 4); g.fillStyle = 'rgba(255,255,255,.08)'; rr(x, y + h + 5, bw, 36, 11); g.fill();
        g.font = font(400, 13); g.fillStyle = '#e8eeea'; g.textAlign = 'center'; g.fillText(s, x + bw / 2, y + h + 28); g.textAlign = 'left'; }); }
      g.globalAlpha = 1;
    } };
  }
  let scroll = 0;
  return function paint(t) {
    g.setTransform(k, 0, 0, k, 0, 0);
    g.fillStyle = '#0f1312'; g.fillRect(0, 0, LW, LH);
    // latar titik
    g.fillStyle = '#1a201e'; for (let y = CHAT_TOP + 8; y < CHAT_BOT; y += 22) for (let x = 8; x < LW; x += 22) g.fillRect(x, y, 2, 2);
    // pesan
    const lay = MSGS.filter((m) => t >= m.at).map((m) => ({ m, L: layout(m, t) }));
    const total = lay.reduce((a, x) => a + x.L.h * Math.min(1, (t - x.m.at) / 0.25), 0);
    // seperti Telegram: pesan menempel di bawah; kalau penuh, menggulir ke atas
    const room = CHAT_BOT - CHAT_TOP - 20;
    const want = Math.max(0, total - room);
    scroll += (want - scroll) * 0.25;
    g.save(); g.beginPath(); g.rect(0, CHAT_TOP, LW, CHAT_BOT - CHAT_TOP); g.clip();
    let y = CHAT_TOP + 12 + Math.max(0, room - total) - scroll;
    for (const { m, L } of lay) {
      const p = Math.min(1, (t - m.at) / 0.25), e = 1 - Math.pow(1 - p, 3);
      L.draw(y + (1 - e) * 14, e); y += L.h * e;
    }
    g.restore();
    // kepala
    g.fillStyle = '#151a18'; g.fillRect(0, 54, LW, 62); g.fillStyle = '#1f2523'; g.fillRect(0, 115, LW, 1);
    g.fillStyle = '#9ff0c8'; g.font = font(300, 30); g.fillText('‹', 14, 95);
    g.save(); g.beginPath(); g.arc(62, 85, 20, 0, Math.PI * 2); g.fillStyle = '#121413'; g.fill(); g.clip(); if (avatar.complete && avatar.naturalWidth) g.drawImage(avatar, 42, 65, 40, 40); g.restore();
    g.fillStyle = '#fff'; g.font = font(600, 16); g.fillText('GHOSTKEY', 94, 81);
    g.fillStyle = '#8f9a94'; g.font = font(300, 13); g.fillText('bot', 94, 100);
    // bilah status + pulau
    g.fillStyle = '#0f1312'; g.fillRect(0, 0, LW, 54);
    g.fillStyle = '#fff'; g.font = font(600, 16); g.fillText('9:41', 38, 35);
    g.fillRect(LW - 98, 25, 17, 11); g.fillRect(LW - 76, 25, 15, 11); rr(LW - 56, 24, 26, 13, 4); g.fill();
    g.fillStyle = '#000'; rr(LW / 2 - 62, 11, 124, 36, 18); g.fill();
    // kolom ketik
    g.fillStyle = '#151a18'; g.fillRect(0, CHAT_BOT, LW, LH - CHAT_BOT); g.fillStyle = '#1f2523'; g.fillRect(0, CHAT_BOT, LW, 1);
    g.strokeStyle = '#6b7671'; g.lineWidth = 2; g.beginPath(); g.arc(28, CHAT_BOT + 30, 12, 0, Math.PI * 2); g.stroke();
    let typed = '';
    if (t >= T.q1Type && t < T.q1Send) typed = Q1.slice(0, Math.round(Q1.length * Math.min(1, (t - T.q1Type) / (T.q1Send - T.q1Type - 0.25))));
    if (t >= T.q2Type && t < T.q2Send) typed = Q2.slice(0, Math.round(Q2.length * Math.min(1, (t - T.q2Type) / (T.q2Send - T.q2Type - 0.25))));
    g.strokeStyle = '#262d2a'; g.lineWidth = 1.5; rr(52, CHAT_BOT + 9, 280, 42, 21); g.stroke();
    g.save(); g.beginPath(); g.rect(60, CHAT_BOT + 9, 264, 42); g.clip();
    g.font = font(300, 15);
    if (typed) { let s = typed; while (g.measureText(s).width > 250) s = s.slice(1); g.fillStyle = '#fff'; g.fillText(s, 68, CHAT_BOT + 35); g.fillStyle = '#9ff0c8'; g.fillRect(70 + g.measureText(s).width, CHAT_BOT + 20, 1.6, 19); }
    else { g.fillStyle = '#6b7671'; g.fillText('Message', 68, CHAT_BOT + 35); }
    g.restore();
    g.fillStyle = typed ? '#9ff0c8' : '#262d2a'; g.beginPath(); g.arc(LW - 28, CHAT_BOT + 30, 21, 0, Math.PI * 2); g.fill();
    g.strokeStyle = typed ? '#0b0d0c' : '#8f9a94'; g.lineWidth = 2.2; g.beginPath(); g.moveTo(LW - 28, CHAT_BOT + 39); g.lineTo(LW - 28, CHAT_BOT + 21); g.moveTo(LW - 35, CHAT_BOT + 28); g.lineTo(LW - 28, CHAT_BOT + 21); g.lineTo(LW - 21, CHAT_BOT + 28); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.85)'; rr(LW / 2 - 68, LH - 12, 136, 5, 3); g.fill();
    // pudar saat memutar ulang
    const fade = Math.max(0, Math.min(1, (t - (T.loop - 0.6)) / 0.6));
    if (fade > 0) { g.fillStyle = `rgba(15,19,18,${fade})`; g.fillRect(0, CHAT_TOP, LW, CHAT_BOT - CHAT_TOP); }
    if (t < 0.05) scroll = 0;
  };
}

// ---------- geometri ----------
function roundedShape(w, h, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
function planeUV(geo) {             // UV 0..1 dari kotak pembatas (ShapeGeometry memberi UV = posisi)
  geo.computeBoundingBox(); const b = geo.boundingBox, p = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) - b.min.x) / (b.max.x - b.min.x), (p.getY(i) - b.min.y) / (b.max.y - b.min.y));
  uv.needsUpdate = true; return geo;
}

export async function mountPhone(stage) {
  if (!stage || stage.dataset.on) return; stage.dataset.on = '1';
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' }); } catch { return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  const cvs = renderer.domElement; cvs.className = 'tgp-3d'; stage.appendChild(cvs);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const cam = new THREE.PerspectiveCamera(26, 1, 0.1, 50); cam.position.set(0, 0, 3.85);

  const W = 0.75, H = 1.56, D = 0.082, R = 0.118, BV = 0.022;
  const phone = new THREE.Group(); scene.add(phone);
  // bingkai logam (ekstrusi persegi membulat + bevel = sisi melengkung)
  const metal = new THREE.MeshPhysicalMaterial({ color: 0x6d736f, metalness: 1, roughness: 0.24, clearcoat: 0.5, clearcoatRoughness: 0.15, envMapIntensity: 1.5 });
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedShape(W - BV * 2, H - BV * 2, R - BV), { depth: D - BV * 2, bevelEnabled: true, bevelThickness: BV, bevelSize: BV, bevelSegments: 8, curveSegments: 40 }), metal);
  body.position.z = -(D - BV * 2) / 2; phone.add(body);
  // kaca depan (hitam mengkilap) + kaca belakang buram
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x030404, metalness: 0, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 });
  const front = new THREE.Mesh(new THREE.ShapeGeometry(roundedShape(W - 0.018, H - 0.018, R - 0.01), 40), glass);
  front.position.z = D / 2 + BV * 0.05; phone.add(front);
  const back = new THREE.Mesh(new THREE.ShapeGeometry(roundedShape(W - 0.02, H - 0.02, R - 0.01), 40), new THREE.MeshPhysicalMaterial({ color: 0x232826, metalness: 0.2, roughness: 0.55, envMapIntensity: 0.8 }));
  back.position.z = -D / 2 - BV * 0.05; back.rotation.y = Math.PI; phone.add(back);
  // tombol samping
  const btn = (x, y, h) => { const m = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedShape(0.012, h, 0.006), { depth: 0.03, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 3 }), metal); m.position.set(x, y, -0.015); phone.add(m); };
  btn(-W / 2 - 0.004, 0.42, 0.07); btn(-W / 2 - 0.004, 0.26, 0.13); btn(-W / 2 - 0.004, 0.09, 0.13); btn(W / 2 + 0.004, 0.22, 0.2);

  // layar = kanvas
  const SW = W - 0.06, SH = H - 0.06;
  const cv = document.createElement('canvas'); cv.width = 800; cv.height = Math.round(800 * (LH / LW));
  const avatar = new Image(); avatar.src = '/img/pfp.png';
  try { await Promise.all([document.fonts.load(`300 15px Sora`), document.fonts.load(`600 15px Sora`), document.fonts.load(`italic 300 13px Sora`)]); } catch {}
  const paint = screenPainter(cv, avatar);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const screen = new THREE.Mesh(planeUV(new THREE.ShapeGeometry(roundedShape(SW, SH, R - 0.035), 40)), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  screen.scale.y = (SW * LH / LW) / SH;        // jaga rasio kanvas
  screen.position.z = D / 2 + 0.0015; phone.add(screen);
  // kilau kaca bergerak (aditif)
  const gc = document.createElement('canvas'); gc.width = 512; gc.height = 64;
  const gg = gc.getContext('2d'); const lg = gg.createLinearGradient(0, 0, 512, 0);
  lg.addColorStop(0, 'rgba(255,255,255,0)'); lg.addColorStop(0.45, 'rgba(255,255,255,0)'); lg.addColorStop(0.5, 'rgba(255,255,255,0.10)'); lg.addColorStop(0.56, 'rgba(255,255,255,0.03)'); lg.addColorStop(1, 'rgba(255,255,255,0)');
  gg.fillStyle = lg; gg.fillRect(0, 0, 512, 64);
  const gtex = new THREE.CanvasTexture(gc); gtex.wrapS = gtex.wrapT = THREE.ClampToEdgeWrapping; gtex.center.set(0.5, 0.5); gtex.rotation = 0.55;
  const glare = new THREE.Mesh(planeUV(new THREE.ShapeGeometry(roundedShape(W - 0.02, H - 0.02, R - 0.01), 40)), new THREE.MeshBasicMaterial({ map: gtex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  glare.position.z = D / 2 + 0.003; phone.add(glare);

  // cahaya: kunci putih + tepi mint tipis
  const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(-2, 3, 4); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9ff0c8, 1.6); rim.position.set(3, 1.5, -1.5); scene.add(rim);
  const fill = new THREE.DirectionalLight(0xffffff, 0.6); fill.position.set(3, -1, 3); scene.add(fill);
  scene.add(new THREE.AmbientLight(0xffffff, 0.15));

  const size = () => { const r = stage.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); cam.aspect = r.width / r.height; cam.updateProjectionMatrix(); };
  size(); addEventListener('resize', size);
  let mx = 0, my = 0, tx = 0, ty = 0;
  stage.closest('section')?.addEventListener('pointermove', (e) => { const r = stage.getBoundingClientRect(); tx = ((e.clientX - r.left) / r.width - 0.5) * 2; ty = ((e.clientY - r.top) / r.height - 0.5) * 2; });
  stage.closest('section')?.addEventListener('pointerleave', () => { tx = 0; ty = 0; });
  let vis = false; new IntersectionObserver(([e]) => { vis = e.isIntersecting; }, { rootMargin: '120px' }).observe(stage);

  const t0 = performance.now(); let lastPaint = -1;
  if (new URLSearchParams(location.search).has('debug3d')) window.__tgp = { renderer, scene, cam, phone, stage };
  stage.classList.add('is-3d');
  const frame = (now) => {
    requestAnimationFrame(frame);
    if (!vis) return;
    const s = (now - t0) / 1000;
    const t = REDUCE ? T.loop - 1 : s % T.loop;
    // layar digambar ulang ±30x/dtk saja
    if (Math.abs(t - lastPaint) > 0.033 || t < lastPaint) { paint(t); tex.needsUpdate = true; lastPaint = t; }
    mx += (tx - mx) * 0.06; my += (ty - my) * 0.06;
    const sway = REDUCE ? 0 : Math.sin(s * 0.6) * 0.06;
    phone.rotation.y = -0.38 + sway + mx * 0.22;
    phone.rotation.x = 0.06 + my * 0.12;
    phone.rotation.z = 0.035;
    phone.position.y = REDUCE ? 0 : Math.sin(s * 1.1) * 0.025;
    gtex.offset.x = 0.25 - phone.rotation.y * 0.9;
    renderer.render(scene, cam);
  };
  requestAnimationFrame(frame);
}

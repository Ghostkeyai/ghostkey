// Halaman kelulusan $GHOST: semua angka dari /api/graduation (potret rantai di blok graduasi).
// Ijazah digambar di kanvas di browser; alamat dompet tidak dikirim ke server mana pun.
import { api, chrome, connect, esc, int, short, isAddr, addrUrl, blockUrl, txUrl, toast } from '/js/common.js';

const $ = (s) => document.querySelector(s);
const C = { bg: '#101211', ink: '#eef2ef', dim: '#8f9a94', faint: '#5d6762', mint: '#9ff0c8', gold: '#ffd27a' };
let G = null, me = null;

const fmtUTC = (ms, sec = false) => {
  const d = new Date(ms);
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0'), ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${mon} ${d.getUTCDate()}, ${hh}:${mm}${sec ? ':' + ss : ''} UTC`;
};

// ---------- Grafik kurva (SVG, satu seri, tanpa legenda) ----------
function chart(points) {
  if (!points?.length) { $('#chart').innerHTML = '<p class="muted">No curve history.</p>'; return; }
  const W = 1100, H = 300, L = 46, R = 12, T = 26, B = 34, lo = 65, hi = 100;
  const t0 = points[0][0], t1 = points.at(-1)[0];
  const x = (t) => L + (t - t0) / (t1 - t0) * (W - L - R), y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  let g = '';
  for (const v of [70, 80, 90]) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#ffffff14"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" fill="${C.faint}" font-size="12" font-family="IBM Plex Mono">${v}%</text>`;
  for (let h = Math.ceil(t0 / 3.6e6) * 3.6e6; h <= t1; h += 3.6e6) g += `<text x="${x(h)}" y="${H - 10}" text-anchor="middle" fill="${C.faint}" font-size="12" font-family="IBM Plex Mono">${String(new Date(h).getUTCHours()).padStart(2, '0')}:00 UTC</text>`;
  g += `<line x1="${L}" x2="${W - R}" y1="${y(100)}" y2="${y(100)}" stroke="${C.gold}" stroke-dasharray="5 5"/><text x="${L}" y="${y(100) - 8}" fill="${C.gold}" font-size="12" font-family="IBM Plex Mono">100% · 4.2 ETH</text>`;
  $('#chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Curve progress from ${points[0][1]}% to 100% between 16:08 and 21:14 UTC">${g}
    <path d="${d}" fill="none" stroke="${C.mint}" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${x(t1)}" cy="${y(100)}" r="5" fill="${C.gold}" stroke="${C.bg}" stroke-width="2"/></svg>`;
}

// ---------- Daftar kelas ----------
function rows() {
  $('#rows').innerHTML = G.holders.map((h) => `<tr data-w="${h.wallet.toLowerCase()}"${me && me.wallet === h.wallet ? ' class="me"' : ''}>
    <td>${h.rank}</td><td><a href="${addrUrl(h.wallet)}" target="_blank" rel="noopener" title="${esc(h.wallet)}">${esc(short(h.wallet, 8, 6))}</a></td>
    <td class="n">${int(h.balance)}</td><td>${esc(fmtUTC(h.firstAt))}</td></tr>`).join('');
}

// ---------- Ijazah di kanvas ----------
const img = new Image();
const imgReady = new Promise((r) => { img.onload = r; img.onerror = r; });
img.src = '/img/graduation.jpg';

function wrapText(ctx, text, maxW) {
  const words = text.split(' '), lines = [];
  let line = '';
  for (const w of words) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line);
  return lines;
}

async function draw(h) {
  await Promise.all([imgReady, document.fonts.load('200 110px Sora'), document.fonts.load('300 30px Sora'), document.fonts.load('400 20px Silkscreen'),
    document.fonts.load('400 54px "IBM Plex Mono"'), document.fonts.load('500 40px "Pixelify Sans"')].map((p) => p.catch(() => {})));
  const cv = $('#cv'), ctx = cv.getContext('2d'), W = 1600, H = 900;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  // seni maskot di kanan, dilapis gelap ke kiri
  if (img.naturalWidth) { const s = Math.max(W / img.naturalWidth, H / img.naturalHeight); ctx.drawImage(img, W - img.naturalWidth * s, (H - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s); }
  const gr = ctx.createLinearGradient(0, 0, W, 0);
  gr.addColorStop(0, '#101211'); gr.addColorStop(0.46, '#101211f2'); gr.addColorStop(0.66, '#10121180'); gr.addColorStop(1, '#10121100');
  ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
  // bingkai ganda emas
  ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.strokeRect(28, 28, W - 56, H - 56);
  ctx.globalAlpha = 0.45; ctx.lineWidth = 1; ctx.strokeRect(40, 40, W - 80, H - 80); ctx.globalAlpha = 1;

  const X = 100;
  ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '6px';
  ctx.fillStyle = C.dim; ctx.font = '400 19px Silkscreen'; ctx.fillText('GHOSTKEY · CLASS OF 4.2 ETH', X, 120);
  if (h.rank <= 10) { ctx.fillStyle = C.gold; ctx.fillText(h.rank === 1 ? 'VALEDICTORIAN' : 'TOP 10 OF THE CLASS', X, 152); }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '-2px';
  ctx.fillStyle = C.ink; ctx.font = '200 112px Sora'; ctx.fillText('Diploma', X - 4, 270);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.fillStyle = C.dim; ctx.font = '300 26px Sora'; ctx.fillText('This certifies that', X, 330);
  ctx.fillStyle = C.mint; ctx.font = '400 54px "IBM Plex Mono"'; ctx.fillText(short(h.wallet, 6, 4), X, 400);
  ctx.fillStyle = C.ink; ctx.font = '300 30px Sora';
  const lines = wrapText(ctx, `held ${int(h.balance)} $GHOST when the Pons curve closed and $GHOST graduated to Uniswap V4.`, 780);
  lines.forEach((l, i) => ctx.fillText(l, X, 466 + i * 44));

  // tiga kolom fakta
  const col = (x, k, v) => {
    if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
    ctx.fillStyle = C.dim; ctx.font = '400 14px Silkscreen'; ctx.fillText(k, x, 640);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.fillStyle = C.ink; ctx.font = '300 32px Sora'; ctx.fillText(v, x, 684);
  };
  col(X, 'NO.', `${h.rank} of ${G.count}`);
  col(X + 250, 'FIRST $GHOST', fmtUTC(h.firstAt));
  col(X + 610, 'BLOCK', int(G.block));
  ctx.strokeStyle = '#ffffff22'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X, 600); ctx.lineTo(X + 820, 600); ctx.stroke();

  ctx.fillStyle = C.faint; ctx.font = '400 18px "IBM Plex Mono"'; ctx.fillText(`Graduated ${new Date(G.at).toISOString().slice(11, 19)} UTC, Nov 28, 2026 · Robinhood Chain`, X, 790);
  ctx.fillStyle = C.mint; ctx.fillText('ghostkeyai.com/graduation', X, 822);

  // segel emas
  const sx = 1430, sy = 730, r = 74;
  ctx.fillStyle = '#101211d9'; ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(sx, sy, r - 9, 0, Math.PI * 2); ctx.stroke();
  ctx.textAlign = 'center'; ctx.fillStyle = C.gold;
  ctx.font = '500 44px "Pixelify Sans"'; ctx.fillText('4.2', sx, sy + 8);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
  ctx.font = '400 13px Silkscreen'; ctx.fillText('ETH', sx + 2, sy + 34);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.textAlign = 'left';
}

async function show(raw) {
  const a = String(raw || '').trim();
  const msg = $('#msg');
  msg.className = 'gd-msg';
  if (!isAddr(a)) { msg.textContent = 'That is not a wallet address. It starts with 0x and has 42 characters.'; msg.classList.add('bad'); return; }
  const h = G.holders.find((x) => x.wallet.toLowerCase() === a.toLowerCase());
  if (!h) {
    me = null; rows(); $('#out').classList.remove('on');
    msg.innerHTML = `This wallet held less than 1 $GHOST at block ${int(G.block)}, so it is not in this class. The chat is open to everyone: <a class="link" href="/app">try it</a>.`;
    msg.classList.add('bad'); return;
  }
  me = h; rows();
  await draw(h);
  $('#out').classList.add('on');
  msg.textContent = `No. ${h.rank} of ${G.count}. Held ${int(h.balance)} $GHOST at graduation.`;
  const text = `I was holding $GHOST when it graduated from the Pons curve. Diploma No. ${h.rank} of ${G.count}, read from the chain:`;
  $('#share').href = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent('https://ghostkeyai.com/graduation')}`;
  try { history.replaceState(null, '', `/graduation?w=${h.wallet}#diploma`); } catch {}
  $('#out').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function main() {
  chrome();
  try { G = await api('/api/graduation'); } catch { $('#rows').innerHTML = '<tr><td colspan="4">Could not load the class list.</td></tr>'; return; }
  $('#count-line').textContent = `Each of the ${G.count} wallets that were holding`;
  $('#class-sub').textContent = `${G.count} wallets holding at least 1 $GHOST at block ${int(G.block)}, by balance.`;
  $('#facts').innerHTML = `<span>Closed at <b>${esc(G.ethClosed)} ETH</b></span>
    <span>Block <a class="link" href="${blockUrl(G.block)}" target="_blank" rel="noopener"><b>${int(G.block)}</b></a></span>
    <span><b>${esc(fmtUTC(G.at, true))}</b></span>
    <span><a class="link" href="${txUrl(G.tx)}" target="_blank" rel="noopener">Graduation transaction</a></span>
    <span><a class="link" href="https://dexscreener.com/robinhood/${esc(G.pool)}" target="_blank" rel="noopener">Uniswap V4 pool</a></span>`;
  chart(G.curveHistory);
  rows();
  $('#find').onsubmit = (e) => { e.preventDefault(); show($('#addr').value); };
  $('#connect').onclick = async () => {
    try { const a = await connect(); $('#addr').value = a; show(a); }
    catch (e) { if (e?.message) toast(e.message); }
  };
  $('#dl').onclick = () => {
    if (!me) return;
    const a = document.createElement('a');
    a.download = `ghostkey-diploma-${me.rank}.png`;
    a.href = $('#cv').toDataURL('image/png');
    a.click();
  };
  const w = new URLSearchParams(location.search).get('w');
  if (w) { $('#addr').value = w; show(w); }
}
main();

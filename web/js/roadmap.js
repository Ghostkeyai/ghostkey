// Halaman roadmap: isi statis di HTML; bagian ini hanya menyalakan status yang bisa dibaca langsung
// (CA $GHOST dari /api/config, Ghost Credit dari /api/stats) supaya tanda "selesai" tidak pernah dikarang.
import { api, chrome, getConfig, esc, pix, short, copy, tokenUrl, sourcifyUrl, usd } from '/js/common.js';

const $ = (s, el = document) => el.querySelector(s);
const done = (el) => { el.classList.remove('wip'); el.classList.add('done'); $('.st', el).innerHTML = pix('check', 14); };
const wip = (el) => { el.classList.remove('done'); el.classList.add('wip'); $('.st', el).innerHTML = ''; };

const PHASES = ['shipped', 'now', 'next', 'later', 'soon'];
function counts() {
  let cur = -1;
  PHASES.forEach((ph, i) => {
    const sec = $(`[data-phase="${ph}"]`);
    const items = document.querySelectorAll(`[data-phase="${ph}"] .item`);
    const d = [...items].filter((x) => x.classList.contains('done')).length;
    const t = $(`[data-count="${ph}"]`);
    if (t && items.length) t.textContent = d ? `${d} of ${items.length} done` : `${items.length} items`;
    const all = items.length > 0 && d === items.length;
    if (!all && cur < 0) cur = i;
    sec.classList.toggle('is-done', all);
    // fase selesai: chip "Done" (kecuali yang sudah bertuliskan hijau, mis. "All shipped")
    const chip = $('.phase-h .chip', sec);
    if (all && chip && !chip.classList.contains('ok')) { chip.className = 'chip ok'; chip.textContent = 'Done'; }
  });
  if (cur < 0) cur = PHASES.length - 1;
  const stops = document.querySelectorAll('#route .stop');
  stops.forEach((st, i) => {
    const sec = $(`[data-phase="${PHASES[i]}"]`);
    st.classList.toggle('done', sec.classList.contains('is-done'));
    st.classList.toggle('now', i === cur && !sec.classList.contains('is-done'));
    sec.classList.toggle('is-now', i === cur && !sec.classList.contains('is-done'));
  });
  // hantu berdiri di fase yang sedang berjalan, garis terisi sampai situ
  const g = $('.rm-ghost'); if (g && stops[cur] && g.parentElement !== stops[cur]) stops[cur].insertBefore(g, stops[cur].children[1]);
  const route = $('#route');
  route.style.setProperty('--fill-h', `${(cur + 0.5) * (100 / PHASES.length)}%`);
  route.style.setProperty('--fill-v', `${(cur / (PHASES.length - 1)) * 100}%`);
}

async function main() {
  chrome();
  $('.rm-ghost').innerHTML = '<img class="g3d" src="/img/ghost-3d-256.webp" alt="" width="44" height="44">';
  counts();
  // centang untuk item yang memang sudah selesai di HTML
  for (const el of document.querySelectorAll('.item.done')) done(el);
  const cfg = await getConfig();
  const L = cfg.links || {};

  // GhostLedger → sumber terverifikasi
  if (cfg.ledger) $('#lnk-ledger').href = sourcifyUrl(cfg.ledger), $('#lnk-ledger').target = '_blank', $('#lnk-ledger').rel = 'noopener';
  // Telegram → grup
  if (L.telegram) Object.assign($('#lnk-tg'), { href: L.telegram, target: '_blank', rel: 'noopener', textContent: 'Ask it in the group' });

  // $GHOST: selesai hanya bila CA benar-benar ada
  const tok = $('#it-token');
  if (cfg.ghostToken) {
    done(tok);
    $('#tok-line').innerHTML = `Launched on Pons with a fixed 2% creator tax; graduated to a Uniswap V4 pool on Nov 28, 2026. Contract: <span class="mono">${esc(cfg.ghostToken)}</span>`;
    const pons = L.pons || `https://ponsfamily.com/launchpad/${cfg.ghostToken.toLowerCase()}`;
    $('#tok-links').innerHTML = `<a class="proof-link" href="/graduation">Graduation</a><a class="proof-link" href="${esc(pons)}" target="_blank" rel="noopener">Pons</a><a class="proof-link" href="${tokenUrl(cfg.ghostToken)}" target="_blank" rel="noopener">Blockscout</a><button class="chip ok" type="button" id="tok-copy">Copy CA</button>`;
    $('#tok-copy').onclick = () => copy(cfg.ghostToken, 'Contract address copied');
  } else wip(tok);

  // Ghost Credit pertama: selesai bila /api/stats mencatat kredit terbayar
  const cr = $('#it-credit');
  try {
    const s = await api('/api/stats');
    const paid = Number(s.holderCreditPaidUsd || 0);
    if (paid > 0) {
      done(cr);
      $('#credit-note').className = 'live-note ok';
      $('#credit-note').textContent = `${usd(paid)} paid · ${s.hoursPosted} hour${s.hoursPosted === 1 ? '' : 's'} on-chain`;
    } else {
      wip(cr);
      $('#credit-note').textContent = 'In progress · live from /api/stats';
    }
  } catch { wip(cr); }

  // log fitur terkirim dari /api/changelog
  try {
    const log = await api('/api/changelog');
    $('#shiplog').innerHTML = (Array.isArray(log) && log.length) ? log.map((it) => `<li><span class="d">${esc(it.date || '')}</span>
      <div><h3>${esc(it.title)}</h3><p>${esc(it.what)}</p>${it.requestedBy ? `<span class="by">Suggested in the group by ${esc(it.requestedBy)}</span>` : ''}</div>
      ${it.link ? `<a class="proof-link" href="${esc(it.link)}"${/^https?:\/\/(?!ghostkeyai\.com)/.test(it.link) ? ' target="_blank" rel="noopener"' : ''}>${esc(it.cta || 'Open')}</a>` : '<span></span>'}</li>`).join('') : '<li class="loading-line">Nothing logged yet.</li>';
  } catch { $('#shiplog').innerHTML = '<li class="loading-line">Could not load the log.</li>'; }
  // fase "sekarang" juga bertanda berjalan kecuali semuanya sudah selesai
  counts();
  const ask = [];
  if (L.telegram) ask.push(`<a class="btn small" href="${esc(L.telegram)}" target="_blank" rel="noopener">Telegram</a>`);
  if (L.x) ask.push(`<a class="btn small ghost" href="${esc(L.x)}" target="_blank" rel="noopener">X</a>`);
  $('#ask-links').innerHTML = ask.join('');
}
main();

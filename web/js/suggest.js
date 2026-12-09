// Holders suggest models (/models#suggest): papan hitungan publik dari /api/suggest + panel "Your signal".
// Sinyal hanya untuk pemegang ≥ batas $GHOST; satu dompet satu sinyal. Dompet tidak pernah ditampilkan di papan.
import { api, esc, int, me, signIn, toast, labOf } from '/js/common.js';

const $ = (s, el = document) => el.querySelector(s);
const day = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

let tally = null, models = [], mine = null, pick = '', query = '';

function board() {
  const box = $('#sg-board');
  const w = tally?.waiting || [];
  const max = Math.max(1, ...w.map((r) => r.signals));
  box.innerHTML = w.length
    ? w.map((r, i) => `<div class="sg-row">
        <span class="rk">${String(i + 1).padStart(2, '0')}</span>
        <span class="nm" title="${esc(r.id)}">${esc(r.name)}<small>${esc(labOf(r))}</small></span>
        <span class="ct">${int(r.signals)}<span>${r.signals === 1 ? 'signal' : 'signals'}</span></span>
        <span class="bar"><i style="width:${((r.signals / max) * 100).toFixed(1)}%"></i></span>
        <span class="why">First signal ${day(r.since)}${r.why === 'no_zdr' ? '' : ` · ${esc(r.whyText)}`}</span>
      </div>`).join('')
    : '<p class="sg-empty">No signals yet. The first holder to pick a model starts the list.</p>';
  const a = tally?.added || [];
  $('#sg-added').innerHTML = a.length ? `<p class="sg-sub">Added after holders asked</p><div class="sg-board">${a.map((r) => `<div class="sg-row added">
      <span class="rk">✓</span>
      <span class="nm" title="${esc(r.id)}">${esc(r.name)}<small>${esc(labOf(r))}</small></span>
      <span class="ct">${int(r.signals)}<span>at launch</span></span>
      <span class="why">Live since ${day(r.addedAt)} · <a class="link" href="${esc(r.href)}?model=${encodeURIComponent(r.id)}">Try it</a></span>
    </div>`).join('')}</div>` : '';
  const t = tally?.totals || {};
  $('#sg-totals').textContent = `${int(t.activeSignals || 0)} signals counting${t.pausedSignals ? ` · ${int(t.pausedSignals)} paused` : ''} · ${int(t.added || 0)} added`;
  $('#sg-upd').textContent = tally ? `updated ${new Date(tally.updatedAt).toISOString().slice(11, 16)} UTC` : '';
}

function pickList() {
  const counts = new Map((tally?.waiting || []).map((r) => [r.id, r.signals]));
  const qq = query.trim().toLowerCase();
  const list = models.filter((m) => !qq || m.name.toLowerCase().includes(qq) || m.id.includes(qq) || String(m.lab).toLowerCase().includes(qq))
    .sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0) || b.created - a.created).slice(0, 60);
  return list.length ? list.map((m) => `<button type="button" data-id="${esc(m.id)}" aria-pressed="${m.id === pick}">
      <span>${esc(m.name)}</span><span class="n">${counts.get(m.id) ? int(counts.get(m.id)) : ''}</span>
      <small>${esc(m.id)} · ${m.why === 'no_zdr' ? 'no zero-retention provider yet' : 'output type not supported yet'}</small>
    </button>`).join('') : '<p class="hint" style="padding:12px">No model matches. It may already be on GHOSTKEY: check the table above.</p>';
}

async function panel() {
  const box = $('#sg-me');
  const acct = await me();
  if (!acct) {
    box.innerHTML = `<p class="body-p">Sign in with the wallet that holds your $GHOST. Signing in is free and sends no transaction.</p>
      <button class="btn" id="sg-in" type="button">Sign in to signal</button>`;
    $('#sg-in').onclick = () => signIn().then(() => { mine = null; return load(); }).catch((e) => e?.message && toast(e.message));
    return;
  }
  if (!mine) mine = await api('/api/me/suggest').catch(() => null);
  if (!mine) { box.innerHTML = '<p class="hint">Could not read your wallet right now. Try again in a minute.</p>'; return; }
  const min = int(mine.minTokens);
  if (!mine.holder) {
    box.innerHTML = `<p class="body-p">This wallet holds ${mine.ghost == null ? 'an unknown amount of' : int(Math.floor(mine.ghost))} $GHOST. Signals need ${min}.</p>
      <a class="btn ghost" href="/token">About $GHOST</a>
      ${mine.signal ? `<p class="hint" style="margin-top:12px">Your earlier signal for ${esc(mine.signal.name)} is paused until the wallet is back above ${min}.</p>` : ''}`;
    return;
  }
  const s = mine.signal;
  if (!pick && s) pick = s.model;
  box.innerHTML = `${s ? `<div class="sg-mine"><b>${esc(s.name)}</b> has your signal${s.active ? '' : ' (paused)'}.
      <p class="hint">Since ${day(s.since)}. Pick another model to move it.</p>
      <button class="btn small ghost" id="sg-drop" type="button" style="margin-top:10px">Take my signal back</button></div>`
    : '<p class="body-p">You hold enough $GHOST. Pick one model you want here.</p>'}
    <input class="input" id="sg-q" type="search" placeholder="Search ${int(models.length)} models not on GHOSTKEY" aria-label="Search models to signal" value="${esc(query)}">
    <div class="sg-pick" id="sg-pick" role="listbox" aria-label="Models you can signal">${pickList()}</div>
    <button class="btn" id="sg-send" type="button" ${!pick || pick === s?.model ? 'disabled' : ''}>${s ? 'Move my signal' : 'Signal this model'}</button>`;
  $('#sg-q').oninput = (e) => { query = e.target.value; $('#sg-pick').innerHTML = pickList(); };
  $('#sg-pick').onclick = (e) => {
    const b = e.target.closest('button[data-id]'); if (!b) return;
    pick = b.dataset.id;
    for (const x of $('#sg-pick').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x.dataset.id === pick));
    $('#sg-send').disabled = pick === s?.model;
  };
  $('#sg-send').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('/api/me/suggest', { method: 'POST', body: { model: pick } });
      toast(r.moved ? 'Signal moved' : 'Signal counted');
      mine = null; await load();
    } catch (err) { toast(err.message); e.target.disabled = false; }
  };
  if (s) $('#sg-drop').onclick = async () => {
    try { await api('/api/me/suggest', { method: 'POST', body: { withdraw: true } }); toast('Signal taken back'); pick = ''; mine = null; await load(); }
    catch (err) { toast(err.message); }
  };
}

async function load() {
  const [t, m] = await Promise.all([api('/api/suggest').catch(() => null), models.length ? null : api('/api/suggest/models').catch(() => null)]);
  if (t) tally = t;
  if (m) models = m.models || [];
  if (models.length) $('#sg-nmiss').textContent = int(models.length);
  board();
  await panel();
}

(async () => {
  if (!$('#suggest')) return;
  const cfg = await api('/api/config').catch(() => null);
  if (cfg?.minTokens) $("#sg-min").textContent = int(cfg.minTokens);
  await load();
  if (location.hash === '#suggest') $('#suggest').scrollIntoView();
})();

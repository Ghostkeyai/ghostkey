// Halaman Private images: pilih model gambar ZDR, tulis prompt, terima gambar langsung ke browser ini.
// Galeri disimpan di IndexedDB browser ini saja (server tidak pernah menyimpan gambar maupun prompt).
// Centang "Don't keep it" = gambar hanya tampil di memori tab ini.
import { chrome, api, me, esc, usd, toast, signIn, copy } from '/js/common.js';

const $ = (s, el = document) => el.querySelector(s);
const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
const PAY_KEY = 'gk.payer';
const MODEL_KEY = 'gk.image.model';
let MODELS = [], account = null, aspect = '1:1', ref = null, busy = false, payTeam = false;
const memOnly = [];                       // gambar "jangan simpan": hanya di memori tab ini

// ---------- IndexedDB kecil (galeri lokal) ----------
const DB_NAME = 'ghostkey-images', STORE = 'images';
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((res) => {
    try {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbP;
}
async function idb(mode, fn) {
  const d = await db(); if (!d) return null;
  return new Promise((res) => { try { const t = d.transaction(STORE, mode); const out = fn(t.objectStore(STORE)); t.oncomplete = () => res(out?.result ?? null); t.onerror = () => res(null); } catch { res(null); } });
}
const saveItem = (it) => idb('readwrite', (s) => s.put(it));
const delItem = (id) => idb('readwrite', (s) => s.delete(id));
const clearAll = () => idb('readwrite', (s) => s.clear());
const allItems = async () => ((await idb('readonly', (s) => s.getAll())) || []).sort((a, b) => b.at - a.at);

// data URL → Blob (disimpan sebagai Blob supaya hemat ruang)
function toBlob(url) {
  const [h, b64] = url.split(',');
  const mime = /data:([^;]+)/.exec(h)?.[1] || 'image/png';
  const bin = atob(b64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type: mime });
}

// ---------- Pembayar ----------
const isMember = () => account?.team?.role === 'member';
const spend = () => (payTeam ? Number(account?.team?.spendableUsd) || 0 : Number(account?.balanceUsd) || 0);
const cur = () => MODELS.find((m) => m.id === $('#im-model').value) || MODELS[0];

function renderPay() {
  const m = cur(), el = $('#im-pay'), go = $('#im-go');
  if (!account) {
    el.innerHTML = '<span>Sign in with your wallet, then add balance. Images are not part of free messages.</span>';
    go.textContent = 'Sign in'; go.disabled = false; return;
  }
  const sw = isMember() ? `<span class="pay-sw" role="group" aria-label="Pay with"><button type="button" data-pay="team" aria-pressed="${payTeam}">Team</button><button type="button" data-pay="mine" aria-pressed="${!payTeam}">Mine</button></span>` : '';
  const bal = spend();
  el.innerHTML = `<span style="display:flex;justify-content:space-between;align-items:center;gap:10px">${payTeam ? `${esc(account.team.name)} · left today` : 'Balance'} <b class="bal">${usd(bal)}</b>${sw}</span>`
    + (m ? `<span>This image: about <b>${usd(m.estUsd, { max: 3 })}</b>. We hold up to ${usd(m.holdUsd, { max: 3 })} while it renders.</span>` : '');
  el.querySelectorAll('[data-pay]').forEach((b) => b.onclick = () => { payTeam = b.dataset.pay === 'team'; try { localStorage.setItem(PAY_KEY, payTeam ? 'team' : 'mine'); } catch {} renderPay(); });
  const enough = m && bal >= m.holdUsd;
  go.textContent = busy ? 'Making image…' : enough ? 'Make image' : 'Add balance';
  go.disabled = busy;
}

function renderModel() {
  const m = cur(); if (!m) return;
  try { localStorage.setItem(MODEL_KEY, m.id); } catch {}
  $('#im-model-info').innerHTML = `${esc(m.lab)} · zero retention via ${esc(m.zdrProviders.join(', '))}<br>≈ ${usd(m.estUsd, { max: 3 })} per image · $${m.imageOutPerM}/M image tokens${m.text ? ' · may add a short caption' : ''}`;
  $('#im-ref-wrap').hidden = !m.refs;
  if (!m.refs && ref) setRef(null);
  renderPay();
}

function renderAspects() {
  $('#im-aspects').innerHTML = ASPECTS.map((a) => {
    const [w, h] = a.split(':').map(Number), s = 14 / Math.max(w, h);
    return `<button type="button" data-a="${a}" aria-pressed="${a === aspect}"><i style="width:${Math.round(w * s)}px;height:${Math.round(h * s)}px"></i>${a}</button>`;
  }).join('');
  $('#im-aspects').querySelectorAll('button').forEach((b) => b.onclick = () => { aspect = b.dataset.a; renderAspects(); });
}

function setRef(url) {
  ref = url;
  const box = $('#im-ref');
  box.innerHTML = url
    ? `<img src="${url}" alt="Reference image"><span>Sent with your prompt, not kept.</span><button type="button" class="x" id="im-ref-x">Remove</button>`
    : '<button type="button" class="btn small ghost" id="im-ref-btn">Add an image</button><span>PNG, JPEG or WebP, under 8 MB</span>';
  if (url) $('#im-ref-x').onclick = () => setRef(null);
  else $('#im-ref-btn').onclick = () => $('#im-file').click();
}

// ---------- Galeri ----------
const urls = new Map();     // id → object URL
const urlOf = (it) => { if (!urls.has(it.id)) urls.set(it.id, it.blob ? URL.createObjectURL(it.blob) : it.url); return urls.get(it.id); };
const arVar = (a) => { const [w, h] = String(a || '1:1').split(':').map(Number); return (w / h).toFixed(4); };
const nameOf = (id) => MODELS.find((m) => m.id === id)?.name || id;

function cardHtml(it) {
  const r = it.receipt || {};
  const when = new Date(it.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fw = r.forwarded ? JSON.stringify(r.forwarded, null, 2) : '';
  return `<article class="im-card" data-id="${esc(it.id)}">
    <div class="pic" style="--ar:${arVar(it.aspect)}"><img src="${urlOf(it)}" alt="${esc(it.prompt.slice(0, 120))}" loading="lazy"></div>
    <div class="meta"><div class="prompt">${esc(it.prompt)}</div>
      <div class="sub">${esc(nameOf(it.model))} · ${esc(it.aspect)} · <b>${usd(r.costUsd ?? 0, { max: 4 })}</b> · ${esc(when)}${it.mem ? ' · not saved' : ''}${r.mock ? ' · test mode' : ''}</div></div>
    <div class="acts"><button type="button" data-act="dl">Download</button><button type="button" data-act="cp">Copy prompt</button><button type="button" data-act="rc">Receipt</button><button type="button" data-act="rm">Delete</button></div>
    <div class="rc">
      <div>Billed ${usd(r.costUsd ?? 0, { max: 6 })} (${r.costSource === 'openrouter_usage_cost' ? "OpenRouter's own cost" : 'from rates'}) · ${r.tokensIn ?? 0} prompt tokens · ${r.imageTokens ?? r.tokensOut ?? 0} image tokens at $${r.rateImageOut}/M</div>
      <div>Stored by GHOSTKEY: ${esc((r.stored || []).join(', '))}. Not stored: your prompt, the image${it.refUsed ? ', your reference image' : ''}.</div>
      ${r.generationId ? `<div>Generation ID ${esc(r.generationId)} · <a class="link" href="/api/receipt/${encodeURIComponent(r.generationId)}" target="_blank" rel="noopener">check against OpenRouter</a> (can take a minute to appear)</div>` : ''}
      ${fw ? `<div style="margin-top:8px">What we sent to OpenRouter (your wallet, IP and device are not in it):</div><pre>${esc(fw)}</pre>` : ''}
    </div>
  </article>`;
}

async function renderGallery() {
  const items = [...memOnly, ...(await allItems())].sort((a, b) => b.at - a.at);
  const g = $('#im-gal');
  const live = g.querySelector('.im-card.live');
  g.innerHTML = items.length ? items.map(cardHtml).join('') : (live ? '' : `<div class="im-empty"><b>No images yet.</b>Your images appear here, saved in this browser only.</div>`);
  if (live) g.prepend(live);
  $('#im-clear').hidden = !items.length;
  g.querySelectorAll('.im-card[data-id]').forEach((card) => {
    const it = items.find((x) => x.id === card.dataset.id);
    card.querySelector('.pic img').onclick = () => { const z = $('#im-zoom'); z.querySelector('img').src = urlOf(it); z.classList.add('on'); };
    card.querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
      const act = b.dataset.act;
      if (act === 'dl') {
        const a = document.createElement('a'); a.href = urlOf(it);
        const ext = (it.blob?.type || 'image/png').split('/')[1].replace('svg+xml', 'svg').replace('jpeg', 'jpg');
        a.download = `ghostkey-${it.model.split('/').pop()}-${new Date(it.at).toISOString().slice(0, 16).replace(/[:T]/g, '')}.${ext}`;
        document.body.appendChild(a); a.click(); a.remove();
      } else if (act === 'cp') copy(it.prompt, 'Prompt copied');
      else if (act === 'rc') card.classList.toggle('open');
      else if (act === 'rm') {
        const i = memOnly.findIndex((x) => x.id === it.id); if (i >= 0) memOnly.splice(i, 1); else await delItem(it.id);
        if (urls.has(it.id)) { URL.revokeObjectURL(urls.get(it.id)); urls.delete(it.id); }
        renderGallery();
      }
    });
  });
}

// ---------- Buat gambar ----------
async function generate(e) {
  e?.preventDefault();
  if (busy) return;
  if (!account) return signIn().then(() => location.reload()).catch((x) => x?.message && toast(x.message));
  const m = cur(), prompt = $('#im-prompt').value.trim();
  if (spend() < m.holdUsd) { location.href = payTeam ? '/account#team' : '/account'; return; }
  if (!prompt) { $('#im-prompt').focus(); return toast('Write a prompt first'); }
  busy = true; renderPay();
  const g = $('#im-gal'); g.querySelector('.im-empty')?.remove();
  const live = document.createElement('article');
  live.className = 'im-card live';
  live.innerHTML = `<div class="pic" style="--ar:${arVar(aspect)}"><span class="wait">Rendering on ${esc(m.name)} · <span>0</span>s</span></div><div class="meta"><div class="prompt">${esc(prompt)}</div></div>`;
  g.prepend(live);
  const t0 = Date.now(), tick = setInterval(() => { const s = live.querySelector('.wait span'); if (s) s.textContent = Math.round((Date.now() - t0) / 1000); }, 500);
  try {
    const j = await api('/api/image', { method: 'POST', body: { model: m.id, prompt, aspect, ...(ref ? { image: ref } : {}), ...(payTeam ? { payer: 'team' } : {}) } });
    const nosave = $('#im-nosave').checked;
    const items = j.images.map((url, i) => ({ id: `${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 7)}`, at: Date.now() + i, model: m.id, prompt, aspect,
      refUsed: !!ref, receipt: { ...j.receipt, forwarded: j.receipt.forwarded }, ...(url.startsWith('data:') ? { blob: toBlob(url) } : { url }) }));
    for (const it of items) { if (nosave) memOnly.unshift({ ...it, mem: true }); else if (!(await saveItem(it))) memOnly.unshift({ ...it, mem: true }); }
    // saldo dari struk
    if (payTeam) account.team.spendableUsd = Math.min(Number(j.receipt.balanceUsd), Number(j.receipt.keyDailyLimitLeftUsd ?? Infinity));
    else account.balanceUsd = j.receipt.balanceUsd;
    live.remove();
    await renderGallery();
    if (j.text) toast(j.text.slice(0, 160), 5000);
  } catch (x) {
    live.classList.remove('live'); live.classList.add('err');
    live.querySelector('.pic').innerHTML = `<span class="wait">${esc(x.body?.message || x.message || 'Something went wrong.')}</span>`;
    setTimeout(() => { live.remove(); renderGallery(); }, 9000);
  } finally {
    clearInterval(tick); busy = false; renderPay();
  }
}

// ---------- Mulai ----------
(async () => {
  chrome();
  renderAspects(); setRef(null);
  $('#im-prompt').addEventListener('input', (e) => { $('#im-count').textContent = `${e.target.value.length} / 4000`; });
  $('#im-prompt').addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') generate(e); });
  $('#im-form').addEventListener('submit', generate);
  $('#im-file').addEventListener('change', (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type) || f.size > 8 * 1024 * 1024) return toast('PNG, JPEG or WebP under 8 MB');
    const rd = new FileReader(); rd.onload = () => setRef(String(rd.result)); rd.readAsDataURL(f);
  });
  $('#im-clear').onclick = async () => { if (!confirm('Delete every image saved in this browser?')) return; memOnly.length = 0; await clearAll(); renderGallery(); };
  $('#im-zoom').onclick = () => $('#im-zoom').classList.remove('on');
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#im-zoom').classList.remove('on'); });
  const [models, m] = await Promise.all([api('/api/images/models').catch(() => []), me()]);
  MODELS = models; account = m;
  if (isMember()) { let p = null; try { p = localStorage.getItem(PAY_KEY); } catch {} payTeam = p ? p === 'team' : Number(account.balanceUsd) <= 0; }
  if (!MODELS.length) { $('#im-model').innerHTML = '<option>No zero-retention image model is available right now</option>'; $('#im-go').disabled = true; return; }
  let saved = null; try { saved = localStorage.getItem(MODEL_KEY); } catch {}
  $('#im-model').innerHTML = MODELS.map((x) => `<option value="${esc(x.id)}"${x.id === saved ? ' selected' : ''}>${esc(x.name)} · ≈ ${usd(x.estUsd, { max: 3 })}</option>`).join('');
  $('#im-model').onchange = renderModel;
  renderModel();
  await renderGallery();
  // tur pemandu (sekali untuk pengunjung baru; tombol "Tour" untuk memutar ulang)
  const tour = (start) => import('/js/tour.js').then((t) => start ? t.startTour({ steps: t.STEPS_IMAGES, key: 'gk.tour.images' })
    : t.maybeStartTour({ steps: t.STEPS_IMAGES, key: 'gk.tour.images', hasChats: (memOnly.length + document.querySelectorAll('.im-card[data-id]').length) > 0 })).catch(() => {});
  $('#im-tour').onclick = () => tour(true);
  tour(false);
})();

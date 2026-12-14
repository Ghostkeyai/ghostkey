// Aplikasi chat GHOSTKEY: pemilih model, percakapan hanya di localStorage, streaming SSE dari /api/chat,
// struk per jawaban (token × tarif = biaya) dan laci "What we sent" (receipt.forwarded).
import { api, chrome, getConfig, clientId, esc, usd, int, compact, rate, labOf, toast, copy, me, signIn, pix, downloadJson, ZDR_LIST, ago } from '/js/common.js';
import { jsonHtml } from '/js/jsonview.js';
import { initVault, openVault, changed as vaultChanged, forget as vaultForget } from '/js/vault.js';
import { readPdf, estTokens, docMessage, ERR_TEXT as PDF_ERR } from '/js/pdf-attach.js';
import { initVoice } from '/js/voice.js';
import { loadRules, saveRules, defaultRules, redactMessages, previewFor, previewHtml, kindsSummary, parseCustom, DEFAULT_KINDS } from '/js/redact.js';

const $ = (s, el = document) => el.querySelector(s);
const CID = clientId();
const KEY_CHATS = 'gk_chats';
const KEY_MODEL = 'gk_model';

let cfg = {}, account = null, MODELS = [], byId = new Map(), model = null;
// Anggota tim: bayar dari saldo tim ("Team") atau saldo sendiri ("Mine"). account.balanceUsd selalu = yang bisa dipakai sekarang.
let payTeam = false, ownBal = 0;
const PAY_KEY = 'gk.payer';
const isMember = () => account?.team?.role === 'member';
function setPayer(team) {
  if (!isMember()) { payTeam = false; return; }
  if (!payTeam) ownBal = Number(account.balanceUsd) || 0;
  payTeam = !!team;
  account.balanceUsd = payTeam ? Number(account.team.spendableUsd) || 0 : ownBal;
  try { localStorage.setItem(PAY_KEY, payTeam ? 'team' : 'mine'); } catch {}
}
// Saldo dari struk: tim = yang lebih kecil dari saldo tim dan sisa batas harian anggota
const receiptBal = (r) => r.paidBy === 'team' ? Math.min(Number(r.balanceUsd), Number(r.keyDailyLimitLeftUsd ?? Infinity)) : r.balanceUsd;
let chat = null;            // percakapan aktif
let busy = null;            // AbortController saat menjawab
let freeLeft = null;
let freeTotal = null;   // jatah dari /api/free (pemegang: per hari)
let holderFree = false; // true = jatah harian pemegang $GHOST
let filter = 'Free';

// Model bawaan: utamakan model hemat yang bisa memakai pesan gratis
const PREFERRED = [/^deepseek\/deepseek-.*(flash|chat)/, /^google\/gemini-.*flash(?!.*lite)/, /^openai\/gpt-.*mini/, /^meta-llama\/llama/, /^qwen\/qwen3/, /^mistralai\//];
const LAB_CHIPS = ['Free', 'Confidential', 'OpenAI', 'Anthropic', 'Google', 'xAI', 'DeepSeek', 'Qwen', 'Meta', 'Mistral', 'All'];
const SUGGEST = [
  'Explain zero data retention in two sentences.',
  'Write a polite email asking for a deadline extension.',
  'Give me 5 dinner ideas with chickpeas.',
  'What is a Merkle tree? Keep it simple.',
];
// Label ramah untuk daftar kolom yang dibuang server
const STRIP_LABEL = {
  ip_address: 'IP address', user_agent: 'Device (user agent)', cookies: 'Cookies', wallet_address: 'Wallet address',
  account_id: 'Account ID', user_field: '"user" field', metadata: '"metadata" field',
};
const STORED_LABEL = { model: 'Model name', tokens: 'Token count', cost: 'Cost', time: 'Time' };

// ---------- Penyimpanan percakapan (hanya di browser ini) ----------
const store = {
  all() { try { return JSON.parse(localStorage.getItem(KEY_CHATS) || '[]'); } catch { return []; } },
  write(list) {
    try { localStorage.setItem(KEY_CHATS, JSON.stringify(list)); vaultChanged(); return true; } catch { return false; }
  },
  save(c) {
    const list = this.all().filter((x) => x.id !== c.id);
    list.unshift(c);
    if (this.write(list.slice(0, 50))) return;
    // Penyimpanan penuh → buang isi pesan di salinan "forwarded" lama (struk tetap ada), lalu kurangi jumlah
    const slim = list.map((x) => ({ ...x, messages: x.messages.map((m) => (m.receipt?.forwarded?.body?.messages ? { ...m, receipt: { ...m.receipt, forwarded: { ...m.receipt.forwarded, body: { ...m.receipt.forwarded.body, messages: '[message text not kept in the saved copy, to save browser space]' } } } } : m)) }));
    if (!this.write(slim.slice(0, 50))) this.write(slim.slice(0, 10));
  },
  remove(id) { vaultForget(id); this.write(this.all().filter((x) => x.id !== id)); },
  wipe() { vaultForget(this.all().map((x) => x.id)); try { localStorage.removeItem(KEY_CHATS); } catch {} },
};

// ---------- Persona (hanya di browser ini) ----------
// Persona = nama + model + instruksi. Disimpan di localStorage, tidak pernah di server. Saat chat memakai persona,
// instruksinya dikirim sebagai pesan "system" pertama di setiap permintaan (terlihat di laci "What we sent").
const KEY_PERSONAS = 'gk_personas';
const MAX_NAME = 40, MAX_INSTR = 6000, MAX_PERSONAS = 40;
const STARTERS = [
  { name: 'Plain editor', instructions: "You are a careful editor. Fix grammar, cut filler and keep the writer's own voice. Return the edited text first, then at most three short notes on what you changed and why." },
  { name: 'Code reviewer', instructions: 'You review code like a senior engineer. List real bugs first, then risky patterns, then style. Quote the exact line for each point and show the fix. If the code is fine, say so in one line.' },
  { name: 'Explain it simply', instructions: 'Explain things to a smart beginner. Short sentences, one everyday example, no jargon unless you define it in the same sentence. End with one line the reader could repeat to a friend.' },
  { name: 'Translator', instructions: 'Translate whatever I send into natural English, or into the language I name at the start of my message. Keep the meaning and tone, not the word order. Return only the translation.' },
];
// Browser yang memblokir localStorage (mode privat ketat, uji otomatis): persona tetap jalan di memori tab ini saja
let pMem = null;
const personas = {
  all() {
    if (pMem) return pMem.slice();
    try { const l = JSON.parse(localStorage.getItem(KEY_PERSONAS) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
  },
  write(list) {
    const l = list.slice(0, MAX_PERSONAS);
    if (!pMem) { try { localStorage.setItem(KEY_PERSONAS, JSON.stringify(l)); vaultChanged(); return true; } catch {} }
    pMem = l;
    return 'tab';
  },
  get(id) { return this.all().find((x) => x.id === id) || null; },
  save(pp) { const list = this.all(); const i = list.findIndex((x) => x.id === pp.id); if (i >= 0) list[i] = pp; else list.unshift(pp); return this.write(list); },
  remove(id) { vaultForget(id); this.write(this.all().filter((x) => x.id !== id)); },
};
// rapikan persona dari berkas / masukan: hanya kolom yang dikenal, dipotong ke batas
function cleanPersona(x) {
  if (!x || typeof x !== 'object') return null;
  const name = String(x.name || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  const instructions = String(x.instructions || '').trim().slice(0, MAX_INSTR);
  if (!name || !instructions) return null;
  return { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, model: String(x.model || '').slice(0, 120), instructions, at: Date.now() };
}
// Lampiran PDF untuk pesan berikutnya: { state: 'reading'|'ready'|'error', name, i, n, doc, err }
let attached = null;
let webOn = false;           // pencarian web untuk pesan berikutnya saja; mati lagi sesudah terkirim
const DOC_MAX_CHARS = 200_000;      // ≈50k token: batas satu pesan berdokumen (server menolak >400k karakter total)
const DOC_FREE_CHARS = 100_000;     // tanpa saldo (pesan gratis): ≈25k token
let persona = null;          // persona untuk chat baru (chat lama membawa salinannya sendiri)
// aturan penyamaran (localStorage browser ini; mode hantu → hanya di memori)
let rdRules = loadRules(), rdOpen = false;
let ghostOn = false;         // mode hantu: chat sementara, TIDAK PERNAH ditulis ke localStorage; hilang saat pindah/muat ulang
let editing = null;          // { idx, prevDraft, prevWeb }: pesan pengguna terakhir yang sedang disunting

// Simpan chat ke browser ini, kecuali chat hantu (hanya hidup di memori tab)
const persist = (c) => { if (c && !c.ghost) store.save(c); };

// Mac → ⌘ / ⇧, lainnya → Ctrl / Shift
const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl';
const SHIFT = IS_MAC ? '⇧' : 'Shift';
const kbd = (...keys) => keys.map((k) => `<kbd>${esc(k)}</kbd>`).join('');
const keyText = (...keys) => keys.join(IS_MAC ? '' : '+');
const lastIndex = (list, role) => { for (let i = list.length - 1; i >= 0; i--) if (list[i].role === role) return i; return -1; };

// Ikon piksel lokal yang belum ada di common.js (pena = sunting, panah putar = ulang)
const ICO = {
  pen: ['......##', '.....#.#', '....#.#.', '...#.#..', '..#.#...', '.##.....', '###.....', '........'],
  cols: ['########', '#..##..#', '#..##..#', '#..##..#', '#..##..#', '#..##..#', '#..##..#', '########'],
  redo: ['..####.#', '.#....##', '#....###', '#.......', '#.......', '#......#', '.#....#.', '..####..'],
};
function ico(name, size = 10) {
  const rows = ICO[name];
  let d = '';
  rows.forEach((row, y) => { let x = 0; while (x < row.length) { if (row[x] !== '#') { x++; continue; } let w = 1; while (row[x + w] === '#') w++; d += `M${x} ${y}h${w}v1h-${w}z`; x += w; } });
  return `<svg viewBox="0 0 8 8" width="${size}" height="${size}" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;
}

// ---------- Markdown ringan yang aman (escape dulu, baru format) ----------
function md(text) {
  const blocks = String(text).split(/```/);
  return blocks.map((b, i) => {
    if (i % 2) { const nl = b.indexOf('\n'); return `<pre><code>${esc(nl >= 0 ? b.slice(nl + 1) : b)}</code></pre>`; }
    let h = esc(b)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g, '<a class="link" href="$2" target="_blank" rel="noopener noreferrer nofollow">$1</a>')
      .replace(/^### (.*)$/gm, '<h3>$1</h3>').replace(/^## (.*)$/gm, '<h2>$1</h2>').replace(/^# (.*)$/gm, '<h1>$1</h1>');
    h = h.replace(/(^|\n)((?:[-*] .*(?:\n|$))+)/g, (m, p, list) => `${p}<ul>${list.trim().split('\n').map((l) => `<li>${l.replace(/^[-*] /, '')}</li>`).join('')}</ul>`);
    h = h.replace(/(^|\n)((?:\d+\. .*(?:\n|$))+)/g, (m, p, list) => `${p}<ol>${list.trim().split('\n').map((l) => `<li>${l.replace(/^\d+\. /, '')}</li>`).join('')}</ol>`);
    return h.split(/\n{2,}/).map((p) => (/^<(h\d|ul|ol|pre)/.test(p.trim()) ? p : p.trim() ? `<p>${p.replace(/\n/g, '<br>')}</p>` : '')).join('');
  }).join('');
}

// ---------- Struk per jawaban ----------
// Tarif per 1M token. Server bisa mengirim tarif per token (angka sangat kecil) → ubah ke per 1M.
const perM = (v) => { const n = Number(v); if (!Number.isFinite(n)) return null; return n > 0 && n < 0.001 ? n * 1e6 : n; };

function receiptHtml(r, idx) {
  if (!r) return '';
  const m = byId.get(r.model);
  const ri = perM(r.rateIn ?? r.ratesPerM?.in) ?? m?.in ?? null;
  const ro = perM(r.rateOut ?? r.ratesPerM?.out) ?? m?.out ?? null;
  const tin = Number(r.tokensIn || 0), tout = Number(r.tokensOut || 0);
  const calc = ri != null && ro != null ? (tin * ri + tout * ro) / 1e6 : null;
  const cost = Number(r.costUsd ?? calc ?? 0);
  // Biaya yang ditagih = biaya yang dilaporkan OpenRouter; bisa sedikit beda dari hitungan token × tarif
  const differs = calc != null && Math.abs(calc - cost) > Math.max(0.0000015, cost * 0.02);
  const w = r.web;
  const paid = r.freeLeft != null
    ? `Free message · ${int(r.freeLeft)} left`
    : r.paidBy === 'team' ? `Paid by ${esc(account?.team?.name || 'your team')} · ${usd(receiptBal(r))} left today`
    : r.balanceUsd != null ? `Paid from balance · ${usd(r.balanceUsd)} left` : r.paidBy === 'free' ? 'Free message' : 'Paid from balance';
  const stored = (r.stored || ['model', 'tokens', 'cost', 'time']).join(', ');
  return `<div class="rcpt">
    ${w ? sourcesHtml(w) : ''}
    <div class="rcpt-math">
      <span><b>${int(tin)}</b> in × ${rate(ri)}</span><span class="op">+</span>
      <span><b>${int(tout)}</b> out × ${rate(ro)}</span><span class="op">per 1M</span><span class="op">${differs ? '· billed' : '='}</span>
      <span class="total">${usd(cost, { max: 6 })}</span>
    </div>
    ${r.mock ? '<div class="why" style="color:var(--gold)">Local test mode: this answer is a placeholder, no model was called and nothing was billed.</div>' : ''}
    ${w ? `<div class="why">Tokens at listed rates: ${usd(calc ?? 0, { max: 7 })}. Billed is the exact cost OpenRouter reported, which includes ${esc(w.engine)}'s ${usd(w.feeUsd, { max: 4 })} search fee. The page text the model read counts as input tokens.</div>`
      : differs ? `<div class="why">At listed rates this would be ${usd(calc, { max: 7 })}. Billed is the exact cost OpenRouter reported for this answer, which differs when the provider that served it charges another rate or reasoning or cached tokens are counted.</div>` : ''}
    <div class="rcpt-foot">
      <span class="paid">${esc(paid)}</span>
      <span>Stored: ${esc(stored)}</span>
      <button class="sent" type="button" data-sent="${idx}">${pix('eye', 12)}What we sent</button>
    </div>
    ${r.generationId ? `<div class="rcpt-id">
      <span title="OpenRouter generation ID">Gen <b>${esc(r.generationId.slice(0, 18))}…</b></span>
      ${r.forwardedSha256 ? `<span title="SHA-256 of the exact body sent to OpenRouter. Not stored on our server.">Sent SHA-256 <b>${esc(r.forwardedSha256.slice(0, 12))}…</b></span>` : ''}
      <button class="sent" type="button" data-check="${esc(r.generationId)}">Check against OpenRouter</button>
      <span class="rcpt-res" data-res="${esc(r.generationId)}"></span>
    </div>` : ''}
  </div>`;
}

// Sumber pencarian web (dari anotasi url_citation OpenRouter). Tautan dibuka tanpa referrer.
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
function sourcesHtml(w) {
  const list = Array.isArray(w.sources) ? w.sources.filter((x) => /^https?:\/\//i.test(x?.url || '')) : [];
  return `<div class="srcs">
    <div class="srcs-h"><span>${pix('globe', 10)} Sources · searched by ${esc(w.engine || 'Exa')}</span><a href="/docs#web-search" target="_blank" rel="noopener">Who sees the search</a></div>
    ${list.length ? `<ol>${list.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(x.title || host(x.url))}</a><span>${esc(host(x.url))}</span></li>`).join('')}</ol>`
      : '<div class="none">The search ran, but the model did not cite any page.</div>'}
  </div>`;
}

// Cek struk ke catatan OpenRouter sendiri (/api/receipt/:id); catatan bisa butuh ±1 menit sebelum tersedia
async function checkReceipt(id) {
  const out = document.querySelector(`[data-res="${CSS.escape(id)}"]`);
  if (!out) return;
  out.className = 'rcpt-res'; out.textContent = 'Checking…';
  try {
    const r = await fetch(`/api/receipt/${encodeURIComponent(id)}`);
    const j = await r.json();
    if (r.status === 202) { out.textContent = 'OpenRouter is still publishing this record. Try again in a minute.'; return; }
    if (!r.ok) { out.textContent = j.message || 'Could not check right now.'; return; }
    out.className = 'rcpt-res ' + (j.match ? 'ok' : 'bad');
    out.innerHTML = `OpenRouter recorded ${usd(j.openrouter.costUsd, { max: 6 })}${j.openrouter.provider ? ` via ${esc(j.openrouter.provider)}` : ''} · we billed ${usd(j.ghostkey.billedUsd, { max: 6 })} · ${j.match ? 'match ✓' : 'mismatch'} · <a class="link" href="/api/receipt/${encodeURIComponent(id)}" target="_blank" rel="noopener">raw</a>`;
  } catch { out.textContent = 'Could not check right now.'; }
}

// ---------- Model ----------
function setModel(m) {
  if (!m) return;
  model = m;
  $('#m-name').textContent = m.name;
  $('#m-rate').textContent = `${rate(m.in)} in · ${rate(m.out)} out /1M`;
  // Model Confidential: tautan ke laporan atestasi enclave penyedia (bisa dicek tanpa akun)
  const cf = $('#m-conf');
  if (cf) {
    cf.hidden = !m.confidential;
    if (m.confidential) {
      cf.href = m.confidential.verify;
      cf.title = `Confidential: runs inside a hardware enclave (${m.confidential.tee}) at ${m.confidential.provider}. The attestation is a signed report that proves which code runs there. Click to open it.`;
      cf.setAttribute('aria-label', `Enclave: check the attestation for ${m.name} (opens in a new tab)`);
    }
  }
  $('#model-btn').setAttribute('aria-label', `Model: ${m.name}, zero data retention. Change model`);
  if (!ghostOn) { try { localStorage.setItem(KEY_MODEL, m.id); } catch {} }   // mode hantu: tidak menulis apa pun ke browser
  if (editing || chat) refreshActs();
  if (webOn && m.confidential) { webOn = false; renderWeb(); toast('Web search is off: Confidential models keep the request inside the enclave'); }
  if (attached) renderAtt();
}

function defaultModel() {
  const want = new URLSearchParams(location.search).get('model');
  if (want && byId.get(want)) return byId.get(want);
  let saved = null; try { saved = localStorage.getItem(KEY_MODEL); } catch {}
  if (saved && byId.get(saved)) return byId.get(saved);
  for (const re of PREFERRED) { const m = MODELS.find((x) => x.freeEligible && re.test(x.id)); if (m) return m; }
  return MODELS.find((x) => x.freeEligible) || MODELS[0];
}

function renderPicker() {
  const q = $('#m-search').value.trim().toLowerCase();
  let list;
  if (q) {
    const terms = q.split(/\s+/);
    list = MODELS.filter((m) => terms.every((t) => m._hay.includes(t)));
  } else {
    list = MODELS.filter((m) => (filter === 'All' ? true : filter === 'Free' ? m.freeEligible : filter === 'Confidential' ? !!m.confidential : m._lab === filter));
  }
  const shown = list.slice(0, 300);
  $('#m-list').innerHTML = shown.length ? shown.map((m) => {
    const prov = m.zdrProviders?.length ? `${m.zdrProviders.length} ZDR provider${m.zdrProviders.length === 1 ? '' : 's'}` : 'ZDR';
    return `<button class="mrow${m.id === model?.id ? ' sel' : ''}" data-id="${esc(m.id)}" type="button">
      <span class="n">${esc(m.name)}<span class="tag zdr" title="Zero data retention: the model provider keeps nothing after answering${m.zdrProviders?.length ? `. Providers: ${esc(m.zdrProviders.join(', '))}` : ''}">${prov}</span>${m.confidential ? `<span class="tag solid" title="Confidential: runs inside a hardware enclave (${esc(m.confidential.tee)}) at ${esc(m.confidential.provider)}. Its attestation proves which code runs there.">Confidential</span>` : ''}${m.freeEligible ? '<span class="tag gold" title="Works with free messages">Free OK</span>' : ''}</span>
      <span class="p">${rate(m.in)} / ${rate(m.out)}<small>in / out per 1M</small></span>
      <span class="id">${esc(m.id)} · ${compact(m.context)} context</span>
    </button>`;
  }).join('') + (list.length > shown.length ? `<div class="empty" style="margin:12px">Showing 300 of ${int(list.length)}. Type to narrow it down.</div>` : '')
    : `<div class="empty" style="margin:16px">${pix('ghost', 36)}No model matches “${esc(q)}”.</div>`;
}
function renderLabChips() {
  const count = (c) => (c === 'All' ? MODELS.length : c === 'Free' ? MODELS.filter((m) => m.freeEligible).length : c === 'Confidential' ? MODELS.filter((m) => m.confidential).length : MODELS.filter((m) => m._lab === c).length);
  $('#m-labs').innerHTML = LAB_CHIPS.filter((c) => count(c) > 0).map((c) => `<button type="button" data-lab="${c}" aria-pressed="${filter === c}">${c === 'Free' ? 'Free OK' : c}<span class="n">${count(c)}</span></button>`).join('');
}
let pickFor = null;          // null = model chat · fungsi = pilih model untuk editor persona
function openPicker(f, forFn = null) {
  if (!MODELS.length) return;
  pickFor = forFn;
  if (f) filter = f;
  renderLabChips();
  $('#picker').classList.add('open');
  $('#m-search').value = '';
  renderPicker();
  setTimeout(() => $('#m-search').focus(), 30);
}
const closePicker = () => { $('#picker').classList.remove('open'); pickFor = null; };

// ---------- Meteran: pesan gratis / saldo ----------
function renderMeter() {
  const el = $('#meter');
  if (isMember()) {
    // anggota tim: sakelar Team / Mine, selalu tampil (juga saat salah satunya kosong)
    el.innerHTML = `<span class="pay-sw" role="group" aria-label="Pay with"><button type="button" data-pay="team" aria-pressed="${payTeam}">Team</button><button type="button" data-pay="mine" aria-pressed="${!payTeam}">Mine</button></span>`
      + `<a class="bal" href="/account#team" title="${payTeam ? esc(account.team.name) + ': what you can spend today' : 'Your own balance'}">${usd(account.balanceUsd)}</a>`;
    el.querySelectorAll('[data-pay]').forEach((b) => b.onclick = () => { setPayer(b.dataset.pay === 'team'); renderMeter(); if (typeof renderWeb === 'function') renderWeb(); });
    return;
  }
  if (account && Number(account.balanceUsd) > 0) {
    el.innerHTML = `<span class="lbl">Balance</span><a class="bal" href="/account" title="Open your account">${usd(account.balanceUsd)}</a>`;
    return;
  }
  const total = Number(freeTotal ?? cfg.freeMessages ?? 10);
  const left = freeLeft == null ? null : Math.max(0, Number(freeLeft));
  const cells = left == null ? '' : `<span class="cells" aria-hidden="true">${Array.from({ length: Math.min(total, 20) }, (_, i) => `<i class="${i < left ? 'on' : ''}"></i>`).join('')}</span>`;
  const txt = left == null ? 'Free messages' : holderFree ? `<span title="$GHOST holder: free messages reset at 00:00 UTC">Holder · ${left}/${total} today</span>` : `Free ${left}/${total}`;
  const act = account
    ? '<a class="btn small" href="/account">Add balance</a>'
    : '<button class="btn small" id="m-signin" type="button"><span class="signin-lbl">Sign in to use balance</span><span class="show-s">Sign in</span></button>';
  el.innerHTML = `<span class="lbl">${txt}</span>${cells}${act}`;
  const b = $('#m-signin');
  if (b) {
    b.onclick = () => signIn().then(() => location.reload()).catch((e) => e?.message && toast(e.message));
  }
}

async function refreshFree() {
  try { const f = await api(`/api/free?clientId=${CID}`); freeLeft = f.freeLeft; freeTotal = f.freeMessages ?? null; holderFree = !!f.holder; } catch { freeLeft = null; }
  renderMeter();
  const p = $('#prompt');
  if (account && Number(account.balanceUsd) > 0) p.placeholder = 'Ask anything.';
  else if (freeLeft > 0) p.placeholder = `Ask anything (${freeLeft} free left)`;
  else if (freeLeft === 0) p.placeholder = account ? 'Add balance to keep chatting.' : 'Sign in and add balance to keep chatting.';
  if (compareOn) renderCompare();
}

// ---------- Daftar percakapan ----------
// Teks yang bisa dicari per pesan: pertanyaan + nama PDF (bukan isi PDF), atau jawaban
const msgText = (m) => (m.role === 'user'
  ? `${m.doc ? `${m.doc.name} ` : ''}${m.doc ? (m.ask ?? '') : (typeof m.content === 'string' ? m.content : '')}`
  : String(m.content || ''));
// Escape lalu tandai setiap kata cari dengan <mark> (tidak pernah menyisipkan HTML dari isi chat)
function hl(text, terms) {
  text = String(text || '');
  const low = text.toLowerCase();
  if (!terms.length || low.length !== text.length) return esc(text);
  const rg = [];
  for (const t of terms) { let i = 0; while (t && (i = low.indexOf(t, i)) >= 0) { rg.push([i, i + t.length]); i += t.length; } }
  if (!rg.length) return esc(text);
  rg.sort((a, b) => a[0] - b[0]);
  const merged = [rg[0].slice()];
  for (const [s, e] of rg.slice(1)) { const last = merged[merged.length - 1]; if (s <= last[1]) last[1] = Math.max(last[1], e); else merged.push([s, e]); }
  let out = '', at = 0;
  for (const [s, e] of merged) { out += esc(text.slice(at, s)) + `<mark>${esc(text.slice(s, e))}</mark>`; at = e; }
  return out + esc(text.slice(at));
}
function snippet(text, term) {
  const flat = String(text || '').replace(/\s+/g, ' ');
  const i = flat.toLowerCase().indexOf(term);
  if (i < 0) return flat.slice(0, 90);
  const s = Math.max(0, i - 28), e = Math.min(flat.length, i + term.length + 70);
  return `${s > 0 ? '…' : ''}${flat.slice(s, e)}${e < flat.length ? '…' : ''}`;
}
const searchTerms = () => [...new Set(($('#c-search')?.value || '').trim().toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);

function renderConvs() {
  const list = store.all();
  const terms = searchTerms();
  let rows = list.map((c) => ({ c, snip: '' }));
  if (terms.length) {
    rows = list.map((c) => {
      const title = c.title || 'Untitled', texts = (c.messages || []).map(msgText);
      const hay = `${title}\n${texts.join('\n')}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) return null;
      // kata yang tidak ada di judul → tunjukkan potongan pesan tempat kata itu muncul
      const miss = terms.find((t) => !title.toLowerCase().includes(t));
      const tx = miss ? texts.find((x) => x.toLowerCase().includes(miss)) : '';
      return { c, snip: tx ? snippet(tx, miss) : '' };
    }).filter(Boolean);
  }
  $('#conv-count').textContent = !list.length ? '' : terms.length ? `${int(rows.length)} of ${int(list.length)}` : int(list.length);
  $('#convs').innerHTML = rows.length
    ? rows.map(({ c, snip }) => `<button class="conv${chat?.id === c.id ? ' on' : ''}" data-id="${esc(c.id)}" type="button"${chat?.id === c.id ? ' aria-current="true"' : ''}><b>${hl(c.title || 'Untitled', terms)}</b>${snip ? `<span class="snip">${hl(snip, terms)}</span>` : ''}<span>${c.persona ? `${esc(c.persona.name)} · ` : ''}${esc(byId.get(c.model)?.name || c.model || '')} · ${ago(c.at)}</span></button>`).join('')
    : terms.length ? '<div class="none">No chats match</div>'
    : '<div class="none">No chats yet. They are saved here, in this browser only.</div>';
}
function focusSearch() {
  const shell = $('#shell');
  if (getComputedStyle($('#side-toggle')).display !== 'none') shell.classList.add('side-open');   // HP: buka sidebar dulu
  const s = $('#c-search');
  s.focus(); s.select();
}

function helloHtml() {
  if (compareOn) return cmpHelloHtml();
  const total = cfg.freeMessages ?? 10;
  if (persona) return `<div class="hello">
    <img class="g3d big" src="/img/ghost-3d-256.webp" alt="" width="84" height="84">
    <h1><span class="px">${esc(persona.name)}</span></h1>
    <p>Your persona, on ${esc(byId.get(persona.model)?.name || model?.name || 'the model above')}. Its instructions go out as the first message of every request. Open "What we sent" under any answer to see them.</p>
    <div class="p-preview">${esc(persona.instructions.slice(0, 420))}${persona.instructions.length > 420 ? '…' : ''}</div>
    <div class="sugs"><button type="button" data-pedit="${esc(persona.id)}">Edit persona</button><button type="button" data-pclear>Chat without a persona</button></div>
  </div>`;
  return `<div class="hello">
    <img class="g3d big" src="/img/ghost-3d-256.webp" alt="" width="84" height="84">
    <h1>200+ AI models. <span class="px">None of you.</span></h1>
    <p>${account && Number(account.balanceUsd) > 0 ? 'Every answer shows its exact cost and the request we sent.' : `${total} free messages. No wallet needed. Every answer shows its exact cost and the request we sent.`}</p>
    <div class="sugs">${SUGGEST.map((s) => `<button type="button" data-sug="${esc(s)}">${esc(s)}</button>`).join('')}</div>
    <button type="button" class="tour-cta" data-tour>New here? Take the 1-minute tour <span aria-hidden="true">→</span></button>
    <div class="facts">
      <div><b>Removed</b>Your wallet, IP and device never reach the model. <a href="/privacy#inspector">Check it ↗</a></div>
      <div><b>Zero retention</b>Only providers that keep nothing after answering. <a href="${ZDR_LIST}" target="_blank" rel="noopener">Public list ↗</a></div>
      <div><b>Same price</b>OpenRouter's price. No markup, no top-up fee. <a href="/models#compare">Compare ↗</a></div>
    </div>
  </div>`;
}

function newChat() {
  if (busy) busy.abort();
  cancelEdit();
  chat = null;
  cmp = null;
  renderPersonaUi();
  $('#thread').innerHTML = helloHtml();
  renderConvs();
  renderChatTools();
  closeSide();
  $('#prompt').focus();
}

function msgEl(m, idx) {
  const el = document.createElement('div');
  el.className = `msg ${m.role === 'user' ? 'user' : 'ai'}`;
  if (idx != null) el.dataset.i = idx;
  const acts = '<div class="acts" role="group" aria-label="Message actions"></div>';
  if (m.role === 'user') {
    const shown = m.doc ? (m.ask ?? '') : (typeof m.content === 'string' ? m.content : '');
    el.innerHTML = `<div class="bubble">${m.web ? `<div class="web-chip">${pix('globe', 12)}Web search on for this message</div>` : ''}${m.doc ? `<div class="doc-chip">${pix('doc', 12)}<b>${esc(m.doc.name)}</b><span>${int(m.doc.pages)} page${m.doc.pages === 1 ? '' : 's'} · read in this browser</span></div>` : ''}${esc(shown)}${m.masked ? `<button class="rd-chip" type="button" data-rdmsg aria-expanded="false" title="Masked in this browser before sending. Click to see what the model got.">${pix('shield', 10)}${int(m.masked)} masked before sending</button>` : ''}</div>${acts}`;
  } else {
    el.innerHTML = `<div class="who">${pix('ghost', 14)}${esc(byId.get(m.model)?.name || m.model || '')}</div><div class="body">${md(m.content)}</div>${acts}${receiptHtml(m.receipt, idx)}`;
  }
  return el;
}

// Gambar ulang seluruh utas dari chat.messages (dipakai saat memuat, menyunting, mengulang)
function renderThread() {
  const t = $('#thread');
  t.innerHTML = '';
  (chat?.messages || []).forEach((m, i) => t.appendChild(msgEl(m, i)));
  refreshActs();
}

// Tombol per pesan: Sunting (pesan pengguna terakhir), Salin + Ulang (setiap jawaban)
function refreshActs() {
  const c = chat;
  const msgs = c?.messages || [];
  const lastUser = lastIndex(msgs, 'user'), lastAi = lastIndex(msgs, 'assistant');
  for (const el of $('#thread').querySelectorAll('.msg[data-i]')) {
    const i = Number(el.dataset.i), m = msgs[i], box = el.querySelector(':scope > .acts');
    el.classList.toggle('editing', !!(editing && editing.idx === i && m?.role === 'user'));
    if (!box) continue;
    if (!m) { box.innerHTML = ''; continue; }
    let h = '';
    if (m.role === 'user') {
      if (i === lastUser && !busy) h = editing?.idx === i
        ? `<button class="act" type="button" data-edit-x aria-label="Cancel editing">${ico('pen')}Cancel edit</button>`
        : `<button class="act" type="button" data-edit="${i}" aria-label="Edit your last message" title="Edit: put this message back in the box. Sending replaces it and the answer after it.">${ico('pen')}Edit</button>`;
    } else {
      if (m.content) h += `<button class="act" type="button" data-copy="${i}" aria-label="Copy this answer" title="Copy the answer as raw text">${pix('copy', 10)}Copy</button>`;
      if (!busy && i > 0) {
        const later = msgs.length - 1 - i;
        const who = model?.name || 'the selected model';
        const tip = `Regenerate with ${who}${i === lastAi ? ` (${keyText(MOD, SHIFT, 'G')})` : `. Removes the ${later} later message${later === 1 ? '' : 's'}`}. The new answer gets its own receipt.`;
        h += `<button class="act" type="button" data-regen="${i}" aria-label="${esc(tip)}" title="${esc(tip)}">${ico('redo')}Regenerate</button>`;
      }
    }
    box.innerHTML = h;
  }
  renderChatTools();
}
// Tombol ekspor Markdown di bilah atas: hanya saat ada chat berisi
function renderChatTools() {
  const b = $('#md-export');
  if (b) b.hidden = !(chat?.messages?.length);
}

function loadChat(c) {
  if (busy) busy.abort();
  cancelEdit();
  // memilih chat tersimpan = keluar dari mode hantu; chat hantu hilang
  if (ghostOn) { const had = chat?.ghost && chat.messages.length; ghostOn = false; renderGhost(); if (had) toast('Ghost chat closed. It was never saved.'); }
  if (compareOn) { compareOn = false; cmp = null; renderCompare(); }
  chat = c;
  renderThread();
  if (c.model && byId.get(c.model)) setModel(byId.get(c.model));
  persona = c.persona ? (personas.get(c.persona.id) || c.persona) : null;
  renderPersonaUi();
  renderConvs();
  closeSide();
  scrollEnd();
}

// ---------- Sunting pesan terakhir ----------
function startEdit(i, override) {
  if (busy) return toast('Wait for the answer to finish');
  const m = chat?.messages[i];
  if (!m || m.role !== 'user') return;
  if (!editing) editing = { prevDraft: $('#prompt').value, prevWeb: webOn };
  editing.idx = i;
  const ta = $('#prompt');
  ta.value = override ?? (m.doc ? (m.ask ?? '') : String(m.content || ''));
  // pesan asli memakai pencarian web → nyalakan lagi bila masih boleh (catatan biayanya ikut tampil)
  if (m.web && !webOn && !webWhyNot()) { webOn = true; renderWeb(); }
  autosize(); renderEdit(); refreshActs();
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
function cancelEdit() {
  if (!editing) return;
  const e = editing;
  editing = null;
  $('#prompt').value = e.prevDraft || '';
  if (webOn && !e.prevWeb) { webOn = false; renderWeb(); }
  autosize(); renderEdit(); refreshActs();
}
function renderEdit() {
  const n = $('#edit-note');
  const m = editing && chat?.messages[editing.idx];
  if (!m) { n.hidden = true; n.innerHTML = ''; return; }
  const after = chat.messages.length - 1 - editing.idx;
  n.hidden = false;
  n.innerHTML = `${ico('pen', 12)}<span class="t"><b>Editing your last message.</b> Sending replaces it${after ? ' and the answer after it' : ''}.${m.doc ? ` The PDF ${esc(m.doc.name)} stays attached.` : ''}</span><button class="act" type="button" data-edit-x aria-label="Cancel editing">Cancel</button>`;
}

// ---------- Mode hantu ----------
function renderGhost() {
  $('#ghost-sw').setAttribute('aria-checked', ghostOn ? 'true' : 'false');
  $('#ghost-bar').hidden = !ghostOn;
  $('.main').classList.toggle('ghosting', ghostOn);
}
function setGhost(on) {
  if (on === ghostOn) return;
  const had = chat?.ghost && chat.messages.length;
  ghostOn = on;
  renderGhost();
  newChat();                 // mulai chat baru: hantu bila menyala, chat tersimpan biasa bila mati
  if (!on && had) toast('Ghost chat closed. It was never saved.');
}

// ---------- Salin + ekspor Markdown ----------
function chatMarkdown(c) {
  const name = (id) => byId.get(id)?.name || id || 'Assistant';
  const line = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const L = [`# ${line(c.title) || 'Untitled chat'}`, ''];
  const meta = [`Exported from GHOSTKEY on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`];
  if (c.persona) meta.push(`persona: ${line(c.persona.name)}`);
  L.push(`_${meta.join(' · ')}._`, '');
  L.push(c.ghost ? '_Ghost chat: it was never saved. This file is the only copy._' : '_This chat is saved only in the browser it came from. Our server keeps no copy._', '');
  for (const m of c.messages) {
    L.push('---', '');
    if (m.role === 'user') {
      L.push('## You', '');
      if (m.doc) L.push(`> Attached PDF: ${line(m.doc.name)} (${int(m.doc.pages)} page${m.doc.pages === 1 ? '' : 's'}). Its text was read in the browser and is not repeated here.`, '');
      if (m.web) L.push('> Web search was on for this message.', '');
      L.push(m.doc ? String(m.ask || '') : String(m.content || ''), '');
    } else {
      L.push(`## ${line(name(m.model))}`, '');
      L.push(m.content || '_No answer text._', '');
      const r = m.receipt;
      const src = Array.isArray(r?.web?.sources) ? r.web.sources.filter((x) => /^https?:\/\//i.test(x?.url || '')) : [];
      if (src.length) L.push('Sources:', '', ...src.map((x, k) => `${k + 1}. [${line(x.title || host(x.url)).replace(/[[\]]/g, '\\$&')}](${x.url})`), '');
      if (r) L.push(`_Receipt: ${int(r.tokensIn || 0)} in + ${int(r.tokensOut || 0)} out tokens · ${usd(Number(r.costUsd ?? 0), { max: 6 })}${r.generationId ? ` · generation ${r.generationId}` : ''}${r.mock ? ' · local test mode' : ''}_`, '');
    }
  }
  return L.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
function exportMarkdown() {
  const c = chat;
  if (!c?.messages?.length) return toast('Nothing to export yet');
  const blob = new Blob([chatMarkdown(c)], { type: 'text/markdown;charset=utf-8' });
  const slug = String(c.title || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'chat';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `ghostkey-${slug}-${new Date().toISOString().slice(0, 10)}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Markdown file built in this browser');
}

// ---------- Pintasan papan ketik ----------
function renderKeys() {
  const rows = [
    [kbd(MOD, 'K'), 'Search chats'],
    [kbd(MOD, SHIFT, 'O'), 'New chat'],
    [kbd(MOD, SHIFT, 'G'), 'Regenerate the last answer'],
    [kbd(MOD, SHIFT, 'C'), 'Compare models side by side'],
    [kbd('Esc'), 'Stop generating, or close a panel'],
    [kbd('Enter'), 'Send'],
    [kbd(SHIFT, 'Enter'), 'New line'],
    [kbd(MOD, '/'), 'Show this list'],
  ];
  $('#keys-list').innerHTML = rows.map(([k, t]) => `<li><span>${t}</span><span class="k">${k}</span></li>`).join('');
}
let keysReturn = null;
const keysOpen = () => !$('#keys').hidden;
function openKeys() { keysReturn = document.activeElement; $('#keys').hidden = false; $('#keys-btn').setAttribute('aria-expanded', 'true'); $('#keys-x').focus(); }
function closeKeys() {
  if (!keysOpen()) return;
  $('#keys').hidden = true; $('#keys-btn').setAttribute('aria-expanded', 'false');
  if (keysReturn && document.contains(keysReturn)) keysReturn.focus();
  keysReturn = null;
}
function regenLast() {
  if (busy) return;
  const i = chat ? lastIndex(chat.messages, 'assistant') : -1;
  if (i < 1) return toast('No answer to regenerate yet');
  regenerate(i);
}

const scrollEnd = () => { const w = $('#thread-wrap'); w.scrollTop = w.scrollHeight; };

// Kotak galat dengan tindakan yang jelas
function errorBlock(code, message) {
  const total = freeTotal ?? cfg.freeMessages ?? 10;
  const text = {
    sign_in: `You have used your ${total} free messages. Sign in with a wallet and add balance to keep chatting.`,
    top_up: holderFree && !(Number(account?.balanceUsd) > 0) ? `You have used today's ${total} holder messages. They reset at 00:00 UTC. Add balance to keep going now.` : 'Your balance is too low for this message. Add balance, or switch to a cheaper model.',
    model_needs_balance: 'Free messages work only with low-cost models (marked Free OK). Pick one, or sign in and add balance.',
    free_paused: 'Free messages are paused for today because the daily free budget is used up. Sign in and add balance to keep chatting.',
    bad_model: 'This model is not available right now. Pick another one.',
    team_top_up: 'Your team balance is empty. Ask the team owner to add balance, or switch to Mine.',
    team_cap: 'You have used your daily team limit. It resets at 00:00 UTC. The owner can raise it, or switch to Mine.',
    web_balance: `Web search needs a balance. Each search costs ${usd(cfg.webSearch?.feeUsd ?? 0.007, { max: 4 })} on top of the tokens, so free messages cannot use it.`,
  }[code] || message || 'Something went wrong. Try again.';
  const actions = {
    sign_in: '<button class="btn small" data-act="signin" type="button">Sign in</button><a class="btn small ghost" href="/account">How balance works</a>',
    top_up: '<a class="btn small" href="/account">Add balance</a><button class="btn small ghost" data-act="free" type="button">Pick a cheaper model</button>',
    model_needs_balance: `<button class="btn small" data-act="free" type="button">Show Free OK models</button>${account ? '<a class="btn small ghost" href="/account">Add balance</a>' : '<button class="btn small ghost" data-act="signin" type="button">Sign in</button>'}`,
    free_paused: account ? '<a class="btn small" href="/account">Add balance</a>' : '<button class="btn small" data-act="signin" type="button">Sign in</button>',
    bad_model: '<button class="btn small" data-act="pick" type="button">Choose a model</button>',
    web_balance: account ? '<a class="btn small" href="/account">Add balance</a>' : '<button class="btn small" data-act="signin" type="button">Sign in</button>',
  };
  return `<div class="err">${esc(text)}${actions[code] ? `<div class="acts">${actions[code]}</div>` : ''}</div>`;
}

// ---------- Kirim + baca stream ----------
async function send(text) {
  if (busy) { busy.abort(); return; }
  if (compareOn) return sendCompare(text);
  text = String(text || '').trim();
  if (attached?.state === 'reading') return toast('Still reading the PDF');
  const doc = attached?.state === 'ready' ? attached.doc : null;
  if (doc && docBlocked(doc)) return toast(docBlocked(doc));
  // Sunting: giliran yang disunting + semua sesudahnya diganti. PDF lama ikut bila tidak ada PDF baru.
  const ed = editing && chat && chat.messages[editing.idx]?.role === 'user' ? { idx: editing.idx } : null;
  const keep = ed && !doc && chat.messages[ed.idx].doc ? chat.messages[ed.idx] : null;
  if (!text && !doc && !keep) return;
  if (!model) return toast('Models are still loading');
  const ask = text || 'Summarize this document.';
  if (!chat) {
    chat = { id: 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: (doc ? `${doc.name}: ${ask}` : text).slice(0, 70), model: model.id, messages: [], at: Date.now(),
      persona: persona ? { id: persona.id, name: persona.name, instructions: persona.instructions } : null };
    if (ghostOn) chat.ghost = true;           // chat hantu: persist() tidak pernah menulisnya
    $('#thread').innerHTML = '';
  }
  const c = chat;
  const before = c.messages.slice(), oldTitle = c.title;
  if (ed) {
    c.messages = c.messages.slice(0, ed.idx);
    if (ed.idx === 0) c.title = (doc ? `${doc.name}: ${ask}` : keep ? `${keep.doc.name}: ${ask}` : text).slice(0, 70);
    editing = null; renderEdit();
    renderThread();
  }
  c.model = model.id;
  // Dokumen: teks PDF (dibaca di browser) + pertanyaan jadi satu pesan biasa; berkasnya tidak pernah dikirim
  let userMsg;
  if (doc) userMsg = { role: 'user', content: docMessage(doc, ask), ask, doc: { name: doc.name, pages: doc.pages, chars: doc.chars } };
  else if (keep) {
    const old = String(keep.content || ''), oldAsk = String(keep.ask ?? '');
    const prefix = oldAsk && old.endsWith(oldAsk) ? old.slice(0, old.length - oldAsk.length) : `${old}\n\n`;
    userMsg = { role: 'user', content: prefix + ask, ask, doc: { ...keep.doc } };
  } else userMsg = { role: 'user', content: text };
  const web = webOn;
  if (web) userMsg.web = true;
  const rdPrefix = [...(c.persona?.instructions ? [{ role: 'system', content: c.persona.instructions }] : []), ...c.messages.slice(-29)];
  const rdN = previewFor(rdPrefix, userMsg.content, rdRules, { wallet: account?.wallet }).hits.length;
  if (rdN) userMsg.masked = rdN;
  c.messages.push(userMsg);
  const t = $('#thread');
  const uel = msgEl(userMsg, c.messages.length - 1);
  t.appendChild(uel);
  $('#prompt').value = ''; autosize();
  if (doc) { attached = null; renderAtt(); }
  if (web) { webOn = false; renderWeb(); }

  await stream(c, {
    web,
    fail: (aiEl) => {
      if (ed) {
        // sunting gagal → percakapan lama kembali utuh, teks suntingan kembali ke kotak tulis
        c.messages = before; c.title = oldTitle;
        if (chat === c) {
          renderThread(); t.appendChild(aiEl);
          // tunggu sampai stream selesai (busy kosong), baru kembali ke mode sunting
          setTimeout(() => { if (chat === c && !busy && !$('#prompt').value.trim()) startEdit(lastIndex(c.messages, 'user'), text); }, 0);
        }
        return;
      }
      c.messages.pop();                       // pesan gagal tidak disimpan sebagai giliran
      uel.removeAttribute('data-i');
      if (!c.messages.length && chat === c) chat = null;
    },
  });
}

// Ulang jawaban ke-i: kirim ulang percakapan sampai sebelum jawaban itu (model yang sedang dipilih).
// Jawaban lama + struknya + pesan sesudahnya diganti. Gagal/berhenti tanpa teks → jawaban lama kembali.
async function regenerate(i) {
  if (busy) return;
  const c = chat;
  if (!c || c.messages[i]?.role !== 'assistant' || i < 1) return;
  if (!model) return toast('Models are still loading');
  cancelEdit();
  const before = c.messages.slice();
  const prevUser = c.messages[i - 1];
  const web = !!prevUser?.web && !webWhyNot();
  c.messages = c.messages.slice(0, i);
  c.model = model.id;
  renderThread();
  const t = $('#thread');
  const restore = (aiEl) => {
    c.messages = before;
    if (chat !== c) return;
    renderThread();
    if (!aiEl) return;
    const ref = t.querySelector(`.msg[data-i="${i}"]`);
    if (ref) ref.after(aiEl); else t.appendChild(aiEl);
  };
  await stream(c, { web, fail: restore, emptyStop: () => restore(null) });
}

// Satu permintaan ke /api/chat + baca stream SSE. Dipakai chat biasa DAN mode banding (jalur yang sama).
// ai.content diisi sambil jalan; galat HTTP → { httpError }, selesai → { receipt, err }. Abort melempar AbortError.
async function requestAnswer({ modelId, history, web = false, signal, ai, onDelta = () => {} }) {
  history = redactMessages(history, rdRules, { wallet: account?.wallet }).messages;   // penyamaran: titik terakhir sebelum fetch
  const r = await fetch('/api/chat', {
    method: 'POST', signal, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelId, messages: history, clientId: CID, ...(web ? { web: true } : {}), ...(payTeam ? { payer: 'team' } : {}) }),
  });
  if (!r.ok || !r.headers.get('content-type')?.includes('event-stream')) {
    const j = await r.json().catch(() => ({}));
    return { httpError: { code: j.error?.code || j.error, message: j.message || j.error?.message || (r.ok ? '' : `The server answered ${r.status}.`) } };
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', receipt = null, err = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message', data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data || data === '[DONE]') continue;
      let obj; try { obj = JSON.parse(data); } catch { continue; }
      if (ev === 'receipt') receipt = obj;
      else if (ev === 'error' || obj.error) err = obj.error && typeof obj.error === 'object' ? { error: obj.error.code, message: obj.error.message } : obj;
      else {
        const d = obj.choices?.[0]?.delta?.content;
        if (d) { ai.content += d; onDelta(d); }
      }
    }
  }
  return { receipt, err };
}

// Minta jawaban untuk riwayat c.messages saat ini dan alirkan ke utas. Struk baru menempel di jawaban baru.
async function stream(c, { web = false, fail = () => {}, emptyStop = () => {} } = {}) {
  const t = $('#thread');
  const ai = { role: 'assistant', content: '', model: model.id };
  const el = msgEl(ai);
  const body = el.querySelector('.body');
  body.classList.add('cursor');
  t.appendChild(el);
  scrollEnd();

  busy = new AbortController();
  $('#send').textContent = 'Stop';
  $('#send').setAttribute('aria-label', 'Stop generating (Esc)');
  refreshActs();
  // Riwayat yang dikirim: hanya peran + teks (tanpa struk)
  const history = c.messages.map((m) => ({ role: m.role, content: m.content })).slice(-30);
  // persona: instruksinya selalu jadi pesan pertama (diambil dari salinan di chat ini, jadi chat lama tetap konsisten)
  if (c.persona?.instructions) history.unshift({ role: 'system', content: c.persona.instructions });
  let stick = true;
  const wrap = $('#thread-wrap');
  const onScroll = () => { stick = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 80; };
  wrap.addEventListener('scroll', onScroll, { passive: true });
  let raf = 0;                // jadwal gambar ulang; dibatalkan saat berhenti supaya catatan "Stopped" tidak tertimpa
  const paint = () => { raf = 0; body.innerHTML = md(ai.content); if (stick) scrollEnd(); };
  const commit = () => { c.messages.push(ai); el.dataset.i = c.messages.length - 1; c.at = Date.now(); persist(c); };
  try {
    const res = await requestAnswer({ modelId: model.id, history, web, signal: busy.signal, ai, onDelta: () => { if (!raf) raf = requestAnimationFrame(paint); } });
    if (res.httpError) {
      body.classList.remove('cursor');
      body.innerHTML = errorBlock(res.httpError.code, res.httpError.message);
      fail(el);
      return;
    }
    const { receipt, err } = res;
    body.classList.remove('cursor');
    if (raf) cancelAnimationFrame(raf);
    paint();
    if (err) body.insertAdjacentHTML('beforeend', errorBlock(err.error, err.message));
    if (receipt?.empty && !ai.content) body.innerHTML = '<p class="stopnote">This model used its whole token budget thinking and wrote no answer. Try a shorter question or another model.</p>';
    if (receipt) {
      ai.receipt = receipt;
      if (receipt.freeLeft != null) freeLeft = receipt.freeLeft;
      if (receipt.balanceUsd != null && account) { account.balanceUsd = receiptBal(receipt); if (payTeam) account.team.spendableUsd = account.balanceUsd; }
    }
    if (ai.content || receipt) {
      commit();
      el.insertAdjacentHTML('beforeend', receiptHtml(receipt, c.messages.length - 1));
    } else fail(el);
  } catch (e) {
    body.classList.remove('cursor');
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (e.name === 'AbortError') {
      if (ai.content) body.innerHTML = md(ai.content);
      body.insertAdjacentHTML('beforeend', '<p class="stopnote">Stopped. You pay only for what was written.</p>');
      if (ai.content) commit(); else emptyStop(el);
    } else {
      body.innerHTML = errorBlock('', 'Could not reach the GHOSTKEY server. Check your connection and try again.');
      fail(el);
    }
  } finally {
    wrap.removeEventListener('scroll', onScroll);
    busy = null;
    $('#send').textContent = 'Send';
    $('#send').removeAttribute('aria-label');
    renderConvs();
    refreshActs();
    refreshFree();
    if (stick) scrollEnd();
  }
}

// ---------- Mode banding: satu pertanyaan, 2–3 model berdampingan, masing-masing dengan struk aslinya ----------
// Tidak ada yang disimpan sampai pengguna memilih "Continue with …" (dan mode hantu tetap dihormati).
let compareOn = false;
let cmpModels = [];          // id model yang dibandingkan (2–3)
let cmp = null;              // ronde aktif: { q, cols: [{ modelId, ai, ms, receipt, state }] }
const CMP_MAX = 3;
const paidNow = () => !!(account && Number(account.balanceUsd) > 0);

// Saran bawaan: model sekarang + dua model populer yang bisa memakai pesan gratis, dari lab berbeda
// model obrolan umum saja: bukan penjaga keamanan / embedding / eksperimen
const okCmp = (x) => x.freeEligible && !x.confidential && !/guard|embed|moderat|-exp\b|vision-exp/i.test(x.id);
function defaultCmp() {
  const out = model ? [model.id] : [];
  const labs = new Set(out.map((id) => byId.get(id)?._lab));
  for (const re of PREFERRED) {
    if (out.length >= CMP_MAX) break;
    const m = MODELS.find((x) => okCmp(x) && re.test(x.id) && !out.includes(x.id) && !labs.has(x._lab));
    if (m) { out.push(m.id); labs.add(m._lab); }
  }
  for (const m of MODELS) { if (out.length >= CMP_MAX) break; if (okCmp(m) && !out.includes(m.id)) out.push(m.id); }
  return out.slice(0, CMP_MAX);
}

function cmpHelloHtml() {
  return `<div class="hello">
    <img class="g3d big" src="/img/ghost-3d-256.webp" alt="" width="84" height="84">
    <h1>One question. <span class="px">Side by side.</span></h1>
    <p>Ask ${cmpModels.length || 'two or three'} models the same thing. Each answer streams in its own column with its own receipt: tokens × rate, billed cost, and what we sent.</p>
  </div>`;
}

// Kotak di atas penulis pesan: model terpilih, biaya, catatan
function renderCompare() {
  $('#cmp-btn').setAttribute('aria-pressed', compareOn ? 'true' : 'false');
  $('.main').classList.toggle('comparing', compareOn);
  $('#thread').classList.toggle('cmp', compareOn);
  for (const id of ['#att-btn', '#web-btn']) $(id).disabled = compareOn;
  const box = $('#cmp-bar');
  box.hidden = !compareOn;
  box.classList.toggle('ran', !!cmp);
  if (!compareOn) { box.innerHTML = ''; return; }
  const n = cmpModels.length, paid = paidNow();
  const cost = paid
    ? `${n} answers, each billed from your balance on its own receipt`
    : `Uses ${n} free message${n === 1 ? '' : 's'}${freeLeft != null ? ` · ${int(freeLeft)} left` : ''}${freeLeft != null && freeLeft < n ? `. Only ${int(freeLeft)} column${freeLeft === 1 ? '' : 's'} can answer` : ''}`;
  const chips = cmpModels.map((id) => {
    const m = byId.get(id);
    const warn = !paid && m && !m.freeEligible;
    return `<span class="cmp-chip${warn ? ' warn' : ''}"><span class="cn">${esc(m?.name || id)}</span>${warn ? '<span class="cw" title="Free messages work only with Free OK models">needs balance</span>' : ''}<button type="button" data-cmp-rm="${esc(id)}" aria-label="Remove ${esc(m?.name || id)} from the comparison">×</button></span>`;
  }).join('');
  box.innerHTML = `<div class="cmp-top"><span class="label">Compare</span><span class="cmp-cost">${esc(cost)}</span><button class="act" type="button" data-cmp-x aria-label="Leave compare mode">Exit</button></div>
    <div class="cmp-models">${chips}${n < CMP_MAX ? `<button class="act" type="button" data-cmp-add aria-label="Add a model to compare">+ Add model</button>` : ''}</div>
    <p class="cmp-note">${n < 2 ? 'Pick at least 2 models. ' : ''}Web search and PDF attach are off in compare mode.</p>`;
  $('#prompt').placeholder = `Ask ${n} models at once`;
}

function setCompare(on) {
  if (on === compareOn) return;
  if (busy) busy.abort();
  cancelEdit();
  compareOn = on;
  cmp = null;
  if (on) {
    if (cmpModels.length < 2) cmpModels = defaultCmp();
    if (webOn) { webOn = false; renderWeb(); }
    if (attached) clearAtt();
    chat = null;
    renderPersonaUi(); renderConvs(); renderChatTools();
    $('#thread').innerHTML = cmpHelloHtml();
    renderCompare();
    $('#prompt').focus();
  } else {
    renderCompare();
    newChat();
    refreshFree();
  }
}
function addCmp(m) {
  if (!m || cmpModels.includes(m.id)) return;
  if (cmpModels.length >= CMP_MAX) return toast(`Up to ${CMP_MAX} models at once`);
  cmpModels.push(m.id);
  renderCompare();
  if (!cmp) $('#thread').innerHTML = cmpHelloHtml();
  $('#prompt').focus();
}

// Kepala kolom: nama + lab, lalu biaya + waktu nyata saat selesai, chip tercepat/termurah dari data asli
function colHead(col, k) {
  const m = byId.get(col.modelId);
  const r = col.receipt;
  let status;
  if (col.state === 'live') status = '<span class="cmp-live"><i></i>Live</span>';
  else if (r) status = `<span class="cmp-c">${usd(Number(r.costUsd ?? 0), { max: 6 })}</span><span class="cmp-t">${(col.ms / 1000).toFixed(1)} s</span>`;
  else if (col.state === 'stopped') status = '<span class="cmp-t">Stopped</span>';
  else status = '<span class="cmp-t">No answer</span>';
  const chips = (col.fastest ? '<span class="tag">Fastest</span>' : '') + (col.cheapest ? '<span class="tag">Cheapest</span>' : '');
  return `<div class="cmp-id"><b>${esc(m?.name || col.modelId)}</b><span>${esc(m?._lab || col.modelId.split('/')[0])}</span></div><div class="cmp-st">${chips}${status}</div>`;
}
function paintCol(k) {
  const col = cmp?.cols[k];
  const el = $(`#thread [data-col="${k}"]`);
  if (!col || !el) return;
  el.querySelector('.cmp-h').innerHTML = colHead(col, k);
  const done = !busy;
  el.querySelector('.cmp-foot').innerHTML = done && col.ai.content
    ? `<button class="act" type="button" data-cmp-copy="${k}" aria-label="Copy this answer">${pix('copy', 10)}Copy</button><button class="btn small ghost" type="button" data-cmp-use="${k}">Continue with ${esc(byId.get(col.modelId)?.name || col.modelId)}</button>`
    : '';
}

async function runCol(col, k, history, signal) {
  const el = $(`#thread [data-col="${k}"]`);
  const body = el.querySelector('.body');
  body.classList.add('cursor');
  let raf = 0;
  const paint = () => { raf = 0; body.innerHTML = md(col.ai.content); };
  const t0 = performance.now();
  try {
    const res = await requestAnswer({ modelId: col.modelId, history, signal, ai: col.ai, onDelta: () => { if (!raf) raf = requestAnimationFrame(paint); } });
    col.ms = performance.now() - t0;
    body.classList.remove('cursor');
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (res.httpError) { body.innerHTML = errorBlock(res.httpError.code, res.httpError.message); col.state = 'error'; return; }
    paint();
    if (res.err) body.insertAdjacentHTML('beforeend', errorBlock(res.err.error, res.err.message));
    const r = res.receipt;
    if (r?.empty && !col.ai.content) body.innerHTML = '<p class="stopnote">This model used its whole token budget thinking and wrote no answer.</p>';
    if (r) {
      col.receipt = r; col.ai.receipt = r;
      if (r.freeLeft != null) freeLeft = freeLeft == null ? r.freeLeft : Math.min(freeLeft, r.freeLeft);
      if (r.balanceUsd != null && account) { account.balanceUsd = receiptBal(r); if (payTeam) account.team.spendableUsd = account.balanceUsd; }
      el.querySelector('.cmp-rc').innerHTML = receiptHtml(r, `c${k}`);
    }
    col.state = col.ai.content || r ? 'done' : 'error';
  } catch (e) {
    col.ms = performance.now() - t0;
    body.classList.remove('cursor');
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (e.name === 'AbortError') {
      if (col.ai.content) body.innerHTML = md(col.ai.content);
      body.insertAdjacentHTML('beforeend', '<p class="stopnote">Stopped. You pay only for what was written.</p>');
      col.state = 'stopped';
    } else {
      body.innerHTML = errorBlock('', 'Could not reach the GHOSTKEY server. Check your connection and try again.');
      col.state = 'error';
    }
  } finally {
    paintCol(k);
  }
}

async function sendCompare(text) {
  text = String(text || '').trim();
  if (!text) return;
  if (!MODELS.length) return toast('Models are still loading');
  const ids = cmpModels.filter((id) => byId.get(id));
  if (ids.length < 2) return toast('Pick at least 2 models to compare');
  // Riwayat sama untuk semua kolom: (instruksi persona) + pertanyaan
  const history = [{ role: 'user', content: text }];
  if (persona?.instructions) history.unshift({ role: 'system', content: persona.instructions });
  const round = cmp = { q: text, persona: persona ? { id: persona.id, name: persona.name, instructions: persona.instructions } : null,
    cols: ids.map((id) => ({ modelId: id, ai: { role: 'assistant', content: '', model: id }, ms: null, receipt: null, state: 'live' })) };
  const t = $('#thread');
  t.innerHTML = '';
  t.appendChild(msgEl({ role: 'user', content: text }));
  const grid = document.createElement('div');
  grid.className = `cmp-grid n${ids.length}`;
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Answers side by side');
  grid.innerHTML = round.cols.map((col, k) => `<section class="cmp-col" data-col="${k}" aria-label="${esc(byId.get(col.modelId)?.name || col.modelId)}"><div class="cmp-h"></div><div class="body"></div><div class="cmp-rc"></div><div class="cmp-foot"></div></section>`).join('');
  t.appendChild(grid);
  $('#prompt').value = ''; autosize();
  $('#cmp-bar').classList.add('ran');
  busy = new AbortController();
  $('#send').textContent = 'Stop';
  $('#send').setAttribute('aria-label', 'Stop all answers (Esc)');
  round.cols.forEach((_, k) => paintCol(k));
  scrollEnd();
  const signal = busy.signal;
  await Promise.all(round.cols.map((col, k) => runCol(col, k, history, signal)));
  busy = null;
  $('#send').textContent = 'Send';
  $('#send').removeAttribute('aria-label');
  if (cmp === round) {
    // chip hanya dari data nyata: waktu terukur + biaya di struk; butuh minimal 2 jawaban selesai
    const ok = round.cols.filter((c) => c.state === 'done' && c.receipt && c.ai.content);
    if (ok.length >= 2) {
      const fast = Math.min(...ok.map((c) => c.ms));
      ok.forEach((c) => { c.fastest = c.ms === fast; });
      const costs = ok.map((c) => Number(c.receipt.costUsd ?? 0));
      const low = Math.min(...costs);
      if (costs.some((x) => x !== low)) ok.forEach((c) => { c.cheapest = Number(c.receipt.costUsd ?? 0) === low; });
    }
    round.cols.forEach((_, k) => paintCol(k));
  }
  refreshFree();
}

// Pilih satu jawaban → jadi chat biasa (pertanyaan + jawaban + struknya), model itu dipilih; jawaban lain dibuang
function continueWith(k) {
  const round = cmp, col = round?.cols[k];
  if (!col || busy) return;
  const c = { id: 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: round.q.slice(0, 70), model: col.modelId,
    messages: [{ role: 'user', content: round.q }, { ...col.ai }], at: Date.now(), persona: round.persona };
  if (ghostOn) c.ghost = true;               // mode hantu: tetap tidak disimpan
  compareOn = false; cmp = null;
  renderCompare();
  chat = c;
  persist(c);
  if (byId.get(col.modelId)) setModel(byId.get(col.modelId));
  renderThread(); renderPersonaUi(); renderConvs(); refreshFree();
  scrollEnd();
  $('#prompt').focus();
  toast(ghostOn ? `Continuing with ${byId.get(col.modelId)?.name || col.modelId}. Ghost mode: not saved.` : `Continuing with ${byId.get(col.modelId)?.name || col.modelId}`);
}

// ---------- Laci "What we sent" ----------
function openDrawer(r) {
  const b = $('#drawer-b');
  const stripped = (r.stripped || Object.keys(STRIP_LABEL).slice(0, 6));
  const stored = r.stored || ['model', 'tokens', 'cost', 'time'];
  const gh = cfg.links?.github;
  const code = gh ? `${gh.replace(/\/$/, '')}/blob/main/server/privacy.mjs` : '';
  const fwd = r.forwarded;
  const prov = fwd?.body?.provider;
  b.innerHTML = `
    <div>
      <div class="label">Removed before sending</div>
      <div class="strip-list">${stripped.map((s) => `<span>${pix('cross', 10)}${esc(STRIP_LABEL[s] || s)}</span>`).join('')}</div>
    </div>
    <div class="forced">
      <div class="label" style="margin-bottom:8px">Forced on every request</div>
      ${prov ? `<code>"provider": ${esc(JSON.stringify(prov))}</code>` : '<code>"provider": {"zdr": true, "data_collection": "deny"}</code>'}
      <p style="margin-top:8px;color:var(--dim)"><b style="color:var(--ink);font-weight:500">zdr: true</b> means OpenRouter may only use providers with Zero Data Retention: they keep nothing after answering. <b style="color:var(--ink);font-weight:500">data_collection: "deny"</b> blocks providers that train on prompts.</p>${prov?.only ? `<p style="margin-top:8px;color:var(--dim)"><b style="color:var(--ink);font-weight:500">only: ${esc(JSON.stringify(prov.only))}</b> with <b style="color:var(--ink);font-weight:500">allow_fallbacks: false</b> means this Confidential model may only be served by that provider, inside its hardware enclave. If it is down, the request fails instead of going elsewhere. <a class="link" href="${esc(byId.get(r.model)?.confidential?.verify || '/docs#confidential')}" target="_blank" rel="noopener">Check its attestation</a></p>` : ''}
      ${fwd?.body?.plugins ? `<p style="margin-top:8px;color:var(--dim)"><b style="color:var(--ink);font-weight:500">plugins: web (Exa, 5 results)</b> was on for this message only. OpenRouter runs a search at Exa built from your message and adds the page text to the prompt. Zero data retention covers the model. Exa is a separate company and keeps its own logs of the search under <a class="link" href="${esc(r.web?.policy || 'https://exa.ai/privacy-policy')}" target="_blank" rel="noopener">its own policy</a>.</p>` : ''}
      <p style="margin-top:8px"><a class="proof-link" href="${ZDR_LIST}" target="_blank" rel="noopener">Check OpenRouter's public ZDR list</a></p>
    </div>
    <div>
      <div class="label" style="display:flex;justify-content:space-between;align-items:center;gap:12px">The full request <button class="linkbtn" id="d-copy" type="button">Copy JSON</button></div>
      ${fwd ? `<pre class="json" style="margin-top:10px">${jsonHtml(fwd, {
        maxStr: 700,
        mark: (p) => (p === 'body.provider' ? { cls: 'hl', note: 'forced by GHOSTKEY' }
          : p === 'body.messages[0]' && fwd.body?.messages?.[0]?.role === 'system' ? { cls: 'hl', note: 'your persona, from this browser' }
          : p === 'body.plugins' ? { cls: 'hl', note: 'web search, switched on by you for this message' }
          : /^body\.messages\[\d+\]$/.test(p) && /^<document /.test(fwd.body?.messages?.[Number(p.match(/\d+/)[0])]?.content || '') ? { cls: 'hl', note: 'text of your PDF, read in this browser' }
          : /^headers\.authorization$/i.test(p) ? { cls: 'hl', note: 'our shared key' } : null),
      })}</pre>` : '<div class="notice warn" style="margin-top:10px">This answer came without a copy of the request. Use the <a class="link" href="/privacy#inspector">inspector</a> to see what GHOSTKEY sends.</div>'}
    </div>
    <div>
      <div class="label">What we stored about this answer</div>
      <div class="strip-list kept-list">${stored.map((s) => `<span>${pix('check', 10)}${esc(STORED_LABEL[s] || s)}</span>`).join('')}</div>
      <p class="hint" style="margin-top:10px">Not stored: your question, the answer, your IP, your device.</p>
    </div>
    <div class="links">
      <a class="proof-link" href="/account#export">Download everything we store about you</a>
      ${code ? `<a class="proof-link" href="${esc(code)}" target="_blank" rel="noopener">Read the code that builds this request</a>` : '<span class="src">Source code: published at launch</span>'}
      <a class="proof-link" href="/privacy#inspector">Try the inspector</a>
    </div>`;
  $('#d-copy').onclick = () => copy(JSON.stringify(fwd || {}, null, 2), 'Request JSON copied');
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#drawer-back').classList.add('open');
  $('#drawer-x').focus();
}
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#drawer-back').classList.remove('open');
}

// ---------- Persona: daftar, chip, editor ----------
function renderPersonas() {
  const list = personas.all();
  const active = chat ? chat.persona?.id : persona?.id;
  $('#personas').innerHTML = list.length
    ? list.map((x) => `<div class="prow${x.id === active ? ' on' : ''}"><button class="puse" type="button" data-puse="${esc(x.id)}"><b>${esc(x.name)}</b><span>${esc(byId.get(x.model)?.name || (x.model ? x.model.split('/').pop() : 'any model'))}</span></button><button class="pedit" type="button" data-pedit="${esc(x.id)}" aria-label="Edit ${esc(x.name)}">Edit</button></div>`).join('')
    : '<div class="none">Save a model with your own instructions. Kept in this browser only.</div>';
}
function renderPersonaUi() {
  const cur = chat ? chat.persona : persona;
  const chip = $('#p-chip');
  if (cur) { chip.hidden = false; $('#p-chip-n').textContent = cur.name; } else chip.hidden = true;
  renderPersonas();
}
function usePersona(id) {
  const x = personas.get(id); if (!x) return;
  if (busy) busy.abort();
  cancelEdit();
  persona = x;
  if (x.model && byId.get(x.model)) setModel(byId.get(x.model));
  chat = null;
  $('#thread').innerHTML = helloHtml();
  renderPersonaUi(); renderConvs(); renderChatTools(); closeSide();
  $('#prompt').focus();
}
function clearPersona() {
  cancelEdit();
  persona = null;
  if (chat?.persona) chat = null;
  $('#thread').innerHTML = helloHtml();
  renderPersonaUi(); renderConvs(); renderChatTools();
  $('#prompt').focus();
}

let draft = null;            // persona yang sedang disunting
function openEditor(id) {
  const x = id ? personas.get(id) : null;
  draft = x ? { ...x } : { id: null, name: '', model: model?.id || '', instructions: '' };
  $('#pe-title').textContent = x ? 'Edit persona' : 'New persona';
  $('#pe-name').value = draft.name;
  $('#pe-instr').value = draft.instructions;
  $('#pe-del').hidden = !x; $('#pe-dl').hidden = !x;
  $('#pe-starters').hidden = !!x;
  $('#pe-starters .chips').innerHTML = STARTERS.map((st, i) => `<button type="button" data-starter="${i}">${esc(st.name)}</button>`).join('');
  peModel(); peCount();
  $('#pe').classList.add('open');
  setTimeout(() => $('#pe-name').focus(), 30);
}
const closeEditor = () => { $('#pe').classList.remove('open'); draft = null; };
function peModel() { const m = byId.get(draft.model); $('#pe-model-n').textContent = m ? m.name : (draft.model || 'Pick a model'); $('#pe-model-r').textContent = m ? `${rate(m.in)} in · ${rate(m.out)} out /1M` : ''; }
function peCount() { const n = $('#pe-instr').value.length; const c = $('#pe-count'); c.textContent = `${int(n)} / ${int(MAX_INSTR)}`; c.classList.toggle('over', n > MAX_INSTR); }
function saveEditor() {
  const name = $('#pe-name').value.replace(/\s+/g, ' ').trim();
  const instructions = $('#pe-instr').value.trim();
  if (!name) return toast('Give the persona a name');
  if (!instructions) return toast('Write its instructions');
  if (instructions.length > MAX_INSTR) return toast(`Instructions can be up to ${int(MAX_INSTR)} characters`);
  // model belum dipilih / daftar model belum termuat → pakai model yang sedang aktif; jangan gagal simpan
  if (!draft.model) draft.model = model?.id || [...byId.keys()][0] || '';
  const isNew = !draft.id;
  if (isNew && personas.all().length >= MAX_PERSONAS) return toast(`Up to ${MAX_PERSONAS} personas per browser`);
  const x = { id: draft.id || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name.slice(0, MAX_NAME), model: draft.model, instructions, at: Date.now() };
  const where = personas.save(x);
  closeEditor();
  toast(where === 'tab' ? 'This browser blocks storage, so the persona is kept for this tab only'
    : isNew ? 'Persona saved in this browser' : 'Persona updated');
  // persona aktif ikut diperbarui; chat lama tetap memakai salinan instruksinya sendiri
  if (isNew || persona?.id === x.id) usePersona(x.id); else renderPersonas();
}
function deleteEditor() {
  const b = $('#pe-del');
  if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = 'Sure? Tap again'; setTimeout(() => { b.dataset.arm = ''; b.textContent = 'Delete'; }, 4000); return; }
  b.dataset.arm = ''; b.textContent = 'Delete';
  const id = draft.id; personas.remove(id); closeEditor();
  if (persona?.id === id) clearPersona(); else renderPersonas();
  toast('Persona deleted from this browser');
}
function downloadPersona() {
  const x = personas.get(draft?.id); if (!x) return;
  const slug = x.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'persona';
  downloadJson({ ghostkeyPersona: 1, name: x.name, model: x.model, instructions: x.instructions }, `ghostkey-persona-${slug}.json`);
}
async function importPersonas(file) {
  try {
    if (file.size > 400_000) throw new Error('big');
    const j = JSON.parse(await file.text());
    const raw = Array.isArray(j) ? j : Array.isArray(j.personas) ? j.personas : [j];
    const add = raw.map(cleanPersona).filter(Boolean);
    if (!add.length) return toast('No persona found in that file');
    const list = personas.all();
    const room = MAX_PERSONAS - list.length;
    if (room <= 0) return toast(`Up to ${MAX_PERSONAS} personas per browser`);
    personas.write([...add.slice(0, room), ...list]);
    renderPersonas();
    toast(`${add.slice(0, room).length} persona${add.length === 1 ? '' : 's'} imported`);
  } catch { toast('That file is not a GHOSTKEY persona'); }
}

// ---------- Sidebar di HP ----------
const closeSide = () => $('#shell').classList.remove('side-open');

function autosize() { const ta = $('#prompt'); ta.style.height = 'auto'; ta.style.height = Math.min(240, ta.scrollHeight) + 'px'; renderRedact(); }

// ---------- Lampiran PDF ----------
// Alasan dokumen tidak bisa dikirim dengan model/saldo sekarang ('' = boleh)
function docBlocked(doc) {
  const paid = account && Number(account.balanceUsd) > 0;
  const lim = paid ? DOC_MAX_CHARS : DOC_FREE_CHARS;
  if (doc.chars > lim) return paid
    ? `This PDF has about ${int(estTokens(doc.chars))} tokens of text. One message carries up to about ${int(estTokens(lim))}. Attach fewer pages.`
    : `Free messages carry up to about ${int(estTokens(lim))} tokens of PDF text, and this one has about ${int(estTokens(doc.chars))}. Add balance for longer files, or attach fewer pages.`;
  if (model?.context && estTokens(doc.chars) > model.context * 0.8) return `Too long for ${model.name} (${compact(model.context)} context). Pick a model with a larger context.`;
  return '';
}
function renderAtt() {
  renderRedact();
  const box = $('#att');
  if (!attached) { box.hidden = true; box.innerHTML = ''; box.classList.remove('bad'); return; }
  box.hidden = false;
  const a = attached;
  const x = '<button class="att-x" type="button" data-att-x aria-label="Remove the PDF">×</button>';
  if (a.state === 'reading') {
    const pct = a.n ? Math.round((a.i / a.n) * 100) : 4;
    box.classList.remove('bad');
    box.innerHTML = `<div class="att-top">${pix('doc', 14)}<span class="att-n">${esc(a.name)}</span><span class="att-m">${a.n ? `reading page ${int(a.i)} of ${int(a.n)} in this browser` : 'opening in this browser'}</span>${x}</div><div class="att-bar"><i style="width:${pct}%"></i></div>`;
    return;
  }
  if (a.state === 'error') {
    box.classList.add('bad');
    box.innerHTML = `<div class="att-top">${pix('warn', 14)}<span class="att-n">${esc(a.name)}</span>${x}</div><p class="att-note">${esc(a.err)}</p>`;
    return;
  }
  const d = a.doc, tok = estTokens(d.chars), why = docBlocked(d);
  const cost = model ? (tok * Number(model.in || 0)) / 1e6 : 0;
  box.classList.toggle('bad', !!why);
  box.innerHTML = `<div class="att-top">${pix(why ? 'warn' : 'doc', 14)}<span class="att-n">${esc(d.name)}</span><span class="att-m">${int(d.pages)} page${d.pages === 1 ? '' : 's'} · ~${compact(tok)} tokens${model ? ` · ${cost > 0 && cost < 0.00001 ? 'under $0.00001' : `~${usd(cost, { max: 5 })}`} to send` : ''}</span>${x}</div>
    ${why ? `<p class="att-note">${esc(why)}</p>` : ''}
    <p class="att-note"><b>Read in this browser.</b> Only the text goes out, inside your message, and the file never leaves this device.${d.totalPages > d.pages ? ` Only the first ${int(d.pages)} of ${int(d.totalPages)} pages were read.` : ''}${d.emptyPages ? ` ${int(d.emptyPages)} page${d.emptyPages === 1 ? ' has' : 's have'} no text, so ${d.emptyPages === 1 ? 'it is' : 'they are'} skipped.` : ''} Send with no question for a summary. Follow-ups in this chat send the text again, like the rest of the conversation.</p>
    <details><summary>Preview the text that will be sent</summary><pre>${esc(d.text.slice(0, 2000))}${d.text.length > 2000 ? '\n…' : ''}</pre></details>`;
}
async function attachFile(file) {
  if (!file) return;
  if (compareOn) return toast('PDF attach is off in compare mode');
  if (busy) return toast('Wait for the answer to finish');
  const mine = attached = { state: 'reading', name: file.name || 'document.pdf', i: 0, n: 0 };
  renderAtt();
  try {
    const doc = await readPdf(file, (i, n) => { if (attached !== mine) return; mine.i = i; mine.n = n; renderAtt(); });
    if (attached !== mine) return;                       // dibatalkan saat membaca
    attached = { state: 'ready', name: doc.name, doc };
    if (!$('#prompt').value.trim()) $('#prompt').placeholder = 'Ask about this PDF';
  } catch (e) {
    if (attached !== mine) return;
    attached = { state: 'error', name: mine.name, err: PDF_ERR[e.code] || PDF_ERR.broken };
  }
  renderAtt();
  $('#prompt').focus();
}
// ---------- Sakelar pencarian web ----------
function webWhyNot() {
  if (!model) return 'Models are still loading';
  if (model.confidential) return 'Web search is not available on Confidential models: the search would leave the enclave';
  if (!(account && Number(account.balanceUsd) > 0)) return `Web search needs a balance: each search costs ${usd(cfg.webSearch?.feeUsd ?? 0.007, { max: 4 })}`;
  return '';
}
// ---------- Penyamaran sebelum kirim (permintaan komunitas #3) ----------
// Riwayat yang akan ikut terkirim bersama pesan baru (untuk penomoran pratinjau yang sama persis)
function rdPrefixNow() {
  const msgs = chat ? (editing && chat.messages[editing.idx]?.role === 'user' ? chat.messages.slice(0, editing.idx) : chat.messages) : [];
  const pi = chat ? chat.persona?.instructions : persona?.instructions;
  return [...(pi ? [{ role: 'system', content: pi }] : []), ...msgs.slice(-29)];
}
function renderRedact() {
  const n = $('#rd-note'), b = $('#rd-btn');
  if (b) { b.textContent = rdRules.on ? 'Masking: on' : 'Masking: off'; b.classList.toggle('off', !rdRules.on); }
  if (!n) return;
  const text = $('#prompt').value;
  const doc = attached?.state === 'ready' ? attached.doc : null;
  const ctx = { wallet: account?.wallet };
  const r = rdRules.on && text.trim() ? previewFor(rdPrefixNow(), text, rdRules, ctx) : { hits: [], parts: [] };
  const docHits = rdRules.on && doc ? previewFor([], doc.text || '', rdRules, ctx).hits : [];
  const kinds = {};
  for (const h of [...r.hits, ...docHits]) kinds[h.kind] = (kinds[h.kind] || 0) + 1;
  const total = r.hits.length + docHits.length;
  n.hidden = !total;
  if (!total) { n.innerHTML = ''; return; }
  n.innerHTML = `<div class="rd-top">${pix('shield', 14)}<span><b>Masked in this browser before sending:</b> ${esc(kindsSummary(kinds))}${docHits.length ? ` (${int(docHits.length)} in the PDF)` : ''}. The model gets the placeholders, never the originals.</span>`
    + `<span class="rd-acts">${r.hits.length ? `<button class="act" type="button" data-rd-prev aria-expanded="${rdOpen}">${rdOpen ? 'Hide preview' : 'Preview'}</button>` : ''}<button class="act" type="button" data-rd-rules>Rules</button></span></div>`
    + (rdOpen && r.hits.length ? `<div class="rd-prev" aria-label="Exact text that will be sent">${previewHtml(r.parts, esc)}</div>` : '');
}

// Chip "N masked" di gelembung: tampilkan teks yang benar-benar diterima model untuk pesan itu
function toggleSentPreview(btn) {
  const el = btn.closest('.msg'), i = Number(el?.dataset.i);
  const old = el?.querySelector('.rd-prev');
  if (old) { old.remove(); btn.setAttribute('aria-expanded', 'false'); return; }
  const m = chat?.messages[i];
  if (!m) return;
  const prefix = [...(chat.persona?.instructions ? [{ role: 'system', content: chat.persona.instructions }] : []), ...chat.messages.slice(Math.max(0, i - 29), i)];
  const r = previewFor(prefix, m.doc ? (m.ask ?? '') : m.content, rdRules, { wallet: account?.wallet });
  const box = document.createElement('div');
  box.className = 'rd-prev';
  box.innerHTML = `<div class="rd-cap">${rdRules.on ? 'Sent to the model as' : 'Masking is off now. With your current rules this would be sent as written.'}</div>${r.hits.length ? previewHtml(r.parts, esc) : esc(m.doc ? (m.ask ?? '') : m.content)}${m.doc ? '<div class="rd-cap">The PDF text was masked the same way.</div>' : ''}`;
  el.querySelector('.bubble').after(box);
  btn.setAttribute('aria-expanded', 'true');
}

let rdReturn = null;
function openRules() {
  rdReturn = document.activeElement;
  const r = rdRules;
  $('#rd-on').checked = r.on;
  $('#rd-kinds').innerHTML = DEFAULT_KINDS.map((k) => `<label class="rd-kind"><input type="checkbox" data-kind="${k.id}"${r.kinds[k.id] ? ' checked' : ''}><span><b>${esc(k.label)}</b><small>${esc(k.id === 'wallet' && account?.wallet ? `${account.wallet.slice(0, 6)}…${account.wallet.slice(-4)} → [my-wallet]` : k.hint)}</small></span></label>`).join('');
  $('#rd-custom').value = r.custom;
  rdTest();
  $('#rd').classList.add('open');
  $('#rd-on').focus();
}
function closeRules() {
  $('#rd').classList.remove('open');
  if (rdReturn && document.contains(rdReturn)) rdReturn.focus();
  rdReturn = null;
}
function rdDraft() {
  const kinds = {};
  for (const el of $('#rd-kinds').querySelectorAll('[data-kind]')) kinds[el.dataset.kind] = el.checked;
  return { on: $('#rd-on').checked, kinds, custom: $('#rd-custom').value };
}
// Cek langsung di jendela aturan: baris pola yang rusak + contoh teks uji
function rdTest() {
  const d = rdDraft();
  const { bad } = parseCustom(d.custom);
  $('#rd-bad').hidden = !bad.length;
  $('#rd-bad').textContent = bad.length ? `Skipped (not a valid pattern): ${bad.slice(0, 3).join(' · ')}` : '';
  $('#rd-box').classList.toggle('dim', !d.on);
  const sample = $('#rd-sample').value;
  const r = previewFor([], sample, d, { wallet: account?.wallet });
  $('#rd-out').innerHTML = sample.trim() ? (r.hits.length ? previewHtml(r.parts, esc) : '<span class="faint">Nothing to mask in this text.</span>') : '<span class="faint">Type or paste anything above to see what would be sent.</span>';
}
function saveRulesNow() {
  rdRules = saveRules(rdDraft(), undefined, { memoryOnly: ghostOn });
  closeRules();
  renderRedact();
  toast(ghostOn ? 'Rules saved for this ghost chat only' : rdRules.on ? 'Masking rules saved in this browser' : 'Masking is off');
}

function renderWeb() {
  const b = $('#web-btn'), n = $('#web-note');
  b.setAttribute('aria-pressed', webOn ? 'true' : 'false');
  b.innerHTML = `${pix('globe', 12)}<span>Web</span>`;
  n.hidden = !webOn;
  if (!webOn) { n.innerHTML = ''; return; }
  const fee = usd(cfg.webSearch?.feeUsd ?? 0.007, { max: 4 });
  n.innerHTML = `${pix('globe', 14)}<span><b>Web search is on for this message.</b> Exa runs the search through OpenRouter for ${fee}, and the pages it finds count as input tokens. Zero data retention covers the model, not the search: Exa keeps its own logs of the query. <a href="/docs#web-search" target="_blank" rel="noopener">How it works</a></span><button class="att-x" type="button" data-web-x aria-label="Turn web search off">×</button>`;
}
function toggleWeb() {
  if (compareOn) return toast('Web search is off in compare mode');
  if (!webOn) { const why = webWhyNot(); if (why) return toast(why); }
  webOn = !webOn;
  renderWeb();
  $('#prompt').focus();
}

function clearAtt() { attached = null; renderAtt(); $('#prompt').placeholder = 'Ask anything.'; refreshFree(); }

// ---------- Mulai ----------
async function init() {
  $('#side-toggle').innerHTML = pix('menu', 14);
  $('#drawer-x').innerHTML = pix('cross', 14);
  [cfg, account] = await Promise.all([getConfig(), me()]);
  if (isMember()) {
    let pref = null; try { pref = localStorage.getItem(PAY_KEY); } catch {}
    setPayer(pref ? pref === 'team' : !(Number(account.balanceUsd) > 0));
  }
  $('#thread').innerHTML = helloHtml();
  renderConvs();
  renderMeter();
  refreshFree();

  const modelsReq = api('/api/models');   // dimulai sekarang, ditunggu sesudah semua tombol terpasang

  // Peristiwa
  $('#form').addEventListener('submit', (e) => { e.preventDefault(); send($('#prompt').value); });
  $('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send($('#prompt').value); } });
  $('#prompt').addEventListener('input', autosize);
  // Lampiran PDF: tombol, pilih berkas, seret-lepas ke kotak tulis
  $('#att-btn').innerHTML = pix('doc', 16);
  $('#att-btn').onclick = () => $('#att-file').click();
  $('#att-file').addEventListener('change', (e) => { const f = e.target.files?.[0]; e.target.value = ''; attachFile(f); });
  $('#att').addEventListener('click', (e) => { if (e.target.closest('[data-att-x]')) clearAtt(); });
  renderWeb();
  $('#web-btn').onclick = toggleWeb;
  // Voice input: teks hasil transkripsi masuk ke kotak pesan; saldo diperbarui dari struk
  initVoice({ btn: $('#mic-btn'), note: $('#voice-note'), textarea: $('#prompt'), clientId: CID, payer: () => (payTeam ? 'team' : ''),
    onDone: (r) => { if (r?.balanceUsd != null && account) { account.balanceUsd = receiptBal(r); if (payTeam) account.team.spendableUsd = account.balanceUsd; renderMeter(); } } });
  $('#web-note').addEventListener('click', (e) => { if (e.target.closest('[data-web-x]')) { webOn = false; renderWeb(); } });
  // penyamaran: catatan di atas kotak tulis + jendela aturan
  $('#rd-note').addEventListener('click', (e) => {
    if (e.target.closest('[data-rd-prev]')) { rdOpen = !rdOpen; renderRedact(); return; }
    if (e.target.closest('[data-rd-rules]')) openRules();
  });
  $('#rd-btn').onclick = openRules;
  $('#rd-x').onclick = closeRules;
  $('#rd').addEventListener('click', (e) => { if (e.target === $('#rd')) closeRules(); });
  $('#rd-form').addEventListener('input', rdTest);
  $('#rd-form').addEventListener('submit', (e) => { e.preventDefault(); saveRulesNow(); });
  $('#rd-reset').onclick = () => { const d = defaultRules(); $('#rd-on').checked = d.on; for (const el of $('#rd-kinds').querySelectorAll('[data-kind]')) el.checked = d.kinds[el.dataset.kind]; $('#rd-custom').value = ''; rdTest(); };
  $('#rd').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeRules(); } });
  renderRedact();
  const comp = $('.composer');
  comp.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); comp.classList.add('drop'); } });
  comp.addEventListener('dragleave', (e) => { if (!comp.contains(e.relatedTarget)) comp.classList.remove('drop'); });
  comp.addEventListener('drop', (e) => { e.preventDefault(); comp.classList.remove('drop'); attachFile(e.dataTransfer?.files?.[0]); });
  $('#new-chat').onclick = newChat;
  $('#model-btn').onclick = () => openPicker();
  $('#m-close').onclick = closePicker;
  $('#picker').addEventListener('click', (e) => { if (e.target.id === 'picker') closePicker(); });
  $('#m-search').addEventListener('input', renderPicker);
  $('#m-labs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lab]'); if (!b) return;
    filter = b.dataset.lab; $('#m-search').value = '';
    renderLabChips(); renderPicker();
  });
  $('#m-list').addEventListener('click', (e) => {
    const b = e.target.closest('.mrow'); if (!b) return;
    const m = byId.get(b.dataset.id);
    if (pickFor) { const fn = pickFor; pickFor = null; closePicker(); fn(m); return; }
    setModel(m); closePicker(); $('#prompt').focus();
  });
  $('#convs').addEventListener('click', (e) => {
    const b = e.target.closest('.conv'); if (!b) return;
    const c = store.all().find((x) => x.id === b.dataset.id);
    if (c) loadChat(c);
  });
  $('#tour-btn')?.addEventListener('click', () => openTour());
  $('#thread').addEventListener('click', (e) => {
    const rdm = e.target.closest('[data-rdmsg]');
    if (rdm) { toggleSentPreview(rdm); return; }
    const s = e.target.closest('[data-sug]');
    if (s) { send(s.dataset.sug); return; }
    if (e.target.closest('[data-tour]')) { openTour(); return; }
    const pe = e.target.closest('[data-pedit]'); if (pe) { openEditor(pe.dataset.pedit); return; }
    if (e.target.closest('[data-pclear]')) { clearPersona(); return; }
    const ck = e.target.closest('[data-check]');
    if (ck) { checkReceipt(ck.dataset.check); return; }
    const w = e.target.closest('[data-sent]');
    if (w && /^c\d$/.test(w.dataset.sent)) { const r = cmp?.cols[Number(w.dataset.sent.slice(1))]?.receipt; if (r) openDrawer(r); return; }
    const cu = e.target.closest('[data-cmp-use]'); if (cu) { continueWith(Number(cu.dataset.cmpUse)); return; }
    const cc = e.target.closest('[data-cmp-copy]'); if (cc) { const a = cmp?.cols[Number(cc.dataset.cmpCopy)]?.ai; if (a?.content) copy(String(a.content), 'Answer copied'); return; }
    if (w && chat) { const m = chat.messages[Number(w.dataset.sent)]; if (m?.receipt) openDrawer(m.receipt); return; }
    // tindakan per pesan
    const cp = e.target.closest('[data-copy]');
    if (cp && chat) { const m = chat.messages[Number(cp.dataset.copy)]; if (m?.content) copy(String(m.content), 'Answer copied'); return; }
    const ed = e.target.closest('[data-edit]');
    if (ed) { startEdit(Number(ed.dataset.edit)); return; }
    if (e.target.closest('[data-edit-x]')) { cancelEdit(); $('#prompt').focus(); return; }
    const rg = e.target.closest('[data-regen]');
    if (rg && chat) {
      const i = Number(rg.dataset.regen), later = chat.messages.length - 1 - i;
      // jawaban di tengah: pesan sesudahnya ikut hilang → minta ketuk dua kali
      if (later > 0 && rg.dataset.arm !== '1') {
        rg.dataset.arm = '1';
        rg.innerHTML = `${ico('redo')}Removes ${later} later · tap again`;
        setTimeout(() => { if (rg.isConnected) { rg.dataset.arm = ''; rg.innerHTML = `${ico('redo')}Regenerate`; } }, 4000);
        return;
      }
      regenerate(i);
      return;
    }
    const a = e.target.closest('[data-act]');
    if (a) {
      if (a.dataset.act === 'signin') signIn().then(() => location.reload()).catch((er) => er?.message && toast(er.message));
      else if (a.dataset.act === 'free') openPicker('Free');
      else if (a.dataset.act === 'pick') openPicker();
    }
  });
  // persona
  renderPersonaUi();
  $('#p-new').onclick = () => openEditor(null);
  $('#p-chip-x').onclick = clearPersona;
  $('#personas').addEventListener('click', (e) => {
    const u = e.target.closest('[data-puse]'); if (u) { usePersona(u.dataset.puse); return; }
    const ed = e.target.closest('[data-pedit]'); if (ed) openEditor(ed.dataset.pedit);
  });
  $('#pe-close').onclick = closeEditor;
  $('#pe').addEventListener('click', (e) => { if (e.target.id === 'pe') closeEditor(); });
  $('#pe-model').onclick = () => openPicker(null, (m) => { if (draft) { draft.model = m.id; peModel(); } });
  $('#pe-instr').addEventListener('input', peCount);
  $('#pe-starters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-starter]'); if (!b) return;
    const st = STARTERS[Number(b.dataset.starter)];
    if (!$('#pe-name').value.trim()) $('#pe-name').value = st.name;
    $('#pe-instr').value = st.instructions; peCount();
  });
  $('#pe-del').onclick = deleteEditor;
  $('#pe-dl').onclick = downloadPersona;
  $('#p-import').onclick = () => $('#p-file').click();
  $('#p-file').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) importPersonas(f); e.target.value = ''; });
  $('#pe-form').addEventListener('submit', (e) => { e.preventDefault(); saveEditor(); });
  $('#drawer-x').onclick = closeDrawer;
  $('#drawer-back').onclick = closeDrawer;
  $('#side-toggle').onclick = () => $('#shell').classList.toggle('side-open');
  $('#shell').addEventListener('click', (e) => { if ($('#shell').classList.contains('side-open') && !e.target.closest('#side') && !e.target.closest('#side-toggle')) closeSide(); });

  // Cari chat: ⌘K / Ctrl+K, Enter buka hasil pertama, panah turun masuk ke daftar, Esc kosongkan
  $('#c-ico').innerHTML = pix('search', 12);
  $('#c-kbd').textContent = keyText(MOD, 'K');
  const cs = $('#c-search');
  cs.addEventListener('input', renderConvs);
  cs.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#convs .conv')?.click(); }
    else if (e.key === 'ArrowDown') { const f = $('#convs .conv'); if (f) { e.preventDefault(); f.focus(); } }
    else if (e.key === 'Escape') { e.preventDefault(); if (cs.value) { cs.value = ''; renderConvs(); } else { cs.blur(); closeSide(); } }
  });
  $('#convs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...$('#convs').querySelectorAll('.conv')], i = all.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0) cs.focus(); else all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
  });

  // Mode hantu, sunting, ekspor Markdown, daftar pintasan
  $('#g-ico').innerHTML = pix('ghost', 14);
  $('#ghost-sw').onclick = () => setGhost(!ghostOn);
  $('#ghost-off').onclick = () => setGhost(false);
  $('#edit-note').addEventListener('click', (e) => { if (e.target.closest('[data-edit-x]')) { cancelEdit(); $('#prompt').focus(); } });
  $('#md-export').innerHTML = pix('down', 14);
  $('#md-export').onclick = exportMarkdown;
  $('#cmp-btn').innerHTML = `${ico('cols', 12)}<span class="cl">Compare</span>`;
  $('#cmp-btn').title = `Compare: ask 2 or 3 models the same question and see each answer next to its exact cost (${keyText(MOD, SHIFT, 'C')})`;
  $('#cmp-btn').onclick = () => setCompare(!compareOn);
  $('#cmp-bar').addEventListener('click', (e) => {
    if (e.target.closest('[data-cmp-x]')) { setCompare(false); return; }
    if (e.target.closest('[data-cmp-add]')) { openPicker(null, addCmp); return; }
    const rm = e.target.closest('[data-cmp-rm]');
    if (rm) { cmpModels = cmpModels.filter((id) => id !== rm.dataset.cmpRm); renderCompare(); if (!cmp) $('#thread').innerHTML = cmpHelloHtml(); }
  });
  $('#new-chat').title = `New chat (${keyText(MOD, SHIFT, 'O')})`;
  $('#keys-btn').title = `Keyboard shortcuts (${keyText(MOD, '/')})`;
  $('#keys-btn').setAttribute('aria-expanded', 'false');
  renderKeys();
  $('#keys-btn').onclick = () => (keysOpen() ? closeKeys() : openKeys());
  $('#keys-x').onclick = closeKeys;
  document.addEventListener('click', (e) => { if (keysOpen() && !e.target.closest('#keys') && !e.target.closest('#keys-btn')) closeKeys(); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      if ($('#picker').classList.contains('open')) closePicker();
      else if ($('#pe').classList.contains('open')) closeEditor();
      else if (keysOpen()) closeKeys();
      else if ($('#drawer').classList.contains('open')) closeDrawer();
      else if ($('#shell').classList.contains('side-open')) closeSide();
      else if (busy) busy.abort();                       // Esc = berhenti menjawab
      else if (editing) { cancelEdit(); $('#prompt').focus(); }
      return;
    }
    const mod = IS_MAC ? e.metaKey : e.ctrlKey;
    if (!mod || e.altKey || e.isComposing) return;
    if ($('#picker').classList.contains('open') || $('#pe').classList.contains('open') || $('#rd').classList.contains('open')) return;
    if (e.code === 'KeyK' && !e.shiftKey) { e.preventDefault(); closeKeys(); focusSearch(); }
    else if (e.code === 'KeyO' && e.shiftKey) { e.preventDefault(); closeKeys(); newChat(); }
    else if (e.code === 'KeyG' && e.shiftKey) { e.preventDefault(); closeKeys(); regenLast(); }
    else if (e.code === 'KeyC' && e.shiftKey) { e.preventDefault(); closeKeys(); setCompare(!compareOn); }
    else if ((e.key === '/' || e.code === 'Slash') && !e.shiftKey) { e.preventDefault(); keysOpen() ? closeKeys() : openKeys(); }
  });

  // Riwayat terenkripsi: kunci dari tanda tangan dompet, server hanya menerima ciphertext
  initVault({
    chats: () => store.all(),
    personas: () => personas.all(),
    apply: ({ chats, personas: ps }) => { store.write(chats); personas.write(ps); renderConvs(); renderPersonas(); },
  }).catch(() => {});
  $('#vault-btn').onclick = () => { closeSide(); openVault(); };

  // Ekspor & hapus percakapan lokal
  $('#export').onclick = () => {
    const list = store.all(), ps = personas.all();
    if (!list.length && !ps.length) return toast('No chats or personas to export yet');
    downloadJson({ exportedAt: new Date().toISOString(), note: 'GHOSTKEY chats and personas saved in this browser. Our database has no column for prompts, answers or persona instructions.', chats: list, personas: ps }, `ghostkey-chats-${new Date().toISOString().slice(0, 10)}.json`);
  };
  const wipe = $('#wipe');
  wipe.onclick = () => {
    if (!store.all().length) return toast('Nothing to wipe');
    if (wipe.dataset.arm !== '1') {
      wipe.dataset.arm = '1'; wipe.textContent = 'Sure? Tap again';
      setTimeout(() => { wipe.dataset.arm = ''; wipe.textContent = 'Wipe'; }, 4000);
      return;
    }
    wipe.dataset.arm = ''; wipe.textContent = 'Wipe';
    store.wipe(); newChat(); toast('All chats deleted from this browser');
  };

  await loadModels(modelsReq);
  // ?q=... dari landing → langsung kirim
  const q = new URLSearchParams(location.search).get('q');
  if (q && MODELS.length) { history.replaceState(null, '', location.pathname); send(q); }
}

async function loadModels(req) {
  try {
    MODELS = await req;
    if (!Array.isArray(MODELS)) MODELS = MODELS?.data || [];
  } catch (e) {
    MODELS = [];
    $('#m-name').textContent = 'Models unavailable';
    $('#thread').insertAdjacentHTML('afterbegin', `<div class="notice bad">Could not load the model list (${esc(e.message)}). The GHOSTKEY server may be offline. Try again in a minute.</div>`);
  }
  for (const m of MODELS) { m._lab = labOf(m); m._hay = `${m.name} ${m.id} ${m._lab}${m.confidential ? ' confidential tee enclave' : ''}`.toLowerCase(); }
  byId = new Map(MODELS.map((m) => [m.id, m]));
  if (MODELS.length) { setModel(defaultModel()); $('#m-search').placeholder = `Search ${int(MODELS.length)} models: gpt, claude, llama…`; }
  renderConvs();
  if (draft) peModel();                     // editor persona sudah terbuka sebelum model termuat
  if (persona?.model && byId.get(persona.model) && !chat) setModel(byId.get(persona.model));
  // tur singkat untuk pengunjung baru (bisa dilewati; tidak muncul lagi sesudah selesai atau di-skip)
  import('/js/tour.js').then((t) => t.maybeStartTour({ hasChats: store.all().length > 0 })).catch(() => {});
}
const openTour = () => import('/js/tour.js').then((t) => t.startTour()).catch(() => {});

chrome();
init();

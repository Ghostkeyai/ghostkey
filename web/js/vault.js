// Riwayat terenkripsi (Encrypted history): cadangan berkas + sinkron antar perangkat.
// Kunci AES-256-GCM dibuat DI BROWSER: dari tanda tangan dompet (HKDF-SHA256) atau dari frasa sandi (PBKDF2, khusus berkas).
// Server hanya menerima amplop ciphertext. Kunci disimpan di IndexedDB browser ini sebagai CryptoKey yang tidak bisa diekspor,
// supaya tidak perlu tanda tangan ulang tiap buka halaman. "Turn off here" menghapusnya.
import { api, esc, toast, ago, connect, me, signIn, provider } from '/js/common.js';

const ENC = new TextEncoder(), DEC = new TextDecoder();
const ST_KEY = 'gk_sync', TOMB_KEY = 'gk_tomb';
const PB_ITER = 600_000;
const MAX_CHATS = 50, MAX_PERSONAS = 40, TOMB_DAYS = 90;

// ---------- byte & base64 ----------
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hexToBytes = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
const toHex = (s) => '0x' + Array.from(ENC.encode(s), (b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const kb = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

// Pesan yang ditandatangani untuk membuat kunci. Tetap sama selamanya untuk satu dompet (versi 1).
export const keyMessage = (wallet) => `GHOSTKEY encrypted history

Signing this creates the key that locks your chat history. Only this wallet can create it again.

Free. No transaction. No funds move.

Wallet: ${wallet.toLowerCase()}
Key version: 1`;

// ---------- kunci ----------
async function keyFromSignature(sig, wallet) {
  const ikm = await crypto.subtle.importKey('raw', hexToBytes(sig), 'HKDF', false, ['deriveKey']);
  const salt = await sha256(ENC.encode(`ghostkey-history-salt|${wallet.toLowerCase()}`));
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: ENC.encode('ghostkey-history-v1') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function keyFromPassphrase(pass, salt, iter = PB_ITER) {
  const base = await crypto.subtle.importKey('raw', ENC.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// Minta tanda tangan dari dompet yang SAMA dengan dompet masuk. check=true → minta dua kali dan bandingkan:
// beberapa dompet (smart wallet) memberi tanda tangan berbeda tiap kali, dan kunci dari dompet seperti itu tidak bisa dibuat ulang.
async function walletKey(wallet, { check = false } = {}) {
  const got = (await connect()).toLowerCase();
  if (got !== wallet.toLowerCase()) throw new Error(`Switch your wallet app to ${wallet.slice(0, 6)}…${wallet.slice(-4)}, the wallet this history belongs to.`);
  const sign = () => provider().request({ method: 'personal_sign', params: [toHex(keyMessage(wallet)), got] });
  const s1 = await sign();
  if (check) {
    const s2 = await sign();
    if (String(s1).toLowerCase() !== String(s2).toLowerCase()) throw new Error('This wallet gives a different signature each time, so it cannot rebuild the same key later. Use a regular wallet (MetaMask, Rabby, Phantom), or a passphrase for backup files.');
  }
  return keyFromSignature(s1, wallet);
}

// ---------- IndexedDB: CryptoKey tak-bisa-diekspor per dompet ----------
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('ghostkey-vault', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbDo(mode, fn) {
  const d = await idb();
  return new Promise((res, rej) => { const t = d.transaction('keys', mode); const q = fn(t.objectStore('keys')); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); });
}
const keyLoad = (w) => idbDo('readonly', (s) => s.get(w.toLowerCase())).catch(() => null);
const keySave = (w, k) => idbDo('readwrite', (s) => s.put(k, w.toLowerCase())).catch(() => null);
const keyDrop = (w) => idbDo('readwrite', (s) => s.delete(w.toLowerCase())).catch(() => null);

// ---------- segel / buka ----------
const aad = (kdf, wallet) => ENC.encode(`ghostkey-history|v1|${kdf}|${(wallet || '').toLowerCase()}`);
async function gzip(bytes, dir) {
  const S = dir === 'in' ? CompressionStream : DecompressionStream;
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new S('gzip'))).arrayBuffer());
}
export async function seal(payload, key, meta) {
  let bytes = ENC.encode(JSON.stringify(payload)), z = 0;
  if (typeof CompressionStream === 'function') { bytes = await gzip(bytes, 'in'); z = 1; }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(meta.kdf, meta.wallet) }, key, bytes));
  return { ghostkeyHistory: 1, v: 1, alg: 'AES-256-GCM', ...meta, iv: b64(iv), z, ct: b64(ct) };
}
export async function unseal(env, key) {
  let bytes;
  try { bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv), additionalData: aad(env.kdf, env.wallet) }, key, unb64(env.ct))); }
  catch { const e = new Error('wrong_key'); e.code = 'wrong_key'; throw e; }
  if (env.z === 1) bytes = await gzip(bytes, 'out');
  return JSON.parse(DEC.decode(bytes));
}
const isEnvelope = (x) => x && x.ghostkeyHistory === 1 && x.alg === 'AES-256-GCM' && typeof x.ct === 'string' && typeof x.iv === 'string';

// ---------- gabung (murni; diuji) ----------
// Per id: yang `at`-nya paling baru menang. Batu nisan (hapus) menang atas salinan yang lebih tua dari waktu hapusnya.
export function merge(a = {}, b = {}) {
  const tomb = { ...(b.tomb || {}) };
  for (const [k, v] of Object.entries(a.tomb || {})) tomb[k] = Math.max(tomb[k] || 0, Number(v) || 0);
  const cut = Date.now() - TOMB_DAYS * 864e5;
  for (const k of Object.keys(tomb)) if (tomb[k] < cut) delete tomb[k];
  const pick = (x = [], y = [], max) => {
    const m = new Map();
    for (const it of [...x, ...y]) { if (!it || typeof it.id !== 'string') continue; const o = m.get(it.id); if (!o || (Number(it.at) || 0) > (Number(o.at) || 0)) m.set(it.id, it); }
    return [...m.values()].filter((it) => !(tomb[it.id] >= (Number(it.at) || 0))).sort((p, q) => (Number(q.at) || 0) - (Number(p.at) || 0)).slice(0, max);
  };
  return { chats: pick(a.chats, b.chats, MAX_CHATS), personas: pick(a.personas, b.personas, MAX_PERSONAS), tomb };
}

// ---------- status lokal ----------
const readJ = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const writeJ = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let st = readJ(ST_KEY, null);           // { wallet, rev, at, size, hash } saat sinkron aktif di perangkat ini
const saveSt = () => writeJ(ST_KEY, st);
const tombs = () => readJ(TOMB_KEY, {});

// Kait dari app.js: baca/tulis chat & persona lokal + gambar ulang
let H = null;
let key = null, applying = false, busy = false, again = false, timer = 0, lastErr = '', remoteMeta = null, account = null;

export function syncOn() { return !!st; }
// Dipanggil app.js saat chat/persona dihapus → batu nisan (hanya perlu saat sinkron aktif)
export function forget(ids) {
  if (!st) return;
  const t = tombs(), now = Date.now();
  for (const id of [].concat(ids)) if (id) t[id] = now;
  writeJ(TOMB_KEY, t); changed();
}
// Dipanggil app.js tiap kali penyimpanan lokal berubah → sinkron 4 detik kemudian
export function changed() {
  if (!st || !key || applying) return;
  clearTimeout(timer); timer = setTimeout(() => syncNow().catch(() => {}), 4000);
}

const local = () => ({ chats: H.chats(), personas: H.personas(), tomb: tombs() });
const fp = async (x) => b64(await sha256(ENC.encode(JSON.stringify([x.chats, x.personas, x.tomb]))));

export async function syncNow({ quiet = true } = {}) {
  if (!st || !key) return;
  if (busy) { again = true; return; }
  busy = true; lastErr = ''; paint();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      let remote = null, theirsHash = null;
      try { remote = await api('/api/me/vault'); } catch (e) { if (e.status !== 404) throw e; }
      let data = merge(local(), {});
      if (remote && remote.rev !== st.rev) {
        const theirs = await unseal(remote.sealed, key).catch((e) => { throw e.code === 'wrong_key' ? new Error('The copy on our server was locked by a different signature. Turn sync off here and on again, or delete the server copy.') : e; });
        theirsHash = await fp(merge(theirs, {}));
        data = merge(data, theirs);
        applying = true; try { H.apply(data); writeJ(TOMB_KEY, data.tomb); } finally { applying = false; }
      } else if (remote) theirsHash = st.hash;
      const h = await fp(data);
      if (remote && h === theirsHash) { Object.assign(st, { rev: remote.rev, at: Date.now(), size: remote.size, hash: h }); saveSt(); remoteMeta = remote; break; }
      const sealed = await seal({ ...data, savedAt: Date.now() }, key, { kdf: 'wallet', wallet: st.wallet });
      try {
        const r = await api('/api/me/vault', { method: 'POST', body: { baseRev: remote?.rev ?? 0, sealed } });
        Object.assign(st, { rev: r.rev, at: Date.now(), size: r.size, hash: h }); saveSt(); remoteMeta = { ...r, sealed };
        break;
      } catch (e) { if (e.status !== 409) throw e; }    // perangkat lain menyimpan duluan → ulang: ambil, gabung, simpan
    }
  } catch (e) {
    lastErr = e.status === 401 ? 'Signed out. Sign in again to keep syncing.' : e.message || 'Sync failed';
    if (!quiet) toast(lastErr, 4200);
  } finally {
    busy = false; paint();
    if (again) { again = false; setTimeout(() => syncNow().catch(() => {}), 300); }
  }
}

async function turnOn() {
  account = await me(true);
  if (!account) { await signIn(); account = await me(true); }
  if (!account) return;
  const wallet = account.wallet.toLowerCase();
  setBusy('Check your wallet: sign twice to create your key (free, no transaction).');
  try {
    const k = await walletKey(wallet, { check: true });
    // ada salinan dari perangkat lain? pastikan kunci ini bisa membukanya sebelum menyalakan
    let remote = null; try { remote = await api('/api/me/vault'); } catch (e) { if (e.status !== 404) throw e; }
    if (remote) await unseal(remote.sealed, k).catch(() => { throw new Error('This signature cannot open the copy saved on our server. If you made it with another wallet app, use that one.'); });
    key = k; await keySave(wallet, k);
    st = { wallet, rev: 0, at: 0, size: 0, hash: '' }; saveSt();
    await syncNow({ quiet: false });
    if (!lastErr) toast('Sync is on. Your chats are locked before they leave this browser.');
  } catch (e) { if (e?.message) toast(e.message, 5200); }
  finally { setBusy(''); paint(); }
}
async function unlock() {
  setBusy('Check your wallet: sign once to unlock (free).');
  try { const k = await walletKey(st.wallet); key = k; await keySave(st.wallet, k); await syncNow({ quiet: false }); }
  catch (e) { if (e?.message) toast(e.message, 5200); }
  finally { setBusy(''); paint(); }
}
async function turnOff() {
  if (st) await keyDrop(st.wallet);
  st = null; key = null; saveSt(); writeJ(TOMB_KEY, null); paint();
  toast('Sync is off on this device. Your chats stay in this browser.');
}
async function deleteServer(btn) {
  if (btn.dataset.arm !== '1') { btn.dataset.arm = '1'; btn.textContent = 'Sure? Tap again'; setTimeout(() => { btn.dataset.arm = ''; btn.textContent = 'Delete server copy'; }, 4000); return; }
  try { await api('/api/me/vault/delete', { method: 'POST' }); remoteMeta = null; if (st) await turnOff(); toast('Deleted. Our server holds no copy of your history now.'); }
  catch (e) { toast(e.message || 'Could not delete'); }
  refreshRemote();
}

// ---------- berkas cadangan ----------
async function downloadBackup() {
  const mode = $q('input[name="vb-lock"]:checked')?.value || 'wallet';
  const data = merge(local(), {});
  if (!data.chats.length && !data.personas.length) return toast('No chats or personas to back up yet');
  let env;
  try {
    if (mode === 'pass') {
      const p1 = $q('#vb-p1').value, p2 = $q('#vb-p2').value;
      if (p1.length < 10) return toast('Use a passphrase of at least 10 characters');
      if (p1 !== p2) return toast('The two passphrases do not match');
      setBusy('Locking…');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      env = await seal({ ...data, savedAt: Date.now() }, await keyFromPassphrase(p1, salt), { kdf: 'pbkdf2-sha256', iter: PB_ITER, salt: b64(salt), wallet: '' });
    } else {
      const m = await me();
      let wallet = m?.wallet;
      if (!wallet) wallet = await connect();
      wallet = wallet.toLowerCase();
      setBusy('Check your wallet: sign twice to create your key (free, no transaction).');
      const k = key && st?.wallet === wallet ? key : await walletKey(wallet, { check: true });
      env = await seal({ ...data, savedAt: Date.now() }, k, { kdf: 'wallet', wallet });
    }
  } catch (e) { setBusy(''); if (e?.message) toast(e.message, 5200); return; }
  setBusy('');
  const blob = new Blob([JSON.stringify(env)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `ghostkey-history-${new Date().toISOString().slice(0, 10)}.locked.json` });
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Backup locked: ${data.chats.length} chats, ${data.personas.length} personas`);
}
let pending = null;   // amplop berkas yang menunggu frasa sandi
async function restoreFile(file) {
  try {
    if (file.size > 12 * 1024 * 1024) throw new Error('That file is too big for a GHOSTKEY backup.');
    const env = JSON.parse(await file.text());
    if (!isEnvelope(env)) throw new Error('That file is not a locked GHOSTKEY backup. Plain exports can be read directly; they are not locked.');
    if (env.kdf === 'pbkdf2-sha256') { pending = env; paint(); $q('#vb-rp')?.focus(); return; }
    setBusy('Check your wallet: sign once to unlock (free).');
    const k = key && st?.wallet === env.wallet ? key : await walletKey(env.wallet);
    await applyRestore(await unseal(env, k));
  } catch (e) { toast(e.code === 'wrong_key' ? 'That signature does not open this backup.' : e.message || 'Could not open the file', 5200); }
  finally { setBusy(''); }
}
async function restorePass() {
  const p = $q('#vb-rp').value;
  setBusy('Unlocking…');
  try { await applyRestore(await unseal(pending, await keyFromPassphrase(p, unb64(pending.salt), pending.iter || PB_ITER))); pending = null; }
  catch (e) { toast(e.code === 'wrong_key' ? 'Wrong passphrase' : e.message || 'Could not open the file', 4200); }
  finally { setBusy(''); paint(); }
}
async function applyRestore(data) {
  const before = local();
  const m = merge(before, { chats: data.chats || [], personas: data.personas || [], tomb: {} });
  m.tomb = before.tomb;
  H.apply(m);
  const nc = m.chats.filter((c) => !before.chats.some((x) => x.id === c.id)).length;
  const np = m.personas.filter((c) => !before.personas.some((x) => x.id === c.id)).length;
  toast(`Restored: ${nc} new chat${nc === 1 ? '' : 's'}, ${np} new persona${np === 1 ? '' : 's'}`, 3600);
  changed();
}

// ---------- tampilan ----------
const $q = (s) => document.querySelector(s);
let busyText = '';
function setBusy(t) { busyText = t; const b = $q('#vb-busy'); if (b) { b.textContent = t; b.hidden = !t; } }

async function refreshRemote() {
  account = await me();
  if (account) { try { remoteMeta = await api('/api/me/vault'); } catch { remoteMeta = null; } }
  else remoteMeta = null;
  paint();
}

function preview() {
  const s = remoteMeta?.sealed;
  if (!s) return '';
  const show = { ...s, ct: `${s.ct.slice(0, 48)}… (${s.ct.length.toLocaleString('en-US')} characters of ciphertext)` };
  return JSON.stringify({ rev: remoteMeta.rev, size: remoteMeta.size, updatedAt: remoteMeta.updatedAt, sealed: show }, null, 2);
}

export function paint() {
  const dot = $q('#vault-dot'), side = $q('#vault-side');
  const state = !st ? 'off' : !key ? 'locked' : lastErr ? 'err' : busy ? 'busy' : 'on';
  if (dot) dot.dataset.s = state;
  if (side) { side.title = st?.at ? `Last synced ${ago(st.at)}` : ''; }
  if (side) side.textContent = { off: 'Off', locked: 'Locked', err: 'Paused', busy: 'Syncing', on: 'On' }[state];
  const ln = $q('#local-note');
  if (ln) ln.textContent = st ? 'Saved here and synced as ciphertext only your wallet can open. Prompts pass through to the model and are not stored.'
    : 'Chats and personas are saved only in this browser. Prompts and persona instructions pass through our server to the model and are not stored.';
  const box = $q('#vault-sync');
  if (!box) return;
  const who = account ? `${account.wallet.slice(0, 6)}…${account.wallet.slice(-4)}` : '';
  let html;
  if (!account && !st) html = `<p>Sign in with your wallet to sync. The key is made from your wallet's signature, so only that wallet can open your history.</p><div class="vb-acts"><button class="btn small" data-v="on" type="button">Sign in and turn on</button></div>`;
  else if (!st) html = `<p>${remoteMeta ? `A locked copy from another device is on our server (${kb(remoteMeta.size)}, saved ${ago(remoteMeta.updatedAt)}). Turn on sync to merge it with this browser.` : `Keep chats and personas on every device signed in as <b class="mono">${esc(who)}</b>. Each change is locked here before it is sent.`}</p><div class="vb-acts"><button class="btn small" data-v="on" type="button">Turn on sync</button>${remoteMeta ? '<button class="btn small ghost" data-v="del" type="button">Delete server copy</button>' : ''}</div>`;
  else if (!key) html = `<p>Sync is on for <b class="mono">${esc(st.wallet.slice(0, 6))}…${esc(st.wallet.slice(-4))}</b>, but this browser has no key yet. Sign once to unlock.</p><div class="vb-acts"><button class="btn small" data-v="unlock" type="button">Unlock</button><button class="btn small ghost" data-v="off" type="button">Turn off here</button></div>`;
  else html = `<p class="vb-on"><span class="vb-dot" data-s="${state}"></span>${busy ? 'Syncing…' : lastErr ? esc(lastErr) : `On · synced ${st.at ? ago(st.at) : 'just now'} · ${kb(st.size || 0)} locked · version ${st.rev}`}</p><div class="vb-acts"><button class="btn small" data-v="now" type="button"${busy ? ' disabled' : ''}>Sync now</button><button class="btn small ghost" data-v="off" type="button">Turn off here</button><button class="btn small ghost" data-v="del" type="button">Delete server copy</button></div>`;
  box.innerHTML = html;
  const pv = $q('#vault-preview'), pw = $q('#vault-preview-wrap');
  if (pv && pw) { const t = preview(); pw.hidden = !t; pv.textContent = t; }
  const rp = $q('#vb-rpass'); if (rp) rp.hidden = !pending;
}

function modalHtml() {
  return `<div class="picker" id="vault" role="dialog" aria-modal="true" aria-labelledby="vault-title">
  <div class="picker-box pe-box vb-box">
    <div class="pe-h"><h2 id="vault-title">Encrypted history</h2><button class="btn small ghost" id="vault-close" type="button">Close</button></div>
    <div class="pe-b vb-b">
      <p class="vb-lead">Your chats and personas are locked in this browser with AES-256 before anything leaves it. The key comes from your wallet's signature and never reaches us, so we store only ciphertext we cannot open.</p>
      <p class="vb-busy" id="vb-busy" hidden></p>
      <section class="vb-sec">
        <h3>Sync across devices</h3>
        <div id="vault-sync"></div>
        <details class="vb-see" id="vault-preview-wrap" hidden><summary>See what our server holds</summary><pre id="vault-preview"></pre></details>
      </section>
      <section class="vb-sec">
        <h3>Backup file</h3>
        <p>Download one locked file with every chat and persona in this browser. Open it on any device to merge it back.</p>
        <div class="vb-lock" role="radiogroup" aria-label="Lock the file with">
          <label><input type="radio" name="vb-lock" value="wallet" checked> Lock with my wallet</label>
          <label><input type="radio" name="vb-lock" value="pass"> Lock with a passphrase</label>
        </div>
        <div class="vb-pass" id="vb-pass" hidden>
          <input class="input" id="vb-p1" type="password" autocomplete="new-password" placeholder="Passphrase, 10+ characters">
          <input class="input" id="vb-p2" type="password" autocomplete="new-password" placeholder="Type it again">
        </div>
        <div class="vb-acts"><button class="btn small" id="vb-dl" type="button">Download locked backup</button><button class="btn small ghost" id="vb-up" type="button">Restore from file</button></div>
        <input type="file" id="vb-file" accept="application/json,.json" hidden>
        <div class="vb-pass" id="vb-rpass" hidden><input class="input" id="vb-rp" type="password" autocomplete="current-password" placeholder="Passphrase for this backup"><button class="btn small" id="vb-rgo" type="button">Unlock</button></div>
      </section>
      <p class="pe-note">Lose the wallet or the passphrase and the backup cannot be opened, by you or by us. There is no reset. Ghost chats are never saved, so they are never synced.</p>
    </div>
  </div>
</div>`;
}

let returnFocus = null;
export function openVault() {
  returnFocus = document.activeElement;
  $q('#vault').classList.add('open');
  refreshRemote();
  setTimeout(() => $q('#vault-close')?.focus(), 30);
}
function closeVault() { $q('#vault').classList.remove('open'); pending = null; returnFocus?.focus?.(); }

// app.js memanggil ini sekali: hooks = { chats(), personas(), apply({chats, personas}) }
export async function initVault(hooks) {
  H = hooks;
  document.body.insertAdjacentHTML('beforeend', modalHtml());
  const m = $q('#vault');
  m.addEventListener('click', (e) => {
    if (e.target === m) return closeVault();
    const v = e.target.closest('[data-v]')?.dataset.v;
    if (v === 'on') turnOn();
    else if (v === 'unlock') unlock();
    else if (v === 'off') turnOff();
    else if (v === 'now') syncNow({ quiet: false });
    else if (v === 'del') deleteServer(e.target.closest('[data-v]'));
  });
  m.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeVault(); });
  $q('#vault-close').onclick = closeVault;
  m.querySelectorAll('input[name="vb-lock"]').forEach((r) => { r.onchange = () => { $q('#vb-pass').hidden = r.value !== 'pass' || !r.checked; }; });
  $q('#vb-dl').onclick = downloadBackup;
  $q('#vb-up').onclick = () => $q('#vb-file').click();
  $q('#vb-file').onchange = (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) restoreFile(f); };
  $q('#vb-rgo').onclick = restorePass;
  $q('#vb-rp').onkeydown = (e) => { if (e.key === 'Enter') restorePass(); };

  if (st) {
    key = await keyLoad(st.wallet);
    account = await me();
    if (!account || account.wallet.toLowerCase() !== st.wallet) { lastErr = 'Signed out. Sign in again to keep syncing.'; paint(); return; }
    paint();
    if (key) {
      syncNow();
      setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 120_000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - (st?.at || 0) > 30_000) syncNow(); });
    }
  }
  paint();
}

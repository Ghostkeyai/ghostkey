// Uji Encrypted history (sisi server): hanya amplop ciphertext yang diterima, dompet amplop = dompet akun,
// kunci optimistik antar perangkat (409), akun lain tidak bisa membaca, ekspor akun memuatnya, hapus benar-benar hilang,
// dan teks asli tidak pernah ada di berkas DB. Server asli di port 4894 dengan folder data sementara.
// Jalankan: node tools/test-vault.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto as wc, randomBytes } from 'node:crypto';
import { Wallet } from 'ethers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4896, B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-vault-'));
const MARKER = `otter-marker-${Date.now()}`;
const ENV = { PORT: String(PORT), HOST: '127.0.0.1', GHOSTKEY_DATA_DIR: DATA, GHOSTKEY_ENV_FILE: join(DATA, 'none.env'), PUBLIC_URL: B,
  OPENROUTER_API_KEY: '', GHOSTKEY_NO_SCHEDULERS: '1', TREASURY_ADDRESS: Wallet.createRandom().address, OWNER_WALLET: Wallet.createRandom().address,
  GHOST_TOKEN: '', LEDGER_ADDRESS: '', GHOST_MNEMONIC: '', FREE_MESSAGES: '10', FREE_API_CALLS: '10', FREE_PER_IP_DAY: '200' };
Object.assign(process.env, ENV);
let ok = 0, bad = 0;
const check = (n, c, x = '') => { c ? ok++ : bad++; console.log(`${c ? '✓' : '✗'} ${n}${x ? '  ' + x : ''}`); };
const child = spawn(process.execPath, [join(ROOT, 'server/server.mjs')], { env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
const J = (o) => JSON.stringify(o);
const get = async (p, h = {}) => { const r = await fetch(B + p, { headers: h }); return { r, j: await r.json().catch(() => null) }; };
const post = async (p, b, h = {}) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: typeof b === 'string' ? b : J(b) }); return { r, j: await r.json().catch(() => null) }; };
async function signIn(w) {
  const { j } = await get(`/api/auth/nonce?wallet=${w.address}`);
  const r = await fetch(B + '/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: J({ wallet: w.address, signature: await w.signMessage(j.message) }) });
  return r.headers.get('set-cookie')?.split(';')[0];
}
// Amplop asli seperti buatan browser: AES-256-GCM dengan kunci HKDF dari tanda tangan dompet
const KEY_MSG = (wallet) => `GHOSTKEY encrypted history\n\nSigning this creates the key that locks your chat history. Only this wallet can create it again.\n\nFree. No transaction. No funds move.\n\nWallet: ${wallet.toLowerCase()}\nKey version: 1`;
async function sealFor(w, payload) {
  const wallet = w.address.toLowerCase();
  const sig = await w.signMessage(KEY_MSG(wallet));
  const ikm = await wc.subtle.importKey('raw', Buffer.from(sig.slice(2), 'hex'), 'HKDF', false, ['deriveKey']);
  const salt = new Uint8Array(await wc.subtle.digest('SHA-256', new TextEncoder().encode(`ghostkey-history-salt|${wallet}`)));
  const key = await wc.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('ghostkey-history-v1') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = randomBytes(12);
  const ct = Buffer.from(await wc.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`ghostkey-history|v1|wallet|${wallet}`) }, key, new TextEncoder().encode(J(payload))));
  return { ghostkeyHistory: 1, v: 1, alg: 'AES-256-GCM', kdf: 'wallet', wallet, iv: iv.toString('base64'), z: 0, ct: ct.toString('base64') };
}

try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { try { up = (await fetch(B + '/api/config')).ok; } catch {} if (!up) await new Promise((r) => setTimeout(r, 150)); }
  check('server menyala', up);

  let { r, j } = await get('/api/me/vault');
  check('tamu ditolak', r.status === 401);
  const w = Wallet.createRandom(), c = { cookie: await signIn(w) };
  ({ r, j } = await get('/api/me/vault', c));
  check('belum ada salinan → 404', r.status === 404 && j.error === 'no_vault');

  // ---- penjaga bentuk amplop ----
  const big = Array.from({ length: 40 }, (_, i) => ({ id: 'k' + i, title: 'Chat ' + i, messages: [{ role: 'user', content: MARKER + ' some long plain text that repeats a lot ' + i }], at: Date.now() - i }));
  const good = await sealFor(w, { chats: big, personas: [], tomb: {} });
  const plain = { ...good, ct: Buffer.from(J({ chats: big })).toString('base64') };
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: plain }, c));
  check('teks biasa (bukan ciphertext) ditolak', r.status === 400 && j.error === 'not_encrypted', j?.error);
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: { ...good, note: 'x' } }, c));
  check('kolom tambahan ditolak', r.status === 400 && j.error === 'bad_vault');
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: { ...good, kdf: 'pbkdf2-sha256' } }, c));
  check('sinkron hanya untuk kunci dompet', r.status === 400 && j.error === 'bad_vault');
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: { ...good, wallet: Wallet.createRandom().address.toLowerCase() } }, c));
  check('dompet amplop ≠ dompet akun ditolak', r.status === 400 && j.error === 'vault_wallet');
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: { ...good, iv: 'AAAA' } }, c));
  check('iv salah ukuran ditolak', r.status === 400 && j.error === 'bad_vault');
  ({ r, j } = await post('/api/me/vault', '{nope', c));
  check('JSON rusak → 400', r.status === 400);
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: { ...good, ct: randomBytes(5.2 * 1024 * 1024).toString('base64') } }, c));
  check('lebih dari 5 MB ditolak', r.status === 413, String(r.status));

  // ---- simpan + kunci optimistik ----
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: good }, c));
  check('amplop sah tersimpan → versi 1', r.ok && j.rev === 1 && j.size > 0, J(j));
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: good }, c));
  check('perangkat basi → 409 + salinan terbaru', r.status === 409 && j.error === 'conflict' && j.current?.rev === 1 && j.current.sealed.ct === good.ct);
  const good2 = await sealFor(w, { chats: big.slice(0, 3), personas: [], tomb: { k9: Date.now() } });
  ({ r, j } = await post('/api/me/vault', { baseRev: 1, sealed: good2 }, c));
  check('versi berikutnya → 2', r.ok && j.rev === 2);
  ({ r, j } = await get('/api/me/vault', c));
  check('GET mengembalikan amplop persis', r.ok && j.rev === 2 && j.sealed.ct === good2.ct && j.sealed.iv === good2.iv && j.sealed.wallet === w.address.toLowerCase());

  // ---- akun lain ----
  const w2 = Wallet.createRandom(), c2 = { cookie: await signIn(w2) };
  ({ r } = await get('/api/me/vault', c2));
  check('akun lain tidak melihat salinan ini', r.status === 404);
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: good }, c2));
  check('akun lain tidak bisa menyimpan amplop dompet lain', r.status === 400 && j.error === 'vault_wallet');

  // ---- ekspor akun + skema ----
  ({ r, j } = await get('/api/me/export', c));
  check('ekspor akun memuat amplop (ciphertext saja)', j?.encryptedHistory?.rev === 2 && j.encryptedHistory.sealed.ct === good2.ct);
  const cols = j.schema?.vaults || [];
  check('tabel vaults tanpa kolom teks/prompt', cols.length && !cols.some((x) => /^(content|prompt|message|messages|text|body|key|passphrase|signature)$/i.test(x)), cols.join(','));

  // ---- berkas DB tidak memuat teks asli ----
  await new Promise((s) => setTimeout(s, 200));
  const dbBytes = ['ghostkey.db', 'ghostkey.db-wal'].map((f) => join(DATA, f)).filter(existsSync).map((f) => readFileSync(f).toString('latin1')).join('');
  check('DB (termasuk WAL) tidak memuat teks chat', dbBytes.length > 0 && !dbBytes.includes(MARKER));
  check('log server tidak memuat teks chat', !log.includes(MARKER));

  // ---- hapus ----
  ({ r, j } = await post('/api/me/vault/delete', {}, c));
  check('hapus salinan server', r.ok && j.deleted === true);
  ({ r } = await get('/api/me/vault', c));
  check('sesudah hapus → 404', r.status === 404);
  ({ r, j } = await post('/api/me/vault', { baseRev: 0, sealed: good }, c));
  check('bisa mulai lagi dari versi 1', r.ok && j.rev === 1);
} catch (e) {
  check('tanpa error tak terduga', false, e.stack);
} finally {
  child.kill();
  rmSync(DATA, { recursive: true, force: true });
  console.log(`\n${ok} lolos, ${bad} gagal`);
  process.exit(bad ? 1 : 0);
}

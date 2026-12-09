// Uji "Holders suggest models".
// Bagian A (modul, DB sementara, katalog palsu): satu dompet satu sinyal, pindah/tarik, hanya pemegang, cek ulang tiap jam,
//   model yang dapat jalur ZDR → "added" + sinyal dilepas, hitungan publik tanpa dompet.
// Bagian B (server asli port 4897, mode tiruan): rute publik, daftar kandidat dari OpenRouter, login tanpa $GHOST → ditolak.
// Jalankan: node tools/test-suggest.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Wallet } from 'ethers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let ok = 0, bad = 0;
const check = (n, c, x = '') => { c ? ok++ : bad++; console.log(`${c ? '✓' : '✗'} ${n}${x ? '  ' + x : ''}`); };
const J = (o) => JSON.stringify(o);

// ---------- A. modul ----------
const DATA_A = mkdtempSync(join(tmpdir(), 'gk-suggest-a-'));
process.env.GHOSTKEY_DATA_DIR = DATA_A;
process.env.GHOSTKEY_ENV_FILE = join(DATA_A, 'none.env');
const { q } = await import('../server/db.mjs');
const S = await import('../server/suggest.mjs');

const mk = (list, images, missing) => ({ list, images, missing,
  byId: new Map(list.map((m) => [m.id, m])), imageById: new Map(images.map((m) => [m.id, m])), missingById: new Map(missing.map((m) => [m.id, m])) });
const LIVE = [{ id: 'openai/gpt-live', name: 'GPT Live', lab: 'OpenAI' }];
const MISS = [{ id: 'anthropic/claude-x', name: 'Claude X', lab: 'Anthropic', why: 'no_zdr', created: 2 },
  { id: 'qwen/qwen-y', name: 'Qwen Y', lab: 'Qwen', why: 'no_zdr', created: 1 },
  { id: 'vid/video-z', name: 'Video Z', lab: 'vid', why: 'unsupported', created: 3 }];
let cat = mk(LIVE, [], MISS);

const wallets = Array.from({ length: 5 }, () => Wallet.createRandom().address.toLowerCase());
const ids = wallets.map((w, i) => { q.run("INSERT INTO accounts(wallet, status, created_at) VALUES(?, 'active', ?)", w, Date.now()); return q.one('SELECT id FROM accounts WHERE wallet=?', w).id; });

let [st, body] = S.setSignal(ids[0], 'anthropic/claude-x', { holder: false, cat });
check('bukan pemegang → 403 not_holder', st === 403 && body.error === 'not_holder');
[st, body] = S.setSignal(ids[0], 'openai/gpt-live', { holder: true, cat });
check('model yang sudah ada → 409 already_live', st === 409 && body.error === 'already_live');
[st, body] = S.setSignal(ids[0], 'made/up-model', { holder: true, cat });
check('model karangan → 400 unknown_model', st === 400 && body.error === 'unknown_model');
[st, body] = S.setSignal(ids[0], 'anthropic/claude-x:free', { holder: true, cat });
check('varian ber-akhiran tidak bisa dipilih', st === 400);

[st] = S.setSignal(ids[0], 'anthropic/claude-x', { holder: true, cat });
S.setSignal(ids[1], 'anthropic/claude-x', { holder: true, cat });
S.setSignal(ids[2], 'qwen/qwen-y', { holder: true, cat });
let t = S.suggestTally(cat);
check('sinyal pemegang diterima, dihitung', st === 200 && t.waiting[0].id === 'anthropic/claude-x' && t.waiting[0].signals === 2 && t.waiting[1].signals === 1, J(t.waiting.map((w) => [w.id, w.signals])));
S.setSignal(ids[0], 'anthropic/claude-x', { holder: true, cat });
S.setSignal(ids[0], 'anthropic/claude-x', { holder: true, cat });
t = S.suggestTally(cat);
check('satu dompet satu sinyal: kirim ulang tidak menambah', t.waiting[0].signals === 2);
[st, body] = S.setSignal(ids[0], 'qwen/qwen-y', { holder: true, cat });
t = S.suggestTally(cat);
check('pindah sinyal: lama -1, baru +1', body.moved === 'anthropic/claude-x' && t.waiting.find((w) => w.id === 'qwen/qwen-y').signals === 2 && t.waiting.find((w) => w.id === 'anthropic/claude-x').signals === 1);
check('mySignal menunjukkan pilihan sendiri', S.mySignal(ids[0], cat)?.model === 'qwen/qwen-y');
S.withdrawSignal(ids[2]);
t = S.suggestTally(cat);
check('tarik sinyal: hitungan turun', t.waiting.find((w) => w.id === 'qwen/qwen-y').signals === 1 && S.mySignal(ids[2], cat) === null);

const txt = J(S.suggestTally(cat));
check('hitungan publik tidak memuat dompet atau id akun', !wallets.some((w) => txt.toLowerCase().includes(w.slice(2, 12))) && !/account_id|wallet"/.test(txt));

// cek ulang tiap jam: dompet 1 jual → tidak dihitung; RPC gagal (null) → dibiarkan; beli lagi → dihitung lagi
let r = await S.recheckHolders(async (w) => (w === wallets[1] ? false : true));
t = S.suggestTally(cat);
check('cek ulang: dompet di bawah batas tidak dihitung', r.changed === 1 && !t.waiting.find((w) => w.id === 'anthropic/claude-x') && t.totals.pausedSignals === 1, J(t.totals));
await S.recheckHolders(async () => null);
check('cek ulang: RPC gagal tidak mengubah apa pun', S.suggestTally(cat).totals.pausedSignals === 1);
await S.recheckHolders(async () => true);
check('cek ulang: naik lagi → dihitung lagi', S.suggestTally(cat).waiting.find((w) => w.id === 'anthropic/claude-x')?.signals === 1);

// model mendapat jalur ZDR → masuk katalog → "added", hitungan dibekukan, sinyal dilepas
S.setSignal(ids[3], 'qwen/qwen-y', { holder: true, cat });
const before = S.suggestTally(cat).waiting.find((w) => w.id === 'qwen/qwen-y').signals;
cat = mk([...LIVE, { id: 'qwen/qwen-y', name: 'Qwen Y', lab: 'Qwen' }], [], MISS.filter((m) => m.id !== 'qwen/qwen-y'));
check('katalog kosong tidak menandai apa pun', S.settleAdded(mk([], [], [])).length === 0);
const added = S.settleAdded(cat);
t = S.suggestTally(cat);
check('model dapat jalur ZDR → added dengan hitungan beku', added.length === 1 && added[0].id === 'qwen/qwen-y' && t.added[0]?.signals === before && before === 2, J(t.added));
check('sinyal model yang added dilepas (bisa dipakai lagi)', S.mySignal(ids[0], cat) === null && S.mySignal(ids[3], cat) === null && !t.waiting.find((w) => w.id === 'qwen/qwen-y'));
check('settle kedua tidak mengumumkan ulang', S.settleAdded(cat).length === 0);
[st] = S.setSignal(ids[0], 'qwen/qwen-y', { holder: true, cat });
check('model yang sudah added tidak bisa disinyal lagi', st === 409);

// model hilang dari OpenRouter
S.setSignal(ids[4], 'vid/video-z', { holder: true, cat });
cat = mk(cat.list, [], MISS.filter((m) => m.id === 'anthropic/claude-x'));
t = S.suggestTally(cat);
check('model hilang dari OpenRouter → why=gone, tetap tampil', t.waiting.find((w) => w.id === 'vid/video-z')?.why === 'gone');
check('aturan dipublikasikan', t.rules.oneWalletOneSignal === true && /never published/.test(t.rules.publishes));

// katalog: missingCatalog membuang varian & alias, menandai alasan
const { missingCatalog } = await import('../server/openrouter.mjs');
const mc = missingCatalog([{ id: 'a/one', name: 'X: One', created: 1 }, { id: 'a/one:free' }, { id: 'a/one:batch' }, { id: '~a/one-latest' }, { id: 'b/two', created: 5 }, { id: 'c/have' }, { id: 'openrouter/auto' }],
  [{ model_id: 'b/two' }], new Set(['c/have']));
check('missingCatalog: varian/alias/yang sudah ada dibuang, alasan benar', J(mc.map((m) => [m.id, m.why])) === J([['b/two', 'unsupported'], ['a/one', 'no_zdr']]) && mc[1].name === 'One', J(mc));

// ---------- B. server asli ----------
const PORT = 4897, B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-suggest-'));
const ENV = { PORT: String(PORT), HOST: '127.0.0.1', GHOSTKEY_DATA_DIR: DATA, GHOSTKEY_ENV_FILE: join(DATA, 'none.env'), PUBLIC_URL: B,
  OPENROUTER_API_KEY: '', GHOSTKEY_NO_SCHEDULERS: '1', TREASURY_ADDRESS: Wallet.createRandom().address, OWNER_WALLET: Wallet.createRandom().address,
  GHOST_TOKEN: '', LEDGER_ADDRESS: '', GHOST_MNEMONIC: '' };
const child = spawn(process.execPath, [join(ROOT, 'server/server.mjs')], { env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
const get = async (p, h = {}) => { const res = await fetch(B + p, { headers: h }); return { r: res, j: await res.json().catch(() => null) }; };
const post = async (p, b, h = {}) => { const res = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: J(b) }); return { r: res, j: await res.json().catch(() => null) }; };
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { try { up = (await fetch(B + '/api/config')).ok; } catch {} if (!up) await new Promise((res) => setTimeout(res, 150)); }
  check('server menyala', up);
  let { r: rr, j } = await get('/api/suggest');
  check('GET /api/suggest: kosong, berisi aturan', rr.ok && Array.isArray(j.waiting) && j.totals.activeSignals === 0 && j.rules?.notGovernance, J(j?.totals));
  ({ j } = await get('/api/suggest/models'));
  const live = (await get('/api/models')).j.map((m) => m.id);
  check('daftar kandidat dari OpenRouter terisi', j.models.length > 20, `${j.models.length} model`);
  check('kandidat tidak memuat model yang sudah live', !j.models.some((m) => live.includes(m.id)));
  check('kandidat tanpa varian :free/:batch/~alias', !j.models.some((m) => m.id.includes(':') || m.id.startsWith('~')));
  ({ r: rr } = await get('/api/me/suggest'));
  check('GET /api/me/suggest tanpa login → 401', rr.status === 401);
  ({ r: rr } = await post('/api/me/suggest', { model: j.models[0].id }));
  check('POST tanpa login → 401', rr.status === 401);
  const w = Wallet.createRandom();
  const nonce = (await get(`/api/auth/nonce?wallet=${w.address}`)).j;
  const ver = await fetch(B + '/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: J({ wallet: w.address, signature: await w.signMessage(nonce.message) }) });
  const cookie = ver.headers.get('set-cookie')?.split(';')[0];
  ({ j } = await get('/api/me/suggest', { cookie }));
  check('login tanpa $GHOST: holder=false, belum ada sinyal', j.holder === false && j.signal === null && j.minTokens === 100000, J(j));
  const cand = (await get('/api/suggest/models')).j.models[0].id;
  ({ r: rr, j } = await post('/api/me/suggest', { model: cand }, { cookie }));
  check('login tanpa $GHOST memberi sinyal → 403', rr.status === 403 && j.error === 'not_holder');
  ({ j } = await get('/api/me/export', { cookie }));
  check('ekspor data memuat kolom modelSignal', 'modelSignal' in j && j.schema.model_signals);
  check('tidak ada error di log server', !/TypeError|ReferenceError|SyntaxError/.test(log), log.slice(-300));
} finally {
  child.kill();
}
console.log(`\n${ok} lulus, ${bad} gagal`);
process.exit(bad ? 1 : 0);

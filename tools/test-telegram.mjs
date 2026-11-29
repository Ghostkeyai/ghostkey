// Uji mode Telegram (chat lewat DM bot) ujung-ke-ujung, mode tiruan tanpa biaya:
// tautan sekali pakai dari halaman akun → bot menukar kode → kunci "Telegram" → chat bertahap + struk → /model /balance /new /disconnect.
// Telegram dipalsukan (fungsi tg tiruan), server asli dinyalakan di port 4891 dengan folder data sementara.
// Jalankan: node tools/test-telegram.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Wallet } from 'ethers';
import { makeDmChat } from '../bot/dmchat.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4891, B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-tg-')), BOTDIR = mkdtempSync(join(tmpdir(), 'gk-tgbot-'));
const MARKER = `kiwi-marker-${Date.now()}`;
const ENV = { PORT: String(PORT), HOST: '127.0.0.1', GHOSTKEY_DATA_DIR: DATA, GHOSTKEY_ENV_FILE: join(DATA, 'none.env'), PUBLIC_URL: B,
  OPENROUTER_API_KEY: '', GHOSTKEY_NO_SCHEDULERS: '1', TREASURY_ADDRESS: Wallet.createRandom().address, OWNER_WALLET: Wallet.createRandom().address,
  GHOST_TOKEN: '', LEDGER_ADDRESS: '', GHOST_MNEMONIC: '', FREE_API_CALLS: '10', FREE_PER_IP_DAY: '200' };
let ok = 0, bad = 0;
const check = (n, c, x = '') => { c ? ok++ : bad++; console.log(`${c ? '✓' : '✗'} ${n}${x ? '  ' + x : ''}`); };
const child = spawn(process.execPath, [join(ROOT, 'server/server.mjs')], { env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
const J = (o) => JSON.stringify(o);
const get = async (p, h = {}) => { const r = await fetch(B + p, { headers: h }); return { r, j: await r.json().catch(() => null) }; };
const post = async (p, b, h = {}) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: J(b) }); return { r, j: await r.json().catch(() => null) }; };

// Telegram tiruan: catat semua panggilan, beri message_id berurutan
const calls = []; let mid = 100;
const tg = async (method, body) => { calls.push({ method, body }); return method === 'sendMessage' ? { message_id: ++mid, chat: { id: body.chat_id } } : true; };
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const msg = (text, uid = 77) => ({ message_id: ++mid, from: { id: uid, first_name: 'T' }, chat: { id: uid, type: 'private' }, text });
const since = (i) => calls.slice(i);
const texts = (cs) => cs.map((c) => c.body?.text || '').join('\n---\n');

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(B + '/api/config')).ok; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  check('server menyala', up);
  const w = Wallet.createRandom();
  const { j: n } = await get(`/api/auth/nonce?wallet=${w.address}`);
  const vr = await fetch(B + '/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: J({ wallet: w.address, signature: await w.signMessage(n.message) }) });
  const cookie = vr.headers.get('set-cookie')?.split(';')[0];

  let { r, j } = await post('/api/me/telegram', {});
  check('tanpa masuk → 401', r.status === 401);
  ({ r, j } = await post('/api/me/telegram', {}, { cookie }));
  const code1 = j?.link?.match(/start=c_([A-Za-z0-9_-]+)$/)?.[1];
  check('tautan t.me berisi kode, bukan kunci', r.ok && /^https:\/\/t\.me\/ghostkeyai_bot\?start=c_/.test(j.link) && !/gk_live/.test(j.link) && j.key?.label === 'Telegram' && j.key?.dailyCapUsd === 1, j?.link);
  ({ j } = await post('/api/me/telegram', { dailyCapUsd: 0.5 }, { cookie }));
  const code2 = j.link.match(/start=c_(.+)$/)[1];
  const me = (await get('/api/me', { cookie })).j;
  check('tautan baru mencabut kunci Telegram lama', j.replaced === 1 && me.apiKeys.filter((k) => k.label === 'Telegram').length === 1 && me.apiKeys[0].dailyCapUsd === 0.5);
  ({ j } = await post('/api/telegram/claim', { code: code1 }));
  ({ r } = await get('/v1/key', { authorization: `Bearer ${j?.apiKey}` }));
  check('kunci dari tautan lama sudah dicabut → 401', r.status === 401);
  ({ r, j } = await post('/api/telegram/claim', { code: 'nope' }));
  check('kode palsu → 404', r.status === 404);

  // ---------- bot ----------
  const DM = makeDmChat({ tg, SITE_API: B, stateDir: BOTDIR, esc });
  let i0 = calls.length;
  check('DM biasa tanpa sambungan → diserahkan ke agen produk', (await DM.onPrivate(msg('what is ghostkey?'), 'what is ghostkey?')) === false);
  await DM.onPrivate(msg('/start'), '/start');
  check('/start tanpa sambungan → sambutan + label "not private" + tombol akun', /Convenient, not private/.test(texts(since(i0))) && J(since(i0)).includes('/account#telegram'));

  i0 = calls.length;
  await DM.onPrivate(msg(`/start c_${code2}`), `/start c_${code2}`);
  check('/start c_<kode> → tersambung', DM.connected(77) && /Connected/.test(texts(since(i0))), texts(since(i0)).slice(0, 120));
  ({ r } = await post('/api/telegram/claim', { code: code2 }));
  check('kode sekali pakai (tukar kedua → 404)', r.status === 404);
  const file = join(BOTDIR, 'dm-keys.json');
  check('dm-keys.json izin 600', (statSync(file).mode & 0o777) === 0o600);

  const models = (await get('/api/models')).j;
  const free = models.find((m) => m.freeEligible);
  i0 = calls.length;
  await DM.onPrivate(msg(`/model ${free.id}`), `/model ${free.id}`);
  check('/model <id> → model diganti', texts(since(i0)).includes('Works with free messages'));
  await DM.onPrivate(msg('/model not/real'), '/model not/real');
  check('/model palsu → ditolak', /No zero-retention model/.test(texts(since(i0))));

  i0 = calls.length;
  await DM.onPrivate(msg(`hello ${MARKER}`), `hello ${MARKER}`);
  const fin = since(i0).filter((c) => c.method === 'editMessageText').at(-1);
  check('chat → jawaban + kaki struk (model · biaya · sisa gratis)', fin && /free left/.test(fin.body.text) && fin.body.parse_mode === 'HTML', fin?.body?.text?.slice(-140));
  check('tombol Model + New chat di bawah jawaban', J(fin?.body?.reply_markup || {}).includes('dm:models') && J(fin?.body?.reply_markup || {}).includes('dm:new'));

  i0 = calls.length;
  await DM.onPrivate(msg('/balance'), '/balance');
  check('/balance → sisa gratis + batas kunci', /free messages left/.test(texts(since(i0))) && /of \$0\.50 today/.test(texts(since(i0))), texts(since(i0)).slice(0, 140));
  i0 = calls.length;
  await DM.onCallback({ id: 'cb1', from: { id: 77 }, data: 'dm:m:1', message: { message_id: 5, chat: { id: 77 } } });
  check('tombol model → disimpan + menu disunting', since(i0).some((c) => c.method === 'editMessageText' && /Pick a model/.test(c.body.text)));
  await DM.onCallback({ id: 'cb2', from: { id: 999 }, data: 'dm:new', message: { message_id: 5, chat: { id: 999 } } });
  check('tombol dari orang belum tersambung → diminta /start', calls.at(-1).body.text?.includes('/start'));

  // /connect dengan kunci: pesan berisi kunci dihapus dari chat
  const key3 = (await post('/api/me/apikey', { label: 'cli' }, { cookie })).j.apiKey;
  i0 = calls.length;
  const m3 = msg(`/connect ${key3}`, 88);
  await DM.onPrivate(m3, m3.text);
  check('/connect gk_live_… → pesan kunci dihapus + tersambung', since(i0).some((c) => c.method === 'deleteMessage' && c.body.message_id === m3.message_id) && DM.connected(88));

  // privasi: isi obrolan tidak pernah ditulis ke disk (bot) maupun DB server
  const leaked = [...readdirSync(BOTDIR).map((f) => join(BOTDIR, f)), ...readdirSync(DATA).map((f) => join(DATA, f))]
    .filter((f) => statSync(f).isFile() && readFileSync(f).includes(MARKER));
  check('isi chat tidak ada di berkas bot maupun DB', leaked.length === 0, leaked.join(','));

  i0 = calls.length;
  await DM.onPrivate(msg('/disconnect'), '/disconnect');
  check('/disconnect → kunci dihapus dari bot', !DM.connected(77) && !readFileSync(file, 'utf8').includes('"77"'));
  // kunci dicabut di situs → bot memutus sendiri
  await post('/api/me/apikey/revoke', { prefix: key3.slice(0, 14) }, { cookie });
  i0 = calls.length;
  await DM.onPrivate(msg('hi again', 88), 'hi again');
  check('kunci dicabut di situs → bot memutus & memberi tahu', !DM.connected(88) && /no longer connected/.test(texts(since(i0))));
  ({ r } = await get('/v1/key', { authorization: 'Bearer gk_live_xxxxxxxxxxxxxxxxxxxxxxxx' }));
  check('/v1/key kunci palsu → 401', r.status === 401);
} catch (e) { bad++; console.log('✗ galat', e.stack); }
finally {
  child.kill(); rmSync(DATA, { recursive: true, force: true }); rmSync(BOTDIR, { recursive: true, force: true });
  console.log(`\n${ok} lolos, ${bad} gagal`);
  if (bad) { console.log(log.slice(-1500)); process.exitCode = 1; }
}

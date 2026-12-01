// Uji Private image generation ujung-ke-ujung (mode tiruan, tanpa biaya): katalog hanya model ZDR → tamu & saldo nol ditolak
// → gambar dibuat dari saldo, tahanan dilepas, struk benar → prompt tidak pernah tersimpan di DB maupun log → API /v1/images
// → batas harian kunci → saldo tim lewat anggota. Server asli di port 4893 dengan folder data sementara.
// Jalankan: node tools/test-image.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Wallet } from 'ethers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4893, B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-img-'));
const MARKER = `heron-marker-${Date.now()}`;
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
const post = async (p, b, h = {}) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: J(b) }); return { r, j: await r.json().catch(() => null) }; };
async function signIn(w) {
  const { j } = await get(`/api/auth/nonce?wallet=${w.address}`);
  const r = await fetch(B + '/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: J({ wallet: w.address, signature: await w.signMessage(j.message) }) });
  return r.headers.get('set-cookie')?.split(';')[0];
}

try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { try { up = (await fetch(B + '/api/config')).ok; } catch {} if (!up) await new Promise((r) => setTimeout(r, 150)); }
  check('server menyala', up);
  const { q } = await import('../server/db.mjs');
  const acct = (w) => q.one('SELECT balance_micro b, held_micro h FROM accounts WHERE wallet=?', w.address.toLowerCase());

  // ---- katalog ----
  let { r, j } = await get('/api/images/models');
  const models = j || [];
  check('katalog gambar terisi', models.length > 0, `${models.length} model`);
  check('semua ZDR, tanpa model Krea (hanya /images)', models.every((m) => m.zdr && m.zdrProviders.length) && !models.some((m) => /^krea\//.test(m.id)));
  check('tahanan ≥ perkiraan tiap model', models.every((m) => m.holdUsd > m.estUsd && m.estUsd > 0));
  const cheap = models[0];
  ({ j } = await get('/v1/images/models'));
  check('/v1/images/models sama jumlahnya', j?.data?.length === models.length && j.data.every((m) => m.zdr));
  ({ j } = await get('/api/models'));
  check('model gambar tidak bocor ke daftar chat', !j.some((m) => models.some((x) => x.id === m.id && !m.out)));

  // ---- penolakan ----
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: 'x' }));
  check('tamu ditolak (gambar bukan jatah gratis)', r.status === 401 && j.error === 'sign_in');
  const w = Wallet.createRandom(), c = { cookie: await signIn(w) };
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: 'x' }, c));
  check('saldo nol ditolak', r.status === 402 && j.error === 'image_balance');
  q.run('UPDATE accounts SET balance_micro=5000000 WHERE wallet=?', w.address.toLowerCase());   // $5
  ({ r, j } = await post('/api/image', { model: 'openai/gpt-4o', prompt: 'x' }, c));
  check('model bukan gambar ditolak', r.status === 400 && j.error === 'bad_image_model');
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: '   ' }, c));
  check('prompt kosong ditolak', r.status === 400 && j.error === 'bad_prompt');
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: 'a'.repeat(4001) }, c));
  check('prompt terlalu panjang ditolak', r.status === 400 && j.error === 'bad_prompt');
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: 'x', image: 'https://evil.example/a.png' }, c));
  check('gambar acuan bukan data URL ditolak', r.status === 400 && j.error === 'bad_ref');
  check('penolakan tidak memotong saldo', acct(w).b === 5000000 && acct(w).h === 0);

  // ---- buat gambar ----
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: `a lighthouse ${MARKER}`, aspect: '16:9' }, c));
  check('gambar dibuat', r.status === 200 && /^data:image\//.test(j.images?.[0] || ''), String(r.status));
  const rc = j.receipt || {};
  check('struk: jenis, rasio, biaya, sumber biaya', rc.kind === 'image' && rc.aspect === '16:9' && rc.costUsd > 0 && rc.images === 1 && rc.costSource === 'rates');
  check('struk: gambar tidak disimpan + daftar yang disimpan', rc.imageStored === false && J(rc.stored) === J(['model', 'tokens', 'cost', 'time', 'OpenRouter generation ID']));
  const fb = rc.forwarded?.body || {};
  check('yang dikirim: ZDR dipaksa + modalities + rasio', fb.provider?.zdr === true && fb.provider?.data_collection === 'deny' && fb.modalities?.includes('image') && fb.image_config?.aspect_ratio === '16:9');
  check('yang dikirim: tanpa dompet / akun / IP', !J(rc.forwarded).toLowerCase().includes(w.address.toLowerCase().slice(2, 12)) && !('user' in fb));
  const a1 = acct(w);
  check('saldo terpotong persis biaya, tahanan dilepas', a1.h === 0 && a1.b === 5000000 - Math.round(rc.costUsd * 1e6), `${a1.b} ${a1.h}`);
  const row = q.one("SELECT * FROM usage WHERE source='image' ORDER BY id DESC");
  check('baris pemakaian: model + biaya, sumber image', row && row.model === cheap.id && row.cost_micro === Math.round(rc.costUsd * 1e6));
  ({ j } = await get('/api/me/usage', c));
  check('/api/me/usage menampilkan baris Image', (j.usage || j).some?.((u) => u.source === 'image'));

  // prompt tidak tersimpan di tabel mana pun
  const tables = q.all("SELECT name FROM sqlite_master WHERE type='table'").map((t) => t.name);
  const leaked = tables.filter((t) => J(q.all(`SELECT * FROM "${t}"`)).includes(MARKER));
  check('prompt tidak ada di DB', !leaked.length, leaked.join(','));

  // ---- gambar acuan ----
  const refModel = models.find((m) => m.refs);
  const png1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  ({ r, j } = await post('/api/image', { model: refModel.id, prompt: `edit ${MARKER}`, image: png1 }, c));
  check('gambar acuan diterima & dipendekkan di struk', r.status === 200 && Array.isArray(j.receipt.forwarded.body.messages[0].content) && j.receipt.forwarded.body.messages[0].content[1].type === 'image_url');

  // ---- API ----
  ({ j } = await post('/api/me/apikey', { label: 'img' }, c));
  const key = j.apiKey, prefix = j.prefix, H = { authorization: `Bearer ${key}` };
  ({ r, j } = await post('/v1/images/generations', { model: cheap.id, prompt: `api ${MARKER}`, size: '1792x1024' }, H));
  check('/v1/images/generations: b64_json + rasio dari size', r.status === 200 && typeof j.data?.[0]?.b64_json === 'string' && j.ghostkey_receipt?.aspect === '16:9', String(r.status));
  check('baris pemakaian API: image_api', q.one("SELECT COUNT(*) n FROM usage WHERE source='image_api'").n === 1);
  ({ r, j } = await post('/v1/images/generations', { model: cheap.id, prompt: 'x', n: 2 }, H));
  check('n > 1 ditolak', r.status === 400 && j.error?.code === 'bad_n');
  ({ r } = await post('/v1/images/generations', { model: cheap.id, prompt: 'x' }, { authorization: 'Bearer gk_live_nope' }));
  check('kunci palsu ditolak', r.status === 401);
  await post('/api/me/apikey/limits', { prefix, dailyCapUsd: 0.01 }, c);
  ({ r, j } = await post('/v1/images/generations', { model: models.at(-1).id, prompt: 'x' }, H));
  check('batas harian kunci menahan gambar mahal', r.status === 402 && j.error?.code === 'key_daily_limit_reached', `${r.status} ${J(j)}`);

  // ---- saldo tim ----
  const wM = Wallet.createRandom(), cM = { cookie: await signIn(wM) };
  await post('/api/me/team', { name: 'Studio' }, c);
  ({ j } = await post('/api/me/team/invite', { label: 'Ayo', dailyCapUsd: 2 }, c));
  await post('/api/me/team/join', { code: j.link.split('join=')[1] }, cM);
  const before = acct(w).b;
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: 'team pic', payer: 'team' }, cM));
  check('anggota membuat gambar dari saldo tim', r.status === 200 && j.receipt?.paidBy === 'team' && j.receipt?.keyDailyLimitLeftUsd < 2 && acct(w).b < before);
  check('pemakaian tim tercatat atas nama anggota', q.one("SELECT member_id FROM usage WHERE source='image' ORDER BY id DESC").member_id != null);
  ({ r, j } = await post('/api/image', { model: cheap.id, prompt: 'x', payer: 'team' }, { cookie: await signIn(Wallet.createRandom()) }));
  check('bukan anggota tidak bisa memakai saldo tim', r.status === 403 && j.error === 'not_member');

  await new Promise((r) => setTimeout(r, 200));
  check('prompt tidak muncul di log server', !log.includes(MARKER));
} catch (e) {
  bad++; console.error('✗ pengecualian:', e); console.error(log.slice(-1500));
} finally {
  try { child.kill(); } catch {}
  try { rmSync(DATA, { recursive: true, force: true }); } catch {}
}
console.log(`\n${ok} lolos, ${bad} gagal`);
process.exit(bad ? 1 : 0);

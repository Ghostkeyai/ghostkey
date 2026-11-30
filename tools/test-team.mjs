// Uji ruang kerja tim ujung-ke-ujung (mode tiruan, tanpa biaya): buat tim → undang → anggota bergabung →
// anggota chat di web & lewat API dari saldo tim → batas harian anggota → pemilik melihat belanja per anggota (tanpa isi chat)
// → ubah batas → keluarkan anggota (kunci mati) → undangan sekali pakai / kedaluwarsa / dibatalkan → tutup tim.
// Server asli dinyalakan di port 4892 dengan folder data sementara. Jalankan: node tools/test-team.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Wallet } from 'ethers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4892, B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-team-'));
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
const post = async (p, b, h = {}) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: J(b) }); return { r, j: await r.json().catch(() => null) }; };
async function sse(p, body, h = {}) {
  const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: J(body) });
  if (!r.headers.get('content-type')?.includes('event-stream')) return { status: r.status, json: await r.json().catch(() => null) };
  const raw = await r.text();
  const ev = raw.split('\n\n').filter(Boolean).map((b) => { const e = b.match(/^event: (.*)$/m)?.[1] || null; let d = b.match(/^data: (.*)$/m)?.[1] ?? ''; try { d = JSON.parse(d); } catch {} return { e, d }; });
  return { status: r.status, receipt: ev.find((x) => x.e === 'receipt')?.d || ev.find((x) => x.d?.ghostkey_receipt)?.d.ghostkey_receipt || null };
}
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
  const models = (await get('/api/models')).j;
  const pricey = models.find((m) => !m.freeEligible && m.out > 5);
  const wO = Wallet.createRandom(), wM = Wallet.createRandom(), wX = Wallet.createRandom();
  const cO = { cookie: await signIn(wO) }, cM = { cookie: await signIn(wM) }, cX = { cookie: await signIn(wX) };
  const bal = (w) => q.one('SELECT balance_micro b FROM accounts WHERE wallet=?', w.address.toLowerCase()).b;
  q.run('UPDATE accounts SET balance_micro=20000000 WHERE wallet=?', wO.address.toLowerCase());   // pemilik: $20

  // ---- buat tim + undang ----
  let { r, j } = await get('/api/me/team', cO);
  check('awal: belum punya tim', j?.role === null);
  ({ r, j } = await post('/api/me/team', { name: '' }, cO));
  check('nama kosong ditolak', r.status === 400 && j.error === 'bad_name');
  ({ r, j } = await post('/api/me/team', { name: 'Night <b>Shift</b>' }, cO));
  check('tim dibuat', r.status === 200 && j.ok);
  ({ j } = await get('/api/me/team', cO));
  check('nama dibersihkan dari tag', j.role === 'owner' && !/[<>]/.test(j.name), j.name);
  ({ r, j } = await post('/api/me/team', { name: 'Second' }, cO));
  check('tidak bisa punya 2 tim', r.status === 400 && j.error === 'already_owner');
  ({ r, j } = await post('/api/me/team/invite', { label: 'Rin', dailyCapUsd: 0.5 }, cO));
  check('undangan dibuat (tautan /account?join=)', r.status === 200 && /\/account\?join=[A-Za-z0-9_-]{24}$/.test(j.link), j.link);
  const code = j.link.split('join=')[1];
  ({ r, j } = await get(`/api/team/invite/${code}`));
  check('pratinjau undangan: nama tim + batas', j.team && j.dailyCapUsd === 0.5 && j.label === 'Rin' && /…/.test(j.owner));
  check('kode undangan tidak disimpan mentah', !q.all('SELECT code_hash FROM team_invites').some((x) => x.code_hash.includes(code)));
  ({ r, j } = await post('/api/me/team/join', { code }, cO));
  check('pemilik tidak bisa bergabung ke timnya sendiri', r.status === 400 && j.error === 'own_team');

  // ---- anggota bergabung ----
  ({ r, j } = await post('/api/me/team/join', { code }, cM));
  check('anggota bergabung', r.status === 200 && j.ok);
  ({ r, j } = await post('/api/me/team/join', { code }, cX));
  check('undangan sekali pakai', r.status === 404 && j.error === 'invite_invalid');
  ({ j } = await get('/api/me/team', cM));
  check('anggota melihat tim + batas + saldo yang bisa dipakai', j.role === 'member' && j.dailyCapUsd === 0.5 && j.spendableUsd === 0.5 && j.teamBalanceUsd === 20 && j.keyPrefix === null);
  ({ j } = await get('/api/me', cM));
  check('/api/me memuat ringkasan tim', j.team?.role === 'member' && j.team.spendableUsd === 0.5);
  ({ r, j } = await post('/api/me/team', { name: 'Mine' }, cM));
  check('anggota tidak bisa membuat tim', r.status === 400 && j.error === 'already_member');

  // ---- chat web dari saldo tim ----
  const before = bal(wO), memberBefore = bal(wM);
  let s = await sse('/api/chat', { model: pricey.id, payer: 'team', clientId: 'x'.repeat(20), messages: [{ role: 'user', content: `hello ${MARKER}` }] }, cM);
  check('chat web dibayar tim', s.status === 200 && s.receipt?.paidBy === 'team' && s.receipt.costUsd > 0, J(s.receipt?.paidBy));
  check('saldo pemilik berkurang, saldo anggota tetap', bal(wO) < before && bal(wM) === memberBefore);
  check('struk memuat sisa batas harian anggota', typeof s.receipt?.keyDailyLimitLeftUsd === 'number' && s.receipt.keyDailyLimitLeftUsd < 0.5);
  s = await sse('/api/chat', { model: pricey.id, payer: 'team', messages: [{ role: 'user', content: 'hi' }] }, cX);
  check('bukan anggota tidak bisa memakai saldo tim', s.status === 403 && s.json?.error === 'not_member');

  // ---- kunci API anggota ----
  ({ r, j } = await post('/api/me/team/key', {}, cM));
  check('anggota menerbitkan kunci', r.status === 200 && /^gk_live_/.test(j.apiKey));
  let key = j.apiKey;
  ({ j } = await get('/v1/key', { authorization: `Bearer ${key}` }));
  check('/v1/key: nama tim + batas, tanpa jatah gratis', j.team && j.dailyCapUsd === 0.5 && j.freeLeft === 0 && j.holder === false, J(j));
  ({ r, j } = await post('/v1/chat/completions', { model: pricey.id, messages: [{ role: 'user', content: `api ${MARKER}` }] }, { authorization: `Bearer ${key}` }));
  check('API dibayar tim', r.status === 200 && j.ghostkey_receipt?.paidBy === 'team', String(r.status));
  ({ r, j } = await post('/api/me/team/key', {}, cM));
  const oldKey = key; key = j.apiKey;
  ({ r } = await post('/v1/chat/completions', { model: pricey.id, messages: [{ role: 'user', content: 'x' }] }, { authorization: `Bearer ${oldKey}` }));
  check('putar kunci: kunci lama mati', r.status === 401);
  ({ j } = await get('/api/me', cO));
  check('kunci anggota tidak masuk daftar kunci pemilik', j.apiKeys.length === 0 && j.team?.role === 'owner' && j.team.members === 1);
  ({ r, j } = await post('/api/me/apikey/revoke', { prefix: key.slice(0, 14) }, cO));
  check('jalur kunci biasa tidak bisa menyentuh kunci anggota', r.status === 404);

  // ---- pemilik melihat belanja per anggota ----
  ({ j } = await get('/api/me/team', cO));
  const m = j.members[0];
  check('pemilik melihat anggota + belanja hari ini & 30 hari', j.members.length === 1 && m.label === 'Rin' && m.spentTodayUsd > 0 && m.requests30d === 2 && m.hasKey, J(m));
  check('dompet anggota disingkat', /^0x[0-9a-f]{4}….{4}$/i.test(m.wallet), m.wallet);
  const usage = q.all('SELECT * FROM usage WHERE member_id IS NOT NULL');
  check('pemakaian anggota tercatat di akun pemilik dengan member_id', usage.length === 2 && usage.every((u) => u.account_id !== null));
  check('isi chat tidak tersimpan di DB', !q.all("SELECT name FROM sqlite_master WHERE type='table'").some((t) => J(q.all(`SELECT * FROM ${t.name}`)).includes(MARKER)));

  // ---- batas harian anggota ----
  ({ r, j } = await post('/api/me/team/member', { id: m.id, dailyCapUsd: 0.01 }, cO));
  check('pemilik mengubah batas', r.status === 200 && j.member.dailyCapUsd === 0.01);
  // belanja tiruan sangat kecil: dorong penghitung harian anggota melewati $0.01
  q.run("UPDATE daily_counters SET micro=20000 WHERE key=?", `keyspend:${m.id}`);
  s = await sse('/api/chat', { model: pricey.id, payer: 'team', messages: [{ role: 'user', content: 'again' }] }, cM);
  check('batas habis → team_cap', s.status === 402 && (s.json?.error === 'team_cap' || s.json?.error?.code === 'team_cap'), J(s.json));
  ({ r, j } = await post('/v1/chat/completions', { model: pricey.id, messages: [{ role: 'user', content: 'x' }] }, { authorization: `Bearer ${key}` }));
  check('batas berlaku juga di API', r.status === 402);
  ({ r } = await post('/api/me/team/member', { id: m.id, dailyCapUsd: null }, cO));
  q.run('UPDATE accounts SET balance_micro=0 WHERE wallet=?', wO.address.toLowerCase());
  s = await sse('/api/chat', { model: pricey.id, payer: 'team', messages: [{ role: 'user', content: 'again' }] }, cM);
  check('saldo tim kosong → team_top_up (bukan jatah gratis pemilik)', s.status === 402 && (s.json?.error === 'team_top_up' || s.json?.error?.code === 'team_top_up'), J(s.json));
  q.run('UPDATE accounts SET balance_micro=20000000 WHERE wallet=?', wO.address.toLowerCase());

  // ---- undangan: batal & kedaluwarsa ----
  ({ j } = await post('/api/me/team/invite', { label: 'Tmp' }, cO));
  const c2 = j.link.split('join=')[1];
  ({ j } = await get('/api/me/team', cO));
  check('undangan menunggu tampil', j.invites.length === 1 && j.invites[0].dailyCapUsd === 5);
  await post('/api/me/team/invite/cancel', { id: j.invites[0].id }, cO);
  ({ r } = await post('/api/me/team/join', { code: c2 }, cX));
  check('undangan dibatalkan tidak bisa dipakai', r.status === 404);
  ({ j } = await post('/api/me/team/invite', {}, cO));
  q.run('UPDATE team_invites SET expires_at=? WHERE used_at IS NULL AND cancelled_at IS NULL', Date.now() - 1);
  ({ r } = await post('/api/me/team/join', { code: j.link.split('join=')[1] }, cX));
  check('undangan kedaluwarsa tidak bisa dipakai', r.status === 404);

  // ---- keluarkan, keluar sendiri, tutup ----
  ({ r } = await post('/api/me/team/remove', { id: m.id }, cO));
  ({ r, j } = await post('/v1/chat/completions', { model: pricey.id, messages: [{ role: 'user', content: 'x' }] }, { authorization: `Bearer ${key}` }));
  check('dikeluarkan → kunci langsung mati', r.status === 401);
  ({ j } = await get('/api/me/team', cM));
  check('anggota yang dikeluarkan tidak punya tim lagi', j.role === null);
  ({ j } = await post('/api/me/team/invite', { label: 'X' }, cO));
  await post('/api/me/team/join', { code: j.link.split('join=')[1] }, cX);
  ({ r, j } = await post('/api/me/team/leave', {}, cX));
  check('anggota bisa keluar sendiri', r.status === 200 && (await get('/api/me/team', cX)).j.role === null);
  ({ r, j } = await post('/api/me/team/close', {}, cO));
  const closed = J(j);
  ({ j } = await get('/api/me/team', cO));
  check('tim ditutup, saldo pemilik utuh', r.status === 200 && j.role === null && bal(wO) === 20000000, `${r.status} ${closed} ${j.role} ${bal(wO)}`);
  ({ j } = await get('/api/me/export', cO));
  check('ekspor: kolom member_id ada, tanpa kolom isi', j.schema.usage.includes('member_id') && !J(j.schema).match(/prompt|content|answer/i));
} catch (e) {
  bad++; console.error('✗ pengecualian:', e); console.error(log.slice(-1500));
} finally {
  try { child.kill(); } catch {}
  try { rmSync(DATA, { recursive: true, force: true }); } catch {}
}
console.log(`\n${ok} lolos, ${bad} gagal`);
process.exit(bad ? 1 : 0);

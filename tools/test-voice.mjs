// Uji Voice input (sisi server, mode tiruan tanpa kunci OpenRouter): bentuk audio dijaga, durasi WAV dihitung dari header,
// batas 2 menit di chat, klip gratis tidak memakai jatah pesan + batas harian, API multipart & JSON gaya OpenAI,
// dan audio/transkrip tidak pernah ada di berkas DB maupun log. Server asli di port 4898 dengan folder data sementara.
// Jalankan: node tools/test-voice.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Wallet } from 'ethers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4898, B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-voice-'));
const ENV = { PORT: String(PORT), HOST: '127.0.0.1', GHOSTKEY_DATA_DIR: DATA, GHOSTKEY_ENV_FILE: join(DATA, 'none.env'), PUBLIC_URL: B,
  OPENROUTER_API_KEY: '', GHOSTKEY_NO_SCHEDULERS: '1', TREASURY_ADDRESS: Wallet.createRandom().address, OWNER_WALLET: Wallet.createRandom().address,
  GHOST_TOKEN: '', LEDGER_ADDRESS: '', GHOST_MNEMONIC: '', FREE_MESSAGES: '10', FREE_API_CALLS: '10', FREE_PER_IP_DAY: '200' };
let ok = 0, bad = 0;
const check = (n, c, x = '') => { c ? ok++ : bad++; console.log(`${c ? '✓' : '✗'} ${n}${x ? '  ' + x : ''}`); };
const child = spawn(process.execPath, [join(ROOT, 'server/server.mjs')], { env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
const J = (o) => JSON.stringify(o);
const get = async (p, h = {}) => { const r = await fetch(B + p, { headers: h }); return { r, j: await r.json().catch(() => null) }; };
const post = async (p, b, h = {}) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: typeof b === 'string' ? b : J(b) }); return { r, j: await r.json().catch(() => null) }; };

// WAV 16 kHz mono berisi derau; penanda unik disisipkan di sampel supaya bisa dicari di DB
const MARK = `voice-marker-${Date.now()}`;
function wav(sec) {
  const n = Math.round(sec * 16000), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(16000, 24); buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  randomBytes(n * 2).copy(buf, 44); buf.write(MARK, 100);
  return buf;
}
const b64 = (x) => x.toString('base64');
const CID = 'voicetestclient' + randomBytes(6).toString('hex');

try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { try { up = (await fetch(B + '/api/config')).ok; } catch {} if (!up) await new Promise((r) => setTimeout(r, 150)); }
  check('server menyala', up);

  let { r, j } = await get('/api/voice');
  check('GET /api/voice: batas 2 menit, 20 klip gratis', j?.maxSeconds === 120 && j.freePerDay === 20, J(j)?.slice(0, 120));

  // ---- penjaga bentuk audio ----
  ({ r, j } = await post('/api/voice', { audio: 'not base64!!', clientId: CID }));
  check('bukan base64 ditolak', r.status === 400 && j.error === 'bad_audio');
  ({ r, j } = await post('/api/voice', { audio: b64(Buffer.from('hello world, this is plain text and not audio at all ......')), clientId: CID }));
  check('bukan audio (byte awal) ditolak', r.status === 400 && j.error === 'bad_audio');
  ({ r, j } = await post('/api/voice', { audio: b64(wav(121.5)), clientId: CID }));
  check('lebih dari 2 menit ditolak di chat', r.status === 400 && j.error === 'too_long', j?.error);
  ({ r, j } = await post('/api/voice', '{nope'));
  check('JSON rusak → 400', r.status === 400);

  // ---- keheningan total: tidak diteruskan ke model ----
  const silent = wav(3); silent.fill(0, 44);
  ({ r, j } = await post('/api/voice', { audio: b64(silent), clientId: CID }));
  check('WAV hening → teks kosong, tidak dikirim ke model, gratis tak terpakai', r.ok && j.text === '' && j.receipt?.silent === true && j.receipt.costUsd === 0 && j.receipt.forwarded === null, J(j)?.slice(0, 140));

  // ---- gratis ----
  const free0 = (await get(`/api/free?clientId=${CID}`)).j.freeLeft;
  ({ r, j } = await post('/api/voice', { audio: b64(wav(7)), clientId: CID }));
  check('klip 7 detik → teks + struk', r.ok && typeof j.text === 'string' && j.text.length > 0 && j.receipt?.kind === 'voice', J(j)?.slice(0, 160));
  const rc = j.receipt;
  check('durasi dari header WAV', rc?.seconds === 7 && rc.format === 'wav');
  check('struk: gratis, model ZDR, audio & transkrip tidak disimpan', rc?.paidBy === 'free' && rc.forwarded.body.provider.zdr === true && rc.audioStored === false && rc.transcriptStored === false);
  check('struk tidak memuat audio (hanya keterangan ukuran)', !J(rc).includes(b64(wav(7)).slice(200, 260)) && /not shown and not stored/.test(J(rc.forwarded)));
  check('struk menyebut instruksi transkripsi yang dikirim', /Transcribe this audio exactly/.test(J(rc.forwarded)));
  const free1 = (await get(`/api/free?clientId=${CID}`)).j.freeLeft;
  check('jatah pesan gratis tidak berkurang', free1 === free0, `${free0} → ${free1}`);
  check('sisa klip gratis = 19', rc?.voiceFreeLeft === 19, String(rc?.voiceFreeLeft));
  // IP berbeda per panggilan (lewat X-Forwarded-For dari localhost) supaya batas laju 20/menit tidak ikut teruji di sini
  const xf = (i) => ({ 'x-forwarded-for': `10.0.0.${i}` });
  for (let i = 0; i < 19; i++) await post('/api/voice', { audio: b64(wav(1)), clientId: CID }, xf(i + 1));
  ({ r, j } = await post('/api/voice', { audio: b64(wav(1)), clientId: CID }, xf(50)));
  check('klip ke-21 hari ini ditolak', r.status === 402 && j.error === 'voice_free_used', j?.error);
  ({ r, j } = await post('/api/voice', { audio: b64(wav(1)), clientId: 'x' }, xf(51)));
  check('tanpa clientId sah → minta masuk', r.status === 402 && j.error === 'sign_in', j?.error);

  // ---- API ----
  const w = Wallet.createRandom();
  const nonce = (await get(`/api/auth/nonce?wallet=${w.address}`)).j;
  const ver = await fetch(B + '/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: J({ wallet: w.address, signature: await w.signMessage(nonce.message) }) });
  const cookie = ver.headers.get('set-cookie')?.split(';')[0];
  const kr = await post('/api/me/apikey', { label: 'voice' }, { cookie });
  const key = kr.j?.apiKey;
  check('kunci API dibuat', !!key);
  ({ r, j } = await get('/v1/audio/models'));
  check('/v1/audio/models hanya model audio ZDR', Array.isArray(j?.data) && j.data.every((m) => m.zdr && m.input.includes('audio')), String(j?.data?.length));
  ({ r } = await fetch(B + '/v1/audio/transcriptions', { method: 'POST' }).then((r) => ({ r })));
  check('API tanpa kunci → 401', r.status === 401);
  const fd = new FormData();
  fd.append('file', new Blob([wav(3)], { type: 'audio/wav' }), 'clip.wav'); fd.append('model', 'whisper-1');
  r = await fetch(B + '/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd }); j = await r.json();
  check('API multipart (gaya OpenAI, model whisper-1 → bawaan)', r.ok && typeof j.text === 'string' && j.duration === 3 && j.ghostkey_receipt?.paidBy === 'free', J(j).slice(0, 160));
  ({ r, j } = await post('/v1/audio/transcriptions', { audio: b64(wav(2)), response_format: 'json' }, { authorization: `Bearer ${key}` }));
  check('API JSON base64', r.ok && j.duration === 2);
  const fd2 = new FormData(); fd2.append('file', new Blob([wav(2)]), 'a.wav'); fd2.append('response_format', 'text');
  r = await fetch(B + '/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd2 });
  const txt = await r.text();
  check('response_format=text → teks polos', r.ok && /text\/plain/.test(r.headers.get('content-type')) && txt.startsWith('Local test mode'), txt.slice(0, 60));
  ({ r, j } = await post('/v1/audio/transcriptions', { audio: b64(wav(2)), model: 'openai/gpt-5' }, { authorization: `Bearer ${key}` }));
  check('model tanpa audio ditolak', r.status === 400 && j.error?.code === 'bad_voice_model', J(j));
  ({ r, j } = await post('/v1/audio/transcriptions', { audio: b64(wav(150)) }, { authorization: `Bearer ${key}` }));
  check('API gratis: lebih dari 2 menit butuh saldo', r.status === 402, String(r.status));

  // ---- tidak ada audio / transkrip di DB & log ----
  await new Promise((s) => setTimeout(s, 200));
  const dbBytes = ['ghostkey.db', 'ghostkey.db-wal'].map((f) => join(DATA, f)).filter(existsSync).map((f) => readFileSync(f).toString('latin1')).join('');
  check('DB (termasuk WAL) tidak memuat audio', dbBytes.length > 0 && !dbBytes.includes(MARK));
  check('DB tidak memuat transkrip', !dbBytes.includes('would be transcribed here'));
  check('log server tidak memuat audio/transkrip', !log.includes(MARK) && !log.includes('would be transcribed'));
  check('pemakaian tercatat sebagai voice_free (tanpa isi)', /voice_free/.test(dbBytes));
} catch (e) {
  check('tanpa error tak terduga', false, e.stack);
} finally {
  child.kill();
  rmSync(DATA, { recursive: true, force: true });
  console.log(`\n${ok} lolos, ${bad} gagal`);
  process.exit(bad ? 1 : 0);
}

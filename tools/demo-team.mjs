// Server lokal + data contoh tim untuk dilihat/dipotret (mode tiruan, tanpa biaya).
// node tools/demo-team.mjs [port]  → mencetak cookie pemilik & anggota (JSON) lalu tetap jalan sampai dihentikan.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Wallet } from 'ethers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 4893), B = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), 'gk-teamdemo-'));
const ENV = { PORT: String(PORT), HOST: '127.0.0.1', GHOSTKEY_DATA_DIR: DATA, GHOSTKEY_ENV_FILE: join(DATA, 'none.env'), PUBLIC_URL: 'https://ghostkeyai.com',
  OPENROUTER_API_KEY: '', GHOSTKEY_NO_SCHEDULERS: '1', TREASURY_ADDRESS: Wallet.createRandom().address, OWNER_WALLET: Wallet.createRandom().address,
  GHOST_TOKEN: '', LEDGER_ADDRESS: '', GHOST_MNEMONIC: '', FREE_PER_IP_DAY: '500' };
Object.assign(process.env, ENV);
const child = spawn(process.execPath, [join(ROOT, 'server/server.mjs')], { env: { ...process.env, ...ENV }, stdio: 'ignore' });
const bye = () => { try { child.kill(); } catch {} try { rmSync(DATA, { recursive: true, force: true }); } catch {} process.exit(0); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
const J = JSON.stringify;
const post = (p, b, h = {}) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: J(b) }).then((r) => r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }));
async function signIn(w) {
  const { message } = await (await fetch(`${B}/api/auth/nonce?wallet=${w.address}`)).json();
  const r = await fetch(B + '/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: J({ wallet: w.address, signature: await w.signMessage(message) }) });
  return r.headers.get('set-cookie').split(';')[0];
}
for (let i = 0; i < 100; i++) { try { if ((await fetch(B + '/api/config')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 150)); }
const { q } = await import('../server/db.mjs');
const models = await (await fetch(B + '/api/models')).json();
const pick = (re) => models.find((m) => re.test(m.id) && !m.freeEligible) || models.find((m) => !m.freeEligible);
const wO = Wallet.createRandom(), wA = Wallet.createRandom(), wB = Wallet.createRandom(), wC = Wallet.createRandom();
const O = { cookie: await signIn(wO) }, A = { cookie: await signIn(wA) }, Bm = { cookie: await signIn(wB) }, C = { cookie: await signIn(wC) };
q.run('UPDATE accounts SET balance_micro=250000000 WHERE wallet=?', wO.address.toLowerCase());   // $250 saldo tim
await post('/api/me/team', { name: 'Research desk' }, O);
const inv = async (label, cap) => (await post('/api/me/team/invite', { label, dailyCapUsd: cap }, O)).link.split('join=')[1];
await post('/api/me/team/join', { code: await inv('Rin', 5) }, A);
await post('/api/me/team/join', { code: await inv('Marco', 2) }, Bm);
const pending = await inv('Ayo', 5);                       // undangan menunggu (untuk alur Join)
await post('/api/me/team/key', {}, A);
// pemakaian contoh: beberapa model, dibayar tim
const ms = [pick(/claude/), pick(/gpt/), pick(/gemini/), pick(/deepseek/)];
for (let i = 0; i < 9; i++) await post('/api/chat', { model: ms[i % ms.length].id, payer: 'team', messages: [{ role: 'user', content: 'Summarise this paragraph in two lines please '.repeat(20 + i * 6) }] }, i % 3 ? A : Bm);
const out = { base: B, owner: O.cookie, member: A.cookie, outsider: C.cookie, joinCode: pending };
writeFileSync(process.env.DEMO_OUT || join(tmpdir(), 'gk-team-demo.json'), J(out));
console.log(J(out));
setInterval(() => {}, 1 << 30);

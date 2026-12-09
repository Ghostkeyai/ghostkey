// Server GHOSTKEY: API + halaman statis web/. Jalankan: node server/server.mjs  (port bawaan 4877)
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { config, ROOT, microToUsd, usdToMicro } from './config.mjs';
import { q, schemaColumns } from './db.mjs';
import { Router, sendJson, readJson, clientIp, rateLimit } from './http.mjs';
import { runVoice, voiceModels, voiceErrText, parseMultipart, VOICE_MAX_BYTES, VOICE_FREE_PER_DAY, VOICE_MAX_SEC_WEB, VOICE_DEFAULTS } from './voice.mjs';
import { makeNonce, verifySignIn, sessionCookie, accountFromSession, logout, normWallet,
  listApiKeys, createApiKey, revokeApiKey, updateApiKey, resolveBearer } from './auth.mjs';
import { getCatalog, modelInfo, publicModel, upstreamOf, publicImageModel } from './openrouter.mjs';
import { runImage } from './images.mjs';
import { vaultGet, vaultMeta, vaultPut, vaultDelete, VAULT_MAX } from './vault.mjs';
import { freeLeft, apiClientId, holderClientId, quoteCredit, creditDeposit, pruneDaily } from './billing.mjs';
import { runChatStream, runChatJson, cleanMessages, STORED, errText } from './chat.mjs';
import { buildUpstream, redactForDisplay, STRIPPED, ZDR_LIST_URL, incomingNotSent, droppedFields, FORCED_PROVIDER, WEB_SEARCH } from './privacy.mjs';
import { ledgerList, ledgerHour, ledgerHourRaw, holderCredits, startCreditScheduler, runHour } from './credit.mjs';
import { startHarvester, harvesterReady } from './harvester.mjs';
import { configData, statsData, proofData } from './public.mjs';
import { codeUrl } from './config.mjs';
import { buildInfo } from './build.mjs';
import { suggestTally, suggestCandidates, mySignal, setSignal, withdrawSignal, recheckHolders, settleAdded } from './suggest.mjs';
import { teamView, teamPayer, createTeam, renameTeam, createInvite, cancelInvite, previewInvite, joinTeam, issueMemberKey, updateMember, removeMember, leaveTeam, closeTeam } from './team.mjs';
// sidik jari kode dihitung sekali saat menyala, sebelum menerima permintaan
const BUILD = buildInfo(ROOT, config.links.github);

const r = new Router();
const needAuth = (req, res) => {
  const a = accountFromSession(req);
  if (!a) sendJson(res, 401, { error: 'sign_in' });
  return a;
};

// ---------- Info umum ----------
r.get('/api/config', async () => configData());
r.get('/api/models', async () => (await getCatalog()).list.map(publicModel));
r.get('/api/stats', async () => statsData());
r.get('/api/fees', async () => (await import('./fees-live.mjs')).feesData());
// Struk publik: biaya yang kami tagih untuk satu jawaban vs catatan OpenRouter sendiri untuk ID generasi itu.
// Hanya kolom tagihan yang ditampilkan (model, provider, token, biaya, waktu) — tidak ada isi, akun, atau user agent.
const receiptCache = new Map();
r.get('/api/receipt/:id', async (req, res, p) => {
  const id = String(p.id || '');
  if (!/^gen-[A-Za-z0-9-]{6,100}$/.test(id)) return [400, { error: 'bad_id' }];
  if (!rateLimit(`rcpt:${clientIp(req)}`, 30, 60_000)) return [429, { error: 'slow_down' }];
  const u = q.one('SELECT model, tokens_in, tokens_out, cost_micro, created_at, source FROM usage WHERE gen_id=?', id);
  if (!u) return [404, { error: 'not_found', message: 'No GHOSTKEY answer has this generation ID.' }];
  let rec = receiptCache.get(id);
  if (!rec) {
    if (!config.openrouterKey) return [503, { error: 'openrouter_unavailable' }];
    let resp, j = null;
    try {
      resp = await fetch(`https://openrouter.ai/api/v1/generation?id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${config.openrouterKey}` }, signal: AbortSignal.timeout(15_000) });
      j = await resp.json().catch(() => null);
    } catch { return [502, { error: 'openrouter_unavailable' }]; }
    if (resp.status === 404) return [202, { status: 'pending', message: 'OpenRouter has not published this record yet. Try again in a minute.' }];
    if (!resp.ok || !j?.data) return [502, { error: 'openrouter_unavailable' }];
    const d = j.data;
    rec = { createdAt: d.created_at, model: d.model, provider: d.provider_name || (d.provider_responses || []).find((x) => x.status === 200)?.provider_name || null,
      tokensPrompt: d.native_tokens_prompt ?? null, tokensCompletion: d.native_tokens_completion ?? null, tokensReasoning: d.native_tokens_reasoning ?? null,
      costUsd: Number(d.usage ?? d.total_cost ?? NaN), finishReason: d.finish_reason ?? null };
    receiptCache.set(id, rec);
    if (receiptCache.size > 5000) receiptCache.delete(receiptCache.keys().next().value);
  }
  const orMicro = Math.round(rec.costUsd * 1e6);
  return {
    generationId: id,
    ghostkey: { model: u.model, tokensIn: u.tokens_in, tokensOut: u.tokens_out, billedUsd: microToUsd(u.cost_micro), at: new Date(u.created_at).toISOString(), via: u.source },
    openrouter: rec,
    match: Number.isFinite(orMicro) && orMicro === u.cost_micro,
    note: "OpenRouter's own record for this generation, fetched with GHOSTKEY's API key. Billing fields only: no content, account or device data.",
  };
});

// Changelog fitur (server/changelog.json, terbaru di atas) — dipakai halaman roadmap & bot grup untuk pengumuman "Shipped"
r.get('/api/changelog', async () => { try { return JSON.parse(await readFile(join(ROOT, 'server', 'changelog.json'), 'utf8')); } catch { return []; } });
r.get('/api/proof', async () => proofData());
r.get('/api/build', async () => BUILD);
// Potret kelulusan $GHOST (blok graduasi), dibuat tools/graduation/snapshot.mjs dari data rantai
r.get('/api/graduation', async () => { try { return JSON.parse(await readFile(join(ROOT, 'server', 'graduation.json'), 'utf8')); } catch { return { count: 0, holders: [] }; } });

// Inspector publik: tunjukkan persis badan yang AKAN dikirim ke OpenRouter. Tanpa login, gratis, tidak memanggil model.
r.post('/api/inspect', async (req) => {
  if (!rateLimit(`inspect:${clientIp(req)}`, 60, 60_000)) return [429, { error: 'slow_down' }];
  const b = await readJson(req, 2_000_000);
  const model = await modelInfo(b.model);
  if (!model) return [400, { error: 'bad_model', message: 'Unknown model, or the model has no zero-retention provider right now.' }];
  const messages = cleanMessages(b.messages);
  if (!messages) return [400, { error: 'bad_messages', message: 'Send messages like the OpenAI API: [{"role":"user","content":"..."}].' }];
  const maxTokens = Math.min(Math.max(64, Number(b.max_tokens || b.max_completion_tokens || b.maxTokens) || 4096), 32000);
  const web = b.web_search === true || b.web === true;
  const up = buildUpstream({ ...upstreamOf(model), messages, maxTokens, stream: !!b.stream, extra: b, web });
  return {
    wouldSend: redactForDisplay(up),
    stripped: STRIPPED,
    droppedFields: droppedFields(b),
    notSent: incomingNotSent(req),
    forcedProvider: up.body.provider,
    zdrProviders: model.zdrProviders,
    ...(model.confidential ? { confidential: model.confidential } : {}),
    ...(web ? { webSearch: { ...WEB_SEARCH, note: model.confidential
      ? 'Not allowed on Confidential models: a real request with web search on is refused before anything is sent.'
      : 'Search runs at Exa through OpenRouter. Zero data retention covers the model; Exa keeps its own logs of the search under its own policy.' } } : {}),
    zdrList: ZDR_LIST_URL,
    code: codeUrl('server/privacy.mjs'),
  };
});

// ---------- Ghost Credit ----------
r.get('/api/ledger', async (req, res, p, url) => ledgerList(url.searchParams.get('limit') || 48));
r.get('/api/ledger/:hour', async (req, res, p) => {
  const h = ledgerHour(p.hour);
  return h || [404, { error: 'not_found' }];
});
// Isi berkas jam persis per bita — keccak256(isi) = uriHash yang dikirim ke GhostLedger
r.get('/api/ledger/:hour/raw', async (req, res, p) => {
  const buf = ledgerHourRaw(p.hour);
  if (!buf) return [404, { error: 'not_found' }];
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300',
    'Content-Disposition': `inline; filename="hour-${Number(p.hour)}.json"` });
  res.end(buf);
});

let ghostDecimals = null;
async function ghostBalance(wallet) {
  if (!config.ghostToken) return null;
  const { erc20Balance } = await import('./chain/pons.mjs');
  if (ghostDecimals == null) {
    const { Contract } = await import('ethers');
    const { provider } = await import('./chain/rpc.mjs');
    ghostDecimals = Number(await new Contract(config.ghostToken, ['function decimals() view returns (uint8)'], provider()).decimals());
  }
  const raw = await erc20Balance(config.ghostToken, wallet);
  return Number(raw / 10n ** BigInt(Math.max(0, ghostDecimals - 6))) / 1e6;   // token utuh, 6 desimal
}
const isExcludedWallet = (w) => [config.treasury, config.ownerWallet, ...config.teamWallets].some((a) => a && a.toLowerCase() === w);

// Pemegang $GHOST (≥ HOLDER_MIN_TOKENS, bukan dompet tim/pool) → jatah gratis harian + batas API lebih tinggi.
// Saldo dibaca on-chain lalu disimpan 5 menit per dompet; RPC gagal → dianggap bukan pemegang, dicoba lagi 30 detik kemudian.
const holderCache = new Map();
async function isHolder(account) {
  if (!account?.wallet || !config.ghostToken) return false;
  const w = account.wallet.toLowerCase();
  const c = holderCache.get(w);
  if (c && c.exp > Date.now()) return c.ok;
  let ok = false, ttl = 300_000;
  try { const g = await ghostBalance(w); ok = !isExcludedWallet(w) && g != null && g >= config.holderMinTokens; }
  catch { ttl = 30_000; }
  holderCache.set(w, { ok, exp: Date.now() + ttl });
  if (holderCache.size > 5000) holderCache.delete(holderCache.keys().next().value);
  return ok;
}

// ---------- Holders suggest models ----------
// Hitungan publik (tanpa dompet) + daftar model OpenRouter yang belum ada di sini. Sinyal hanya dari pemegang, satu per dompet.
r.get('/api/suggest', async () => suggestTally(await getCatalog()));
r.get('/api/suggest/models', async () => { const c = await getCatalog(); return { updatedAt: c.at, models: suggestCandidates(c) }; });
r.get('/api/me/suggest', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  let ghost = null;
  try { ghost = await ghostBalance(a.wallet); } catch {}
  return { holder: await isHolder(a), ghost, minTokens: config.holderMinTokens, signal: mySignal(a.id, await getCatalog()) };
});
r.post('/api/me/suggest', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`suggest:${a.id}`, 20, 3600_000)) return [429, { error: 'slow_down' }];
  const b = await readJson(req).catch(() => ({}));
  const cat = await getCatalog();
  if (b.withdraw) return withdrawSignal(a.id);
  holderCache.delete(a.wallet.toLowerCase());                    // baca saldo segar saat memberi sinyal
  return setSignal(a.id, b.model, { holder: await isHolder(a), cat });
});
// Saldo segar untuk cek ulang tiap jam: true/false, atau null bila RPC gagal (sinyal dibiarkan apa adanya)
async function holderNow(wallet) {
  const w = String(wallet || '').toLowerCase();
  if (!config.ghostToken) return null;
  const g = await ghostBalance(w);
  return g == null ? null : !isExcludedWallet(w) && g >= config.holderMinTokens;
}

r.get('/api/holder/:wallet', async (req, res, p) => {
  const w = normWallet(p.wallet);
  if (!w) return [400, { error: 'bad_wallet' }];
  if (!rateLimit(`holder:${clientIp(req)}`, 30, 60_000)) return [429, { error: 'slow_down' }];
  let balanceNow = null, error;
  try { balanceNow = await ghostBalance(w); } catch { error = 'chain_unavailable'; }
  const credits = holderCredits(w);
  const excluded = isExcludedWallet(w);
  return {
    wallet: w,
    token: config.ghostToken || null,
    balanceNow,
    eligibleNow: balanceNow == null ? null : !excluded && balanceNow >= config.holderMinTokens,
    excluded,
    minTokens: config.holderMinTokens,
    totalCreditedUsd: microToUsd(credits.reduce((s, c) => s + c.creditMicro, 0)),
    credits: credits.map((c) => ({ ...c, creditMicro: String(c.creditMicro) })),   // string: dipakai tools/verify/check-wallet.mjs
    ledger: config.ledgerAddress || null,
    ...(error ? { error } : {}),
  };
});

// ---------- Masuk ----------
r.get('/api/auth/nonce', async (req, res, p, url) => {
  if (!rateLimit(`nonce:${clientIp(req)}`, 30, 60_000)) return [429, { error: 'slow_down' }];
  const m = makeNonce(url.searchParams.get('wallet'));
  return m ? { message: m } : [400, { error: 'bad_wallet' }];
});
r.post('/api/auth/verify', async (req, res) => {
  if (!rateLimit(`verify:${clientIp(req)}`, 30, 60_000)) return [429, { error: 'slow_down' }];
  const b = await readJson(req);
  const v = verifySignIn(b.wallet, b.signature);
  if (v.error) return [401, { error: v.error }];
  sendJson(res, 200, { account: { wallet: v.account.wallet } }, { 'Set-Cookie': sessionCookie(v.token) });
});
r.post('/api/auth/logout', async (req, res) => {
  logout(req);
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
});

// ---------- Akun ----------
r.get('/api/me', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  const creditedMicro = q.one('SELECT COALESCE(SUM(credit_micro),0) s FROM credits WHERE account_id=?', a.id).s;
  let ghost = null;
  try { ghost = await ghostBalance(a.wallet); } catch {}
  const perks = await isHolder(a);
  return {
    wallet: a.wallet,
    balanceUsd: microToUsd(a.balance_micro - a.held_micro),
    apiKeys: listApiKeys(a.id),
    apiFreeLeft: perks ? freeLeft(holderClientId(a.id, 'api'), config.holderFreePerDay) : freeLeft(apiClientId(a.id), config.freeApiCalls),
    apiRpm: perks ? config.holderApiRpm : config.apiRpm,
    team: (() => { const t = teamView(a); return t.role === 'member' ? { role: 'member', name: t.name, spendableUsd: t.spendableUsd, dailyCapUsd: t.dailyCapUsd, spentTodayUsd: t.spentTodayUsd } : t.role === 'owner' ? { role: 'owner', name: t.name, members: t.members.length } : null; })(),
    holder: {
      ghost,
      eligible: ghost == null ? null : !isExcludedWallet(a.wallet) && ghost >= config.holderMinTokens,
      creditedUsd: microToUsd(creditedMicro),
      perks: perks ? {
        freePerDay: config.holderFreePerDay,
        freeLeftToday: freeLeft(holderClientId(a.id, 'web'), config.holderFreePerDay),
        apiFreeLeftToday: freeLeft(holderClientId(a.id, 'api'), config.holderFreePerDay),
        apiRpm: config.holderApiRpm,
      } : null,
    },
  };
});
r.post('/api/me/apikey', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`key:${a.id}`, 10, 3600_000)) return [429, { error: 'slow_down' }];
  const k = createApiKey(a.id, await readJson(req).catch(() => ({})));
  return k.error ? [400, k] : k;
});
// Ubah nama, batas belanja harian, atau kedaluwarsa kunci yang sudah ada
r.post('/api/me/apikey/limits', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`keylim:${a.id}`, 60, 3600_000)) return [429, { error: 'slow_down' }];
  const b = await readJson(req);
  const k = updateApiKey(a.id, b.prefix, b);
  return k.error ? [k.error === 'not_found' ? 404 : 400, k] : k;
});
r.post('/api/me/apikey/revoke', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  const { prefix } = await readJson(req);
  return revokeApiKey(a.id, prefix) ? { ok: true } : [404, { error: 'not_found' }];
});
// ---------- Tim: satu saldo bersama, satu kunci per anggota ----------
const teamErr = (r) => r.error ? [r.error === 'not_found' || r.error === 'invite_invalid' ? 404 : 400, r] : r;
const teamPost = (path, fn, limit = 60) => r.post(path, async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`team:${path}:${a.id}`, limit, 3600_000)) return [429, { error: 'slow_down' }];
  return teamErr(await fn(a, await readJson(req).catch(() => ({}))));
});
r.get('/api/me/team', async (req, res) => { const a = needAuth(req, res); if (!a) return; return teamView(a); });
teamPost('/api/me/team', (a, b) => createTeam(a, b));
teamPost('/api/me/team/rename', (a, b) => renameTeam(a, b));
teamPost('/api/me/team/invite', (a, b) => { const x = createInvite(a, b); return x.error ? x : { ...x, link: `${config.publicUrl || DEFAULT_HOST}/account?join=${x.code}` }; }, 40);
teamPost('/api/me/team/invite/cancel', (a, b) => cancelInvite(a, b.id));
teamPost('/api/me/team/member', (a, b) => updateMember(a, b));
teamPost('/api/me/team/remove', (a, b) => removeMember(a, b.id));
teamPost('/api/me/team/join', (a, b) => joinTeam(a, b.code), 20);
teamPost('/api/me/team/key', (a) => issueMemberKey(a), 20);
teamPost('/api/me/team/leave', (a) => leaveTeam(a));
teamPost('/api/me/team/close', (a) => closeTeam(a), 10);
r.get('/api/team/invite/:code', async (req, res, p) => {
  if (!rateLimit(`tinv:${clientIp(req)}`, 60, 60_000)) return [429, { error: 'slow_down' }];
  return teamErr(previewInvite(p.code));
});

// ---------- Telegram: chat lewat DM bot ----------
// Akun membuat kunci khusus berlabel "Telegram" (bawaan batas $1/hari) + kode sekali pakai (15 mnt) yang dibuka bot
// lewat t.me/<bot>?start=c_<kode>. Kunci tidak pernah muncul di URL; satu kunci Telegram per akun (tautan baru mencabut yang lama).
const tgCodes = new Map();
const TG_LABEL = 'Telegram';
r.post('/api/me/telegram', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`tg:${a.id}`, 10, 3600_000)) return [429, { error: 'slow_down' }];
  const b = await readJson(req).catch(() => ({}));
  const old = listApiKeys(a.id).filter((k) => k.label === TG_LABEL);
  for (const k of old) revokeApiKey(a.id, k.prefix);
  const k = createApiKey(a.id, { label: TG_LABEL, dailyCapUsd: b.dailyCapUsd === null ? null : (b.dailyCapUsd ?? 1) });
  if (k.error) return [400, k];
  for (const [c, v] of tgCodes) if (v.exp < Date.now()) tgCodes.delete(c);
  const code = randomBytes(18).toString('base64url');
  tgCodes.set(code, { key: k.apiKey, exp: Date.now() + 15 * 60_000 });
  return { link: `https://t.me/${config.tgBot}?start=c_${code}`, bot: config.tgBot, replaced: old.length, key: k.key };
});
// Bot menukar kode → kunci. Kode 144 bit, sekali pakai, kedaluwarsa 15 menit.
r.post('/api/telegram/claim', async (req) => {
  if (!rateLimit(`tgc:${clientIp(req)}`, 60, 60_000)) return [429, { error: 'slow_down' }];
  const code = String((await readJson(req).catch(() => ({}))).code || '');
  const v = tgCodes.get(code); tgCodes.delete(code);
  if (!v || v.exp < Date.now()) return [404, { error: 'expired', message: 'This link was used or is older than 15 minutes. Make a new one on your account page.' }];
  return { apiKey: v.key };
});

const usageRow = (u, a) => ({ at: u.created_at, model: u.model, tokensIn: u.tokens_in, tokensOut: u.tokens_out, costUsd: microToUsd(u.cost_micro), source: u.source, generationId: u.gen_id || null,
  ...(u.member_id ? { team: u.member_id === a?.id ? 'you (team balance)' : (memberLabels(a).get(u.member_id) || 'member') } : {}) });
// Nama anggota tim (label dari pemilik) untuk baris pemakaian yang dibayar tim
const memberLabels = (a) => new Map(a ? q.all('SELECT member_account_id m, label FROM api_keys WHERE account_id=? AND member_account_id IS NOT NULL', a.id).map((k) => [k.m, k.label || 'member']) : []);
// Pemakaian akun: miliknya sendiri + yang ia pakai dari saldo tim (anggota)
const USAGE_SQL = 'SELECT * FROM usage WHERE account_id=? OR member_id=? ORDER BY id DESC LIMIT ?';
// CSV semua pemakaian akun ini (tanpa isi pesan): bisa dicocokkan baris per baris lewat /api/receipt/<generation_id>
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
r.get('/api/me/usage.csv', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  const base = config.publicUrl || DEFAULT_HOST;
  const rows = q.all(USAGE_SQL, a.id, a.id, 20000);
  const labels = memberLabels(a);
  const lines = [['time_utc', 'via', 'team_member', 'model', 'tokens_in', 'tokens_out', 'cost_usd', 'openrouter_generation_id', 'check_url'].join(',')];
  for (const u of rows) lines.push([new Date(u.created_at).toISOString(), u.source, u.member_id ? (u.member_id === a.id ? 'you (team balance)' : labels.get(u.member_id) || 'member') : '', u.model, u.tokens_in, u.tokens_out, microToUsd(u.cost_micro).toFixed(6), u.gen_id || '', u.gen_id ? `${base}/api/receipt/${u.gen_id}` : ''].map(csvCell).join(','));
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="ghostkey-usage-${new Date().toISOString().slice(0, 10)}.csv"` });
  res.end(lines.join('\n') + '\n');
});
// ---------- Riwayat terenkripsi: satu amplop ciphertext per akun (kunci tidak pernah sampai ke server) ----------
r.get('/api/me/vault', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  return vaultGet(a.id) || [404, { error: 'no_vault' }];
});
r.post('/api/me/vault', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`vault:${a.id}`, 240, 3600_000)) return [429, { error: 'slow_down' }];
  let b; try { b = await readJson(req, VAULT_MAX + 64 * 1024); } catch (e) { return e.status === 400 ? [400, { error: 'bad_vault' }] : [413, { error: 'vault_too_big' }]; }
  return vaultPut(a, b);
});
r.post('/api/me/vault/delete', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  return vaultDelete(a);
});
r.get('/api/me/usage', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  return q.all(USAGE_SQL, a.id, a.id, 100).map((u) => usageRow(u, a));
});
// SEMUA yang disimpan tentang akun ini. Bukti: tidak ada isi chat, IP, atau perangkat.
r.get('/api/me/export', async (req, res, p, url) => {
  const a = needAuth(req, res); if (!a) return;
  const data = {
    exportedAt: new Date().toISOString(),
    note: 'This is every row in the GHOSTKEY database linked to your account. Prompts, answers, IP addresses and device details are not stored, so they cannot appear here.',
    account: { wallet: a.wallet, status: a.status, balanceUsd: microToUsd(a.balance_micro), heldUsd: microToUsd(a.held_micro), createdAt: a.created_at },
    apiKeys: q.all('SELECT prefix, created_at, revoked_at, label, daily_cap_micro, expires_at FROM api_keys WHERE account_id=? ORDER BY id', a.id)
      .map((k) => ({ prefix: k.prefix, createdAt: k.created_at, revokedAt: k.revoked_at, label: k.label, dailyCapUsd: k.daily_cap_micro == null ? null : k.daily_cap_micro / 1e6, expiresAt: k.expires_at })),
    sessions: q.all('SELECT expires_at FROM sessions WHERE account_id=?', a.id).map((s) => ({ expiresAt: s.expires_at })),
    usage: q.all('SELECT * FROM usage WHERE account_id=? OR member_id=? ORDER BY id', a.id, a.id).map((u) => usageRow(u, a)),
    team: teamView(a),
    deposits: q.all('SELECT * FROM deposits WHERE account_id=? ORDER BY created_at', a.id).map((d) => ({
      txHash: d.tx_hash, asset: d.asset, amountRaw: d.amount_raw, paidUsd: microToUsd(d.paid_micro), creditUsd: microToUsd(d.credit_micro), at: d.created_at })),
    credits: q.all('SELECT hour, credit_micro, created_at FROM credits WHERE account_id=? ORDER BY hour', a.id)
      .map((c) => ({ hour: c.hour, creditUsd: microToUsd(c.credit_micro), at: c.created_at })),
    encryptedHistory: vaultGet(a.id) ? { ...vaultGet(a.id), note: 'Ciphertext only. The key is made in your browser from your wallet signature and never reaches us, so we cannot open this.' } : null,
    modelSignal: q.all('SELECT model_id, active, created_at, updated_at FROM model_signals WHERE account_id=?', a.id)
      .map((s) => ({ model: s.model_id, counting: !!s.active, createdAt: s.created_at, updatedAt: s.updated_at, note: 'Your one model signal. Only the total per model is published, never your wallet.' }))[0] || null,
    freeApiCallsUsed: config.freeApiCalls - freeLeft(apiClientId(a.id), config.freeApiCalls),
    stored: STORED,
    notStored: ['prompts', 'answers', 'ip_address', 'user_agent', 'device'],
    schema: schemaColumns(),
  };
  const h = url.searchParams.get('download') ? { 'Content-Disposition': 'attachment; filename="ghostkey-export.json"' } : {};
  sendJson(res, 200, data, h);
});
r.get('/api/free', async (req, res, p, url) => {
  const a = accountFromSession(req);
  if (await isHolder(a)) return { freeLeft: freeLeft(holderClientId(a.id, 'web'), config.holderFreePerDay), freeMessages: config.holderFreePerDay, holder: true, perDay: true };
  return { freeLeft: freeLeft(url.searchParams.get('clientId')), freeMessages: config.freeMessages };
});

// ---------- Isi saldo (0% biaya) ----------
r.get('/api/deposit/quote', async (req, res, p, url) => {
  const usd = Math.min(config.maxDepositUsd, Math.max(config.minDepositUsd, Number(url.searchParams.get('usd')) || 20));
  const c = quoteCredit(usdToMicro(usd));
  let ethUsd = null;
  try { ethUsd = await (await import('./chain/prices.mjs')).ethUsd(); } catch {}
  return {
    treasury: config.treasury || null, usd, ethUsd,
    creditUsd: microToUsd(c.creditMicro), feeBps: 0, feeUsd: 0,
    payEth: ethUsd ? +(usd / ethUsd).toFixed(6) : null, payUsdg: usd,
    usdg: configData().usdg, minUsd: config.minDepositUsd, maxUsd: config.maxDepositUsd,
  };
});
r.post('/api/deposit/confirm', async (req, res) => {
  const a = needAuth(req, res); if (!a) return;
  if (!rateLimit(`dep:${a.id}`, 20, 60_000)) return [429, { error: 'slow_down' }];
  if (!config.treasury) return [503, { error: 'deposits_closed' }];
  const { txHash } = await readJson(req);
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || '')) return [400, { error: 'bad_tx' }];
  if (q.one('SELECT 1 FROM deposits WHERE tx_hash=?', txHash.toLowerCase())) return [409, { error: 'already_credited' }];
  const { verifyDeposit } = await import('./chain/deposits.mjs');
  let v;
  try { v = await verifyDeposit({ txHash, from: a.wallet, treasury: config.treasury }); }
  catch { return [503, { error: 'chain_unavailable' }]; }
  if (!v.ok) return [v.reason === 'pending' || v.reason === 'too_few_confirmations' ? 202 : 400,
    { error: v.reason, confirmations: v.confirmations ?? null, required: Number(process.env.MIN_CONFIRMATIONS || 3) }];
  // Pembayaran yang sudah diterima on-chain selalu dikreditkan (minimum hanya dijaga di formulir)
  const paid = Number(v.usdMicro);
  if (paid <= 0) return [400, { error: 'zero_amount' }];
  const c = creditDeposit(a.id, { txHash: txHash.toLowerCase(), asset: v.asset, amountRaw: v.amountRaw, paidMicro: paid });
  if (c.error) return [409, c];
  return { creditedUsd: microToUsd(c.creditMicro), paidUsd: microToUsd(c.paidMicro), feeUsd: 0, balanceUsd: microToUsd(c.balanceMicro) };
});

// ---------- Chat ----------
r.post('/api/chat', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit(`chat:${ip}`, 40, 60_000)) return [429, { error: 'slow_down', message: 'Too many messages. Wait a minute.' }];
  const b = await readJson(req, 25_000_000);
  const account = accountFromSession(req);
  // anggota tim memilih "Team": dibayar dari saldo pemilik, dibatasi batas harian anggota
  if (b.payer === 'team' && account) {
    const tp = teamPayer(account.id);
    if (!tp) return [403, { error: 'not_member', message: 'You are not in a team. Switch to your own balance.' }];
    return runChatStream(req, res, { account: tp.account, key: tp.key, modelId: b.model, messages: b.messages, clientId: '', freeLimit: 0,
      ip, wantTokens: Number(b.maxTokens) || undefined, extra: b, web: b.web === true });
  }
  const holder = await isHolder(account);
  await runChatStream(req, res, {
    account, modelId: b.model, messages: b.messages,
    clientId: holder ? holderClientId(account.id, 'web') : String(b.clientId || ''),
    ...(holder ? { freeLimit: config.holderFreePerDay } : {}),
    ip, wantTokens: Number(b.maxTokens) || undefined, extra: b, web: b.web === true,
  });
});

// ---------- Gambar privat (hanya model ZDR; gambar langsung ke peminta, tidak disimpan) ----------
r.get('/api/images/models', async () => (await getCatalog()).images.map(publicImageModel));
r.post('/api/image', async (req) => {
  const ip = clientIp(req);
  if (!rateLimit(`img:${ip}`, 12, 60_000)) return [429, { error: 'slow_down', message: 'Too many images at once. Wait a minute.' }];
  const b = await readJson(req, 12_000_000);
  const account = accountFromSession(req);
  if (b.payer === 'team' && account) {
    const tp = teamPayer(account.id);
    if (!tp) return [403, { error: 'not_member', message: 'You are not in a team. Switch to your own balance.' }];
    return runImage({ account: tp.account, key: tp.key, body: b });
  }
  return runImage({ account, body: b });
});

// ---------- Voice input (audio → teks; audio & transkrip tidak disimpan) ----------
const voiceTooBig = (e, api) => [e.status === 413 ? 413 : 400, api ? { error: { message: voiceErrText('bad_audio'), code: 'bad_audio' } } : { error: 'bad_audio', message: voiceErrText('bad_audio') }];
r.get('/api/voice', async () => ({ maxSeconds: VOICE_MAX_SEC_WEB, freePerDay: VOICE_FREE_PER_DAY, defaultModel: VOICE_DEFAULTS[0],
  models: (await voiceModels()).map((m) => ({ id: m.id, name: m.name, audioPerM: m.audioIn, outPerM: m.out })) }));
r.post('/api/voice', async (req) => {
  const ip = clientIp(req);
  if (!rateLimit(`voice:${ip}`, 20, 60_000)) return [429, { error: 'slow_down', message: 'Too many voice clips at once. Wait a minute.' }];
  let b; try { b = await readJson(req, Math.ceil(VOICE_MAX_BYTES * 1.37) + 64 * 1024); } catch (e) { return voiceTooBig(e, false); }
  const account = accountFromSession(req);
  if (b.payer === 'team' && account) {
    const tp = teamPayer(account.id);
    if (!tp) return [403, { error: 'not_member', message: 'You are not in a team. Switch to your own balance.' }];
    return runVoice({ account: tp.account, key: tp.key, clientId: '', freeLimit: 0, ip, body: { audio: b.audio, language: b.language } });
  }
  const holder = await isHolder(account);
  return runVoice({ account, ip, clientId: holder ? holderClientId(account.id, 'web') : String(b.clientId || ''),
    freeLimit: holder ? config.holderFreePerDay : config.freeMessages, body: { audio: b.audio, language: b.language } });
});

// ---------- OpenAI-compatible ----------
r.get('/v1/models', async () => ({
  object: 'list',
  data: (await getCatalog()).list.map((m) => ({ id: m.id, object: 'model', created: m.created, owned_by: m.lab, context_length: m.context,
    pricing: { prompt_per_million: m.in, completion_per_million: m.out }, zdr: true, zdr_providers: m.zdrProviders,
    ...(m.confidential ? { confidential: { tee: m.confidential.tee, provider: m.confidential.provider, attestation: m.confidential.report, verify: m.confidential.verify } } : {}) })),
}));
r.get('/v1/images/models', async () => ({
  object: 'list',
  data: (await getCatalog()).images.map((m) => ({ id: m.id, object: 'model', created: m.created, owned_by: m.lab, output: ['image', ...(m.text ? ['text'] : [])],
    accepts_reference_image: m.refs, pricing: { image_output_per_million_tokens: m.imageOutPerM, prompt_per_million: m.inPerM }, typical_cost_usd: m.estUsd,
    zdr: true, zdr_providers: m.zdrProviders })),
}));
// /v1/images/generations: bentuk OpenAI (b64_json), n = 1, `size` atau `aspect_ratio`; `image` (data URL) = gambar acuan opsional
r.post('/v1/images/generations', async (req) => {
  const auth = resolveBearer(req);
  if (auth.error === 'key_expired') return [401, { error: { message: errText('key_expired'), code: 'key_expired' } }];
  if (!auth.account) return [401, { error: { message: 'Missing or invalid API key. Create one at /account.', code: 'invalid_api_key' } }];
  const { account, key } = auth;
  if (!rateLimit(`apiimg:${key.memberId ? 'm' + key.memberId : account.id}`, 30, 60_000)) return [429, { error: { message: 'Rate limit: 30 images per minute.', code: 'rate_limited' } }];
  const b = await readJson(req, 12_000_000);
  if (b.n != null && Number(b.n) !== 1) return [400, { error: { message: 'n must be 1. Send one request per image.', code: 'bad_n' } }];
  return runImage({ account, key, body: b, api: true });
});
// Info kunci yang dipakai (untuk bot / skrip): saldo, jatah gratis, batas harian. Tanpa isi apa pun.
r.get('/v1/key', async (req) => {
  const auth = resolveBearer(req);
  if (auth.error === 'key_expired') return [401, { error: { message: errText('key_expired'), code: 'key_expired' } }];
  if (!auth.account) return [401, { error: { message: 'Missing or invalid API key. Create one at /account.', code: 'invalid_api_key' } }];
  const { account, key } = auth;
  if (key.memberId) {
    const t = teamView({ id: key.memberId });
    return { prefix: key.prefix, label: t.label || null, team: t.name || null, dailyCapUsd: t.dailyCapUsd ?? null, spentTodayUsd: t.spentTodayUsd ?? 0, expiresAt: null,
      balanceUsd: t.spendableUsd ?? 0, teamBalanceUsd: t.teamBalanceUsd ?? 0, holder: false, freeLeft: 0, freePerDay: null };
  }
  const holder = await isHolder(account);
  const kv = listApiKeys(account.id).find((k) => k.prefix === key.prefix) || {};
  return {
    prefix: key.prefix, label: kv.label || null, dailyCapUsd: kv.dailyCapUsd ?? null, spentTodayUsd: kv.spentTodayUsd ?? 0, expiresAt: kv.expiresAt || null,
    balanceUsd: microToUsd(account.balance_micro - account.held_micro), holder: !!holder,
    freeLeft: holder ? freeLeft(holderClientId(account.id, 'api'), config.holderFreePerDay) : freeLeft(apiClientId(account.id), config.freeApiCalls),
    freePerDay: holder ? config.holderFreePerDay : null,
  };
});
r.get('/v1/audio/models', async () => ({
  object: 'list',
  data: (await voiceModels()).map((m) => ({ id: m.id, object: 'model', created: m.created, owned_by: m.lab, input: ['audio', 'text'],
    pricing: { audio_per_million_tokens: m.audioIn, prompt_per_million: m.in, completion_per_million: m.out }, default: m.id === VOICE_DEFAULTS[0], zdr: true, zdr_providers: m.zdrProviders })),
}));
// /v1/audio/transcriptions: bentuk OpenAI (multipart `file` + `model` + `language` + `response_format`), atau JSON { audio (base64), model, language }
r.post('/v1/audio/transcriptions', async (req, res) => {
  const auth = resolveBearer(req);
  if (auth.error === 'key_expired') return [401, { error: { message: errText('key_expired'), code: 'key_expired' } }];
  if (!auth.account) return [401, { error: { message: 'Missing or invalid API key. Create one at /account.', code: 'invalid_api_key' } }];
  const { account, key } = auth;
  const holder = !key.memberId && await isHolder(account);
  const rpm = holder ? config.holderApiRpm : config.apiRpm;
  if (!rateLimit(`api:${key.memberId ? 'm' + key.memberId : account.id}`, rpm, 60_000)) return [429, { error: { message: `Rate limit: ${rpm} requests per minute.`, code: 'rate_limited' } }];
  const ct = String(req.headers['content-type'] || '');
  let body;
  if (/multipart\/form-data/i.test(ct)) {
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > VOICE_MAX_BYTES + 256 * 1024) return voiceTooBig({ status: 413 }, true); chunks.push(c); }
    const mp = parseMultipart(Buffer.concat(chunks), ct);
    if (!mp?.file) return voiceTooBig({ status: 400 }, true);
    body = { audio: mp.file, model: mp.fields.model, language: mp.fields.language, response_format: mp.fields.response_format };
  } else {
    try { body = await readJson(req, Math.ceil(VOICE_MAX_BYTES * 1.37) + 64 * 1024); } catch (e) { return voiceTooBig(e, true); }
  }
  // model gaya OpenAI ("whisper-1", "gpt-4o-transcribe") → model audio bawaan
  if (!body.model || /^(whisper|gpt-4o.*transcribe)/i.test(String(body.model))) body.model = null;
  const clientId = key.memberId ? '' : holder ? holderClientId(account.id, 'api') : apiClientId(account.id);
  const freeLimit = key.memberId ? 0 : holder ? config.holderFreePerDay : config.freeApiCalls;
  const [status, out] = await runVoice({ account, key, clientId, ip: clientIp(req), freeLimit, api: true, body });
  if (status === 200 && body.response_format === 'text') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-ghostkey-cost': String(out.ghostkey_receipt.costUsd), 'x-ghostkey-generation-id': String(out.ghostkey_receipt.generationId || '') });
    res.end(out.text); return;
  }
  return [status, out];
});
r.post('/v1/chat/completions', async (req, res) => {
  const auth = resolveBearer(req);
  if (auth.error === 'key_expired') return [401, { error: { message: errText('key_expired'), code: 'key_expired' } }];
  if (!auth.account) return [401, { error: { message: 'Missing or invalid API key. Create one at /account.', code: 'invalid_api_key' } }];
  const { account, key } = auth;
  const holder = !key.memberId && await isHolder(account);
  const rpm = holder ? config.holderApiRpm : config.apiRpm;
  if (!rateLimit(`api:${key.memberId ? "m" + key.memberId : account.id}`, rpm, 60_000)) return [429, { error: { message: `Rate limit: ${rpm} requests per minute.`, code: 'rate_limited' } }];
  const b = await readJson(req, 25_000_000);
  const ip = clientIp(req);
  // Akun tanpa saldo tetap bisa mencoba API memakai jatah gratisnya sendiri (model hemat saja); pemegang: jatah harian
  // kunci anggota tim: tanpa jatah gratis (pemilik tidak kehilangan jatahnya), hanya saldo tim
  const clientId = key.memberId ? '' : holder ? holderClientId(account.id, 'api') : apiClientId(account.id);
  const freeLimit = key.memberId ? 0 : holder ? config.holderFreePerDay : config.freeApiCalls;
  if (b.stream) {
    return runChatStream(req, res, { account, modelId: b.model, messages: b.messages, clientId, ip, freeLimit,
      wantTokens: Number(b.max_tokens || b.max_completion_tokens) || undefined, openaiStream: true, extra: b, key, web: b.web_search === true });
  }
  return runChatJson(req, res, { account, body: b, clientId, ip, freeLimit, key });
});

// ---------- Admin (kunci ADMIN_KEY) ----------
const isAdmin = (req) => config.adminKey && req.headers['x-admin-key'] === config.adminKey;
r.get('/api/admin/status', async (req) => {
  if (!isAdmin(req)) return [403, { error: 'forbidden' }];
  return { harvesterMissing: harvesterReady(), openrouter: !!config.openrouterKey, ghostToken: config.ghostToken || null,
    ledger: config.ledgerAddress || null, pending: q.all("SELECT hour, error FROM ledger_hours WHERE status='pending'"),
    partialHarvests: q.all("SELECT k, v FROM kv WHERE k LIKE 'harvest_partial:%'") };
});
r.post('/api/admin/run-hour', async (req) => {
  if (!isAdmin(req)) return [403, { error: 'forbidden' }];
  const { hour } = await readJson(req);
  return runHour(Number(hour));
});

// Tarik fee sekarang (tombol Desktop pemilik): klaim creator fee dari Pons lalu bagi 75/25 seperti panen terjadwal
r.post('/api/admin/harvest-now', async (req) => {
  if (!isAdmin(req)) return [403, { error: 'forbidden' }];
  const missing = harvesterReady();
  if (missing.length) return [409, { error: 'not_ready', missing }];
  const { harvestOnce, isHarvesting } = await import('./harvester.mjs');
  if (isHarvesting()) return [409, { error: 'busy' }];
  const { escrowBalance } = await import('./chain/fees.mjs');
  const { feeWallet } = await import('./chain/wallets.mjs');
  const pendingWei = String(await escrowBalance(feeWallet(0).address));
  const result = await harvestOnce(undefined, { minWei: 1n });
  return { pendingWei, result };
});

// Laporan fee bulanan: JSON, CSV (satu baris per klaim) dan halaman /report (HTML server, tanpa JS wajib)
r.get('/api/report', async () => {
  const { reportMonths, currentMonth } = await import('./report.mjs');
  const months = reportMonths();
  return { months, latest: months[0] || currentMonth(), links: months.map((m) => ({ month: m, json: `/api/report/${m}`, csv: `/api/report/${m}.csv`, page: `/report?m=${m}` })) };
});
r.get('/api/report/:month', async (req, res, p) => {
  const { monthReport, reportCsv } = await import('./report.mjs');
  const csv = String(p.month).endsWith('.csv');
  const month = String(p.month).replace(/\.csv$/, '');
  const d = monthReport(month);
  if (!d) return [404, { error: 'bad_month', hint: 'use YYYY-MM, e.g. /api/report/2026-11' }];
  if (!csv) return d;
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'Content-Disposition': `attachment; filename="ghostkey-fees-${month}.csv"` });
  res.end(reportCsv(d));
});
r.get('/report', async (req, res, p, url) => {
  const { renderReport, reportMonths, currentMonth } = await import('./report.mjs');
  const months = reportMonths();
  const want = url.searchParams.get('m');
  const month = want && /^\d{4}-(0[1-9]|1[0-2])$/.test(want) ? want : (months[0] || currentMonth());
  if (!months.includes(month)) months.unshift(month);
  sendHtml(res, 200, renderReport(month, months.sort().reverse()));
});

// Halaman bukti: HTML dirender server (bisa dibaca tanpa JavaScript)
r.get('/proof', async (req, res) => {
  const { renderProof } = await import('./proof.mjs');
  sendHtml(res, 200, await renderProof());
});

// ---------- Header keamanan ----------
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',   // mic: hanya situs ini (Voice input)
  ...(config.publicUrl.startsWith('https://') ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};
// CSP per halaman: skrip sebaris (mis. importmap) diizinkan lewat hash sha256 isinya, bukan 'unsafe-inline'.
function cspFor(html) {
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
  return [
    "default-src 'self'",
    `script-src 'self' https://cdn.jsdelivr.net ${[...new Set(hashes)].join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://openrouter.ai https://rpc.mainnet.chain.robinhood.com https://robinhood-rpc.publicnode.com https://robinhoodchain.blockscout.com https://cdn.jsdelivr.net https://api.dexscreener.com",
    "worker-src 'self' blob:",
    "frame-src https://dexscreener.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
function sendHtml(res, status, html) {
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': cspFor(html) });
  res.end(html);
}

// ---------- Berkas statis ----------
const WEB = join(ROOT, 'web');
const PAGES = { '/': 'index.html', '/app': 'app.html', '/images': 'images.html', '/account': 'account.html', '/models': 'models.html',
  '/token': 'token.html', '/privacy': 'privacy.html', '/docs': 'docs.html', '/roadmap': 'roadmap.html', '/graduation': 'graduation.html', '/features': 'features.html' };
const ROOT_FILES = new Set(['/llms.txt', '/robots.txt', '/sitemap.xml', '/favicon.ico', '/favicon.svg', '/site.webmanifest']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.glb': 'model/gltf-binary', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.bcmap': 'application/octet-stream' };   // peta karakter pdf.js (teks PDF dibaca di browser)
const DEFAULT_HOST = 'https://ghostkeyai.com';

function cacheFor(path, ext) {
  if (ext === '.html') return 'no-store';
  // no-cache: browser wajib cek ulang tiap muat → setelah deploy tak ada CSS/JS basi
  if (ext === '.css' || ext === '.js' || ext === '.mjs') return 'no-cache';
  if (path.startsWith('/img/') || path.startsWith('/fonts/')) return 'public, max-age=86400';
  return 'public, max-age=300';
}

async function serveStatic(req, res, path, status = 200) {
  let rel;
  if (PAGES[path]) rel = PAGES[path];
  else if (path === '/404.html' || ROOT_FILES.has(path) || /^\/(css|js|img|fonts)\//.test(path)) rel = path.slice(1);
  else return false;
  const file = join(WEB, normalize(rel));
  if (!file.startsWith(WEB + '/')) return false;
  try {
    const s = await stat(file);
    if (!s.isFile()) return false;
    let body = await readFile(file);
    const ext = extname(file).toLowerCase();
    // llms.txt / robots / sitemap ditulis untuk domain utama → ganti dengan alamat publik server ini
    if ((ext === '.txt' || ext === '.xml') && config.publicUrl !== DEFAULT_HOST) {
      body = Buffer.from(body.toString('utf8').replaceAll(DEFAULT_HOST, config.publicUrl));
    }
    if (ext === '.html') {
      const html = body.toString('utf8').replaceAll('content="/img/og.png"', `content="${config.publicUrl}/img/og.png"`);
      sendHtml(res, status, html);
      return true;
    }
    res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cacheFor(path, ext) });
    res.end(body);
    return true;
  } catch { return false; }
}

// CORS: rute publik tanpa cookie boleh dipanggil dari situs lain (verifikasi, klien API)
const PUBLIC_CORS = /^\/(v1\/|api\/(models|stats|proof|build|graduation|ledger|holder|inspect|config)(\/|$))/;

// ---------- Server ----------
export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  const cors = PUBLIC_CORS.test(path);
  if (cors) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }
  for (const [k, v] of Object.entries(BASE_HEADERS)) res.setHeader(k, v);
  try {
    const m = r.match(req.method, path);
    if (m) {
      const out = await m.handler(req, res, m.params, url);
      if (res.headersSent || res.writableEnded) return;
      // [status, body] = jawaban dengan kode status; selain itu dikirim apa adanya
      if (Array.isArray(out) && out.length === 2 && typeof out[0] === 'number') return sendJson(res, out[0], out[1]);
      if (out !== undefined) return sendJson(res, 200, out);
      return;
    }
    if (req.method === 'GET' && await serveStatic(req, res, path)) return;
    if (path.startsWith('/api/') || path.startsWith('/v1/')) return sendJson(res, 404, { error: 'not_found' });
    if (await serveStatic(req, res, '/404.html', 404)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found');
  } catch (e) {
    if (!e.status) console.error('[server]', req.method, path, e);
    if (!res.headersSent) sendJson(res, e.status || 500, { error: e.status ? e.message : 'server_error' });
    else if (!res.writableEnded) res.end();
  }
});

server.listen(config.port, config.host, () => {
  console.log(`GHOSTKEY jalan di http://localhost:${config.port}  (OpenRouter: ${config.openrouterKey ? 'aktif' : 'MODE TIRUAN'})`);
  getCatalog().then((c) => console.log(`[katalog] ${c.list.length} model ZDR (${c.source})`));
  if (!config.disableSchedulers) {
    startHarvester();
    startCreditScheduler();
  }
  // Bersihkan nonce, sesi kedaluwarsa, dan hitungan harian lama tiap jam
  setInterval(() => {
    q.run('DELETE FROM nonces WHERE expires_at < ?', Date.now());
    q.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    pruneDaily();
    recheckHolders(holderNow).catch((e) => console.warn('[suggest] cek ulang pemegang gagal:', e.message));
  }, 3600_000);
  // model usulan yang kini punya jalur ZDR → tandai "added" (dicek tiap 10 menit, ikut penyegaran katalog)
  setInterval(() => { getCatalog().then((c) => { for (const m of settleAdded(c)) console.log(`[suggest] model usulan kini live: ${m.id} (${m.signals} sinyal)`); }).catch(() => {}); }, 600_000);
});

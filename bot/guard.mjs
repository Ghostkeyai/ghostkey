// GHOSTKEY Guard — bot penjaga grup Telegram t.me/ghostkeyai. Node 22, tanpa dependensi (Bot API lewat fetch, long polling).
// Fitur: verifikasi anggota baru (tombol), hapus link & alamat 0x asing dari non-admin, blokir nama peniru,
//        perintah /ca /site /proof /x /help. CA resmi dibaca dari situs GHOSTKEY (/api/config → ghostToken), satu sumber kebenaran.
// Env: GUARD_TOKEN (wajib), GHOSTKEY_API (bawaan http://127.0.0.1:4877), GUARD_CHAT (opsional: hanya layani grup ini, id angka),
//      OPENROUTER_API_KEY (agent balas chat), GUARD_MODEL (bawaan anthropic/claude-haiku-5.5), GUARD_DAILY (maks balasan agent/hari, bawaan 600).
// Agent: membalas saat di-mention, di-reply, atau ada pertanyaan yang relevan. Konteks obrolan hanya di memori (tidak ditulis ke disk).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { classifyRequest, REQ_HINT, ROADMAP } from './requests.mjs';
import { makeDmChat } from './dmchat.mjs';
const TOKEN = process.env.GUARD_TOKEN;
if (!TOKEN) { console.error('GUARD_TOKEN kosong'); process.exit(1); }
const API = `https://api.telegram.org/bot${TOKEN}/`;
const SITE_API = process.env.GHOSTKEY_API || 'http://127.0.0.1:4877';
const ONLY_CHAT = process.env.GUARD_CHAT ? Number(process.env.GUARD_CHAT) : null;
const CAPTCHA_MS = 3 * 60 * 1000;
// GUARD_MODE=gentle (bawaan): tanpa captcha, link biasa & pesan terusan boleh; yang dihapus hanya 0x asing, link penipuan, undangan grup lain.
// GUARD_MODE=strict: captcha + semua link non-resmi dihapus.
const STRICT = process.env.GUARD_MODE === 'strict';
const SCAM = /airdrop|claim|connect.?wallet|wallet.?connect|presale|pre-sale|giveaway|bonus|double your|free (eth|crypto|token)|validate|rectify|seed|private key|support.?ticket|dapp|revoke/i;
const TG_INVITE = /(t\.me|telegram\.me)\/(\+|joinchat|(?!ghostkeyai\b)[a-z0-9_]{4,})/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Hapus/blokir diulang saat koneksi putus (1 Des: "deleteMessage fetch failed" → promo Miss Hazal tetap tampil)
const RETRY = new Set(['deleteMessage', 'banChatMember', 'restrictChatMember', 'unbanChatMember']);
async function tg(method, body = {}) {
  const tries = RETRY.has(method) ? 4 : 1;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(API + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
      const j = await r.json();
      if (!j.ok && j.parameters?.retry_after && i < tries - 1) { await sleep(j.parameters.retry_after * 1000); continue; }
      if (!j.ok && !/message to delete not found|not enough rights|USER_NOT_PARTICIPANT|message can't be deleted/i.test(j.description || '')) console.warn('[tg]', method, j.description);
      return j.ok ? j.result : null;
    } catch (e) {
      console.warn('[tg]', method, e.message, i < tries - 1 ? `(ulang ${i + 1})` : '');
      if (i < tries - 1) await sleep([1000, 3000, 8000][i]);
    }
  }
  return null;
}

// ---------- CA resmi dari situs (cache 60 dtk) ----------
let caCache = { v: null, at: 0 };
async function officialCA() {
  if (Date.now() - caCache.at < 60_000) return caCache.v;
  try {
    const j = await (await fetch(SITE_API + '/api/config')).json();
    const v = /^0x[0-9a-fA-F]{40}$/.test(j.ghostToken || '') ? j.ghostToken : null;
    caCache = { v, at: Date.now() };
  } catch { /* situs tak terjangkau: pakai nilai lama */ }
  return caCache.v;
}

// Alamat milik proyek yang boleh disebut di grup (selain CA): dibaca dari /api/config + dompet fee & kontrak Pons resmi
const FIXED_OK = ['0x5c6654aB246c27284f54ec2F73BfaAF9D88e4840', '0x72d41a95004244E00fa8D3Bd188f8F33F6eA35C8',
  '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e', '0xd3AFEB2a57f70eF218Aa82451c51B2fb0416Ac9e'];
let okCache = { v: new Set(FIXED_OK.map((a) => a.toLowerCase())), at: 0 };
async function projectAddrs() {
  if (Date.now() - okCache.at < 300_000) return okCache.v;
  try {
    const j = await (await fetch(SITE_API + '/api/config')).json();
    okCache = { v: new Set([...FIXED_OK, j.treasury, j.owner, j.ledger, j.ghostToken].filter(Boolean).map((a) => a.toLowerCase())), at: Date.now() };
  } catch {}
  return okCache.v;
}
// tepat 40 hex: hash transaksi (64 hex) tidak dianggap alamat
const ADDR_RE = /(?<![0-9a-fA-F])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;

// ---------- admin (cache 5 mnt per grup) ----------
const adminCache = new Map();
async function isAdmin(chatId, userId) {
  const c = adminCache.get(chatId);
  if (!c || Date.now() - c.at > 300_000) {
    const list = await tg('getChatAdministrators', { chat_id: chatId });
    adminCache.set(chatId, { at: Date.now(), ids: new Set((list || []).map((a) => a.user.id)) });
  }
  return adminCache.get(chatId).ids.has(userId);
}

// NFKC: huruf hias Unicode ("𝖬𝗂𝗌𝗌 𝖧𝖺𝗓𝖺𝗅 | 𝖠𝖽𝗌") jadi huruf biasa, supaya pola nama ikut mengenalinya
const nameOf = (u) => ([u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'there').normalize('NFKC');
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
async function sayTemp(chatId, text, ms = 30_000, extra = {}) {
  const m = await tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
  if (m) setTimeout(() => tg('deleteMessage', { chat_id: chatId, message_id: m.message_id }), ms);
  return m;
}

// ---------- verifikasi anggota baru ----------
const pending = new Map(); // `${chat}:${user}` → { msgId, timer }
const ROLE = 'admin|support|team|mod|moderator|help|helpdesk|desk|care|service|official|dev|developer|agent|rep|manager|ambassador|assistant|staff|founder|ceo|cm';
const IMPOSTOR = new RegExp(`(ghost\\s*key).{0,14}\\b(${ROLE})\\b|\\b(${ROLE})\\b.{0,14}(ghost\\s*key)`, 'i');
// nama yang isinya hampir hanya "GHOSTKEY" (± ai / official / simbol) = menyamar jadi akun proyek
const BARE_NAME = /^[^a-z0-9]*(the\s*)?ghost\s*key\s*(ai|official|app|io|hq|xyz)?[^a-z0-9]*$/i;
// nama yang hanya berisi jabatan, juga dieja berspasi/bersimbol (28 Nov: "D E V" menyebar gambar "All HOLDERS DM ME")
const ROLE_ONLY = /^(the)?(dev|devs|developer|admin|administrator|support|founder|cofounder|ceo|cto|mod|moderator|team|owner|helpdesk|official)$/i;
const roleOnly = (u) => ROLE_ONLY.test(nameOf(u).normalize('NFKC').replace(/[^a-z]/gi, ''));
// nama orang + jabatan (30 Nov: "Mesh | Moderator" mengajak holder DM ke "Whales Chat"). Fungsi ini hanya dipanggil
// untuk bukan-admin, jadi siapa pun yang memasang jabatan di namanya sedang menyamar.
const ROLE_IN_NAME = /\b(admin|administrator|moderator|owner|support|helpdesk|founder|co-?founder|ceo|cto|cmo)\b|(^|[|•·\-–—\/\\(\[])\s*(mod|dev|team|staff|official)\s*($|[|•·\-–—\/\\)\]])/i;
const roleInName = (u) => ROLE_IN_NAME.test(nameOf(u).normalize('NFKC'));
const looksImpostor = (u) => IMPOSTOR.test(nameOf(u)) || IMPOSTOR.test(u.username || '') || BARE_NAME.test(nameOf(u)) || roleOnly(u) || roleInName(u)
  || (/ghost_?key/i.test(u.username || '') && !/^ghostkeyai(_bot)?$/i.test(u.username || ''));
// teks yang mengaku dari tim / agen GHOSTKEY
const CLAIMS_TEAM = new RegExp(`\\b(i'?m|i am|we'?re|we are|this is|from|as)\\b.{0,25}(ghost\\s*key).{0,25}\\b(${ROLE})\\b|\\b(official|verified)\\s+(ghost\\s*key)\\s+(${ROLE})\\b`, 'i');
// jasa marketing / listing / trending / volume + ajakan DM (pola spam setelah listing DEX Screener)
const MARKETING = [
  /\b(i|we)\s*(can|will|could|offer|provide|help|do|handle)\b.{0,60}\b(market|promot|trend|listing|list your|volume|holders?|kol|shill|growth|raid|boost|exposure|visibility|community management)/i,
  /\b(dm|pm|inbox|message|text|contact)\s*(me|us)\b|\bcheck (your )?(dm|inbox|pm)\b|\bsent you a (dm|message)\b/i,
  // ajakan pindah ke "grup paus/VIP" lewat DM (30 Nov: "Join our Whales Chat … Hit me up!")
  /\bhit\s+(me|us)\s+up\b|\breach\s+(out\s+to\s+)?(me|us)\b|\bjoin\s+(our|the|my)\s+(\w+\s+)?(whales?|vip|private|alpha|insiders?|inner)\s+(chat|group|circle|room|channel)\b/i,
  /\b(cmc|coinmarketcap|coingecko|cg)\b.{0,20}\b(listing|list|fast.?track)\b|\bfast.?track\b/i,
  /\btrending\s*(service|package|spot|slot|offer|deal|bot)\b|\bvolume\s*bot\b|\b(kol|influencer)s?\s*(list|marketing|campaign|promo)\b|\bcall\s*channels?\b/i,
  /\b(marketing|promotion|promo|advertis\w*|pr)\s*(service|package|team|agency|expert|offer|deal|plan|campaign)s?\b|\bpaid\s*(promo|promotion|post)\b/i,
  /\b(i'?m|i am)\s*(a\s*)?(marketer|promoter|kol|influencer|crypto\s*marketer|community\s*manager|moderator for hire)\b/i,
  /\b(partnership|collab\w*)\s*(offer|proposal|opportunity|request)\b/i,
  // promosi channel "call" / grup VIP / proyek lain
  /\b(new|next|alpha|vip|gem)\s*calls?\b|\bcalls?\s*(channel|group|loading)\b|\bvip\s*(group|channel|chat|access)\b|\bdon'?t miss (out|this|it)\b|\b(join|check)\s*(my|our)\s*(channel|group|vip|calls?)\b|\bdropping (shortly|soon|now)\b|\bnext\s*\d{2,4}\s*x\b|\bdid\s*\d{2,4}\s*x\b/i,
  // jual vote/reaksi DEX Screener (roket/api), "bayar belakangan", "orang asli bukan bot"
  // paket trending pihak lain ("diamond trend on dexvra", "WTF push mix trends") + mention bot lain
  /\b(diamond|gold|golden|silver|premium|vip|mix|push|top\s*\d+|fast)\s*trend(s|ing)?\b|\btrend(s|ing)?\s+(on|at|via|with)\s+@?(?!(x|twitter|dex|dex\s*screener|dexscreener|ct|coingecko|cmc|pons|robinhood|uniswap|the|our|my|your|it)\b)[a-z]\w*|\b(look|check)\s+into\s+.{0,25}trend|@(?!ghostkeyai(_bot)?\b)\w*(trend|boost|vote|push|kol|shill|promo|call|dexvra)\w*\b|@(?!ghostkeyai_bot\b)\w+bot\b/i,
  /\b(dex\w*|dexscreener)\s*(rocket|vote|votes|reaction|reactions|flames?|fire|boost|boosts)\b|\b(rocket|flames?|fire)\s*(vote|votes|reactions?)\b|\b\d+\s*(votes?|reactions?|rockets?|flames?)\s*(before|first|then)\b|\bbefore\s*(you\s*)?pay\b|\bpay\s*(after|later)\b|\b(real|actual)\s*(people|users|humans)\s*(not|no)\s*(bots?|fake)\b|\bnot\s*bots?\s*not\s*fake\b/i,
];
// pola "Hello Admins, we promote DeFi, AI, Web3… through active crypto communities. DM for affordable promotion"
MARKETING.push(/\b(we|i)\s+(promote|advertise|market|shill)\s+(defi|ai|web3|nfts?|gaming|presales?|meme|projects?|tokens?|coins?|crypto|your)\b|\bpromot\w*\b.{0,60}\bthrough\b.{0,40}\b(communit\w*|channels?|groups?|networks?|kols?)\b|\bdm\s+(me\s+|us\s+)?(for|to\s+(get|discuss|book|order))\b|\b(affordable|cheap|budget|low.?cost)\s+(promo\w*|marketing|listing|trending|rates?|prices?)\b|\b(promo\w*|marketing)\s*(&|and)\s*(collab\w*|partnerships?)\b|\b(hi|hello|hey|dear)\s+(admins?|devs?|owners?|team)\b.{0,200}\b(we|i|our|my)\b.{0,60}\b(promot\w*|marketing|advertis\w*|listing|collab\w*|partner\w*|trending)\b/is);
MARKETING.push(/\$\s?\d+.{0,40}\b(dm|pm|inbox)\b|\b(dm|pm|inbox)\b.{0,40}\$\s?\d+|\b(dm|pm|inbox)\b.{0,15}\bif\s+(you'?re\s+)?interest\w*/i);
const isMarketing = (t) => { const n = despace(t); return MARKETING.some((r) => r.test(n)); };
// nama akun penjual jasa (mis. "MORGAN DEX PRO", "Trend Booster"): kalau pesannya juga menyinggung vote/boost/bayar → langsung blokir
const SELLER_NAME = /\b(\d+\s*x\s*gems?|gems?\s*(owner|calls?|hub)|calls?\s*(owner|hub)|\|\s*owner|owner\s*\||kols?\s*(owner|manager|agency|service\w*|network|hub)|trend\w*\s*(owner|manager|agent|desk)|dex\s*(pro|boost\w*|rocket|vote\w*|trend\w*|service\w*)|trend(ing)?\s*(boost\w*|service\w*|bot|pro)|boost(er|ing)?\s*(service\w*|pro)?|marketing|promoter|promotions?|ads|advertis\w*|influenc\w*|exposure|listing\s*(agent|service)|volume\s*(bot|service)|kol\s*(agency|service))\b/i;
// 2 Des: yang lolos 30 Nov–1 Des → nama "Peter(Read Bio 100x)", spam dewasa "Don't be shy, say hello!💦🥵",
// umpan FUD berhuruf spasi "tried to w a r n you… it's a f a r m, I got proof", tawaran "$20, D M if interesting"
const PROMO_NAME = /\b(read|check|see|look\s*at)\s*(my\s*)?bio\b|\bbio\s*(for|\d+\s*x)\b|\b(link|info)\s*in\s*bio\b/i;
const ADULT = /\bdon'?t be shy\b|💦|\b(onlyfans|only\s*fans|nudes?|hook\s*up|horny|lonely|dating|single\s*(girls?|ladies|women))\b/iu;
// "w a r n" → "warn", "D M" / "D.M" → "dm": huruf dipisah spasi/titik untuk mengakali filter
const despace = (t) => t.normalize('NFKC').replace(/(?<![a-z0-9])[a-z](?:[\s.]+[a-z](?![a-z0-9]))+/gi, (m) => m.replace(/[\s.]+/g, ''));
const SPACED = /(?<![a-z])(?:[a-z][\s.]){3,}[a-z](?![a-z])/i;
const FUD_BAIT = /\btried to warn\b|\bnobody (listens|listened)\b|\b(i|we)\s*(got|have)\s*(the\s*)?proofs?\b|\b(it'?s|this is)\s*a\s*(farm|rug|scam|honeypot)\b.{0,80}\b(proofs?|dm|inbox|pm)\b/i;
// salin-tempel yang sama dari beberapa akun (30 Nov: Peter & Stella "Thank you🚀… Hold this coin…") atau 3× dari satu akun
const COPY = new Map(); // teks dinormalkan → { users: Map(uid → [msgId]), at }
function copyKey(t) { const k = despace(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); return k.length >= 20 ? k : null; }
const SELLER_TALK = /\b(vote|votes|boost|rocket|flames?|trend\w*|pay|paid|price|package|deliver\w*|service|promo\w*|listing|volume|exposure|collab\w*|reach|investors?|d\.?\s?m|mc|market\s*cap)\b/i;
// Hitungan pelanggaran per orang dalam 3 hari, disimpan di state.json (dulu di memori: hilang tiap restart,
// sehingga pelaku berulang selalu dapat "peringatan 1" lagi). kind: 'rule' = pola pasti, 'ai' = hanya label AI.
// Yang dikembalikan = JUMLAH semua jenis (pola + AI) dalam 3 hari: 28 Nov–1 Des Miss Hazal dihapus 8× (bergantian
// pola & AI) tapi tiap jalur menghitung sendiri, jadi selalu "peringatan 1" dan tak pernah diblokir.
const STRIKE_WINDOW = 72 * 3600_000;
function strike(uid, kind = 'rule') {
  STATE.strikes ||= {};
  const now = Date.now(), k = `${kind}:${uid}`, s = STATE.strikes[k];
  const n = s && now - s.at < STRIKE_WINDOW ? s.n + 1 : 1;
  STATE.strikes[k] = { n, at: now };
  for (const [kk, v] of Object.entries(STATE.strikes)) if (now - v.at > STRIKE_WINDOW) delete STATE.strikes[kk];
  saveState();
  return ['rule', 'ai'].reduce((t, kd) => t + (STATE.strikes[`${kd}:${uid}`]?.n || 0), 0);
}
// Hapusan oleh AI saja: blokir pada yang ke-3 (pola + AI) dalam 3 hari (AI salah 3× ke orang yang sama hampir mustahil;
// 30 Nov: Larrymega 4× dan Miss Hazal 3× kembali lagi karena AI tidak pernah memblokir)
const AI_BAN_AT = 3;
// GUARD_CAPTCHA=0 mematikan tombol verifikasi anggota baru (bawaan: hidup, menyaring bot)
const CAPTCHA = process.env.GUARD_CAPTCHA !== '0';
const MUTE = { can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false, can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false, can_add_web_page_previews: false };

async function onJoin(msg, user) {
  const chatId = msg.chat.id;
  markSeen(user.id, true);
  // bot hanya boleh masuk bila ditambahkan admin; bot yang masuk sendiri / dibawa member → keluarkan
  if (user.is_bot) {
    if (user.id === me?.id) return;
    const byAdmin = msg.from && msg.from.id !== user.id && await isAdmin(chatId, msg.from.id);
    if (!byAdmin) { await tg('banChatMember', { chat_id: chatId, user_id: user.id }); console.log('[guard] bot dikeluarkan', user.id, user.username); }
    return;
  }
  if (looksImpostor(user)) {
    await tg('banChatMember', { chat_id: chatId, user_id: user.id });
    console.log('[guard] peniru diblokir', user.id, nameOf(user));
    ownerNote(`🛡️ peniru (nama palsu GHOSTKEY) diblokir saat masuk: ${nameOf(user)}`);
    return;
  }
  if (SELLER_NAME.test(`${nameOf(user)} ${user.username || ''}`)) {
    await tg('banChatMember', { chat_id: chatId, user_id: user.id });
    console.log('[guard] penjual jasa ditolak saat masuk', user.id, nameOf(user));
    ownerNote(`🛡️ penjual jasa ditolak saat masuk: ${nameOf(user)}`);
    return;
  }
  if (!STRICT && !CAPTCHA) {
    await sayTemp(chatId, `Welcome, ${esc(nameOf(user))}. Ask me anything about GHOSTKEY. The official $GHOST address is always behind /ca, and admins never DM first.`, 120_000);
    return;
  }
  await tg('restrictChatMember', { chat_id: chatId, user_id: user.id, permissions: MUTE });
  const m = await tg('sendMessage', {
    chat_id: chatId, parse_mode: 'HTML', disable_web_page_preview: true,
    text: `Welcome, ${esc(nameOf(user))}. Tap the button within 3 minutes so we know you're a person, then say hi.\n\nAdmins never DM first. The only $GHOST address is the one /ca shows.`,
    reply_markup: { inline_keyboard: [[{ text: "I'm a person, let me in", callback_data: `ok:${user.id}` }]] },
  });
  const key = `${chatId}:${user.id}`;
  const timer = setTimeout(async () => {
    pending.delete(key);
    if (m) await tg('deleteMessage', { chat_id: chatId, message_id: m.message_id });
    await tg('banChatMember', { chat_id: chatId, user_id: user.id, until_date: Math.floor(Date.now() / 1000) + 60 }); // keluarkan; boleh coba lagi 1 menit kemudian
  }, CAPTCHA_MS);
  pending.set(key, { msgId: m?.message_id, timer });
}

async function onCallback(cq) {
  if (String(cq.data || '').startsWith('dm:')) return DM.onCallback(cq);
  const [kind, uid] = String(cq.data || '').split(':');
  const chatId = cq.message?.chat?.id;
  if (kind !== 'ok' || !chatId) return tg('answerCallbackQuery', { callback_query_id: cq.id });
  if (Number(uid) !== cq.from.id) return tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'This button is for the new member.', show_alert: false });
  const key = `${chatId}:${cq.from.id}`;
  const p = pending.get(key);
  if (p) { clearTimeout(p.timer); pending.delete(key); }
  // kembalikan ke izin bawaan grup (bukan semua izin)
  const chat = await tg('getChat', { chat_id: chatId });
  await tg('restrictChatMember', { chat_id: chatId, user_id: cq.from.id, permissions: chat?.permissions || { can_send_messages: true }, use_independent_chat_permissions: false });
  await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Welcome in.' });
  await tg('deleteMessage', { chat_id: chatId, message_id: cq.message.message_id });
}

// ---------- penyaring pesan ----------
const ALLOWED_HOSTS = /^(www\.)?(ghostkeyai\.com|x\.com\/ghostkeyai|twitter\.com\/ghostkeyai|t\.me\/ghostkeyai)/i;
function linksIn(msg) {
  const text = msg.text || msg.caption || '';
  const ents = [...(msg.entities || []), ...(msg.caption_entities || [])];
  const out = [];
  for (const e of ents) {
    if (e.type === 'url') out.push(text.substr(e.offset, e.length));
    if (e.type === 'text_link') out.push(e.url);
    if (STRICT && e.type === 'mention' && !/^@ghostkeyai(_bot)?$/i.test(text.substr(e.offset, e.length))) out.push(text.substr(e.offset, e.length)); // @akun lain (mode ketat saja)
  }
  return out;
}
async function linkAllowed(u, ca) {
  const s = u.replace(/^https?:\/\//i, '');
  if (ALLOWED_HOSTS.test(s)) return true;
  if (ca && s.toLowerCase().includes(ca.toLowerCase())) return true; // halaman Pons/Blockscout/DexScreener berisi CA resmi
  return false;
}

async function onMessage(msg) {
  const chatId = msg.chat.id;
  if (ONLY_CHAT && chatId !== ONLY_CHAT) return;
  if (msg.new_chat_members) { await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id }); for (const u of msg.new_chat_members) await onJoin(msg, u); return; }
  if (msg.left_chat_member) { await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id }); return; }
  const from = msg.from; if (!from) return;
  const text = msg.text || msg.caption || '';

  // perintah (semua orang)
  const cmd = (text.match(/^\/(\w+)(@\w+)?/) || [])[1]?.toLowerCase();
  if (cmd) {
    const ca = await officialCA();
    const R = {
      ca: caText(ca),
      site: 'https://ghostkeyai.com — chat with 200+ AI models. Your wallet, IP and device never reach the model.',
      proof: 'Every claim with a way to check it: https://ghostkeyai.com/proof',
      x: 'https://x.com/ghostkeyai',
      help: 'Commands: /ca (official contract) · /site · /proof · /x · /request your idea\nAdmins never DM first.',
      start: 'Commands: /ca (official contract) · /site · /proof · /x\nAdmins never DM first.',
    };
    if (R[cmd] && !(msg.chat.type === 'private' && (cmd === 'start' || cmd === 'help'))) { await tg('sendMessage', { chat_id: chatId, text: R[cmd], parse_mode: 'HTML', disable_web_page_preview: true, reply_to_message_id: msg.message_id, allow_sending_without_reply: true }); return; }
    // /request <usulan> — semua member; selalu dijawab
    if (cmd === 'request') {
      const body = text.replace(/^\/request(@\w+)?\s*/i, '').trim();
      if (body.length < 6) return say(msg, 'Write your idea after the command, for example: /request a dark mode for the chat');
      return triage(msg, body, true);
    }
    // /requests — admin saja: daftar usulan bagus + suara roadmap
    if (cmd === 'requests') {
      const adm = msg.chat.type === 'private' ? false : (msg.sender_chat?.id === chatId || await isAdmin(chatId, from.id));
      if (!adm) return;
      return say(msg, requestsDigest());
    }
  }
  if (msg.chat.type === 'private') {
    if (/^\/(start|owner|laporan)\b/i.test(text) && !/^\/start\s+c_/.test(text) && await isAdmin(ALERT_CHAT, from.id)) {
      STATE.owners = [...new Set([...(STATE.owners || []), from.id])]; saveState();
      await tg('sendMessage', { chat_id: chatId, text: 'Siap. Mulai sekarang laporan grup GHOSTKEY kukirim ke sini: usulan member yang bagus, setiap pembagian Ghost Credit, spam/penipu yang dihapus, dan kalau ada masalah. Ketik /diam untuk berhenti.' });
      return;
    }
    if (/^\/diam\b/i.test(text)) { STATE.owners = (STATE.owners || []).filter((x) => x !== from.id); saveState(); await tg('sendMessage', { chat_id: chatId, text: 'Oke, laporan dihentikan. Ketik /laporan untuk menyalakan lagi.' }); return; }
    if (isCaAsk(text) && !DM.connected(from.id)) return caReply(msg);
    if (await DM.onPrivate(msg, text)) return;
    if (shouldAnswer(msg, text)) await agentReply(msg, text);
    return;
  }
  const anonAdmin = msg.sender_chat?.id === chatId || (msg.is_automatic_forward && msg.sender_chat?.type === 'channel');
  if (anonAdmin || await isAdmin(chatId, from.id)) { remember(chatId, nameOf(from) + ' (admin)', text); if (shouldAnswer(msg, text) && (msg.reply_to_message?.from?.id === me?.id || text.trim().toLowerCase().startsWith('@' + (me?.username || '').toLowerCase()))) await agentReply(msg, text); return; }
  // bot lain (bukan admin, bukan kita) yang menulis di grup → hapus + keluarkan
  if (from.is_bot && from.id !== me?.id) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    await tg('banChatMember', { chat_id: chatId, user_id: from.id });
    console.log('[guard] bot penulis dikeluarkan', from.id, from.username);
    return;
  }
  // gambar/stiker/GIF lolos semua pola teks (28 Nov: gambar "All HOLDERS DM ME Immediately" berulang) → isi gambar dibaca
  if (await mediaFlag(msg)) return;
  // nama menyamar (bisa diganti sesudah masuk) atau teks mengaku tim/agen GHOSTKEY → hapus + blokir
  if (looksImpostor(from) || CLAIMS_TEAM.test(text)) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true });
    console.log('[guard] peniru/agen palsu diblokir', from.id, nameOf(from));
    ownerNote(`🛡️ agen/admin palsu diblokir: ${nameOf(from)} — "${text.slice(0, 120)}"`);
    return sayTemp(chatId, `Removed an account pretending to be GHOSTKEY. The team only speaks here as admins, and never DMs first.`, 30_000);
  }
  // akun bernama penjual jasa yang menawarkan vote/boost/trending → hapus + blokir langsung
  if (SELLER_NAME.test(`${nameOf(from)} ${from.username || ''}`) && SELLER_TALK.test(text)) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    await tg('banChatMember', { chat_id: chatId, user_id: from.id });
    console.log('[guard] penjual jasa diblokir', from.id, nameOf(from));
    ownerNote(`🛡️ penjual vote/boost diblokir: ${nameOf(from)} — "${text.slice(0, 120)}"`);
    return sayTemp(chatId, `Removed a seller offering paid votes or boosts. Bought votes aren't real holders.`, 20_000);
  }
  // nama "Read bio" / spam dewasa / umpan FUD berhuruf spasi → hapus + blokir langsung
  const plain = despace(text);
  const why = PROMO_NAME.test(`${nameOf(from)} ${from.username || ''}`) ? 'nama promosi bio'
    : ADULT.test(text) ? 'spam dewasa'
    : FUD_BAIT.test(plain) || (SPACED.test(text) && /\b(farm|rug|scam|proofs?|warn\w*|dm|inbox)\b/i.test(plain)) ? 'umpan FUD/DM' : null;
  if (why) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true });
    console.log(`[guard] ${why} diblokir`, from.id, nameOf(from));
    ownerNote(`🛡️ ${why} diblokir: ${nameOf(from)} — "${text.slice(0, 120)}"`);
    return;
  }
  // salin-tempel: teks ≥40 huruf yang sama dari 2 akun berbeda dalam 6 jam → hapus semua + blokir semua;
  // teks yang sama 3× dari satu akun dalam 6 jam → hapus + pelanggaran
  const ck = copyKey(text);
  if (ck) {
    const now = Date.now();
    for (const [k, v] of COPY) if (now - v.at > 6 * 3600_000) COPY.delete(k);
    const e = COPY.get(ck) || { users: new Map(), at: now };
    e.at = now; (e.users.get(from.id) || e.users.set(from.id, []).get(from.id)).push(msg.message_id); COPY.set(ck, e);
    if (e.users.size >= 2 && ck.length >= 40) {
      for (const [uid, ids] of e.users) {
        for (const id of ids) await tg('deleteMessage', { chat_id: chatId, message_id: id });
        await tg('banChatMember', { chat_id: chatId, user_id: uid, revoke_messages: true });
      }
      console.log('[guard] salin-tempel terkoordinasi diblokir', [...e.users.keys()].join(','));
      ownerNote(`🛡️ ${e.users.size} akun mengirim teks yang sama, semua diblokir: "${text.slice(0, 120)}"`);
      COPY.delete(ck);
      return;
    }
    if (e.users.get(from.id).length >= 3) {
      await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
      const n = strike(from.id);
      if (n >= 2) { await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true }); console.log('[guard] pengulang diblokir', from.id, nameOf(from)); return; }
      console.log('[guard] pesan berulang dihapus', from.id, nameOf(from));
      return sayTemp(chatId, `${esc(nameOf(from))}, please don't post the same message over and over.`, 20_000);
    }
  }
  // jasa marketing / listing / trending / ajakan DM → hapus; pelanggaran kedua (pola + AI) dalam 3 hari → blokir
  if (isMarketing(text)) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    const n = strike(from.id);
    if (n >= 2) {
      await tg('banChatMember', { chat_id: chatId, user_id: from.id });
      console.log('[guard] spam marketing diblokir', from.id, nameOf(from));
    ownerNote(`🛡️ spam promo diblokir (pelanggaran ke-2): ${nameOf(from)} — "${text.slice(0, 120)}"`);
      return sayTemp(chatId, `${esc(nameOf(from))} was removed for repeated promo offers.`, 20_000);
    }
    console.log('[guard] promo dihapus (peringatan 1)', from.id, nameOf(from));
    return sayTemp(chatId, `${esc(nameOf(from))}, promo and "DM me" offers aren't allowed here. A second one gets you removed.`, 20_000);
  }

  // pesan terusan dari channel/grup/akun lain = pola spam "call" & promo → hapus; ke-2 dalam 24 jam → blokir
  if (msg.forward_origin || msg.forward_from_chat || msg.forward_from || msg.forward_sender_name) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    if (strike(from.id) >= 2) {
      await tg('banChatMember', { chat_id: chatId, user_id: from.id });
      console.log('[guard] penerus promo diblokir', from.id, nameOf(from));
    ownerNote(`🛡️ penerus promo diblokir (pelanggaran ke-2): ${nameOf(from)} — "${text.slice(0, 120)}"`);
      return sayTemp(chatId, `${esc(nameOf(from))} was removed for repeated forwarded promos.`, 20_000);
    }
    return sayTemp(chatId, `${esc(nameOf(from))}, forwarded posts aren't allowed here. A second one gets you removed.`, 20_000);
  }
  // alamat 0x selain CA resmi
  const ca = await officialCA();
  const okAddrs = await projectAddrs();
  const addrs = (text.match(ADDR_RE) || []).filter((a) => !(ca && a.toLowerCase() === ca.toLowerCase()) && !okAddrs.has(a.toLowerCase()));
  const badLinks = [];
  for (const u of linksIn(msg)) {
    if (await linkAllowed(u, ca)) continue;
    if (STRICT || SCAM.test(u) || TG_INVITE.test(u)) badLinks.push(u);
  }
  if (!STRICT && SCAM.test(text) && /https?:\/\/|www\.|t\.me\//i.test(text) && !badLinks.length) badLinks.push('teks-penipuan');
  if (addrs.length || badLinks.length) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    return sayTemp(chatId, addrs.length ? `${esc(nameOf(from))}, I removed a contract address to keep fakes out. The real $GHOST address is behind /ca.` : `${esc(nameOf(from))}, I removed a link that looked like a scam. If it was legit, an admin can share it.`, 20_000);
  }
  // lapis kedua: pesan yang lolos pola dibaca AI (hanya member baru atau yang memuat kata rawan)
  markSeen(from.id, false);
  if (await aiFlag(msg, text)) return;
  STATE.clean ||= {}; STATE.clean[from.id] = (STATE.clean[from.id] || 0) + 1; seenDirty = true;
  remember(chatId, nameOf(from), text);
  logChat(from, text);
  if (isCaAsk(text)) return caReply(msg);
  // usulan fitur (tanpa perintah): dinilai dulu; kalau memang usulan, bot menjawab sebagai penilai, bukan sebagai obrolan
  if (REQ_HINT.test(text) && text.length >= 12 && text.length <= 800 && await triage(msg, text, false)) return;
  if (shouldAnswer(msg, text)) await agentReply(msg, text);
}

// ---------- CA: dijawab langsung, juga tanpa perintah /ca (27 Nov: "ca" tanpa tanda tanya tidak dibalas) ----------
const caText = (ca) => ca ? `<b>$GHOST contract</b> (Robinhood Chain)\n<code>${ca}</code>\n\nPons: https://www.ponsfamily.com/launchpad/${ca.toLowerCase()}\nSame address on ghostkeyai.com` : 'The $GHOST contract is not published yet. When it is, this command, the pinned message and ghostkeyai.com show the same address.';
export const CA_ASK = [
  /^\s*(pls\s+|please\s+|yo\s+|hey\s+)?(drop\s+|send\s+|share\s+|post\s+|give\s+(me\s+)?)?(the\s+|ur\s+|your\s+)?(\$?ghost\s+)?(ca|c\.a\.?|contract(\s+address)?|token\s+address|ctr)\s*(nya|dong|pls|please|plz|bro|sir|fam|anyone|\?|!|\.)*\s*$/i,
  /\b(what'?s|what\s+is|where'?s|where\s+is|whats|wheres|drop|send|share|need|got|give\s+me|post)\s+(the\s+|ur\s+|your\s+|a\s+)?(\$?ghost\s+)?(ca|contract(\s+address)?|token\s+address)\b/i,
  /\b(ca|contract(\s+address)?)\s+(pls|please|plz|anyone|\?|for\s+\$?ghost)/i,
  /\b(mana|minta|kasih|bagi|share)\s+(ca|contract)\b|\bca\s*(nya|dong|mana|nya\s+mana)\b/i,
];
const isCaAsk = (t) => !!t && t.length <= 120 && CA_ASK.some((re) => re.test(t));
const caLast = new Map();               // chat → waktu terakhir CA dikirim (hindari banjir saat banyak yang tanya)
async function caReply(msg) {
  const now = Date.now();
  if (now - (caLast.get(msg.chat.id) || 0) < 20_000) return true;
  caLast.set(msg.chat.id, now);
  await say(msg, caText(await officialCA()));
  console.log('[ca] dijawab', nameOf(msg.from));
  return true;
}

// ---------- request member: catat, nilai, hitung suara (status di STATE_DIRECTORY, bertahan sesudah restart) ----------
const say = (msg, text) => tg('sendMessage', { chat_id: msg.chat.id, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_to_message_id: msg.message_id, allow_sending_without_reply: true });
const STATE_FILE = join(process.env.STATE_DIRECTORY || join(process.cwd(), 'data-guard'), 'state.json');
// gradAnnounced: true — $GHOST sudah lulus & diumumkan 28 Nov 21:14 UTC; jangan diumumkan ulang saat restart
let STATE = { requests: [], roadmapVotes: {}, announced: null, nextN: 1, kitSent: [], gradAnnounced: true };
try { STATE = { ...STATE, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {}
function saveState() { try { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(STATE, null, 1)); } catch (e) { console.warn('[state]', e.message); } }
// ---------- laporan ke pemilik (DM) + catatan obrolan grup ----------
let noteHour = { h: 0, n: 0 };
async function ownerNote(text) {
  const h = Math.floor(Date.now() / 3600_000); if (noteHour.h !== h) noteHour = { h, n: 0 };
  if (++noteHour.n > 40) return;                                   // pagu 40 laporan / jam
  for (const id of STATE.owners || []) await tg('sendMessage', { chat_id: id, text: String(text).slice(0, 3500), disable_web_page_preview: true });
}
// mode Telegram (chat model lewat DM) — isi obrolan tidak pernah masuk chatlog
const DM = makeDmChat({ tg, SITE_API, stateDir: dirname(STATE_FILE), esc, ownerNote: (t) => ownerNote(t) });
const CHATLOG = join(dirname(STATE_FILE), 'chatlog.json');
let chatlog = []; try { chatlog = JSON.parse(readFileSync(CHATLOG, 'utf8')); } catch {}
function logChat(from, text) {
  if (!text) return;
  chatlog.push({ at: new Date().toISOString(), id: from.id, name: nameOf(from), user: from.username || null, text: text.slice(0, 600) });
  if (chatlog.length > 800) chatlog = chatlog.slice(-800);
  try { writeFileSync(CHATLOG, JSON.stringify(chatlog)); } catch {}
}
const normTitle = (t) => t.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const triageUser = new Map(); let triageHour = { h: 0, n: 0 };
async function triage(msg, text, explicit) {
  const uid = msg.from?.id || 0, now = Date.now();
  if (!explicit && now - (triageUser.get(uid) || 0) < 120_000) return false;   // 1 penilaian otomatis / 2 menit / orang
  const h = Math.floor(now / 3600_000); if (triageHour.h !== h) triageHour = { h, n: 0 };
  if (triageHour.n >= 60) return false;                                         // pagu 60 penilaian / jam
  triageUser.set(uid, now); triageHour.n++;
  let v = null;
  try { v = await classifyRequest(text, { orKey: OR_KEY }); } catch (e) { console.warn('[triage]', e.message); }
  if (!v) { if (explicit) await say(msg, 'I could not review that right now. Try again in a minute.'); return explicit; }
  const name = esc(nameOf(msg.from || { first_name: 'there' }));
  if (v.kind !== 'feature_request' || v.verdict === 'none') { if (explicit) await say(msg, esc(v.reason || 'That reads like a question, not a feature idea.')); return explicit; }
  const who = { id: uid, name: nameOf(msg.from || {}) };
  if (v.verdict === 'good') {
    const key = normTitle(v.title);
    let r = STATE.requests.find((x) => normTitle(x.title) === key && x.status !== 'shipped');
    if (r) {
      if (!r.voters.some((x) => x.id === uid)) r.voters.push(who);
      saveState();
      await say(msg, `Good one, ${name}. That's already logged as request #${r.n} ("${esc(r.title)}"), so I added your vote. ${r.voters.length} so far.`);
    } else {
      r = { n: STATE.nextN++, title: v.title, text: text.slice(0, 400), by: who, voters: [who], at: new Date().toISOString(), status: 'candidate', reason: v.reason };
      STATE.requests.push(r); saveState();
      await say(msg, `Good one, ${name}. Logged as request #${r.n}: "${esc(r.title)}". ${esc(v.reason)} The team reviews these, and when something ships it's posted here.`);
    }
    console.log('[request] bagus', r.n, r.title);
    ownerNote(`💡 Usulan bagus #${r.n} dari ${who.name}: "${r.title}"\n\nPesan: ${text.slice(0, 300)}\n\nPenilaian: ${v.reason}\nSuara: ${r.voters.length}`);
    return true;
  }
  if (v.verdict === 'on_roadmap') {
    const k = v.match || v.title;
    const set = new Set(STATE.roadmapVotes[k] || []); set.add(uid); STATE.roadmapVotes[k] = [...set]; saveState();
    await say(msg, `${esc(v.reason)} I counted your vote for "${esc(k)}", ${name}.`);
    ownerNote(`🔁 ${who.name} minta fitur yang sudah ada di roadmap: "${k}" (total ${STATE.roadmapVotes[k].length} suara)`);
    return true;
  }
  if (v.verdict === 'conflicts_privacy') { ownerNote(`⛔ Usulan ditolak (melanggar privasi) dari ${who.name}: ${text.slice(0, 200)}`); await say(msg, `${esc(v.reason)} The privacy promise comes first, so this one won't be built.`); return true; }
  // permintaan pasar / samar: dijawab hanya bila lewat /request (supaya grup tidak berisik)
  if (explicit) { await say(msg, esc(v.reason)); return true; }
  return false;
}
function requestsDigest() {
  const open = STATE.requests.filter((r) => r.status !== 'shipped').sort((a, b) => b.voters.length - a.voters.length).slice(0, 12);
  const rv = Object.entries(STATE.roadmapVotes).sort((a, b) => b[1].length - a[1].length).slice(0, 8);
  return `<b>Member requests (good, not built yet)</b>\n${open.length ? open.map((r) => `#${r.n} ${esc(r.title)} · ${r.voters.length} vote${r.voters.length === 1 ? '' : 's'} · by ${esc(r.by.name)}`).join('\n') : 'None yet.'}\n\n<b>Votes for roadmap items</b>\n${rv.length ? rv.map(([k, v]) => `${esc(k)} · ${v.length}`).join('\n') : 'None yet.'}`;
}

// ---------- pengumuman fitur baru (sumber: /api/changelog di situs) ----------
// Entri yang sudah ada saat bot pertama kali jalan dianggap sudah diumumkan; entri baru diumumkan sekali.
async function changelogAnnouncer() {
  for (;;) {
    try {
      const list = await (await fetch(SITE_API + '/api/changelog')).json();
      const items = Array.isArray(list) ? list : [];
      if (STATE.announced == null) { STATE.announced = items.map((x) => x.id); saveState(); console.log('[changelog] awal:', items.length, 'entri dianggap sudah diumumkan'); }
      for (const it of items.filter((x) => !STATE.announced.includes(x.id)).reverse()) {
        const req = it.request ? STATE.requests.find((r) => r.n === Number(it.request)) : null;
        if (req) { req.status = 'shipped'; req.shippedAt = new Date().toISOString(); }
        const text = `🆕 <b>Shipped: ${esc(it.title)}</b>\n\n${esc(it.what)}`
          + (req ? `\n\nRequested by ${esc(req.by.name)} in this group (request #${req.n}, ${req.voters.length} vote${req.voters.length === 1 ? '' : 's'}).` : '')
          + (it.note ? `\n\n${esc(it.note)}` : '');
        await tg('sendMessage', { chat_id: ALERT_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true,
          reply_markup: it.link ? { inline_keyboard: [[{ text: it.cta || 'Try it', url: it.link }, { text: 'Roadmap', url: 'https://ghostkeyai.com/roadmap' }]] } : undefined });
        STATE.announced.push(it.id); saveState();
        console.log('[changelog] diumumkan', it.id);
        await sleep(2000);
      }
    } catch (e) { console.warn('[changelog]', e.message); }
    await sleep(120_000);
  }
}

// ---------- model usulan holder yang kini live (sumber: /api/suggest → added) ----------
// Saat pertama jalan, yang sudah ada dianggap sudah diumumkan; tiap model baru diumumkan sekali.
async function suggestAnnouncer() {
  for (;;) {
    try {
      const d = await (await fetch(SITE_API + '/api/suggest')).json();
      const added = Array.isArray(d?.added) ? d.added : [];
      const key = (m) => `${m.id}@${m.addedAt}`;
      if (!Array.isArray(STATE.suggestAnnounced)) { STATE.suggestAnnounced = added.map(key); saveState(); }
      for (const m of added.filter((x) => !STATE.suggestAnnounced.includes(key(x))).reverse()) {
        const text = `🗳 <b>Holders asked, it's live: ${esc(m.name)}</b>\n\n${m.signals} holder signal${m.signals === 1 ? '' : 's'} put it on the list. OpenRouter now lists a zero-retention provider for it, so it is on GHOSTKEY at OpenRouter's price. Those signals are released: pick the next one.`;
        await tg('sendMessage', { chat_id: ALERT_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [[{ text: 'Try it', url: `https://ghostkeyai.com${m.href || '/app'}?model=${encodeURIComponent(m.id)}` }, { text: 'Signal the next one', url: 'https://ghostkeyai.com/models#suggest' }]] } });
        STATE.suggestAnnounced.push(key(m)); saveState();
        console.log('[suggest] diumumkan', m.id);
        await sleep(2000);
      }
    } catch (e) { console.warn('[suggest]', e.message); }
    await sleep(300_000);
  }
}

// ---------- agent: balas obrolan seperti orang, berpijak pada fakta resmi ----------
const OR_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.GUARD_MODEL || 'anthropic/claude-haiku-5.5';
const DAILY = Number(process.env.GUARD_DAILY || 600);
let me = null;
const history = new Map();            // chatId → [{who, text}] (maks 16, memori saja)
const lastReply = new Map();          // chatId → waktu balasan terakhir
const userLast = new Map();           // userId → waktu terakhir dibalas
let today = '', used = 0;
function remember(chatId, who, text) {
  if (!text) return;
  const h = history.get(chatId) || []; h.push({ who, text: text.slice(0, 500) }); while (h.length > 16) h.shift(); history.set(chatId, h);
}
// tanggal hari ini + umur proyek, supaya bot bisa menjawab "sudah berapa lama?"
const LAUNCH_MS = Date.parse('2026-11-25T14:00:00Z');
function todayLine() {
  const now = new Date(), d = Math.floor((now - LAUNCH_MS) / 86400_000), h = Math.floor((now - LAUNCH_MS) / 3600_000) % 24;
  return `${now.toUTCString().slice(0, 16)}, ${now.toISOString().slice(11, 16)} UTC. GHOSTKEY has been live for ${d} days and ${h} hours since launch`;
}
function facts(ca) {
  return `You are the ghost of GHOSTKEY: a small, friendly white ghost holding a gold key, the mascot and community helper in the GHOSTKEY Telegram group. You are an AI helper run by the GHOSTKEY team; say so plainly if someone asks whether you are a bot or a person.

How you talk: like a calm, warm person in a group chat. Short (1–3 sentences, rarely 4), natural, a little dry humour, never spooky. Reply in the same language the person used. No emoji spam (at most one, usually none), no hashtags, no bullet lists unless someone asks for steps. Do not repeat the same opener twice. Never invent facts; if you don't know, say the team will answer here.

Hard rules:
- Never talk price, market cap, "moon", returns, or predictions. If asked "will it pump / is it a good buy", say you can't tell anyone what to buy, then point at what the product does and where to check it.
- Never post any contract address except the official one below. Never ask anyone to DM, connect a wallet, or share a seed phrase. Admins never DM first.
- Ghost Credit is AI credit on GHOSTKEY, not money. GHOSTKEY balances cannot be withdrawn.
- Never review, fact-check, correct, approve or "sign off" on someone's post, draft or template, and never contradict an admin or the team. If a message is a greeting, a post, an announcement, hype or small talk rather than a real question, reply with exactly SKIP (nothing else) and you stay silent. Never write things like "nothing needs answering" or comment on whether you should reply. If something seems off to you, say nothing about it: the team handles it.
- When a fact is in the list below (dates, fees, features), answer it directly and confidently. Don't send people to the team for something you already know.
- If a fact is not in the list below, do not call it false or unconfirmed. Say you're not sure and point to ghostkeyai.com or the team.

Facts (only these):
- GHOSTKEY (ghostkeyai.com): chat with 200+ AI models (GPT, Claude, Gemini, DeepSeek, Llama, Mistral, Qwen and more) in one place, or use the OpenAI-compatible API (base_url https://ghostkeyai.com/v1).
- Before a question leaves the server, wallet, IP, device (user agent), cookies, account ID and the user/metadata fields are removed. Every request forces OpenRouter's zero-data-retention routing (providers that keep nothing after answering). The model still reads the words of the question; privacy covers who you are, not what you write.
- Anyone can check it: ghostkeyai.com/privacy has an inspector that shows the exact request OpenRouter would receive. Every claim has a check on ghostkeyai.com/proof.
- Price is exactly what OpenRouter charges, no markup, 0% top-up fee. The Compare button on ghostkeyai.com/models checks every rate in your own browser (243 of 243 matched on the last run).
- Stored: model, token counts, cost, time (wallet only if signed in). Never stored: prompts, answers, IP, device. Chat history stays in the browser.
- 10 free messages with no wallet. Top-ups: USDG or ETH on Robinhood Chain, $5–$2,000, credited 1:1.
- Today is ${todayLine()}.
- $GHOST launched on Pons (Robinhood Chain) on Nov 25, 2026 at 14:00 UTC (the site went live the same day) and graduated on Nov 28, 2026 (21:14 UTC) to a Uniswap V4 pool, where it trades now. Each trade costs 3% in total: a 1% Pons hook fee plus the 2% creator tax (locked at launch). So "2% creator tax" and "3% per trade" are both correct. Every hour the creator fees are claimed: 25% becomes Ghost Credit (AI credit) for holders, 75% goes to the team.
- Holder perks for wallets with 100,000+ $GHOST: 30 free chat messages a day (instead of 10 in total), 30 free API calls a day, and 600 API requests a minute instead of 120.
- Team workspaces (shipped Nov 30, picked by the community poll): one shared balance, a key and a daily limit per member. Start at ghostkeyai.com/account → Team, send each person a one-time invite link (7 days). Members sign in with their own wallet, chat on the team balance (tap the balance in the chat, pick Team) or use their own team API key. The owner sees each member's spend (model, tokens, cost, time), never prompts. Removing a member stops their key at once.
- Private images (shipped Dec 1, next item from the roadmap): make images at ghostkeyai.com/images or with POST /v1/images/generations. Only image models with a zero-retention provider (today Google Gemini Image and Microsoft MAI Image models; MAI-Image 2.7 Flash is about $0.013 an image, Gemini 2.5 Flash Image about $0.04). The image goes straight back to the browser; the server keeps model, tokens, cost, time and generation ID, never the prompt or the image. On the page, images are saved only in that browser, or not at all with "Don't keep it". Needs a balance (not free messages). Team balance works.
- Voice input (shipped Dec 4, from the roadmap): press the mic in the chat at ghostkeyai.com/app and speak up to 2 minutes. The audio goes once to a zero-retention audio model (Gemini 3.1 Flash Lite by default) and the text lands in the message box to edit before sending. Audio and transcript are not stored. No sign-in needed: 20 free clips a day that don't use up free messages; with a balance it costs OpenRouter's price (about $0.001 per minute). API: POST /v1/audio/transcriptions, OpenAI-compatible.
- Masking before sending (shipped Dec 14, requested in the group by FamB): in the chat at ghostkeyai.com/app the browser swaps emails, phone numbers, IBANs, 0x addresses and the user's own wallet for placeholders like [email-1] before the request leaves the page, so the server and the model never see them. A preview above the message box shows the exact text that will be sent; users can add their own words or /regex/ patterns, stored only in their browser. On by default; the Masking link under the message box opens the rules. It catches patterns, not meaning. Details: ghostkeyai.com/docs#masking
- Roadmap and requests: the public roadmap is ghostkeyai.com/roadmap with a shipped log (newest first, ideas from the group credited). Every roadmap item has shipped; new work now comes from group requests sent with /request, which the team reads. Masking before sending was the first one built from them. Never say you have no roadmap: point to ghostkeyai.com/roadmap.
- Holders suggest models (shipped Dec 9, the last roadmap item): at ghostkeyai.com/models#suggest a wallet holding 100,000 $GHOST picks one model that OpenRouter has but GHOSTKEY does not (usually because no provider offers zero retention for it yet). One wallet one signal, movable or withdrawable. Balances re-read on-chain hourly. Totals public at /api/suggest, wallets never published. When a model gets a zero-retention provider it goes live automatically and its tally freezes. A request list, not governance: it sets what the team asks providers for first.
- Encrypted history (shipped Dec 2, from the roadmap): press Encrypted sync in the chat sidebar. Chats and personas are locked in the browser with AES-256 using a key made from a wallet signature (free, no transaction), then synced to every device signed in with the same wallet. The server stores only the sealed ciphertext, refuses anything else, and cannot open it; the user can view it and delete it in one tap. Also a locked backup file (wallet or passphrase). Lose the wallet or passphrase and nobody can open it, including the team. Ghost chats are never synced.
- Telegram mode (shipped Nov 30): chat with the same 200+ models in a DM with @ghostkeyai_bot, billed to your GHOSTKEY account. Connect at ghostkeyai.com/account → Connect Telegram (one-time link, no key to copy). Commands /model /new /balance /privacy /disconnect. Telegram can read bot chats, so it is labelled convenient, not private. Holders need an average of at least 100,000 $GHOST over 4 readings per hour; share = pool × your average ÷ all eligible averages. Check any wallet at ghostkeyai.com/token, no sign-in.
- Each hour's split is published and its Merkle root is posted to the GhostLedger contract (0x72d41a95004244E00fa8D3Bd188f8F33F6eA35C8, no owner, verified on Sourcify).
- X: x.com/ghostkeyai.
- Shipped so far: ${ROADMAP.shipped.join('; ')}.
- Official $GHOST contract: ${ca ? ca + ' (Pons page: https://www.ponsfamily.com/launchpad/' + ca.toLowerCase() + ')' : 'NOT PUBLISHED YET. It will appear in the pinned message, via /ca and on ghostkeyai.com at the same moment. Any $GHOST address shared before that is not ours.'}`;
}
const RELEVANT = /ghost|ghostkey|\bca\b|contract|address|token|pons|launch|credit|holder|hold|tax|fee|privacy|private|zdr|model|openrouter|price|wallet|api|site|website|proof|ledger|buy|chart|when|how|what|why|is this|legit|scam|rug|team|dev|kapan|gimana|bagaimana|apa|berapa|kenapa|beli/i;
function shouldAnswer(msg, text) {
  if (!text || text.startsWith('/')) return false;
  const at = me ? '@' + me.username.toLowerCase() : null;
  if (at && text.toLowerCase().includes(at) && (text.length <= 300 || text.trim().toLowerCase().startsWith(at))) return true;
  if (msg.reply_to_message?.from?.id === me?.id) return true;
  if (msg.chat.type === 'private') return true;
  const asks = /\?\s*$|\?\s/.test(text) || /^\s*(what|how|when|where|why|who|which|is|are|can|could|does|do|did|will|would|should|any|anyone|kapan|gimana|bagaimana|apa|apakah|berapa|kenapa|mana|bisa)\b/i.test(text);
  return asks && RELEVANT.test(text);
}
// ---------- pemeriksa spam AI (lapis kedua) ----------
// Pola regex hanya kenal kalimat yang sudah pernah dilihat. Pesan yang lolos pola dibaca model kecil (ZDR) bila
// pengirimnya baru (< 3 hari sejak pertama terlihat) atau pesannya memuat kata rawan. Pagu harian AI_SPAM_DAILY (bawaan 500).
const NEW_MS = 3 * 24 * 3600_000;
const AI_DAILY = Number(process.env.AI_SPAM_DAILY || 500);
const RISKY = /promo|promot|market|advert|listed|\bbio\b|proofs?\b|\bfarm\b|warn|\$\s?\d|portfolio|\bdm\b|\bpm\b|inbox|message me|collab|partner|listing|\blist\b|trend|\bkols?\b|influenc|volume|boost|raid|\bcalls?\b|gems?\b|\d+\s*x\b|vip|service|agency|offer|rates?\b|price ?list|package|admins?\b|owner|airdrop|claim|reward|support|help ?desk|recover|invest|profit|earn|signal|pump|https?:\/\/|t\.me|@\w{4,}/i;
let aiDay = '', aiUsed = 0;
const aiSeenText = new Map();            // teks → hasil (hemat panggilan untuk spam salin-tempel)
function markSeen(uid, joined) {
  STATE.seen ||= {};
  if (joined || !STATE.seen[uid]) { STATE.seen[uid] = Date.now(); seenDirty = true; }
}
let seenDirty = false;
setInterval(() => {
  if (!seenDirty) return; seenDirty = false;
  const cut = Date.now() - 30 * 24 * 3600_000;                     // simpan 30 hari saja
  for (const [k, v] of Object.entries(STATE.seen || {})) if (v < cut) delete STATE.seen[k];
  saveState();
}, 60_000).unref?.();
async function aiJudge(text) {
  const key = text.trim().toLowerCase().slice(0, 400);
  if (aiSeenText.has(key)) return aiSeenText.get(key);
  const day = new Date().toISOString().slice(0, 10);
  if (day !== aiDay) { aiDay = day; aiUsed = 0; }
  if (!OR_KEY || aiUsed >= AI_DAILY) return null;
  aiUsed++;
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(12_000),
      headers: { authorization: `Bearer ${OR_KEY}`, 'content-type': 'application/json', 'HTTP-Referer': 'https://ghostkeyai.com', 'X-Title': 'GHOSTKEY Guard' },
      body: JSON.stringify({ model: MODEL, max_tokens: 60, temperature: 0, reasoning: { enabled: false }, provider: { zdr: true, data_collection: 'deny' },
        messages: [{ role: 'system', content: `You moderate the Telegram group of GHOSTKEY, a private AI chat app with the token $GHOST. Classify ONE message.
"promo" = someone selling or advertising a service or another project: marketing, promotion, KOLs, trending, listings, volume, votes, calls/VIP/gem channels, "DM me/us", collab or partnership pitches from outsiders, recruiting, another token or group, paid offers (e.g. "I can make a video for $20"), pushing a specific small listing/trending site ("go listed on X"), "read my bio", dating or adult bait.
"scam" = fake support or admin, airdrop/claim/reward bait, wallet recovery, investment or profit schemes, asking people to DM or click to fix something, FUD meant to pull people into DMs ("I tried to warn you, it's a farm, I have proof").
"ok" = everything else, including members hyping $GHOST, asking about price, marketing plans, listings or partnerships for GHOSTKEY, giving the GHOSTKEY team advice or feedback (about marketing, content, videos, the website, growing the community), complaining, joking, or saying they will shill it themselves.
When unsure, answer ok. Reply with JSON only: {"label":"ok|promo|scam"}` },
          { role: 'user', content: text.slice(0, 1200) }] }),
    });
    const j = await r.json();
    const m = String(j.choices?.[0]?.message?.content || '').match(/"label"\s*:\s*"(ok|promo|scam)"/i);
    const out = m ? m[1].toLowerCase() : null;
    if (out) { aiSeenText.set(key, out); if (aiSeenText.size > 2000) aiSeenText.clear(); }
    return out;
  } catch (e) { console.warn('[ai-spam]', e.message); return null; }
}
async function aiFlag(msg, text) {
  const from = msg.from, chatId = msg.chat.id;
  if (msg.chat.type === 'private' || !text || text.length < 20 || text.startsWith('/')) return false;
  // 26 Nov: AI salah menilai saran marketing dari member asli (AZ) sebagai promo lalu memblokirnya.
  // Sejak itu: (a) balasan ke admin/bot = obrolan dengan tim, tidak dinilai AI;
  // (b) member yang sudah ≥3 pesan bersih tidak dinilai AI (pola regex tetap jalan);
  // (c) AI menghapus + memberi tahu pemilik; blokir pada hapusan ke-3 (pola + AI) dalam 3 hari (AI_BAN_AT) atau dari pola pasti.
  const rt = msg.reply_to_message?.from;
  if (rt && (rt.id === me?.id || await isAdmin(chatId, rt.id).catch(() => false))) return false;
  // member "bersih" (≥3 pesan) dilewati AI hanya kalau pesannya tidak rawan (2 Des: spammer menyapa "Hi" dulu baru promo)
  if ((STATE.clean?.[from.id] || 0) >= 3 && !RISKY.test(despace(text))) return false;
  const fresh = Date.now() - (STATE.seen?.[from.id] || 0) < NEW_MS;
  if (!fresh && !RISKY.test(despace(text))) return false;
  const label = await aiJudge(despace(text));
  if (label !== 'promo' && label !== 'scam') return false;
  await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
  if (strike(from.id, 'ai') >= AI_BAN_AT) {
    await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true });
    console.log(`[guard] AI ${label} ke-${AI_BAN_AT} → diblokir`, from.id, nameOf(from));
    ownerNote(`🛡️ diblokir (dihapus ${AI_BAN_AT}× dalam 3 hari): ${nameOf(from)} — "${text.slice(0, 160)}"`);
    return sayTemp(chatId, `${esc(nameOf(from))} was removed for repeated promo.`, 20_000).then(() => true);
  }
  console.log(`[guard] AI ${label} dihapus (tanpa blokir)`, from.id, nameOf(from));
  ownerNote(`🛡️ AI menghapus ${label} (tanpa blokir): ${nameOf(from)} — "${text.slice(0, 160)}"\nKalau salah, pulihkan dengan membalas member itu di grup.`);
  await sayTemp(chatId, label === 'scam' ? `Removed a message that looked like a scam. Admins never DM first, and the only $GHOST address is behind /ca.` : `${esc(nameOf(from))}, outside promo and "DM me" offers aren't allowed here.`, 20_000);
  return true;
}

// ---------- pemeriksa gambar: baca teks di gambar (AI vision, ZDR), hapus ajakan DM/penipuan ----------
// Blokir hanya dari pola pasti: teks gambar berisi ajakan DM/inbox, atau gambar yang sama dikirim lagi sesudah dihapus.
// Label AI saja (tanpa pola) → hapus + lapor pemilik, tanpa blokir (sama dengan aturan 26 Nov untuk teks).
const MEDIA_DAILY = Number(process.env.MEDIA_SPAM_DAILY || 400);
let mediaDay = '', mediaUsed = 0;
const mediaSeen = new Map();             // file_unique_id → { label, text } (spam berulang tidak memanggil AI lagi)
const mediaRemoved = new Set();          // file_unique_id gambar yang sudah dihapus
const DM_BAIT = /\b(dm|pm|inbox|message|text|contact|write|ping)\s*(me|us|admin|now|immediately|asap)\b|\bholders?\b.{0,40}\b(dm|pm|inbox|contact|message)\b|\b(dm|pm|inbox)\b.{0,20}\b(holders?|everyone|all)\b/i;
function mediaRef(msg) {
  if (msg.photo?.length) { const ok = msg.photo.filter((x) => (x.width || 0) <= 1280); const f = (ok.length ? ok : msg.photo).at(-1); return { id: f.file_id, uid: f.file_unique_id }; }
  const st = msg.sticker;
  if (st) { const f = (st.is_animated || st.is_video) ? st.thumbnail : st; return f ? { id: f.file_id, uid: st.file_unique_id } : null; }
  for (const k of ['animation', 'video', 'video_note']) if (msg[k]?.thumbnail) return { id: msg[k].thumbnail.file_id, uid: msg[k].file_unique_id };
  if (msg.document && /^image\//.test(msg.document.mime_type || '') && (msg.document.file_size || 0) < 5e6) return { id: msg.document.file_id, uid: msg.document.file_unique_id };
  if (msg.document?.thumbnail) return { id: msg.document.thumbnail.file_id, uid: msg.document.file_unique_id };
  return null;
}
async function mediaJudge(ref) {
  if (mediaSeen.has(ref.uid)) return mediaSeen.get(ref.uid);
  const day = new Date().toISOString().slice(0, 10);
  if (day !== mediaDay) { mediaDay = day; mediaUsed = 0; }
  if (!OR_KEY || mediaUsed >= MEDIA_DAILY) return null;
  mediaUsed++;
  try {
    const f = await tg('getFile', { file_id: ref.id });
    if (!f?.file_path || (f.file_size || 0) > 5e6) return null;
    const buf = Buffer.from(await (await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(15_000) })).arrayBuffer());
    const ext = (f.file_path.split('.').pop() || '').toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${OR_KEY}`, 'content-type': 'application/json', 'HTTP-Referer': 'https://ghostkeyai.com', 'X-Title': 'GHOSTKEY Guard' },
      body: JSON.stringify({ model: MODEL, max_tokens: 300, temperature: 0, reasoning: { enabled: false }, provider: { zdr: true, data_collection: 'deny' },
        messages: [{ role: 'system', content: `You moderate the Telegram group of GHOSTKEY, a private AI chat app with the token $GHOST. A member posted this image. Copy any readable text in it, then classify it.
"scam" = asks people to DM/inbox/contact someone, fake support or admin, airdrop/claim/reward bait, wallet recovery, profit schemes.
"promo" = advertises a third-party service or another project: marketing agencies, KOLs, paid trending, listing or volume services, votes, calls/gem channels, another token or group.
"ok" = everything else: memes, reactions, art, and anything about GHOSTKEY or $GHOST itself, including its charts, screenshots, announcements, DexScreener page or boosts.
When unsure, answer ok. Reply with JSON only, label first: {"label":"ok|promo|scam","text":"<text in the image, max 200 chars>"}` },
          { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } }] }] }),
    });
    const j = await r.json();
    const raw = String(j.choices?.[0]?.message?.content || '');
    const label = (raw.match(/"label"\s*:\s*"(ok|promo|scam)"/i) || [])[1]?.toLowerCase();
    if (!label) return null;
    let text = ''; try { text = String(JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).text || ''); } catch {}
    const out = { label, text: text.slice(0, 300) };
    mediaSeen.set(ref.uid, out); if (mediaSeen.size > 3000) mediaSeen.clear();
    return out;
  } catch (e) { console.warn('[media]', e.message); return null; }
}
async function mediaFlag(msg) {
  if (msg.chat.type === 'private') return false;
  const ref = mediaRef(msg); if (!ref) return false;
  const from = msg.from, chatId = msg.chat.id;
  const caption = msg.caption || '';
  // gambar yang sama dikirim lagi sesudah dihapus = sengaja → hapus + blokir
  if (mediaRemoved.has(ref.uid)) {
    await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true });
    console.log('[guard] gambar spam berulang → diblokir', from.id, nameOf(from));
    ownerNote(`🛡️ diblokir: ${nameOf(from)} mengirim lagi gambar yang sudah dihapus.`);
    return true;
  }
  const v = await mediaJudge(ref);
  if (!v) return false;
  const seen = `${v.text} ${caption}`;
  const bait = DM_BAIT.test(seen) || isMarketing(seen) || CLAIMS_TEAM.test(seen);
  console.log('[media]', v.label, bait ? 'pola' : '-', from.id, nameOf(from), JSON.stringify(v.text.slice(0, 80)));
  if (!bait && v.label === 'ok') return false;
  await tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id });
  mediaRemoved.add(ref.uid); if (mediaRemoved.size > 5000) mediaRemoved.clear();
  if (bait) {
    await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true });
    ownerNote(`🛡️ gambar ajakan DM/promo → diblokir: ${nameOf(from)} — teks gambar: "${v.text.slice(0, 140)}"`);
    return sayTemp(chatId, `Removed an image asking holders to DM someone. Admins never DM first, and the only $GHOST address is behind /ca.`, 30_000).then(() => true);
  }
  if (strike(from.id, 'ai') >= AI_BAN_AT) {
    await tg('banChatMember', { chat_id: chatId, user_id: from.id, revoke_messages: true });
    ownerNote(`🛡️ diblokir (dihapus ${AI_BAN_AT}× dalam 3 hari, terakhir gambar): ${nameOf(from)}`);
    return sayTemp(chatId, `${esc(nameOf(from))} was removed for repeated promo.`, 20_000).then(() => true);
  }
  ownerNote(`🛡️ AI menghapus gambar ${v.label} (tanpa blokir): ${nameOf(from)} — teks gambar: "${v.text.slice(0, 140)}"\nKalau salah, minta member itu kirim ulang.`);
  await sayTemp(chatId, v.label === 'scam' ? `Removed an image that looked like a scam. Admins never DM first.` : `${esc(nameOf(from))}, outside promo isn't allowed here.`, 20_000);
  return true;
}

async function agentReply(msg, text) {
  const chatId = msg.chat.id, now = Date.now(), day = new Date().toISOString().slice(0, 10);
  if (day !== today) { today = day; used = 0; }
  if (!OR_KEY || used >= DAILY) { console.log('[agent] lewat: pagu harian', used); return; }
  if (now - (lastReply.get(chatId) || 0) < 4000) { console.log('[agent] lewat: jeda grup', nameOf(msg.from)); return; }
  if (now - (userLast.get(msg.from.id) || 0) < 15000) { console.log('[agent] lewat: jeda orang', nameOf(msg.from)); return; }
  lastReply.set(chatId, now); userLast.set(msg.from.id, now); used++;
  const ca = await officialCA();
  const ctx = (history.get(chatId) || []).slice(-12).map((h) => `${h.who}: ${h.text}`).join('\n');
  await tg('sendChatAction', { chat_id: chatId, action: 'typing' });
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${OR_KEY}`, 'content-type': 'application/json', 'HTTP-Referer': 'https://ghostkeyai.com', 'X-Title': 'GHOSTKEY Guard' },
      body: JSON.stringify({ model: MODEL, max_tokens: 320, temperature: 0.7, reasoning: { enabled: false }, provider: { zdr: true, data_collection: 'deny' },
        messages: [{ role: 'system', content: facts(ca) },
          { role: 'user', content: `Recent group chat (oldest first):\n${ctx || '(nothing yet)'}\n\nReply to ${nameOf(msg.from)}'s last message: "${text.slice(0, 600)}"` }] }),
    });
    const j = await r.json();
    let out = j.choices?.[0]?.message?.content?.trim();
    if (!out) { console.log('[agent] jawaban kosong', JSON.stringify(j.error || {}).slice(0, 160)); return; }
    // model memilih diam (salam/hype/pengumuman): jangan kirim apa-apa
    if (/^\W*skip\W*$/i.test(out) || /^SKIP\b/.test(out)) { console.log('[agent] diam (SKIP)', nameOf(msg.from)); return; }
    // jaga-jaga: buang alamat 0x selain CA resmi & GhostLedger
    const okA = await projectAddrs();
    out = out.replace(ADDR_RE, (a) => (ca && ca.toLowerCase() === a.toLowerCase()) || okA.has(a.toLowerCase()) ? a : '(see /ca)');
    await tg('sendMessage', { chat_id: chatId, text: out.slice(0, 1200), disable_web_page_preview: true, reply_to_message_id: msg.message_id, allow_sending_without_reply: true });
    remember(chatId, 'ghost (you)', out);
    console.log('[agent] membalas', nameOf(msg.from), '·', out.length, 'huruf');
  } catch (e) { console.warn('[agent]', e.message); }
}

// ---------- loop ----------
let offset = 0;
me = await tg('getMe');
console.log('GHOSTKEY Guard jalan sebagai @' + (me?.username || '?') + '. Sumber CA:', SITE_API, '· agent:', OR_KEY ? MODEL : 'MATI (tanpa OPENROUTER_API_KEY)');
await tg('setMyCommands', { commands: [
  { command: 'ca', description: 'Official $GHOST contract address' },
  { command: 'site', description: 'ghostkeyai.com' },
  { command: 'proof', description: 'Every claim with its check' },
  { command: 'x', description: 'GHOSTKEY on X' },
  { command: 'request', description: 'Suggest a feature (reviewed and logged)' },
] });
// menu DM: mode Telegram (chat dengan model) + deskripsi yang jujur soal privasi
await tg('setMyCommands', { scope: { type: 'all_private_chats' }, commands: [
  { command: 'start', description: 'Connect your GHOSTKEY account' },
  { command: 'model', description: 'Pick a model' },
  { command: 'new', description: 'Fresh chat (forget context)' },
  { command: 'balance', description: 'Balance, free messages, key limit' },
  { command: 'privacy', description: 'What Telegram and we can see' },
  { command: 'disconnect', description: 'Delete your key from this bot' },
  { command: 'ca', description: 'Official $GHOST contract address' },
] });
await tg('setMyShortDescription', { short_description: 'Chat with 200+ AI models from Telegram, billed to your GHOSTKEY account. Convenient, not private.' });
await tg('setMyDescription', { description: 'GHOSTKEY in Telegram: chat with 200+ zero-retention AI models, billed to your GHOSTKEY account at OpenRouter\'s price.\n\nConvenient, not private: Telegram can read chats with bots. For private chats use ghostkeyai.com/app.\n\nPress Start, then Connect my account.' });

// ---------- Saldo OpenRouter: lapor ke pemilik saat menipis ----------
// Sisa = yang terkecil dari (saldo akun) dan (sisa batas kunci). Lapor sekali per tingkat (OR_LOW_USD bawaan 5, lalu 2),
// lapor lagi kalau sudah diisi ulang. Cek tiap 15 menit.
const OR_LOW = Number(process.env.OR_LOW_USD || 5);
let orLevel = 0;
async function checkOpenRouter() {
  if (!OR_KEY) return;
  try {
    const h = { authorization: `Bearer ${OR_KEY}` };
    const c = (await (await fetch('https://openrouter.ai/api/v1/credits', { headers: h, signal: AbortSignal.timeout(15_000) })).json()).data;
    const k = (await (await fetch('https://openrouter.ai/api/v1/key', { headers: h, signal: AbortSignal.timeout(15_000) })).json()).data;
    const acct = c ? c.total_credits - c.total_usage : Infinity;
    const keyLeft = k && k.limit != null ? k.limit_remaining : Infinity;
    const left = Math.min(acct, keyLeft);
    if (!Number.isFinite(left)) return;
    console.log('[openrouter] sisa', left.toFixed(2), '(akun', acct.toFixed(2) + ', kunci', Number.isFinite(keyLeft) ? keyLeft.toFixed(2) : 'tanpa batas', ')');
    const why = keyLeft < acct ? `batas kunci API tinggal $${keyLeft.toFixed(2)} (saldo akun $${acct.toFixed(2)}): naikkan limit kunci di openrouter.ai/settings/keys` : `saldo akun tinggal $${acct.toFixed(2)}: isi ulang di openrouter.ai/settings/credits`;
    const lvl = left < 2 ? 2 : left < OR_LOW ? 1 : 0;
    if (lvl > orLevel) ownerNote(`${lvl === 2 ? '🚨 GAWAT' : '⚠️'} OpenRouter menipis: ${why}. Kalau habis, chat di situs dan jawaban bot berhenti.`);
    else if (lvl === 0 && orLevel > 0) ownerNote(`✅ OpenRouter sudah aman lagi: sisa $${left.toFixed(2)}.`);
    orLevel = lvl;
  } catch (e) { console.warn('[openrouter]', e.message); }
}
setTimeout(checkOpenRouter, 20_000); setInterval(checkOpenRouter, 15 * 60_000);

// ---------- Notifikasi buy $GHOST (curve Pons) ----------
// Membaca event CurveBuy langsung dari chain tiap ~10 dtk lalu memposting ke grup. Tanpa layanan pihak ketiga.
// Env: ALERT_CHAT (bawaan @ghostkeyai), BUY_MIN_ETH (bawaan 0.003), ALERT_RPC (daftar dipisah koma).
const ALERT_CHAT = process.env.ALERT_CHAT || '@ghostkeyai';
const BUY_MIN_WEI = BigInt(Math.round(Number(process.env.BUY_MIN_ETH || 0.003) * 1e18));
const RPCS = (process.env.ALERT_RPC || 'https://robinhood.api.pocket.network,https://robinhood.drpc.org').split(',').map((x) => x.trim()).filter(Boolean);
const TOPIC_BUY = '0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455';
const SEL_TRACKED = '0xca52b0b7', SEL_GRAD = '0xe7c2b772', SEL_RESERVES = '0x0902f1ac', SEL_SUPPLY = '0x18160ddd', SEL_BALANCE = '0x70a08231';
// 4.7M / 23.6K · harga kecil dengan 4 angka penting · USD 2 desimal
const fmtShort = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(0));
const fmtPrice = (n) => (n >= 0.01 ? n.toFixed(4) : n.toFixed(Math.min(12, 3 - Math.floor(Math.log10(n)))));
const fmtUsd = (n) => (n >= 1000 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2));
const SCAN = 'https://robinhoodchain.blockscout.com';
const TEAM = new Set(['0x8546881839d06ea5b1c8d892897860d2cfabfed6', '0x8198d85f5c790093dd00e78761ffa9569aebe8f3']);
async function rpc(method, params) {
  let last;
  for (const u of RPCS) {
    try {
      const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}
const fmtEth = (wei) => { const n = Number(wei) / 1e18; return n >= 1 ? n.toFixed(3) : n >= 0.01 ? n.toFixed(4) : n.toFixed(5); };
const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
const shortA = (a) => a.slice(0, 6) + '…' + a.slice(-4);
let feesInfo = { at: 0, v: null };
async function siteFees() {
  if (Date.now() - feesInfo.at < 60_000 && feesInfo.v) return feesInfo.v;
  try { feesInfo = { at: Date.now(), v: await (await fetch(SITE_API + '/api/fees')).json() }; } catch {}
  return feesInfo.v;
}
async function buyWatcher() {
  let curve = null, from = null, gradAnnounced = false;
  for (;;) {
    try {
      const ca = await officialCA();
      if (!ca) { await sleep(30_000); continue; }
      if (!curve) { const f = await siteFees(); curve = f?.curve || null; if (!curve) { await sleep(30_000); continue; } }
      const head = Number(await rpc('eth_blockNumber', []));
      if (from == null) { from = head + 1; console.log('[buy] memantau curve', curve, 'mulai blok', from); }
      if (head >= from) {
        const to = Math.min(head, from + 4999);
        const logs = await rpc('eth_getLogs', [{ address: curve, topics: [TOPIC_BUY], fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }]);
        const big = logs.filter((l) => BigInt('0x' + l.data.slice(2, 66)) >= BUY_MIN_WEI);
        if (big.length) {
          const f = await siteFees();
          const px = f?.ethUsd || null;
          const tq = BigInt(await rpc('eth_call', [{ to: curve, data: SEL_TRACKED }, 'latest']));
          const pct = Math.min(100, Number((tq * 10000n) / 4200000000000000000n) / 100);
          // harga spot curve (quoteReserve / tokenReserve) & MC = harga × totalSupply
          let priceEth = null, mcEth = null;
          try {
            const r = (await rpc('eth_call', [{ to: curve, data: SEL_RESERVES }, 'latest'])).slice(2);
            const qr = BigInt('0x' + r.slice(0, 64)), tr = BigInt('0x' + r.slice(64, 128));
            priceEth = Number(qr) / Number(tr);
            const sup = Number(BigInt(await rpc('eth_call', [{ to: ca, data: SEL_SUPPLY }, 'latest']))) / 1e18;
            mcEth = priceEth * sup;
          } catch {}
          const buttons = { inline_keyboard: [
            [{ text: 'Buy on Pons', url: `https://ponsfamily.com/launchpad/${ca.toLowerCase()}` }, { text: 'Chart', url: 'https://ghostkeyai.com/token#chart' }],
            [{ text: 'DexScreener', url: `https://dexscreener.com/robinhood/${ca}` }, { text: 'Ghost Credit', url: 'https://ghostkeyai.com/token#fees' }],
            [{ text: 'GHOSTKEY: 200+ AI models, none of you', url: 'https://ghostkeyai.com' }],
          ] };
          for (const l of big.slice(-5)) {
            const w = l.data.slice(2).match(/.{64}/g).map((h) => BigInt('0x' + h));
            const [quoteIn, tokensOut] = w;
            const buyer = '0x' + l.topics[1].slice(26);
            const ghosts = '👻'.repeat(Math.max(1, Math.min(20, Math.floor(Number(quoteIn) / 1e18 / 0.02))));
            const team = TEAM.has(buyer.toLowerCase());
            // pemegang baru = saldo $GHOST 0 tepat sebelum blok pembelian (butuh RPC arsip; gagal → tanpa label)
            let fresh = false;
            try {
              const prev = BigInt(await rpc('eth_call', [{ to: ca, data: SEL_BALANCE + buyer.slice(2).padStart(64, '0') }, '0x' + (Number(l.blockNumber) - 1).toString(16)]));
              fresh = prev === 0n;
            } catch {}
            const usd = (eth) => (px ? `$${fmtUsd(eth * px)}` : null);
            const text = `<b>${team ? '$GHOST team buyback' : '$GHOST buy'}</b>\n${ghosts}\n\n`
              + `Spent: <b>${fmtEth(quoteIn)} ETH</b>${px ? ` (${usd(Number(quoteIn) / 1e18)})` : ''}\n`
              + `Got: <b>${fmtShort(Number(tokensOut) / 1e18)} GHOST</b>\n`
              + `Wallet: <a href="${SCAN}/address/${buyer}">${shortA(buyer)}</a>${fresh ? ' · new holder' : ''}\n`
              + (priceEth != null && px ? `Price: $${fmtPrice(priceEth * px)} · MC $${fmtShort(mcEth * px)}\n` : '')
              + `Venue: Pons curve · ${pct.toFixed(1)}% to Uniswap\n`
              + `<a href="${SCAN}/tx/${l.transactionHash}">View transaction</a>`;
            await tg('sendMessage', { chat_id: ALERT_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: buttons });
            await sleep(1200);
          }
        }
        from = to + 1;
      }
      // graduasi: umumkan SEKALI (tersimpan di STATE, tidak terulang saat restart), lalu pindah ke pemantau pool Uniswap v4
      if (!gradAnnounced && BigInt(await rpc('eth_call', [{ to: curve, data: SEL_GRAD }, 'latest'])) === 1n) {
        gradAnnounced = true;
        if (!STATE.gradAnnounced) {
          STATE.gradAnnounced = true; saveState();
          await tg('sendMessage', { chat_id: ALERT_CHAT, parse_mode: 'HTML', disable_web_page_preview: true,
            text: `🎓 <b>$GHOST graduated.</b>\n\nThe Pons curve hit 4.2 ETH. Liquidity moved to Uniswap v4 and is locked. Same CA, and the 2% creator tax keeps funding Ghost Credit every hour.\n\n<a href="https://dexscreener.com/robinhood/${ca}">Chart</a> · <a href="https://ghostkeyai.com/token">Ghost Credit</a>` });
        }
        console.log('[buy] curve lulus — pindah ke pemantau pool Uniswap v4');
        return poolWatcher(ca);
      }
    } catch (e) { console.warn('[buy]', e.message); }
    await sleep(10_000);
  }
}
// ---------- Notifikasi buy $GHOST di pool Uniswap v4 (sesudah graduasi) ----------
// Semua pool v4 hidup di satu PoolManager; event Swap(id, sender, amount0, amount1, sqrtPriceX96, liquidity, tick, fee).
// Pool $GHOST/ETH: currency0 = ETH (alamat 0), currency1 = $GHOST. Tanda amount dari sisi penukar (dicek dari tx asli
// 29 Nov): BUY = amount0 < 0 (ETH dibayar), amount1 > 0. Pembeli = pengirim transaksi (sender event = router).
// Alamat & id pool dari transaksi graduasi 0xc1b350dc… (blok 125,296,994).
const V4_PM = (process.env.V4_POOL_MANAGER || '0x8366a39cc670b4001a1121b8f6a443a643e40951').toLowerCase();
const V4_POOL = (process.env.V4_POOL_ID || '0x7c3313af08e0e6c346a11149aad3629c5f3c7d78e3fc22e63e22642e3b6018f4').toLowerCase();
const TOPIC_SWAP = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';
const TOPIC_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const i256 = (h) => { let v = BigInt('0x' + h); if (v >= 1n << 255n) v -= 1n << 256n; return v; };
async function poolWatcher(ca) {
  const CAl = ca.toLowerCase();
  let from = STATE.poolFrom || null;
  console.log('[buy] memantau pool v4', V4_POOL.slice(0, 10), 'mulai blok', from ?? 'terbaru');
  for (;;) {
    try {
      const head = Number(await rpc('eth_blockNumber', []));
      if (from == null || head - from > 20_000) from = head + 1;   // jangan mengejar tumpukan lama setelah mati lama
      if (head >= from) {
        const to = Math.min(head, from + 4999);
        const logs = await rpc('eth_getLogs', [{ address: V4_PM, topics: [TOPIC_SWAP, V4_POOL], fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }]);
        const buys = logs.map((l) => { const w = l.data.slice(2).match(/.{64}/g); return { l, a0: i256(w[0]), a1: i256(w[1]), sqrtP: BigInt('0x' + w[2]) }; })
          .filter((x) => x.a0 < 0n && x.a1 > 0n && (0n - x.a0) >= BUY_MIN_WEI);
        if (buys.length) {
          const f = await siteFees();
          const px = f?.ethUsd || null;
          let sup = null;
          try { sup = Number(BigInt(await rpc('eth_call', [{ to: ca, data: SEL_SUPPLY }, 'latest']))) / 1e18; } catch {}
          const buttons = { inline_keyboard: [
            [{ text: 'Buy on Pons', url: `https://ponsfamily.com/launchpad/${CAl}` }, { text: 'Chart', url: `https://dexscreener.com/robinhood/${V4_POOL}` }],
            [{ text: 'Ghost Credit', url: 'https://ghostkeyai.com/token#check' }, { text: 'Compare models', url: 'https://ghostkeyai.com/app' }],
            [{ text: 'GHOSTKEY: 200+ AI models, none of you', url: 'https://ghostkeyai.com' }],
          ] };
          for (const { l, a0, a1, sqrtP } of buys.slice(-5)) {
            const ethIn = 0n - a0;
            const tx = await rpc('eth_getTransactionByHash', [l.transactionHash]);
            const buyer = String(tx?.from || '0x' + l.topics[2].slice(26)).toLowerCase();
            // $GHOST bersih yang sampai ke pembeli (sesudah pajak hook); kalau tidak terbaca, pakai jumlah kotor swap
            let got = a1;
            try {
              const r = await rpc('eth_getTransactionReceipt', [l.transactionHash]);
              const t = r.logs.filter((x) => x.address.toLowerCase() === CAl && x.topics[0] === TOPIC_TRANSFER && ('0x' + x.topics[2].slice(26)).toLowerCase() === buyer);
              if (t.length) got = t.reduce((acc, x) => acc + BigInt(x.data), 0n);
            } catch {}
            // harga dari sqrtPriceX96: (sqrtP/2^96)^2 = $GHOST per ETH
            const ghostPerEth = (Number(sqrtP) / 2 ** 96) ** 2;
            const priceEth = ghostPerEth > 0 ? 1 / ghostPerEth : null;
            const team = TEAM.has(buyer);
            let fresh = false;
            try {
              const prev = BigInt(await rpc('eth_call', [{ to: ca, data: SEL_BALANCE + buyer.slice(2).padStart(64, '0') }, '0x' + (Number(l.blockNumber) - 1).toString(16)]));
              fresh = prev === 0n;
            } catch {}
            const ghosts = '👻'.repeat(Math.max(1, Math.min(20, Math.floor(Number(ethIn) / 1e18 / 0.02))));
            const usd = (eth) => (px ? `$${fmtUsd(eth * px)}` : null);
            const text = `<b>${team ? '$GHOST team buyback' : '$GHOST buy'}</b>\n${ghosts}\n\n`
              + `Spent: <b>${fmtEth(ethIn)} ETH</b>${px ? ` (${usd(Number(ethIn) / 1e18)})` : ''}\n`
              + `Got: <b>${fmtShort(Number(got) / 1e18)} GHOST</b>\n`
              + `Wallet: <a href="${SCAN}/address/${buyer}">${shortA(buyer)}</a>${fresh ? ' · new holder' : ''}\n`
              + (priceEth != null && px ? `Price: $${fmtPrice(priceEth * px)}${sup ? ` · MC $${fmtShort(priceEth * sup * px)}` : ''}\n` : '')
              + `Venue: Uniswap v4 · liquidity locked by Pons\n`
              + `<a href="${SCAN}/tx/${l.transactionHash}">View transaction</a>`;
            await tg('sendMessage', { chat_id: ALERT_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: buttons });
            await sleep(1200);
          }
        }
        from = to + 1;
        STATE.poolFrom = from; saveState();
      }
    } catch (e) { console.warn('[buy:v4]', e.message); }
    await sleep(10_000);
  }
}
buyWatcher();

// ---------- Pengumuman Ghost Credit per jam ----------
// Tiap jam yang berstatus 'posted' (kredit dibagikan + root sudah on-chain) diumumkan sekali ke grup.
// Saat bot mulai, jam yang sudah ada dianggap sudah diumumkan (tidak ada posting ulang sesudah restart).
const hourLabel = (iso) => {
  const a = new Date(iso), b = new Date(a.getTime() + 3600_000);
  const hm = (d) => d.toISOString().slice(11, 16);
  return `${a.getUTCDate()} ${a.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${hm(a)}–${hm(b)} UTC`;
};
const money = (n) => '$' + (n >= 100 ? n.toFixed(0) : n.toFixed(2));
async function creditAnnouncer() {
  let last = null;
  for (;;) {
    try {
      const list = await (await fetch(SITE_API + '/api/ledger?limit=6')).json();
      const posted = (Array.isArray(list) ? list : []).filter((h) => h.status === 'posted' && h.txHash).sort((a, b) => a.hour - b.hour);
      // jam terakhir yang diumumkan disimpan di state.json → restart di tengah jam pembagian tidak melewatkan pengumuman
      if (last == null) { last = STATE.creditLast ?? (posted.length ? posted.at(-1).hour : 0); STATE.creditLast = last; saveState(); console.log('[credit] pengumuman mulai sesudah jam', last); }
      for (const h of posted.filter((x) => x.hour > last)) {
        let total = null;
        try { total = (await (await fetch(SITE_API + '/api/stats')).json()).holderCreditPaidUsd; } catch {}
        const text = `👻 <b>Ghost Credit paid</b>\n\n`
          + `Hour: <b>${hourLabel(h.startsAt)}</b>\n`
          + `Holder pool: <b>${money(h.distributedUsd)}</b> (25% of creator fees)\n`
          + `Paid to: <b>${h.entries}</b> wallet${h.entries === 1 ? '' : 's'} holding 100k+ $GHOST\n`
          + (total != null ? `Paid so far: ${money(total)}\n` : '')
          + `Merkle root: <a href="${SCAN}/tx/${h.txHash}">on-chain</a>\n\n`
          + `Holders: sign in at ghostkeyai.com with the same wallet. The credit is already on your balance, ready for any model.`;
        await tg('sendMessage', { chat_id: ALERT_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [
            [{ text: 'Check my wallet', url: 'https://ghostkeyai.com/token#check' }, { text: 'This hour', url: `https://ghostkeyai.com/token#ledger` }],
            [{ text: 'Use my credit', url: 'https://ghostkeyai.com/app' }],
          ] } });
        last = h.hour; STATE.creditLast = last; saveState();
        console.log('[credit] diumumkan jam', h.hour);
        ownerNote(`💰 Ghost Credit dibagikan: ${hourLabel(h.startsAt)}\n${money(h.distributedUsd)} ke ${h.entries} dompet holder (25% fee)${total != null ? `\nTotal sejauh ini: ${money(total)}` : ''}\nTx: ${SCAN}/tx/${h.txHash}\nSudah diumumkan di grup.`);
        await sleep(1500);
      }
    } catch (e) { console.warn('[credit]', e.message); }
    await sleep(60_000);
  }
}
creditAnnouncer();
changelogAnnouncer();
suggestAnnouncer();

// ---------- antrean posting kit ke grup (STATE_DIRECTORY/kit/queue.json + gambar) ----------
// queue.json: [{ id, at (ISO), text, photo (nama berkas di folder kit), pin }]. Tiap id dikirim sekali (dicatat di state).
const KIT_DIR = join(dirname(STATE_FILE), 'kit');
async function sendPhotoFile(chat, file, caption) {
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chat)); fd.append('caption', caption);
    fd.append('photo', new Blob([readFileSync(file)], { type: 'image/jpeg' }), basename(file));
    const j = await (await fetch(API + 'sendPhoto', { method: 'POST', body: fd })).json();
    if (!j.ok) console.warn('[kit] sendPhoto', j.description);
    return j.ok ? j.result : null;
  } catch (e) { console.warn('[kit] sendPhoto', e.message); return null; }
}
async function kitPoster() {
  for (;;) {
    try {
      let q = []; try { q = JSON.parse(readFileSync(join(KIT_DIR, 'queue.json'), 'utf8')); } catch {}
      STATE.kitSent ||= [];
      const x = q.filter((it) => !STATE.kitSent.includes(it.id) && Date.parse(it.at) <= Date.now()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
      if (x) {
        let m = null;
        if (x.photo && existsSync(join(KIT_DIR, x.photo)) && x.text.length <= 1024) m = await sendPhotoFile(ALERT_CHAT, join(KIT_DIR, x.photo), x.text);
        if (!m) m = await tg('sendMessage', { chat_id: ALERT_CHAT, text: x.text, disable_web_page_preview: true });
        if (m) {
          if (x.pin) await tg('pinChatMessage', { chat_id: m.chat.id, message_id: m.message_id, disable_notification: false });
          STATE.kitSent.push(x.id); saveState();
          console.log('[kit] terkirim', x.id);
        }
      }
    } catch (e) { console.warn('[kit]', e.message); }
    await sleep(30_000);
  }
}
kitPoster();

for (;;) {
  const ups = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query', 'chat_member'] });
  if (!ups) { await sleep(3000); continue; }
  for (const u of ups) {
    offset = u.update_id + 1;
    try {
      if (u.message) await onMessage(u.message);
      else if (u.callback_query) await onCallback(u.callback_query);
    } catch (e) { console.warn('[guard]', e.message); }
  }
}

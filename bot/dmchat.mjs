// Mode Telegram: chat dengan model GHOSTKEY lewat DM bot.
// - Akun disambungkan dari halaman akun (tombol "Connect Telegram") → t.me/<bot>?start=c_<kode sekali pakai>.
//   Bot menukar kode itu ke /api/telegram/claim dan menerima kunci API berlabel "Telegram" (bawaan batas $1/hari).
// - Kunci disimpan di dm-keys.json (izin 600) supaya bot bisa memanggil /v1 atas nama pengguna. /disconnect menghapusnya.
// - Isi obrolan HANYA di memori: maks 16 pesan, hilang sesudah 30 menit diam, /new, atau bot restart. Tidak pernah ditulis ke disk/log.
// - Telegram bisa membaca obrolan bot, jadi mode ini dilabeli "convenient, not private" di sambutan, /privacy dan deskripsi bot.
import { readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SITE = 'https://ghostkeyai.com';
// Pilihan cepat di tombol /model (yang tidak ada di katalog saat itu disembunyikan otomatis)
const PICKS = [
  ['anthropic/claude-haiku-5.5', 'Claude Haiku 5.5'],
  ['deepseek/deepseek-v4-flash', 'DeepSeek V4 Flash'],
  ['openai/gpt-6-luna', 'GPT-6 Luna'],
  ['qwen/qwen3.8-flash', 'Qwen 3.8 Flash'],
  ['z-ai/glm-5.3-flash:confidential', 'GLM 5.3 Flash · TEE'],
  ['anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5'],
  ['openai/gpt-6.2-sol', 'GPT-6.2 Sol'],
  ['google/gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
];
const DEFAULT_MODEL = PICKS[0][0];
const KEEP = 16, IDLE_MS = 30 * 60_000;

export function makeDmChat({ tg, SITE_API, stateDir, esc, ownerNote = () => {} }) {
  const FILE = join(stateDir, 'dm-keys.json');
  let KEYS = {};
  try { KEYS = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}
  const save = () => {
    try { mkdirSync(stateDir, { recursive: true }); writeFileSync(FILE, JSON.stringify(KEYS), { mode: 0o600 }); chmodSync(FILE, 0o600); }
    catch (e) { console.warn('[dm] simpan', e.message); }
  };
  const sessions = new Map();        // uid → { msgs, at }  (memori saja)
  const busy = new Set();

  // ---------- katalog (cache 10 mnt) ----------
  let cat = { at: 0, list: [] };
  async function catalog() {
    if (Date.now() - cat.at < 600_000 && cat.list.length) return cat.list;
    try { const j = await (await fetch(SITE_API + '/api/models', { signal: AbortSignal.timeout(15_000) })).json(); if (Array.isArray(j)) cat = { at: Date.now(), list: j }; } catch {}
    return cat.list;
  }
  const modelOf = async (id) => (await catalog()).find((m) => m.id === id) || null;
  const label = (id) => PICKS.find((p) => p[0] === id)?.[1] || id.split('/').pop();

  async function keyInfo(key) {
    try {
      const r = await fetch(SITE_API + '/v1/key', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
      const j = await r.json().catch(() => null);
      return r.ok ? j : { error: j?.error?.code || 'invalid_api_key' };
    } catch { return { error: 'offline' }; }
  }

  const send = (chat, text, extra = {}) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
  const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });
  const money = (n) => `$${Number(n) > 0 && Number(n) < 0.01 ? Number(n).toFixed(5) : Number(n).toFixed(2)}`;
  const quota = (i) => i.balanceUsd > 0 ? `Balance ${money(i.balanceUsd)}` : i.holder ? `${i.freeLeft} of ${i.freePerDay} free messages left today (holder)` : `${i.freeLeft} free messages left`;

  const INTRO = `<b>GHOSTKEY in Telegram</b>
Chat with 200+ AI models right here, billed to your GHOSTKEY account at OpenRouter's price.

<b>Convenient, not private.</b> Telegram can read chats with bots. Your messages still go to the model through our zero-retention route, but Telegram sees them first. For private chats, use the web app.`;

  async function intro(chat) {
    return send(chat, `${INTRO}

To start, connect your account: open your account page, press <b>Connect Telegram</b>, and you land back here, connected. No key to copy.`,
      kb([[{ text: 'Connect my account', url: `${SITE}/account#telegram` }], [{ text: 'Private web app', url: `${SITE}/app` }]]));
  }

  async function welcome(chat, info, model) {
    return send(chat, `<b>Connected.</b> Key <code>${esc(info.prefix)}…</code>${info.dailyCapUsd != null ? ` · limit ${money(info.dailyCapUsd)} a day` : ''}
${esc(quota(info))}

Model: <b>${esc(label(model))}</b>. Just type to start.
/model switch model · /new fresh chat · /balance · /privacy · /disconnect

<i>Telegram can read chats with bots. Use ghostkeyai.com/app when it has to stay private.</i>`, kb([[{ text: 'Pick a model', callback_data: 'dm:models' }]]));
  }

  async function connect(msg, key, via) {
    const uid = msg.from.id, chat = msg.chat.id;
    const info = await keyInfo(key);
    if (info.error) return send(chat, info.error === 'key_expired' ? 'That key has expired. Make a new link on your account page.' : 'That key did not work. Make a new link on your account page.', kb([[{ text: 'Account page', url: `${SITE}/account#telegram` }]]));
    const model = KEYS[uid]?.model || DEFAULT_MODEL;
    KEYS[uid] = { key, model, at: Date.now() }; save();
    sessions.delete(uid);
    console.log('[dm] tersambung', uid, via, info.prefix);
    ownerNote(`📲 Telegram mode: satu akun tersambung (${via})`);
    return welcome(chat, info, model);
  }

  async function modelMenu(chat, uid, editMsg) {
    const list = await catalog();
    const cur = KEYS[uid]?.model || DEFAULT_MODEL;
    const rows = [];
    const avail = PICKS.filter(([id]) => !list.length || list.some((m) => m.id === id));
    for (let i = 0; i < avail.length; i += 2) {
      rows.push(avail.slice(i, i + 2).map(([id, name]) => {
        const m = list.find((x) => x.id === id);
        return { text: `${id === cur ? '● ' : ''}${name}${m?.freeEligible ? ' · free' : ''}`, callback_data: `dm:m:${PICKS.findIndex((p) => p[0] === id)}` };
      }));
    }
    rows.push([{ text: 'All 200+ models', url: `${SITE}/models` }]);
    const text = `<b>Pick a model</b>
Now: <b>${esc(label(cur))}</b>. "free" models work with free messages; the rest bill your balance.
Any other model: <code>/model provider/name</code>, copied from the models page.`;
    if (editMsg) return tg('editMessageText', { chat_id: chat, message_id: editMsg.message_id, text, parse_mode: 'HTML', disable_web_page_preview: true, ...kb(rows) });
    return send(chat, text, kb(rows));
  }

  async function setModel(chat, uid, id) {
    const m = await modelOf(id);
    if (!m) return send(chat, `No zero-retention model called <code>${esc(id)}</code> right now. Copy an ID from ghostkeyai.com/models.`);
    KEYS[uid].model = m.id; save();
    return send(chat, `Model: <b>${esc(label(m.id))}</b>${m.confidential ? ' · runs in a hardware enclave' : ''}
${m.freeEligible ? 'Works with free messages.' : `Bills your balance: $${m.in} in / $${m.out} out per million tokens.`}`);
  }

  // ---------- Markdown → HTML Telegram ----------
  function md(t) {
    return String(t).split('```').map((p, i) => {
      if (i % 2) return `<pre>${esc(p.replace(/^[\w+#.-]*\n/, '').replace(/\n$/, ''))}</pre>`;
      return esc(p)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
        .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
        .replace(/^(\s*)[-*]\s+/gm, '$1• ');
    }).join('');
  }
  // potong jawaban panjang di batas paragraf (batas Telegram 4096)
  function chunks(t, n = 3500) {
    const out = []; let s = String(t);
    while (s.length > n) { let i = s.lastIndexOf('\n\n', n); if (i < n * 0.5) i = s.lastIndexOf('\n', n); if (i < n * 0.5) i = n; out.push(s.slice(0, i)); s = s.slice(i).replace(/^\n+/, ''); }
    out.push(s); return out;
  }
  async function putFinal(chat, msgId, text, extra) {
    const r = await tg('editMessageText', { chat_id: chat, message_id: msgId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
    if (!r) await tg('editMessageText', { chat_id: chat, message_id: msgId, text: text.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), disable_web_page_preview: true, ...extra });
  }

  const ERR = {
    key_daily_limit_reached: 'Your Telegram key hit its daily limit. It resets at 00:00 UTC, or raise it on your account page.',
    insufficient_balance: 'Your balance is too low for this model. Top up on your account page, or pick a free model with /model.',
    sign_in: 'Your free messages are used up. Top up on your account page, or hold 100,000 $GHOST for 30 free messages a day.',
    model_needs_balance: 'Free messages work on budget models only. Pick one marked "free" with /model, or top up.',
    free_paused: 'Free messages are paused for today. Top up to keep going.',
    rate_limited: 'Too many messages in a minute. Wait a moment.',
    key_expired: 'Your Telegram key has expired. Make a new link on your account page.',
    invalid_api_key: 'This chat is no longer connected (the key was revoked). Make a new link on your account page.',
    bad_model: 'That model is not available right now. Pick another with /model.',
  };

  async function answer(msg, text) {
    const uid = msg.from.id, chat = msg.chat.id, u = KEYS[uid];
    if (busy.has(uid)) return send(chat, 'Still writing the last answer. One moment.');
    busy.add(uid);
    let s = sessions.get(uid);
    if (!s || Date.now() - s.at > IDLE_MS) s = { msgs: [], at: 0 };
    s.msgs.push({ role: 'user', content: text.slice(0, 12_000) });
    s.msgs = s.msgs.slice(-KEEP); s.at = Date.now(); sessions.set(uid, s);
    const model = u.model || DEFAULT_MODEL;
    await tg('sendChatAction', { chat_id: chat, action: 'typing' });
    const ph = await send(chat, `<i>${esc(label(model))} is thinking…</i>`);
    if (!ph) { busy.delete(uid); return; }
    try {
      const r = await fetch(SITE_API + '/v1/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(180_000),
        headers: { authorization: `Bearer ${u.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: true, max_tokens: 1800, messages: s.msgs }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => null);
        s.msgs.pop();
        const code = j?.error?.code || '';
        if (code === 'invalid_api_key') { delete KEYS[uid]; save(); }
        const btn = /balance|sign_in|limit|expired|invalid/.test(code) ? kb([[{ text: 'Account page', url: `${SITE}/account#telegram` }]]) : {};
        return putFinal(chat, ph.message_id, esc(ERR[code] || j?.error?.message || 'Something went wrong. You were not charged.'), btn);
      }
      let out = '', receipt = null, buf = '', last = Date.now();
      const dec = new TextDecoder();
      for await (const part of r.body) {
        buf += dec.decode(part, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const d = line.slice(5).trim(); if (d === '[DONE]') continue;
          try { const j = JSON.parse(d); if (j.ghostkey_receipt) receipt = j.ghostkey_receipt; const c = j.choices?.[0]?.delta?.content; if (c) out += c; } catch {}
        }
        // tulis bertahap: sunting pesan tiap ±1,1 detik selama masih muat satu pesan
        if (out && Date.now() - last > 1100 && out.length < 3500) { last = Date.now(); await tg('editMessageText', { chat_id: chat, message_id: ph.message_id, text: out + ' ▍', disable_web_page_preview: true }); }
      }
      out = out.trim();
      if (!out) { s.msgs.pop(); return putFinal(chat, ph.message_id, 'The model sent back an empty answer. You were not charged for free messages; try again or switch with /model.'); }
      s.msgs.push({ role: 'assistant', content: out }); s.msgs = s.msgs.slice(-KEEP);
      const foot = receipt
        ? `\n\n<i>${esc(label(receipt.model))} · ${money(receipt.costUsd)} · ${receipt.paidBy === 'free' ? `${receipt.freeLeft} free left` : `balance ${money(receipt.balanceUsd)}`}${receipt.keyDailyLimitLeftUsd != null ? ` · ${money(receipt.keyDailyLimitLeftUsd)} left today` : ''}</i>`
        : '';
      const btns = [[...(receipt?.generationId ? [{ text: 'Receipt', url: `${SITE}/api/receipt/${receipt.generationId}` }] : []), { text: 'Model', callback_data: 'dm:models' }, { text: 'New chat', callback_data: 'dm:new' }]];
      const parts = chunks(out);
      await putFinal(chat, ph.message_id, md(parts[0]) + (parts.length === 1 ? foot : ''), parts.length === 1 ? kb(btns) : {});
      for (let k = 1; k < parts.length; k++) {
        const lastPart = k === parts.length - 1;
        const m = await send(chat, '…');
        if (m) await putFinal(chat, m.message_id, md(parts[k]) + (lastPart ? foot : ''), lastPart ? kb(btns) : {});
      }
      console.log('[dm] jawab', uid, model, out.length, 'huruf');   // isi tidak pernah dicatat
    } catch (e) {
      s.msgs.pop();
      console.warn('[dm] galat', e.message);
      await putFinal(chat, ph.message_id, 'The model took too long or the connection dropped. Try again.');
    } finally { busy.delete(uid); }
  }

  // ---------- pintu masuk dari guard.mjs ----------
  // true = pesan sudah ditangani di sini; false = biarkan agen produk biasa yang menjawab
  async function onPrivate(msg, text) {
    const uid = msg.from.id, chat = msg.chat.id;
    const cmd = (text.match(/^\/(\w+)(@\w+)?/) || [])[1]?.toLowerCase();
    const arg = text.replace(/^\/\w+(@\w+)?\s*/, '').trim();
    if (cmd === 'start' && /^c_[A-Za-z0-9_-]{16,40}$/.test(arg)) {
      try {
        const r = await fetch(SITE_API + '/api/telegram/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: arg.slice(2) }), signal: AbortSignal.timeout(15_000) });
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.apiKey) return !!(await send(chat, 'This link was already used or is older than 15 minutes. Make a new one on your account page.', kb([[{ text: 'Account page', url: `${SITE}/account#telegram` }]])));
        await connect(msg, j.apiKey, 'tautan');
      } catch { await send(chat, 'Could not reach GHOSTKEY. Try the link again in a minute.'); }
      return true;
    }
    if (cmd === 'connect') {
      await tg('deleteMessage', { chat_id: chat, message_id: msg.message_id });   // kunci jangan tertinggal di riwayat chat
      if (!/^gk_live_[A-Za-z0-9_-]{20,}$/.test(arg)) { await send(chat, 'Send it as <code>/connect gk_live_…</code>, or use the Connect Telegram button on your account page (easier, no key to copy).'); return true; }
      await connect(msg, arg, 'kunci');
      return true;
    }
    const u = KEYS[uid];
    if (cmd === 'start' || cmd === 'help') {
      if (!u) await intro(chat);
      else { const info = await keyInfo(u.key); if (info.error) { delete KEYS[uid]; save(); await intro(chat); } else await welcome(chat, info, u.model || DEFAULT_MODEL); }
      return true;
    }
    if (cmd === 'privacy') {
      await send(chat, `<b>What sees your Telegram messages</b>
• <b>Telegram</b> can read chats with bots. That is why this mode is called convenient, not private.
• <b>The model</b> gets your messages through our zero-retention route: no wallet, no IP, no Telegram name or ID.
• <b>GHOSTKEY</b> keeps your last ${KEEP} messages in memory only, so the model has context. They are gone after 30 quiet minutes, /new, or a restart. Our database stores model, tokens, cost and time, never the text.
• <b>Your key</b> is stored by this bot so it can bill your account. /disconnect deletes it here; revoke it on your account page to kill it everywhere.

For anything private, use ${SITE}/app.`);
      return true;
    }
    if (!u) {
      if (['model', 'new', 'balance', 'disconnect'].includes(cmd)) { await intro(chat); return true; }
      return false;
    }
    if (cmd === 'model') { if (arg) await setModel(chat, uid, arg); else await modelMenu(chat, uid); return true; }
    if (cmd === 'new') { sessions.delete(uid); await send(chat, 'Fresh chat. The model no longer sees what came before.'); return true; }
    if (cmd === 'balance') {
      const i = await keyInfo(u.key);
      if (i.error) { await send(chat, esc(ERR[i.error] || 'Could not read your account.'), kb([[{ text: 'Account page', url: `${SITE}/account#telegram` }]])); return true; }
      await send(chat, `<b>${esc(quota(i))}</b>
Key <code>${esc(i.prefix)}…</code>${i.dailyCapUsd != null ? ` · spent ${money(i.spentTodayUsd)} of ${money(i.dailyCapUsd)} today` : ''}
Model: ${esc(label(u.model || DEFAULT_MODEL))}`, kb([[{ text: 'Top up / limits', url: `${SITE}/account#keys` }]]));
      return true;
    }
    if (cmd === 'disconnect') {
      delete KEYS[uid]; save(); sessions.delete(uid);
      await send(chat, 'Disconnected. The key is deleted from this bot. To kill it everywhere, revoke the "Telegram" key on your account page.', kb([[{ text: 'Account page', url: `${SITE}/account#keys` }]]));
      return true;
    }
    if (cmd) return false;                       // /ca /site dll ditangani guard
    if (!text.trim()) {
      if (msg.photo || msg.document || msg.voice) await send(chat, 'Telegram mode reads text only for now. Files and images work in the web app.');
      return true;
    }
    await answer(msg, text);
    return true;
  }

  async function onCallback(cq) {
    const uid = cq.from.id, chat = cq.message?.chat?.id;
    const [, act, arg] = String(cq.data).split(':');
    if (!chat || !KEYS[uid]) { await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Connect your account first: /start' }); return; }
    if (act === 'models') { await tg('answerCallbackQuery', { callback_query_id: cq.id }); return modelMenu(chat, uid); }
    if (act === 'new') { sessions.delete(uid); return tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Fresh chat started' }); }
    if (act === 'm') {
      const p = PICKS[Number(arg)];
      if (!p) return tg('answerCallbackQuery', { callback_query_id: cq.id });
      KEYS[uid].model = p[0]; save();
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: `Model: ${p[1]}` });
      return modelMenu(chat, uid, cq.message);
    }
    return tg('answerCallbackQuery', { callback_query_id: cq.id });
  }

  const count = () => Object.keys(KEYS).length;
  return { onPrivate, onCallback, count, INTRO, connected: (uid) => !!KEYS[uid] };
}

// Voice input (roadmap "Later" → dikirim 4 Des 2026).
// Alur: browser merekam (maks 2 menit) → WAV 16 kHz → server meneruskannya SEKALI ke model audio ZDR → teks kembali ke browser.
// Server tidak pernah menulis audio maupun teks transkrip ke disk/DB/log: yang dicatat hanya model, token, biaya, waktu, ID generasi.
// Pembayar: saldo (harga OpenRouter, tanpa markup) atau, tanpa saldo, gratis: tidak memakai jatah pesan,
// maks VOICE_FREE_PER_DAY klip per pengunjung per hari, biaya masuk pagu gratis harian situs.
import { createHash } from 'node:crypto';
import { config, usdToMicro, microToUsd } from './config.mjs';
import { getCatalog } from './openrouter.mjs';
import { hold, settle, release, available, canUseFree, bumpFreeCost, freeLeft, recordUsage } from './billing.mjs';
import { buildVoiceUpstream, redactVoice, STRIPPED, VOICE_FORMATS } from './privacy.mjs';
import { keyCapLeftMicro, spendable, keyHold, keyRelease, keySettle, keyExtra } from './chat.mjs';
import { getDaily, bumpDaily } from './db.mjs';

export const VOICE_STORED = ['model', 'tokens', 'cost', 'time', 'OpenRouter generation ID'];
export const VOICE_MAX_BYTES = 5 * 1024 * 1024;       // audio maks 5 MB (2 menit WAV 16 kHz mono ≈ 3.8 MB)
export const VOICE_MAX_SEC_WEB = 120;                  // tombol mic di chat: 2 menit
export const VOICE_MAX_SEC = 600;                      // API: sampai 10 menit (selama ≤ 5 MB)
export const VOICE_FREE_PER_DAY = 20;                  // klip gratis per pengunjung per hari UTC
// Model bawaan (urutan cadangan). Diuji 4 Des: transkrip persis, ±$0.001 per menit.
export const VOICE_DEFAULTS = ['google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite', 'google/gemini-3-flash-preview'];
const AUDIO_TOK_PER_SEC = 32;                          // perkiraan atas untuk penahanan (terukur ±25 token/detik)
const sha256 = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

const ERR = {
  bad_audio: 'Send one audio clip (WAV, MP3, FLAC, OGG, M4A, AAC, AIFF or WebM), base64 or as a file, up to 5 MB.',
  too_long: `Voice clips in the chat are limited to ${VOICE_MAX_SEC_WEB / 60} minutes.`,
  too_long_api: `Audio is limited to ${VOICE_MAX_SEC / 60} minutes and 5 MB per request.`,
  bad_voice_model: 'That model does not accept audio, or it has no zero-retention provider right now. See /v1/audio/models.',
  voice_free_used: `You have used today's ${VOICE_FREE_PER_DAY} free voice clips. They reset at 00:00 UTC, or add balance to keep going.`,
  free_paused: 'Free use is paused for today. Add balance to continue.',
  sign_in: 'Free voice clips need free messages left in this browser. Connect a wallet and add balance to keep going.',
  top_up: 'Your balance is too low for this clip. Add balance on your account page.',
  team_top_up: 'Your team balance is empty. Ask the team owner to add balance on their account page.',
  team_cap: 'You have used your daily team limit. It resets at 00:00 UTC, or the team owner can raise it.',
  key_cap: 'This API key has reached its daily spending limit. It resets at 00:00 UTC, or raise the limit on your account page.',
  upstream: 'The audio model returned an error. You were not charged.',
};
export const voiceErrText = (c) => ERR[c] || c;
const API_CODE = { top_up: 'insufficient_balance', team_top_up: 'insufficient_balance', key_cap: 'key_daily_limit_reached', team_cap: 'key_daily_limit_reached' };

// Model audio yang tersedia (hanya ZDR, bukan varian Confidential)
export async function voiceModels() {
  const c = await getCatalog();
  return c.list.filter((m) => m.audio && !m.confidential);
}
async function pickModel(id) {
  const c = await getCatalog();
  if (id) { const m = c.byId.get(String(id)); return m?.audio && !m.confidential ? m : null; }
  for (const d of VOICE_DEFAULTS) { const m = c.byId.get(d); if (m?.audio) return m; }
  return (await voiceModels()).sort((a, b) => a.zdrMaxAudio - b.zdrMaxAudio)[0] || null;
}

// Tebak format dari byte awal (supaya label format dari klien tidak bisa menipu)
export function sniffFormat(buf) {
  const s4 = buf.subarray(0, 4).toString('latin1'), s8 = buf.subarray(4, 8).toString('latin1');
  if (s4 === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WAVE') return 'wav';
  if (s4 === 'fLaC') return 'flac';
  if (s4 === 'OggS') return 'ogg';
  if (s4 === 'FORM' && /^AIF[FC]$/.test(buf.subarray(8, 12).toString('latin1'))) return 'aiff';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (s8 === 'ftyp') return 'm4a';
  if (s4.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0)) return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return 'aac';
  return null;
}

// Durasi: WAV dihitung tepat dari header; format lain diperkirakan dari ukuran (16 kbps = perkiraan atas)
export function audioSeconds(buf, fmt) {
  if (fmt === 'wav') {
    let o = 12, byteRate = 0;
    while (o + 8 <= buf.length) {
      const id = buf.subarray(o, o + 4).toString('latin1'), size = buf.readUInt32LE(o + 4);
      if (id === 'fmt ' && o + 16 <= buf.length) byteRate = buf.readUInt32LE(o + 16);
      if (id === 'data') return byteRate ? Math.min(size, buf.length - o - 8) / byteRate : 0;
      o += 8 + size + (size & 1);
    }
    return 0;
  }
  return buf.length / 2000;
}

// Puncak amplitudo WAV PCM 16-bit (0..1); null bila bukan PCM 16-bit. Dipakai untuk menolak keheningan total:
// model audio bisa mengarang kalimat dari rekaman hening, jadi klip seperti itu tidak pernah diteruskan.
export function wavPeak(buf) {
  let o = 12, bits = 0, fmt = 0;
  while (o + 8 <= buf.length) {
    const id = buf.subarray(o, o + 4).toString('latin1'), size = buf.readUInt32LE(o + 4);
    if (id === 'fmt ' && o + 24 <= buf.length) { fmt = buf.readUInt16LE(o + 8); bits = buf.readUInt16LE(o + 22); }
    if (id === 'data') {
      if (fmt !== 1 || bits !== 16) return null;
      const end = Math.min(buf.length - 1, o + 8 + size);
      let peak = 0;
      for (let i = o + 8; i + 1 <= end; i += 2) { const a = Math.abs(buf.readInt16LE(i)); if (a > peak) peak = a; }
      return peak / 32768;
    }
    o += 8 + size + (size & 1);
  }
  return null;
}
export const SILENCE_PEAK = 0.01;

// Mode tiruan (tanpa kunci OpenRouter): teks berlabel jelas, biaya = tarif model
const mockJson = (sec) => ({ id: null, choices: [{ message: { content: `Local test mode (mock): a ${Math.max(1, Math.round(sec))} second clip would be transcribed here.` } }],
  usage: { prompt_tokens: Math.ceil(sec * 25) + 60, completion_tokens: 20, prompt_tokens_details: { audio_tokens: Math.ceil(sec * 25) } } });

/**
 * Transkripsi satu klip. → [status, body]
 * opts: { account, key, clientId, ip, freeLimit, api, body: { audio (base64 | Buffer), format?, language?, model? } }
 */
export async function runVoice({ account = null, key = null, clientId = '', ip = '', freeLimit = config.freeMessages, api = false, body = {} }) {
  const fail = (status, code, extra = {}) => [status, api ? { error: { message: voiceErrText(code), code: API_CODE[code] || code } } : { error: code, message: voiceErrText(code), ...extra }];
  // ---- audio ----
  let buf = null;
  if (Buffer.isBuffer(body.audio)) buf = body.audio;
  else if (typeof body.audio === 'string') {
    const raw = body.audio.replace(/^data:audio\/[\w.+-]+;base64,/, '');
    if (raw.length > VOICE_MAX_BYTES * 1.37 || !B64.test(raw)) return fail(400, 'bad_audio');
    buf = Buffer.from(raw, 'base64');
  }
  if (!buf || buf.length < 44 || buf.length > VOICE_MAX_BYTES) return fail(buf && buf.length > VOICE_MAX_BYTES ? 413 : 400, 'bad_audio');
  const format = sniffFormat(buf);
  if (!format || !VOICE_FORMATS.includes(format)) return fail(400, 'bad_audio');
  const seconds = audioSeconds(buf, format);
  if (format === 'wav' && seconds <= 0) return fail(400, 'bad_audio');
  if (!api && format === 'wav' && seconds > VOICE_MAX_SEC_WEB + 1) return fail(400, 'too_long');
  if (seconds > VOICE_MAX_SEC + 1) return fail(400, api ? 'too_long_api' : 'too_long');
  const model = await pickModel(api ? body.model : null);
  if (!model) return fail(400, 'bad_voice_model');
  const language = typeof body.language === 'string' ? body.language.trim().slice(0, 12) : '';

  // ---- pembayar ----
  const maxTokens = Math.min(8000, Math.max(300, Math.ceil(seconds * 6) + 200));
  const holdUsd = (((Math.ceil(seconds) * AUDIO_TOK_PER_SEC + 300) * model.zdrMaxAudio + maxTokens * model.zdrMaxOut) / 1e6) * 1.5;
  let payer, heldMicro = 0;
  if (account && available(account.id) > 0) {
    if (keyCapLeftMicro(key) <= 0) return fail(402, key?.memberId ? 'team_cap' : 'key_cap');
    heldMicro = usdToMicro(holdUsd) + 1;
    if (spendable(account, key) < heldMicro) return fail(402, keyCapLeftMicro(key) < available(account.id) ? (key?.memberId ? 'team_cap' : 'key_cap') : key?.memberId ? 'team_top_up' : 'top_up');
    if (!hold(account.id, heldMicro)) return fail(402, 'top_up');
    keyHold(key, heldMicro);
    payer = { account: true, source: api ? 'voice_api' : 'voice' };
  } else {
    if (key?.memberId) return fail(402, 'team_top_up');
    // gratis: model bawaan saja, klip ≤ 2 menit, butuh jatah pesan tersisa (tidak dipakai), batas klip harian
    const f = canUseFree(clientId, ip, freeLimit);
    if (!f.ok) return fail(402, f.reason === 'free_paused' ? 'free_paused' : account ? 'top_up' : 'sign_in');
    if (seconds > VOICE_MAX_SEC_WEB + 1) return fail(402, 'top_up');
    if (api && body.model && model.id !== (await pickModel(null))?.id) return fail(402, 'top_up');   // gratis: model bawaan saja
    if (getDaily(`voice:${clientId}`).count >= VOICE_FREE_PER_DAY) return fail(402, 'voice_free_used');
    payer = { free: true, source: api ? 'voice_free_api' : 'voice_free' };
  }

  // ---- keheningan total: jawab kosong tanpa memanggil model (tanpa biaya, tidak memakai klip gratis) ----
  const peak = format === 'wav' ? wavPeak(buf) : null;
  if (peak != null && peak < SILENCE_PEAK) {
    if (payer.account) { release(account.id, heldMicro); keyRelease(key, heldMicro); }
    const receipt = { kind: 'voice', model: model.id, modelName: model.name, seconds: Math.round(seconds * 10) / 10, format, bytes: buf.length, silent: true,
      tokensIn: 0, tokensOut: 0, audioTokens: 0, costUsd: 0, costSource: 'not_sent', paidBy: payer.free ? 'free' : 'balance', forwarded: null,
      stripped: STRIPPED, stored: VOICE_STORED, audioStored: false, transcriptStored: false, mock: !config.openrouterKey, generationId: null, verifyUrl: null };
    return api ? [200, { text: '', duration: receipt.seconds, model: model.id, ghostkey_receipt: receipt }] : [200, { text: '', receipt }];
  }

  // ---- satu panggilan ke OpenRouter ----
  const data = buf.toString('base64');
  let up = buildVoiceUpstream({ modelId: model.id, data, format, language, maxTokens });
  let bodyStr = JSON.stringify(up.body);
  let json;
  const call = async () => {
    const res = await fetch(up.url, { method: 'POST', headers: up.headers, body: bodyStr, signal: AbortSignal.timeout(120_000) });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || j.error) { const e = new Error(`upstream_${res.status}`); e.status = res.status; e.detail = JSON.stringify(j?.error?.message ?? j?.error ?? '').slice(0, 200); throw e; }
    return j;
  };
  try {
    if (!config.openrouterKey) json = mockJson(seconds);
    else {
      try { json = await call(); }
      catch (e) {
        // sebagian model menolak opsi "reasoning off": ulangi sekali tanpa opsi itu
        if (!(e.status >= 400 && e.status < 500 && e.status !== 402)) throw e;
        up = buildVoiceUpstream({ modelId: model.id, data, format, language, maxTokens, reasoningOff: false });
        bodyStr = JSON.stringify(up.body);
        json = await call();
      }
    }
  } catch (e) {
    if (payer.account) { release(account.id, heldMicro); keyRelease(key, heldMicro); }
    console.warn('[voice] hulu gagal', model.id, e.message, e.detail || '');   // tanpa audio, tanpa teks
    return fail(e.status && e.status < 500 && e.status !== 402 ? 400 : 502, 'upstream');
  }

  const msg = json.choices?.[0]?.message || {};
  let text = typeof msg.content === 'string' ? msg.content.trim() : '';
  if (/^(["'“]).*(["'”])$/s.test(text)) text = text.slice(1, -1).trim();     // kutip pembungkus
  text = text.slice(0, 20_000);
  const u = json.usage || {};
  const tokensIn = u.prompt_tokens ?? 0, tokensOut = u.completion_tokens ?? 0;
  const audioTokens = u.prompt_tokens_details?.audio_tokens ?? null;
  const upCost = Number.isFinite(Number(u.cost)) ? Number(u.cost) : null;
  const rateUsd = ((audioTokens ?? tokensIn) * model.audioIn + Math.max(0, tokensIn - (audioTokens ?? tokensIn)) * model.in + tokensOut * model.out) / 1e6;
  const costMicro = Math.round((upCost ?? rateUsd) * 1e6);
  const genId = typeof json.id === 'string' && json.id.startsWith('gen-') ? json.id : null;
  const usage = { account_id: account?.id ?? null, client_id: payer.free ? clientId : null, source: payer.source, model: model.id,
    tokens_in: tokensIn, tokens_out: tokensOut, gen_id: genId, member_id: key?.memberId ?? null };
  let balanceMicro = null;
  if (payer.free) {
    bumpFreeCost(ip, costMicro, clientId);        // masuk pagu gratis harian; jatah pesan pengunjung TIDAK berkurang
    bumpDaily(`voice:${clientId}`, 1, costMicro);
    recordUsage({ ...usage, cost_micro: costMicro });
  } else { balanceMicro = settle(account.id, heldMicro, costMicro, usage); keySettle(key, heldMicro, costMicro); }

  const receipt = {
    kind: 'voice', model: model.id, modelName: model.name, seconds: Math.round(seconds * 10) / 10, format, bytes: buf.length,
    tokensIn, tokensOut, audioTokens, rateAudioIn: model.audioIn, rateIn: model.in, rateOut: model.out,
    costUsd: microToUsd(costMicro), costSource: upCost == null ? 'rates' : 'openrouter_usage_cost',
    paidBy: payer.free ? 'free' : 'balance', balanceUsd: payer.free ? null : microToUsd(balanceMicro),
    freeLeft: payer.free ? freeLeft(clientId, freeLimit) : null,
    voiceFreeLeft: payer.free ? Math.max(0, VOICE_FREE_PER_DAY - getDaily(`voice:${clientId}`).count) : null,
    forwarded: redactVoice(up), stripped: STRIPPED, stored: VOICE_STORED, audioStored: false, transcriptStored: false,
    mock: !config.openrouterKey, generationId: genId, forwardedSha256: sha256(bodyStr), verifyUrl: genId ? `/api/receipt/${genId}` : null,
    ...keyExtra(key),
  };
  if (!api) return [200, { text, receipt }];
  return [200, { text, duration: receipt.seconds, model: model.id, ghostkey_receipt: receipt }];
}

// multipart/form-data sederhana (untuk /v1/audio/transcriptions gaya OpenAI): ambil `file` + kolom teks
export function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = Buffer.from('--' + (m[1] || m[2]).trim());
  const out = { fields: {}, file: null };
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (buf.subarray(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(boundary, start);
    if (next === -1) break;
    const part = buf.subarray(start + 2, next - 2);              // lewati \r\n di awal & sebelum batas berikutnya
    const sep = part.indexOf('\r\n\r\n');
    if (sep !== -1) {
      const head = part.subarray(0, sep).toString('utf8'), content = part.subarray(sep + 4);
      const name = /name="([^"]*)"/i.exec(head)?.[1];
      if (name === 'file' && /filename=/i.test(head)) out.file = content;
      else if (name) out.fields[name] = content.toString('utf8').slice(0, 200);
    }
    pos = next;
  }
  return out;
}

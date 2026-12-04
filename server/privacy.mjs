// Privasi GHOSTKEY — SATU-SATUNYA tempat permintaan ke OpenRouter dibentuk.
// Dipakai chat web (/api/chat), API (/v1/chat/completions), dan inspector publik (/api/inspect),
// jadi yang diperlihatkan inspector = yang benar-benar dikirim.
//
// Yang TIDAK pernah ikut ke hulu:
//   - IP, user agent, cookie, atau header apa pun dari klien (header di bawah ditulis tetap oleh server);
//   - dompet & ID akun (tidak ada kolomnya di badan permintaan);
//   - kolom `user`, `metadata`, `provider` dari klien, dan kolom lain di luar daftar izin.
// Yang SELALU dipaksa: provider: { zdr: true, data_collection: 'deny' } → hanya penyedia Zero Data Retention.
import { config } from './config.mjs';

export const UPSTREAM_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const ZDR_LIST_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';

// Yang dicopot sebelum permintaan meninggalkan server (ditampilkan di struk & inspector)
export const STRIPPED = ['ip_address', 'user_agent', 'cookies', 'wallet_address', 'account_id', 'user_field'];

// Parameter OpenAI dari klien yang boleh diteruskan (selain model, messages, stream, max_tokens)
export const ALLOWED_EXTRA = ['temperature', 'top_p', 'stop', 'tools', 'tool_choice', 'response_format', 'seed',
  'presence_penalty', 'frequency_penalty'];

// Kebijakan penyedia yang selalu dipaksa (tidak bisa ditimpa klien)
export const FORCED_PROVIDER = Object.freeze({ zdr: true, data_collection: 'deny' });

// Pencarian web: HANYA lewat opsi server ini (bukan `plugins` atau server tool dari klien), mati bawaan.
// Mesin dikunci ke Exa (bukan "native" penyedia model) supaya tarif & penerima kueri selalu sama dan bisa ditulis jujur.
// ZDR tetap dipaksa untuk model; kueri pencarian sendiri dijalankan Exa di bawah kebijakan Exa (bukan ZDR).
export const WEB_PLUGIN = Object.freeze({ id: 'web', engine: 'exa', max_results: 5 });
export const WEB_SEARCH = Object.freeze({
  engine: 'Exa', via: 'OpenRouter web plugin', maxResults: WEB_PLUGIN.max_results,
  feeUsd: 0.007,              // tarif Exa "auto" di OpenRouter per pencarian (≤10 hasil), ikut masuk usage.cost
  extraTokens: 8000,          // cadangan token untuk cuplikan hasil yang disisipkan ke prompt (±2.4k terukur di uji)
  docs: 'https://openrouter.ai/docs/guides/features/web-search',
  policy: 'https://exa.ai/privacy-policy',
});

// Ambil hanya parameter yang diizinkan dari badan klien.
// `tools` hanya boleh berisi fungsi biasa: server tool OpenRouter (mis. "openrouter:web_search") dibuang,
// supaya pencarian web tidak bisa nyala diam-diam di luar sakelar di atas.
export function pickAllowed(body = {}) {
  const o = {};
  for (const k of ALLOWED_EXTRA) if (body[k] !== undefined) o[k] = body[k];
  if (Array.isArray(o.tools)) {
    o.tools = o.tools.filter((t) => t && (t.type === undefined || t.type === 'function'));
    if (!o.tools.length) { delete o.tools; delete o.tool_choice; }
  }
  return o;
}

// Kolom badan klien yang dibuang (untuk ditampilkan apa adanya)
const KNOWN = new Set(['model', 'messages', 'stream', 'max_tokens', 'max_completion_tokens', 'web_search', ...ALLOWED_EXTRA]);
export function droppedFields(body = {}) {
  return Object.keys(body || {}).filter((k) => !KNOWN.has(k));
}

/**
 * Bentuk permintaan hulu.
 * { modelId, messages, maxTokens, stream, extra, reasoningOff } →
 *   { url, headers, body }
 * - extra disaring lagi di sini (pertahanan berlapis): hanya ALLOWED_EXTRA yang lolos.
 * - reasoningOff: opsi SERVER (bukan dari klien) untuk pesan gratis — mematikan "thinking" tersembunyi.
 * - only: opsi SERVER dari katalog (varian Confidential) — satu penyedia saja, tanpa fallback. ZDR tetap dipaksa.
 * - web: opsi SERVER dari sakelar pengguna — menambah WEB_PLUGIN (Exa, 5 hasil). Tanpa sakelar: tidak ada `plugins` sama sekali.
 */
export function buildUpstream({ modelId, messages, maxTokens, stream = false, extra = {}, reasoningOff = false, only = null, web = false }) {
  const body = {
    ...pickAllowed(extra),
    model: modelId,
    messages,
    stream: !!stream,
    max_tokens: maxTokens,
    usage: { include: true },
    provider: { ...FORCED_PROVIDER, ...(only ? { only: [only], allow_fallbacks: false } : {}) },
  };
  if (reasoningOff) body.reasoning = { enabled: false };
  if (web) body.plugins = [{ ...WEB_PLUGIN }];
  return {
    url: UPSTREAM_URL,
    headers: {
      Authorization: `Bearer ${config.openrouterKey || 'sk-or-mock'}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': config.publicUrl,
      'X-Title': config.appTitle,
      // Ditulis eksplisit supaya runtime tidak menambah user agent lain; ini milik server, bukan pengguna.
      'User-Agent': 'GHOSTKEY-gateway',
    },
    body,
  };
}

// Gambar (Private image generation): satu permintaan chat/completions dengan `modalities`. Klien hanya memberi
// model, prompt, rasio, dan (opsional) satu gambar acuan; semuanya dibentuk di sini dengan ZDR dipaksa seperti chat.
export const IMAGE_ASPECTS = Object.freeze(['1:1', '16:9', '9:16', '4:3', '3:4']);
export function buildImageUpstream({ modelId, prompt, aspect = '1:1', textOut = false, ref = null }) {
  const content = ref ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: ref } }] : prompt;
  const body = {
    model: modelId,
    messages: [{ role: 'user', content }],
    modalities: textOut ? ['image', 'text'] : ['image'],
    image_config: { aspect_ratio: IMAGE_ASPECTS.includes(aspect) ? aspect : '1:1' },
    stream: false,
    usage: { include: true },
    provider: { ...FORCED_PROVIDER },
  };
  return { url: UPSTREAM_URL, headers: buildUpstream({ modelId, messages: [], maxTokens: 1 }).headers, body };
}

// Voice input: satu klip audio → teks. Klien hanya memberi audio (base64), formatnya, dan petunjuk bahasa (opsional);
// instruksi transkripsi ditulis server. ZDR dipaksa seperti chat. Audio tidak pernah ditulis ke disk/DB.
export const VOICE_FORMATS = Object.freeze(['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'aiff', 'webm']);
export const VOICE_INSTRUCTION = 'Transcribe this audio exactly as spoken, in the language it is spoken in. Keep the speaker\'s words; add normal punctuation. '
  + 'Return only the transcript, with no quotes, labels, timestamps or comments. Never guess, continue or invent words that are not clearly spoken. '
  + 'If there is no clear speech, return nothing.';
export function buildVoiceUpstream({ modelId, data, format = 'wav', language = '', maxTokens = 1200, reasoningOff = true }) {
  const lang = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language) ? ` The speaker is probably using the language with code "${language}".` : '';
  const body = {
    model: modelId,
    messages: [{ role: 'user', content: [{ type: 'text', text: VOICE_INSTRUCTION + lang }, { type: 'input_audio', input_audio: { data, format } }] }],
    temperature: 0,
    max_tokens: maxTokens,
    stream: false,
    usage: { include: true },
    provider: { ...FORCED_PROVIDER },
  };
  if (reasoningOff) body.reasoning = { enabled: false };
  return { url: UPSTREAM_URL, headers: buildUpstream({ modelId, messages: [], maxTokens: 1 }).headers, body };
}
// Salinan struk: audio base64 diganti keterangan ukurannya (isi audio tidak ikut ke struk maupun log)
export function redactVoice(upstream) {
  const v = redactForDisplay(upstream);
  v.body = JSON.parse(JSON.stringify(v.body));
  for (const p of v.body.messages?.[0]?.content || []) {
    if (p.type === 'input_audio') p.input_audio = { ...p.input_audio, data: `…(${Math.round((p.input_audio.data.length * 3) / 4 / 1024)} KB of ${p.input_audio.format} audio, not shown and not stored)` };
  }
  return v;
}

// Potong string sangat panjang (mis. gambar data:… base64) supaya struk tetap ringan dibaca.
function shorten(v) {
  if (typeof v === 'string') {
    if (v.startsWith('data:') && v.length > 120) return `${v.slice(0, 40)}…(${Math.round(v.length / 1024)} KB, shortened for display)`;
    return v;
  }
  if (Array.isArray(v)) return v.map(shorten);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorten(x)]));
  return v;
}

// Salinan aman untuk ditampilkan: kunci bersama disembunyikan, gambar base64 dipendekkan.
export function redactForDisplay(upstream) {
  return {
    url: upstream.url,
    method: 'POST',
    headers: { ...upstream.headers, Authorization: 'Bearer sk-or-…(GHOSTKEY shared key, hidden)' },
    body: shorten(upstream.body),
  };
}

// Header masuk yang tidak pernah diteruskan (semua header klien dibuang; daftar nama saja, tanpa nilai)
export function incomingNotSent(req) {
  const names = Object.keys(req.headers || {}).map((h) => h.toLowerCase());
  return ['ip_address (your connection address)', ...names];
}

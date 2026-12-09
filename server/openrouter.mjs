import { createHash } from 'node:crypto';
// Penghubung ke OpenRouter: katalog model (hanya yang punya penyedia ZDR) + chat (streaming & biasa).
// Badan & header permintaan hulu SELALU dibentuk oleh privacy.mjs buildUpstream().
import { config } from './config.mjs';
import { kvGet, kvSet } from './db.mjs';
import { buildUpstream, ZDR_LIST_URL, WEB_SEARCH } from './privacy.mjs';
import { CONF_MODELS, CONF_PROVIDER, CONF_SUFFIX, attestation, confInfo, refreshAttestations } from './confidential.mjs';

const BASE = 'https://openrouter.ai/api/v1';
const CATALOG_TTL = 10 * 60_000;     // 10 menit (harga OpenRouter bisa berubah dalam sejam; 26 Nov: 242/243 karena salinan per jam)
let catalog = null;                  // { at, list, byId, source }
let refreshing = null;

// Nama lab yang rapi untuk ditampilkan
const LABS = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', 'x-ai': 'xAI', deepseek: 'DeepSeek',
  'meta-llama': 'Meta', meta: 'Meta', mistralai: 'Mistral', qwen: 'Qwen', moonshotai: 'Moonshot', 'z-ai': 'Z.ai',
  minimax: 'MiniMax', cohere: 'Cohere', nvidia: 'NVIDIA', perplexity: 'Perplexity', microsoft: 'Microsoft',
  amazon: 'Amazon', tencent: 'Tencent', baidu: 'Baidu',
};
const perM = (perTok) => +(Number(perTok || 0) * 1e6).toFixed(4);   // USD per 1 juta token

// Gabungkan daftar model + daftar endpoint ZDR → hanya model teks berbayar yang punya ≥1 endpoint ZDR.
export function mergeCatalog(models, zdrEndpoints, attested = (id) => attestation(id)?.ok) {
  const zdrBy = new Map();
  for (const e of zdrEndpoints || []) {
    if (!e?.model_id) continue;
    if (!zdrBy.has(e.model_id)) zdrBy.set(e.model_id, []);
    zdrBy.get(e.model_id).push(e);
  }
  const list = [];
  for (const m of models || []) {
    const eps = zdrBy.get(m.id);
    if (!eps?.length) continue;
    if (!(Number(m.pricing?.prompt) >= 0 && Number(m.pricing?.completion) > 0)) continue;   // buang ":free" & harga aneh
    if (!(m.architecture?.output_modalities || ['text']).includes('text')) continue;
    const inM = perM(m.pricing.prompt), outM = perM(m.pricing.completion);
    // Harga endpoint ZDR termahal — hanya untuk menahan saldo dengan aman (tagihan tetap usage.cost dari OpenRouter)
    const zdrMaxIn = Math.max(inM, ...eps.map((e) => perM(e.pricing?.prompt)));
    const zdrMaxOut = Math.max(outM, ...eps.map((e) => perM(e.pricing?.completion)));
    const [labKey] = m.id.split('/');
    list.push({
      id: m.id,
      name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''),
      lab: LABS[labKey] || labKey,
      context: m.context_length || 0,
      in: inM,
      out: outM,
      vision: (m.architecture?.input_modalities || []).includes('image'),
      // Voice input: model yang menerima audio + tarif audio (per 1 juta token audio; endpoint ZDR termahal untuk penahanan)
      audio: (m.architecture?.input_modalities || []).includes('audio'),
      audioIn: perM(m.pricing?.audio ?? m.pricing?.prompt),
      zdrMaxAudio: Math.max(perM(m.pricing?.audio ?? m.pricing?.prompt), ...eps.map((e) => perM(e.pricing?.audio ?? e.pricing?.prompt))),
      tools: (m.supported_parameters || []).includes('tools'),
      freeEligible: outM > 0 && zdrMaxOut <= config.freeMaxOutPerM,
      zdr: true,
      zdrProviders: [...new Set(eps.map((e) => e.provider_name).filter(Boolean))].sort(),
      zdrMaxIn, zdrMaxOut,
      created: m.created || 0,
    });
    // Varian Confidential: rute dikunci ke penyedia TEE (tanpa fallback), hanya selama atestasinya terbukti
    const ce = CONF_MODELS[m.id] && attested(m.id) && eps.find((e) => e.provider_name === CONF_PROVIDER.name);
    if (ce) {
      const ci = perM(ce.pricing?.prompt), co = perM(ce.pricing?.completion);
      if (co > 0) list.push({
        ...list.at(-1),
        id: m.id + CONF_SUFFIX, upstreamId: m.id, only: CONF_PROVIDER.slug,
        name: `${list.at(-1).name} (Confidential)`,
        in: ci, out: co, zdrMaxIn: ci, zdrMaxOut: co,
        freeEligible: co <= config.freeMaxOutPerM,
        vision: false,                                  // rute TEE: teks saja (gambar tidak dijamin didukung)
        audio: false,                                   // rute TEE: tanpa audio
        tools: (ce.supported_parameters || []).includes('tools'),
        zdrProviders: [CONF_PROVIDER.name],
        context: ce.context_length || list.at(-1).context,
        confidential: confInfo(m.id),
      });
    }
  }
  list.sort((a, b) => b.created - a.created);
  return list;
}

// ---------- Katalog model gambar (Private image generation, 2 Des) ----------
// Hanya model berkeluaran gambar yang punya endpoint ZDR DAN bisa dipanggil lewat chat/completions.
// Model Krea hanya melayani /api/v1/images (bukan chat) → dilewati dulu.
const IMAGE_CHAT_BLOCK = /^krea\//;
// Batas atas token gambar per gambar untuk menahan saldo (terukur 1 Des: Gemini 2.5 Flash Image 1290, MAI 2.7 Flash 1020).
// Tagihan tetap usage.cost dari OpenRouter; tahanan dilepas sesudahnya.
export const IMAGE_TOKENS_HOLD = 2600;
const IMAGE_TOKENS_TYPICAL = 1290;
export function mergeImageCatalog(models, zdrEndpoints) {
  const zdrBy = new Map();
  for (const e of zdrEndpoints || []) { if (!e?.model_id) continue; (zdrBy.get(e.model_id) || zdrBy.set(e.model_id, []).get(e.model_id)).push(e); }
  const list = [];
  for (const m of models || []) {
    const outMods = m.architecture?.output_modalities || [];
    if (!outMods.includes('image') || IMAGE_CHAT_BLOCK.test(m.id)) continue;
    const eps = zdrBy.get(m.id);
    if (!eps?.length) continue;
    const imgOut = Math.max(Number(m.pricing?.image_output || 0), ...eps.map((e) => Number(e.pricing?.image_output || 0)));
    if (!(imgOut > 0)) continue;                                   // tanpa harga token gambar = tidak bisa ditagih jujur
    const pIn = Math.max(Number(m.pricing?.prompt || 0), ...eps.map((e) => Number(e.pricing?.prompt || 0)));
    const pOut = Math.max(Number(m.pricing?.completion || 0), ...eps.map((e) => Number(e.pricing?.completion || 0)));
    const [labKey] = m.id.split('/');
    list.push({
      id: m.id,
      name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''),
      lab: LABS[labKey] || labKey,
      imageOutPerM: perM(imgOut), inPerM: perM(pIn), outPerM: perM(pOut),
      text: outMods.includes('text'),                                // Gemini bisa menulis keterangan di samping gambar
      refs: (m.architecture?.input_modalities || []).includes('image'),  // bisa menerima gambar acuan
      estUsd: +(IMAGE_TOKENS_TYPICAL * imgOut + 60 * pIn).toFixed(4),
      holdUsd: +(IMAGE_TOKENS_HOLD * imgOut + 1500 * pIn + 600 * pOut + 0.002).toFixed(4),
      zdr: true,
      zdrProviders: [...new Set(eps.map((e) => e.provider_name).filter(Boolean))].sort(),
      created: m.created || 0,
    });
  }
  list.sort((a, b) => a.estUsd - b.estUsd);
  return list;
}
export const publicImageModel = (m) => ({ id: m.id, name: m.name, lab: m.lab, imageOutPerM: m.imageOutPerM, inPerM: m.inPerM, outPerM: m.outPerM,
  estUsd: m.estUsd, holdUsd: m.holdUsd, text: m.text, refs: m.refs, zdr: true, zdrProviders: m.zdrProviders });

// Bentuk publik /api/models
export const publicModel = (m) => ({
  id: m.id, name: m.name, lab: m.lab, context: m.context, in: m.in, out: m.out, vision: m.vision, tools: m.tools,
  freeEligible: m.freeEligible, zdr: m.zdr, zdrProviders: m.zdrProviders, zdrMaxIn: m.zdrMaxIn, zdrMaxOut: m.zdrMaxOut,
  ...(m.confidential ? { confidential: m.confidential, baseId: m.upstreamId } : {}),
});

// Model & rute yang dikirim ke OpenRouter untuk satu entri katalog (varian Confidential → id asli + provider.only)
export const upstreamOf = (m) => ({ modelId: m.upstreamId || m.id, only: m.only || null });

const setCatalog = (list, at, source, images = [], missing = []) => { catalog = { at, list, byId: new Map(list.map((m) => [m.id, m])), images, imageById: new Map(images.map((m) => [m.id, m])), missing, missingById: new Map(missing.map((m) => [m.id, m])), source }; return catalog; };

// Model OpenRouter yang BELUM ada di GHOSTKEY (bahan "Holders suggest models"). Varian ber-akhiran (:free, :batch, :tee …)
// dan alias "~…-latest" dibuang supaya satu model = satu baris. why: 'no_zdr' = belum ada penyedia ZDR sama sekali,
// 'unsupported' = ada di daftar ZDR tapi belum bisa dipakai di sini (mis. keluaran video/audio, tanpa harga).
export function missingCatalog(models, zdrEndpoints, haveIds) {
  const zdr = new Set((zdrEndpoints || []).map((e) => e?.model_id).filter(Boolean));
  const out = [], seen = new Set();
  for (const m of models || []) {
    const id = String(m?.id || '');
    if (!id || id.includes(':') || id.startsWith('~') || !id.includes('/') || id.startsWith('openrouter/') || haveIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    const [labKey] = id.split('/');
    out.push({ id, name: String(m.name || id).replace(/^[^:]+:\s*/, ''), lab: LABS[labKey] || labKey, created: m.created || 0,
      why: zdr.has(id) ? 'unsupported' : 'no_zdr' });
  }
  out.sort((a, b) => b.created - a.created);
  return out;
}

async function fetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

async function refresh() {
  try {
    // /models bawaan hanya model berkeluaran teks; model gambar-saja (mis. Microsoft MAI) perlu ?output_modalities=image
    const [m, z, mi] = await Promise.all([fetchJson(`${BASE}/models`), fetchJson(ZDR_LIST_URL), fetchJson(`${BASE}/models?output_modalities=image`).catch(() => ({ data: [] })),
      refreshAttestations().catch(() => null)]);
    const list = mergeCatalog(m.data, z.data);
    if (!list.length) throw new Error('empty ZDR catalog');
    const seen = new Set((mi.data || []).map((x) => x.id));
    const images = mergeImageCatalog([...(mi.data || []), ...m.data.filter((x) => !seen.has(x.id))], z.data);
    const missing = missingCatalog([...m.data, ...(mi.data || []).filter((x) => !m.data.some((y) => y.id === x.id))], z.data,
      new Set([...list.map((x) => x.id), ...images.map((x) => x.id)]));
    kvSet('catalog', { at: Date.now(), list, images, missing });
    return setCatalog(list, Date.now(), 'live', images, missing);
  } catch (e) {
    console.warn('[openrouter] katalog gagal diperbarui:', e.message);
    // Gagal ambil → pakai salinan terakhir di memori, lalu di DB; coba lagi ±1 menit kemudian
    if (catalog?.list.length) { catalog.at = Date.now() - CATALOG_TTL + 60_000; return catalog; }
    const saved = kvGet('catalog');
    return setCatalog(saved?.list || [], Date.now() - CATALOG_TTL + 60_000, saved ? 'db' : 'empty', saved?.images || [], saved?.missing || []);
  }
}

export async function getCatalog(force = false) {
  if (!force && catalog && Date.now() - catalog.at < CATALOG_TTL) return catalog;
  if (!refreshing) refreshing = refresh().finally(() => { refreshing = null; });
  return refreshing;
}

export async function imageModelInfo(id) {
  const c = await getCatalog();
  return c.imageById?.get(String(id || '')) || null;
}

export async function modelInfo(id) {
  const c = await getCatalog();
  return c.byId.get(String(id || '')) || null;
}

// Perkiraan biaya maksimum (USD) sebelum memanggil — untuk menahan saldo (pakai harga ZDR termahal).
const promptTokEstimate = (messages) => Math.ceil(JSON.stringify(messages).length / 3.2) + 50;
// Pencarian web: tarif tetap Exa + cuplikan hasil yang ikut dihitung sebagai token masukan
const webUsd = (model, web) => (web ? WEB_SEARCH.feeUsd + (WEB_SEARCH.extraTokens * model.zdrMaxIn) / 1e6 : 0);
export function estimateMaxUsd(model, messages, maxTokens, web = false) {
  return (promptTokEstimate(messages) * model.zdrMaxIn + maxTokens * model.zdrMaxOut) / 1e6 + webUsd(model, web);
}

// Token keluaran terbesar yang masih muat di saldo tersedia.
export function fitMaxTokens(model, messages, availableUsd, wanted, web = false) {
  const promptUsd = (promptTokEstimate(messages) * model.zdrMaxIn) / 1e6 + webUsd(model, web);
  if (model.zdrMaxOut <= 0) return wanted;
  const room = Math.floor(((availableUsd - promptUsd) * 1e6) / model.zdrMaxOut);
  return Math.max(0, Math.min(wanted, room));
}

// Biaya yang ditagih = usage.cost dari OpenRouter (harga OpenRouter, tanpa markup).
// Hanya kalau OpenRouter tidak mengirim angka (atau mode tiruan): hitung dari token × tarif model.
export function billedCost(model, tokensIn, tokensOut, upstream) {
  const rateUsd = (tokensIn * model.in + tokensOut * model.out) / 1e6;
  const up = upstream != null && Number.isFinite(Number(upstream)) ? Number(upstream) : null;
  return { costUsd: up ?? rateUsd, rateUsd, upstreamUsd: up, costSource: up == null ? 'rates' : 'openrouter_usage_cost' };
}

/**
 * Chat streaming. onDelta(chunkObj) dipanggil untuk tiap potongan (format OpenAI).
 * → { tokensIn, tokensOut, costUsd, text, finish, upstream (permintaan yang dikirim) }
 */
export async function streamChat({ model, messages, maxTokens, onDelta, signal, extra = {}, reasoningOff = false, web = false }) {
  const up = buildUpstream({ ...upstreamOf(model), messages, maxTokens, stream: true, extra, reasoningOff, web });
  const bodyStr = JSON.stringify(up.body);
  const forwardedSha256 = sha256(bodyStr);
  if (!config.openrouterKey) return { ...(await mockStream({ model, messages, maxTokens, onDelta, web })), upstream: up, genId: null, forwardedSha256 };

  const r = await fetch(up.url, { method: 'POST', signal, headers: up.headers, body: bodyStr });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    const err = new Error(`upstream_${r.status}`);
    err.detail = t.slice(0, 400);
    err.status = r.status;
    throw err;
  }

  let usage = null, text = '', finish = null, buf = '', genId = null;
  const annotations = [];
  const dec = new TextDecoder();
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;          // baris ": OPENROUTER PROCESSING" diabaikan
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let obj; try { obj = JSON.parse(data); } catch { continue; }
      if (obj.error) { const e = new Error('upstream_error'); e.detail = JSON.stringify(obj.error).slice(0, 400); throw e; }
      if (!genId && typeof obj.id === 'string' && obj.id.startsWith('gen-')) genId = obj.id;   // ID generasi OpenRouter
      if (obj.usage) usage = obj.usage;               // usage.cost tetap diteruskan: itulah yang ditagihkan
      const ch = obj.choices?.[0];
      if (ch?.delta?.content) text += ch.delta.content;
      if (Array.isArray(ch?.delta?.annotations)) annotations.push(...ch.delta.annotations);
      if (Array.isArray(ch?.message?.annotations)) annotations.push(...ch.message.annotations);
      if (ch?.finish_reason) finish = ch.finish_reason;
      delete obj.provider;                              // nama penyedia hulu tidak perlu diteruskan
      onDelta?.(obj);
    }
  }
  const tokensIn = usage?.prompt_tokens ?? 0;
  const tokensOut = usage?.completion_tokens ?? 0;
  return { tokensIn, tokensOut, ...billedCost(model, tokensIn, tokensOut, usage?.cost), text, finish, upstream: up, genId, forwardedSha256,
    sources: citationSources(annotations) };
}

/**
 * Chat tanpa streaming (/v1/chat/completions stream:false) — jawaban hulu diteruskan (tool_calls tetap utuh).
 * → { json, tokensIn, tokensOut, costUsd, upstream }
 */
export async function completeChat({ model, messages, maxTokens, extra = {}, signal, web = false }) {
  const up = buildUpstream({ ...upstreamOf(model), messages, maxTokens, stream: false, extra, web });
  const bodyStr = JSON.stringify(up.body);
  const forwardedSha256 = sha256(bodyStr);
  if (!config.openrouterKey) {
    let text = '';
    const r = await mockStream({ model, messages, maxTokens, web, onDelta: (c) => { text += c.choices[0].delta.content; } });
    return {
      json: { id: 'gen-mock', object: 'chat.completion', model: model.id, created: Math.floor(Date.now() / 1000),
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: r.tokensIn, completion_tokens: r.tokensOut, total_tokens: r.tokensIn + r.tokensOut } },
      ...r, upstream: up, genId: null, forwardedSha256,
    };
  }
  const res = await fetch(up.url, { method: 'POST', signal, headers: up.headers, body: bodyStr });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.error) {
    const err = new Error(`upstream_${res.status}`);
    err.status = res.status; err.detail = JSON.stringify(json?.error ?? json).slice(0, 400);
    throw err;
  }
  const u = json.usage || {};
  const tokensIn = u.prompt_tokens ?? 0, tokensOut = u.completion_tokens ?? 0;
  const b = billedCost(model, tokensIn, tokensOut, u.cost);
  delete json.provider;
  return { json, tokensIn, tokensOut, ...b, upstream: up, genId: typeof json.id === 'string' && json.id.startsWith('gen-') ? json.id : null, forwardedSha256,
    sources: citationSources(json.choices?.[0]?.message?.annotations || []) };
}

const sha256 = (t) => createHash('sha256').update(t, 'utf8').digest('hex');

// Sumber pencarian web dari anotasi url_citation (skema OpenAI yang dibakukan OpenRouter): hanya URL http(s) + judul, unik
export function citationSources(annotations = []) {
  const out = [], seen = new Set();
  for (const a of annotations) {
    const c = a?.type === 'url_citation' ? a.url_citation : null;
    const url = typeof c?.url === 'string' ? c.url.trim() : '';
    if (!/^https?:\/\//i.test(url) || url.length > 2000 || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: String(c.title || '').replace(/\s+/g, ' ').trim().slice(0, 200) });
    if (out.length >= 10) break;
  }
  return out;
}

// Mode tiruan untuk uji lokal tanpa kunci OpenRouter — jawaban jelas berlabel, biaya dihitung dari tarif.
async function mockStream({ model, messages, maxTokens, onDelta, web = false }) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const last = typeof lastUser === 'string' ? lastUser : (lastUser.find?.((p) => p.type === 'text')?.text ?? '');
  const reply = `[Local test mode (mock), no OpenRouter key set] You asked ${model.name}: "${String(last).slice(0, 80)}". ` +
    'Once an OPENROUTER_API_KEY is added, real answers stream here from a zero-retention provider.';
  const words = reply.split(' ').slice(0, Math.max(5, maxTokens));
  let text = '';
  for (const w of words) {
    const piece = (text ? ' ' : '') + w;
    text += piece;
    onDelta?.({ id: 'gen-mock', object: 'chat.completion.chunk', model: model.id, choices: [{ index: 0, delta: { content: piece } }] });
    await new Promise((r) => setTimeout(r, 4));
  }
  const tokensIn = Math.ceil(JSON.stringify(messages).length / 3.2);
  const tokensOut = words.length;
  // mode tiruan: sumber contoh berlabel jelas supaya tampilan daftar sumber bisa diuji tanpa kunci
  const sources = web ? [{ url: 'https://example.com/mock-source', title: 'Mock source (local test mode)' }] : [];
  return { tokensIn, tokensOut, ...billedCost(model, tokensIn, tokensOut, null), text, finish: 'stop', sources };
}

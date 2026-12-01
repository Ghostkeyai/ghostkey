// Private image generation (roadmap "Later" → dikirim 2 Des 2026).
// Alur: cek model (hanya ZDR), tahan saldo, satu panggilan ke OpenRouter, tagih usage.cost, kirim gambar LANGSUNG ke peminta.
// Server tidak pernah menulis gambar, prompt, atau gambar acuan ke disk/DB: yang dicatat hanya model, token, biaya, waktu, ID generasi.
import { createHash } from 'node:crypto';
import { config, usdToMicro, microToUsd } from './config.mjs';
import { imageModelInfo } from './openrouter.mjs';
import { hold, settle, release, available } from './billing.mjs';
import { buildImageUpstream, redactForDisplay, STRIPPED, IMAGE_ASPECTS } from './privacy.mjs';
import { keyCapLeftMicro, spendable, keyHold, keyRelease, keySettle, keyExtra } from './chat.mjs';

export const IMAGE_STORED = ['model', 'tokens', 'cost', 'time', 'OpenRouter generation ID'];
const MAX_PROMPT = 4000;
const MAX_REF_BYTES = 8 * 1024 * 1024;           // gambar acuan (data URL) maks ±8 MB
const REF_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const sha256 = (t) => createHash('sha256').update(t, 'utf8').digest('hex');

const ERR = {
  sign_in: 'Connect a wallet and add balance to make images. Images are not part of free messages.',
  image_balance: 'Image generation needs a balance. Add balance on your account page.',
  top_up: 'Your balance is too low for this image model. Add balance or pick a cheaper model.',
  team_top_up: 'Your team balance is empty. Ask the team owner to add balance on their account page.',
  team_cap: 'You have used your daily team limit. It resets at 00:00 UTC, or the team owner can raise it.',
  key_cap: 'This API key has reached its daily spending limit. It resets at 00:00 UTC, or raise the limit on your account page.',
  bad_image_model: 'Unknown image model, or it has no zero-retention provider right now. See /api/images/models.',
  bad_prompt: `Write a prompt of 1 to ${MAX_PROMPT} characters.`,
  bad_ref: 'The reference image must be a PNG, JPEG or WebP under 8 MB, and the model must accept images.',
  no_image: 'The model returned no image (often it declined the prompt). You were billed only what the provider charged, shown on the receipt.',
  upstream: 'The image provider returned an error. You were not charged.',
};
export const imageErrText = (c) => ERR[c] || c;
const API_CODE = { top_up: 'insufficient_balance', image_balance: 'insufficient_balance', team_top_up: 'insufficient_balance', key_cap: 'key_daily_limit_reached', team_cap: 'key_daily_limit_reached' };

// size gaya OpenAI ("1792x1024") → rasio terdekat
export function aspectFrom(b = {}) {
  const a = String(b.aspect || b.aspect_ratio || '');
  if (IMAGE_ASPECTS.includes(a)) return a;
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(String(b.size || ''));
  if (!m) return '1:1';
  const r = Number(m[1]) / Number(m[2]);
  return IMAGE_ASPECTS.map((x) => [x, Math.abs(Math.log(r / (x.split(':')[0] / x.split(':')[1])))]).sort((p, q) => p[1] - q[1])[0][0];
}

// Mode tiruan (tanpa kunci OpenRouter): SVG berlabel jelas, biaya = perkiraan model
function mockImage(model, prompt, aspect) {
  const [w, h] = aspect.split(':').map((x) => Number(x) * 64);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#121413"/><text x="50%" y="50%" fill="#9ff0c8" font-family="monospace" font-size="${Math.round(w / 40)}" text-anchor="middle">Local test mode (mock) · ${model.name}</text></svg>`;
  return { json: { id: null, choices: [{ message: { content: '', images: [{ type: 'image_url', image_url: { url: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') } }] } }],
    usage: { prompt_tokens: Math.ceil(prompt.length / 4), completion_tokens: 1290, completion_tokens_details: { image_tokens: 1290 } } } };   // tanpa cost → dihitung dari tarif
}

/**
 * Buat gambar. → [status, body]
 * opts: { account, key, body, api }. body: { model, prompt, aspect|aspect_ratio|size, image (data URL acuan, opsional) }
 */
export async function runImage({ account, key = null, body = {}, api = false }) {
  const fail = (status, code, extra = {}) => [status, api ? { error: { message: imageErrText(code), code: API_CODE[code] || code } } : { error: code, message: imageErrText(code), ...extra }];
  const model = await imageModelInfo(body.model);
  if (!model) return fail(400, 'bad_image_model');
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > MAX_PROMPT) return fail(400, 'bad_prompt');
  const ref = body.image == null || body.image === '' ? null : String(body.image);
  if (ref && (!model.refs || ref.length > MAX_REF_BYTES * 1.37 || !REF_RE.test(ref))) return fail(400, 'bad_ref');
  const aspect = aspectFrom(body);

  // Pembayar: saldo akun (atau saldo tim lewat kunci anggota). Gambar tidak pernah memakai jatah gratis.
  if (!account) return fail(401, 'sign_in');
  if (available(account.id) <= 0) return fail(402, key?.memberId ? 'team_top_up' : 'image_balance');
  if (keyCapLeftMicro(key) <= 0) return fail(402, key?.memberId ? 'team_cap' : 'key_cap');
  const heldMicro = usdToMicro(model.holdUsd) + 1;
  if (spendable(account, key) < heldMicro) {
    const code = keyCapLeftMicro(key) < available(account.id) ? (key?.memberId ? 'team_cap' : 'key_cap') : key?.memberId ? 'team_top_up' : 'top_up';
    return fail(402, code, { needUsd: model.holdUsd });
  }
  if (!hold(account.id, heldMicro)) return fail(402, 'top_up', { needUsd: model.holdUsd });
  keyHold(key, heldMicro);

  const up = buildImageUpstream({ modelId: model.id, prompt, aspect, textOut: model.text, ref });
  const bodyStr = JSON.stringify(up.body);
  const forwardedSha256 = sha256(bodyStr);
  let json;
  try {
    if (!config.openrouterKey) json = mockImage(model, prompt, aspect).json;
    else {
      const res = await fetch(up.url, { method: 'POST', headers: up.headers, body: bodyStr, signal: AbortSignal.timeout(150_000) });
      json = await res.json().catch(() => null);
      if (!res.ok || !json || json.error) { const e = new Error(`upstream_${res.status}`); e.status = res.status; e.detail = JSON.stringify(json?.error ?? json).slice(0, 300); throw e; }
    }
  } catch (e) {
    release(account.id, heldMicro); keyRelease(key, heldMicro);
    console.warn('[image] hulu gagal', model.id, e.message, e.detail || '');   // tanpa prompt
    return fail(e.status && e.status < 500 && e.status !== 402 ? 400 : 502, 'upstream');
  }

  const msg = json.choices?.[0]?.message || {};
  const images = (msg.images || []).map((x) => x?.image_url?.url).filter((u) => typeof u === 'string' && /^(data:image\/|https:\/\/)/.test(u)).slice(0, 4);
  const u = json.usage || {};
  const tokensIn = u.prompt_tokens ?? 0, tokensOut = u.completion_tokens ?? 0;
  const imageTokens = u.completion_tokens_details?.image_tokens ?? null;
  const upCost = Number.isFinite(Number(u.cost)) ? Number(u.cost) : null;
  const rateUsd = (tokensIn * model.inPerM + (imageTokens ?? tokensOut) * model.imageOutPerM) / 1e6;
  const costMicro = Math.round((upCost ?? rateUsd) * 1e6);
  const genId = typeof json.id === 'string' && json.id.startsWith('gen-') ? json.id : null;
  const balanceMicro = settle(account.id, heldMicro, costMicro, { account_id: account.id, source: api ? 'image_api' : 'image', model: model.id,
    tokens_in: tokensIn, tokens_out: tokensOut, gen_id: genId, member_id: key?.memberId ?? null });
  keySettle(key, heldMicro, costMicro);

  const receipt = {
    kind: 'image', model: model.id, images: images.length, aspect,
    tokensIn, tokensOut, imageTokens, rateIn: model.inPerM, rateImageOut: model.imageOutPerM,
    costUsd: microToUsd(costMicro), costSource: upCost == null ? 'rates' : 'openrouter_usage_cost',
    balanceUsd: microToUsd(balanceMicro), paidBy: 'balance',
    forwarded: redactForDisplay(up), stripped: STRIPPED, stored: IMAGE_STORED, imageStored: false,
    mock: !config.openrouterKey, generationId: genId, forwardedSha256, verifyUrl: genId ? `/api/receipt/${genId}` : null,
    ...keyExtra(key),
  };
  if (!images.length) return [422, api ? { error: { message: imageErrText('no_image'), code: 'no_image' }, ghostkey_receipt: receipt } : { error: 'no_image', message: imageErrText('no_image'), receipt }];
  const text = typeof msg.content === 'string' ? msg.content.trim().slice(0, 2000) : '';
  if (!api) return [200, { images, text, receipt }];
  return [200, { created: Math.floor(Date.now() / 1000), model: model.id,
    data: images.map((url) => url.startsWith('data:') ? { b64_json: url.slice(url.indexOf(',') + 1), mime_type: url.slice(5, url.indexOf(';')) } : { url }),
    ...(text ? { text } : {}), ghostkey_receipt: receipt }];
}

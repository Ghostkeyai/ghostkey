// Voice input di chat: rekam di browser (maks 2 menit) → ubah ke WAV 16 kHz mono di browser → POST /api/voice →
// teks masuk ke kotak pesan untuk diperiksa/diedit sebelum dikirim. Audio tidak disimpan di mana pun (server maupun browser).
import { api, esc, usd, pix } from '/js/common.js';

const MAX_SEC = 120;
const RATE = 16000;
let st = 'idle';                 // idle | asking | rec | work
let rec = null, stream = null, chunks = [], t0 = 0, tick = null, ac = null, analyser = null, cancelled = false, quietSince = 0;
let H = null;                    // { btn, note, textarea, clientId, payer(), onDone(receipt) }
const $ = (s) => document.querySelector(s);
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export const voiceSupported = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && (window.AudioContext || window.webkitAudioContext) && window.OfflineAudioContext);

// ---------- WAV ----------
// Rekaman (webm/opus di Chrome, mp4/aac di Safari) → PCM 16-bit mono 16 kHz
export async function toWav(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let decoded;
  try { decoded = await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { ctx.close?.(); }
  const frames = Math.max(1, Math.ceil(decoded.duration * RATE));
  const off = new OfflineAudioContext(1, frames, RATE);
  const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  let peak = 0; for (let i = 0; i < pcm.length; i++) { const a = Math.abs(pcm[i]); if (a > peak) peak = a; }
  return { wav: encodeWav(pcm, RATE), seconds: decoded.duration, peak };
}
export function encodeWav(pcm, rate) {
  const buf = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const x = Math.max(-1, Math.min(1, pcm[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return new Uint8Array(buf);
}
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------- Tampilan ----------
function paintBtn() {
  const b = H.btn;
  b.classList.toggle('on', st === 'rec');
  b.setAttribute('aria-pressed', st === 'rec' ? 'true' : 'false');
  b.disabled = st === 'work' || st === 'asking';
  b.setAttribute('aria-label', st === 'rec' ? 'Stop and transcribe' : 'Voice input: speak, then edit the text before sending');
  b.title = st === 'rec' ? 'Stop and transcribe' : `Voice input. Up to ${MAX_SEC / 60} minutes. Audio goes to a zero-retention model once and is not stored.`;
}
function note(html, cls = '') {
  const n = H.note;
  if (!html) { n.hidden = true; n.innerHTML = ''; n.className = 'voice-note'; return; }
  n.hidden = false; n.className = 'voice-note ' + cls; n.innerHTML = html;
}
function bars() {
  if (!analyser) return 0;
  const a = new Uint8Array(analyser.fftSize); analyser.getByteTimeDomainData(a);
  let peak = 0; for (const x of a) peak = Math.max(peak, Math.abs(x - 128));
  return Math.min(1, peak / 64);
}
function paintRec() {
  const s = (performance.now() - t0) / 1000;
  const lvl = bars();
  const meter = $('#vn-meter');
  if (meter) {
    // tanpa data level (hening, atau browser tidak memberi level) → gelombang tunggu lewat CSS
    if (lvl > 0.02) quietSince = 0; else if (!quietSince) quietSince = performance.now();
    const idle = !!quietSince && performance.now() - quietSince > 500;
    meter.classList.toggle('idle', idle);
    meter.querySelectorAll('i').forEach((el, i) => { const k = [0.55, 0.85, 1, 0.8, 0.6][i]; el.style.transform = idle ? '' : `scaleY(${Math.max(0.15, Math.min(1, lvl * k * 1.6))})`; });
    $('#vn-time').textContent = `${mmss(s)} / ${mmss(MAX_SEC)}`;
  }
  if (s >= MAX_SEC) stop();
}
function recHtml() {
  return `<span class="vn-dot" aria-hidden="true"></span><span class="vn-meter" id="vn-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
    <span class="t"><b>Listening</b> <span class="vn-time" id="vn-time">0:00 / ${mmss(MAX_SEC)}</span><span class="vn-sub">Audio stays in this tab until you stop. Then it goes once to a zero-retention model and is not stored.</span></span>
    <button class="act" type="button" data-vn="stop">Stop</button><button class="act ghost" type="button" data-vn="cancel" aria-label="Cancel recording (Esc)">Cancel</button>`;
}

function receiptHtml(r) {
  const paid = r.paidBy === 'free'
    ? `Free · ${r.voiceFreeLeft} voice clip${r.voiceFreeLeft === 1 ? '' : 's'} left today · your free messages are untouched`
    : r.paidBy === 'team' ? 'Paid by your team' : `Billed ${usd(r.costUsd, { max: 6 })} · ${usd(r.balanceUsd)} left`;
  const fwd = JSON.stringify(r.forwarded, null, 2);
  return `${pix('mic', 14)}<span class="t"><b>Transcribed ${r.seconds} s</b> with ${esc(r.modelName || r.model)} · cost ${usd(r.costUsd, { max: 6 })}${r.mock ? ' (local test mode)' : ''}. Check the text, then send.
      <span class="vn-sub">${paid}. Audio and transcript not stored.</span>
      <details class="vn-det"><summary>What we sent</summary>
        <dl class="vn-facts">
          <div><dt>Model</dt><dd>${esc(r.model)} (zero-data-retention route forced)</dd></div>
          <div><dt>Audio</dt><dd>${r.seconds} s ${esc(r.format.toUpperCase())}, ${Math.round(r.bytes / 1024)} KB, forwarded once, not stored</dd></div>
          <div><dt>Tokens</dt><dd>${r.tokensIn} in${r.audioTokens != null ? ` (${r.audioTokens} audio)` : ''} · ${r.tokensOut} out</dd></div>
          <div><dt>Removed</dt><dd>${r.stripped.map(esc).join(', ')}</dd></div>
          <div><dt>We keep</dt><dd>${r.stored.map(esc).join(', ')}</dd></div>
          ${r.generationId ? `<div><dt>Receipt</dt><dd><a href="${esc(r.verifyUrl)}" target="_blank" rel="noopener">${esc(r.generationId)}</a> · check it against OpenRouter's record</dd></div>` : ''}
        </dl>
        <pre class="vn-json">${esc(fwd)}</pre>
      </details></span>
    <button class="att-x" type="button" data-vn="close" aria-label="Close">${pix('cross', 12)}</button>`;
}

// ---------- Alur ----------
async function start() {
  if (st !== 'idle') return;
  st = 'asking'; paintBtn();
  note(`${pix('mic', 14)}<span class="t">Allow the microphone to start. Nothing is recorded before you allow it.</span>`, 'wait');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    st = 'idle'; paintBtn();
    const blocked = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
    note(`${pix('mic', 14)}<span class="t">${blocked ? 'Microphone access is blocked. Allow it from the icon in the address bar, then try again.' : 'No microphone was found on this device.'}</span><button class="att-x" type="button" data-vn="close" aria-label="Close">${pix('cross', 12)}</button>`, 'bad');
    return;
  }
  chunks = []; cancelled = false;
  try { rec = new MediaRecorder(stream); } catch { rec = new MediaRecorder(stream, {}); }
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  rec.onstop = finish;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ac = new AC(); ac.resume?.().catch(() => {}); analyser = ac.createAnalyser(); analyser.fftSize = 512; ac.createMediaStreamSource(stream).connect(analyser);
  } catch { analyser = null; }
  rec.start(250);
  t0 = performance.now(); quietSince = 0; st = 'rec'; paintBtn();
  note(recHtml(), 'rec');
  tick = setInterval(paintRec, 80);
}
function stopTracks() {
  clearInterval(tick); tick = null;
  stream?.getTracks().forEach((t) => t.stop()); stream = null;
  try { ac?.close(); } catch {} ac = null; analyser = null;
}
function stop() { if (st === 'rec' && rec?.state !== 'inactive') rec.stop(); }
function cancel() {
  if (st !== 'rec') return;
  cancelled = true; rec.stop();
}
async function finish() {
  const type = rec?.mimeType || chunks[0]?.type || 'audio/webm';
  const blob = new Blob(chunks, { type }); chunks = []; rec = null;
  stopTracks();
  if (cancelled) { st = 'idle'; paintBtn(); note(''); H.textarea.focus(); return; }
  st = 'work'; paintBtn();
  note(`<span class="vn-spin" aria-hidden="true"></span><span class="t"><b>Transcribing</b> on a zero-retention audio model…</span>`, 'wait');
  let out;
  try {
    const { wav, seconds, peak } = await toWav(blob);
    if (seconds < 0.4) throw Object.assign(new Error('That was too short to hear anything. Hold for a moment longer.'), { soft: true });
    // hening total (mic bisu / perangkat salah): jangan kirim. Model bisa mengarang teks dari keheningan.
    if (peak < 0.01) throw Object.assign(new Error('No sound reached the microphone. Check that the right microphone is selected and not muted. Nothing was sent.'), { soft: true });
    out = await api('/api/voice', { method: 'POST', body: { audio: b64(wav), clientId: H.clientId, ...(H.payer() === 'team' ? { payer: 'team' } : {}) } });
  } catch (e) {
    st = 'idle'; paintBtn();
    const msg = e.soft ? e.message : e.body?.message || (e.status ? e.message : 'This browser could not read the recording. Try again, or type instead.');
    note(`${pix('mic', 14)}<span class="t">${esc(msg)}</span><button class="att-x" type="button" data-vn="close" aria-label="Close">${pix('cross', 12)}</button>`, 'bad');
    return;
  }
  st = 'idle'; paintBtn();
  const ta = H.textarea, text = (out.text || '').trim();
  if (!text) {
    note(`${pix('mic', 14)}<span class="t">No speech was heard in that clip${out.receipt.silent ? ', so nothing was sent to a model' : `. Cost ${usd(out.receipt.costUsd, { max: 6 })}`}. Try again closer to the microphone.</span><button class="att-x" type="button" data-vn="close" aria-label="Close">${pix('cross', 12)}</button>`, 'bad');
  } else {
    const before = ta.value.slice(0, ta.selectionStart ?? ta.value.length), after = ta.value.slice(ta.selectionEnd ?? ta.value.length);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    ta.value = before + pad + text + after;
    const at = (before + pad + text).length;
    ta.focus(); ta.setSelectionRange(at, at);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    note(receiptHtml(out.receipt), 'done');
  }
  H.onDone?.(out.receipt);
}

export function initVoice(hooks) {
  H = hooks;
  if (!voiceSupported()) { H.btn.hidden = true; return; }
  H.btn.innerHTML = pix('mic', 16);
  paintBtn();
  H.btn.addEventListener('click', () => (st === 'rec' ? stop() : start()));
  H.note.addEventListener('click', (e) => {
    const a = e.target.closest('[data-vn]')?.dataset.vn;
    if (a === 'stop') stop(); else if (a === 'cancel') cancel(); else if (a === 'close') note('');
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && st === 'rec') { e.preventDefault(); e.stopPropagation(); cancel(); } }, true);
}
export const voiceBusy = () => st !== 'idle';
export const closeVoiceNote = () => { if (st === 'idle' && H) note(''); };

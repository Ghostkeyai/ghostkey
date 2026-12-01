// Tur singkat halaman chat (2 Des 2026): sorotan elemen asli satu per satu, bahasa sederhana.
// Muncul sekali untuk pengunjung baru; "Skip" di setiap langkah, Esc untuk keluar, panah kiri/kanan untuk pindah.
// Bisa diputar ulang dari tombol "Take the tour" (layar kosong) atau tautan "Tour" di sidebar.
// Disimpan di localStorage 'gk.tour' = 'done' (hanya penanda, bukan data pengguna).
const KEY = 'gk.tour';
export const STEPS_CHAT = [
  { center: true, title: 'Welcome to GHOSTKEY', text: 'Chat with 200+ AI models without giving away who you are. This takes about a minute.', next: 'Show me how', skip: 'Skip, I know it' },
  { el: '#model-btn', title: 'Pick a model', text: 'Tap here to choose from 200+ models: GPT, Claude, Gemini, DeepSeek and more. Each one shows its price, and every one runs on a provider that keeps nothing after answering.' },
  { el: '#prompt', pad: 10, title: 'Ask anything', text: 'Type here and press Enter. Before your question leaves our server, your wallet, IP address and device are removed. The model only sees the words.' },
  { el: '#att-btn', also: '#web-btn', title: 'PDFs and web search', text: 'Attach a PDF: your browser reads it, the file is never uploaded. Turn on Web to let the model search the internet for that one message. It switches itself off after sending.' },
  { el: '#meter', title: 'Free to start', text: 'You get free messages with no wallet. When you want more, sign in with a wallet and add balance from $5. You pay what OpenRouter charges, nothing on top.' },
  { el: '#cmp-btn', title: 'Not sure which model?', text: 'Compare asks two or three models the same question side by side. Keep the answer you like best.' },
  { el: '.under a[href="/privacy#inspector"]', pad: 6, title: 'Every answer has a receipt', text: 'Under each answer you see its exact cost and the exact request we sent. One click checks the cost against OpenRouter’s own record.' },
  { el: '#convs', fallback: '#side', title: 'Your chats stay with you', text: 'Chats are saved only in this browser, never on our server. Ghost mode (the switch next to New chat) does not even save them here.' },
  { center: true, title: 'You’re ready', text: 'Try one of the suggestions, or ask your own question. You can replay this tour anytime from “Tour” in the sidebar.', next: 'Start chatting', last: true },
];
// Halaman Private images
export const STEPS_IMAGES = [
  { center: true, title: 'Make images, privately', text: 'Only image models that keep nothing are listed here. Your picture comes straight back to this browser. A quick look at how it works.', next: 'Show me how', skip: 'Skip, I know it' },
  { el: '#im-model', title: 'Choose an image model', text: 'Each model shows about what one image costs. Every one runs on a provider that keeps nothing after answering.' },
  { el: '#im-prompt', title: 'Describe your image', text: 'Write what you want to see. Your prompt goes to the model without your wallet, IP or device, and we never store it.' },
  { el: '#im-aspects', title: 'Pick a shape', text: 'Square for a post, wide 16:9 for a banner, tall 9:16 for a story.' },
  { el: '#im-ref-wrap', title: 'Optional: start from a photo', text: 'Add a reference image and the model works from it. It is sent with your prompt and never kept.' },
  { el: '.im-ghost', title: 'Keep it, or not', text: 'Images are saved in this browser only. Tick this box and the image shows once and is gone when you leave.' },
  { el: '#im-pay', title: 'Pay only for what you make', text: 'Images use your balance, not free messages. We hold a small amount while it renders, then charge only what the provider billed.' },
  { el: '#im-gal', title: 'Your gallery', text: 'Every image you keep lands here with Download, Copy prompt and a Receipt that shows the exact cost.' },
  { center: true, title: 'You’re ready', text: 'Write a prompt and press Make image. You can replay this tour anytime with “Tour” at the top of the form.', next: 'Make an image', last: true, focus: '#im-prompt' },
];

const css = `
.tour-veil{position:fixed;inset:0;z-index:200;background:#05070680;backdrop-filter:blur(1.5px);-webkit-backdrop-filter:blur(1.5px);opacity:0;transition:opacity .25s}
.tour-veil.on{opacity:1}
.tour-spot{position:fixed;z-index:201;border-radius:12px;box-shadow:0 0 0 1px #9ff0c8b3,0 0 0 6px #9ff0c81f,0 0 0 9999px #050706b8;pointer-events:none;transition:all .35s cubic-bezier(.2,.7,.2,1)}
.tour-card{position:fixed;z-index:202;width:min(360px,calc(100vw - 24px));background:linear-gradient(180deg,#ffffff0d,#ffffff04),#111413f5;border:1px solid #ffffff24;border-radius:16px;
  box-shadow:0 40px 90px -30px #000,inset 0 1px 0 #ffffff14;padding:18px 18px 14px;color:var(--ink,#eceeed);font:400 14.5px/1.55 var(--font-ui,system-ui);transition:top .35s cubic-bezier(.2,.7,.2,1),left .35s cubic-bezier(.2,.7,.2,1),opacity .2s}
.tour-card .tc-step{font:500 10.5px/1 var(--font-mono,monospace);letter-spacing:.08em;text-transform:uppercase;color:#9ff0c8;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center}
.tour-card .tc-dots{display:flex;gap:4px}.tour-card .tc-dots i{width:5px;height:5px;border-radius:50%;background:#ffffff26}.tour-card .tc-dots i.on{background:#9ff0c8}
.tour-card h3{font:500 18px/1.25 var(--font-ui,system-ui);letter-spacing:-.01em;margin:0 0 6px}
.tour-card p{margin:0;color:#b4bcb8}
.tour-card .tc-row{display:flex;align-items:center;gap:8px;margin-top:16px}
.tour-card .tc-skip{margin-right:auto;background:none;border:0;color:#8d9691;font:inherit;font-size:13px;cursor:pointer;padding:6px 0;text-decoration:underline;text-underline-offset:3px}
.tour-card .tc-skip:hover{color:#eceeed}
.tour-card .tc-back{background:none;border:1px solid #ffffff24;color:#eceeed;border-radius:8px;padding:9px 13px;font:500 13px/1 var(--font-ui,system-ui);cursor:pointer}
.tour-card .tc-next{background:#eceeed;color:#0b0d0c;border:0;border-radius:8px;padding:10px 15px;font:500 13.5px/1 var(--font-ui,system-ui);cursor:pointer}
.tour-card .tc-next:hover{background:#fff}
.tour-card.center{left:50%!important;top:50%!important;transform:translate(-50%,-50%);width:min(420px,calc(100vw - 32px));padding:26px 24px 18px;text-align:left}
.tour-card.center h3{font-size:22px}
.tour-card .tc-ghost{width:72px;height:72px;margin:-6px 0 10px;display:block;filter:drop-shadow(0 12px 22px #000a);animation:tc-bob 3.2s ease-in-out infinite}
.tour-card .tc-guide{position:absolute;width:84px;height:84px;left:-46px;top:-58px;pointer-events:none;filter:drop-shadow(0 14px 22px #000b);animation:tc-bob 3.2s ease-in-out infinite}
.tour-card.flip .tc-guide{left:auto;right:-46px;transform:scaleX(-1)}
.tour-card.below .tc-guide{top:auto;bottom:-50px}
@keyframes tc-bob{50%{translate:0 -6px}}
@media (max-width:640px){.tour-card:not(.center){left:12px!important;right:12px;width:auto}.tour-card .tc-guide{width:60px;height:60px;left:auto;right:8px;top:-44px}.tour-card.flip .tc-guide{right:8px}.tour-card.below .tc-guide{top:auto;bottom:-40px;right:auto;left:8px}}
@media (prefers-reduced-motion:reduce){.tour-spot,.tour-card,.tour-veil{transition:none}.tc-guide,.tc-ghost{animation:none}}`;

let state = null;
let curKey = KEY;
const done = (k = KEY) => { try { return localStorage.getItem(k) === 'done'; } catch { return false; } };
const markDone = () => { try { localStorage.setItem(curKey, 'done'); } catch {} };
// terlihat = punya ukuran DAN berada di dalam layar (sidebar yang digeser keluar di HP tidak dihitung)
const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.right > 8 && r.left < innerWidth - 8 && getComputedStyle(el).visibility !== 'hidden'; };
const target = (s) => { if (s.center) return null; const el = document.querySelector(s.el); if (visible(el)) return el; const f = s.fallback && document.querySelector(s.fallback); return visible(f) ? f : null; };

// Mulai otomatis sekali untuk pengunjung baru (tanpa riwayat chat), sesudah halaman tenang
export function maybeStartTour({ hasChats = false, steps = STEPS_CHAT, key = KEY } = {}) {
  if (done(key) || hasChats) return;
  setTimeout(() => { if (!document.querySelector('.tour-card')) startTour({ steps, key }); }, 900);
}

export function startTour({ steps: list = STEPS_CHAT, key = KEY } = {}) {
  if (state) return;
  curKey = key;
  if (!document.getElementById('tour-css')) { const st = document.createElement('style'); st.id = 'tour-css'; st.textContent = css; document.head.appendChild(st); }
  const steps = list.filter((s) => s.center || target(s));   // langkah yang elemennya tak terlihat (mis. sidebar di HP) dilewati
  const veil = Object.assign(document.createElement('div'), { className: 'tour-veil' });
  const spot = Object.assign(document.createElement('div'), { className: 'tour-spot' });
  const card = document.createElement('div');
  card.className = 'tour-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-live', 'polite');
  document.body.append(veil, spot, card);
  requestAnimationFrame(() => veil.classList.add('on'));
  state = { steps, i: 0, veil, spot, card, prevFocus: document.activeElement };
  veil.addEventListener('click', () => end(true));
  addEventListener('keydown', onKey, true);
  addEventListener('resize', place);
  addEventListener('scroll', place, true);
  show(0);
}

function onKey(e) {
  if (!state) return;
  if (e.key === 'Escape') { e.preventDefault(); end(true); }
  else if (e.key === 'ArrowRight' || (e.key === 'Enter' && document.activeElement?.closest?.('.tour-card'))) { e.preventDefault(); go(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
}

function show(i) {
  const { steps, card, spot } = state;
  state.i = i;
  const s = steps[i], n = steps.filter((x) => !x.center).length, k = steps.slice(0, i + 1).filter((x) => !x.center).length;
  const dots = steps.filter((x) => !x.center).map((_, j) => `<i class="${j === k - 1 ? 'on' : ''}"></i>`).join('');
  card.className = 'tour-card' + (s.center ? ' center' : '');
  card.innerHTML = `${s.center ? '<img class="tc-ghost" src="/img/ghost-guide-256.webp" alt="" width="72" height="72">' : `<img class="tc-guide" src="/img/ghost-guide-256.webp" alt="" width="84" height="84"><div class="tc-step"><span>Step ${k} of ${n}</span><span class="tc-dots">${dots}</span></div>`}
    <h3>${s.title}</h3><p>${s.text}</p>
    <div class="tc-row">${s.last ? '<span style="margin-right:auto"></span>' : `<button type="button" class="tc-skip">${s.skip || 'Skip tour'}</button>`}
      ${i > 0 && !s.last ? '<button type="button" class="tc-back">Back</button>' : ''}
      <button type="button" class="tc-next">${s.next || (i === steps.length - 2 ? 'Finish' : 'Next')}</button></div>`;
  card.querySelector('.tc-skip')?.addEventListener('click', () => end(true));
  card.querySelector('.tc-back')?.addEventListener('click', () => go(-1));
  card.querySelector('.tc-next').addEventListener('click', () => go(1));
  spot.style.opacity = s.center ? '0' : '1';
  const el = target(s);
  if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  place();
  setTimeout(() => card.querySelector('.tc-next')?.focus({ preventScroll: true }), 50);
}

function place() {
  if (!state) return;
  const { steps, i, card, spot } = state;
  const s = steps[i];
  if (s.center) { card.style.left = ''; card.style.top = ''; return; }
  const el = target(s); if (!el) return;
  let r = el.getBoundingClientRect();
  const also = s.also && document.querySelector(s.also);
  if (visible(also)) { const a = also.getBoundingClientRect(); r = { left: Math.min(r.left, a.left), top: Math.min(r.top, a.top), right: Math.max(r.right, a.right), bottom: Math.max(r.bottom, a.bottom) }; }
  const pad = s.pad ?? 6;
  const box = { left: r.left - pad, top: r.top - pad, width: (r.right - r.left) + pad * 2, height: (r.bottom - r.top) + pad * 2 };
  Object.assign(spot.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
  if (innerWidth <= 640) {                                        // HP: kartu di atas atau bawah layar, di sisi yang tidak menutupi sorotan
    const low = box.top + box.height / 2 > innerHeight / 2;
    card.style.top = low ? '12px' : 'auto'; card.style.bottom = low ? 'auto' : '12px';
    card.classList.toggle('below', low); card.classList.remove('flip');
    return;
  }
  card.style.bottom = 'auto';
  const cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
  let top = box.top + box.height + gap;                           // utamakan di bawah elemen
  if (top + ch > innerHeight - 12) top = box.top - ch - gap;      // tidak muat → di atas
  if (top < 12) top = Math.min(innerHeight - ch - 12, Math.max(12, box.top));
  let left = box.left + box.width / 2 - cw / 2;
  left = Math.max(12, Math.min(innerWidth - cw - 12, left));
  card.style.left = left + 'px'; card.style.top = top + 'px';
  // hantu pemandu menghadap sorotan: kartu di atas sorotan → hantu di bawah kartu; sorotan di kiri → hantu dicerminkan
  card.classList.toggle('below', top < box.top);
  card.classList.toggle('flip', box.left + box.width / 2 < left + cw / 2 - 40);
}

function go(d) {
  if (!state) return;
  const j = state.i + d;
  if (j < 0) return;
  if (j >= state.steps.length) return end(false);
  show(j);
}

function end(skipped) {
  if (!state) return;
  const { veil, spot, card, prevFocus } = state;
  markDone();
  removeEventListener('keydown', onKey, true);
  removeEventListener('resize', place);
  removeEventListener('scroll', place, true);
  veil.classList.remove('on'); card.style.opacity = '0'; spot.style.opacity = '0';
  setTimeout(() => { veil.remove(); spot.remove(); card.remove(); }, 250);
  const last = state.steps.at(-1);
  state = null;
  const p = document.querySelector(last?.focus || '#prompt');
  if (!skipped && p) p.focus(); else prevFocus?.focus?.({ preventScroll: true });
}

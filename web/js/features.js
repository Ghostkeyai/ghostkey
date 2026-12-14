// Halaman fitur: satu daftar semua yang SUDAH jalan (bukan rencana), dikelompokkan per area.
// Tiap fitur wajib punya tautan ke tempat memakainya/mengeceknya. Tanggal = hari rilis (dari /api/changelog);
// fitur sebelum token diluncurkan bertanda "Since launch". Lencana "New" = rilis 2 hari terakhir.
import { chrome, esc, pix, paintIcons } from '/js/common.js';

const $ = (s, el = document) => el.querySelector(s);

const AREAS = [
  { id: 'chat', name: 'Chat', icon: 'chat', blurb: 'The app itself: 200+ models, and the tools around a conversation.' },
  { id: 'privacy', name: 'Privacy & proof', icon: 'shield', blurb: 'What leaves your device, what we keep, and how to check both yourself.' },
  { id: 'price', name: 'Pricing', icon: 'coin', blurb: 'OpenRouter\'s price, a receipt for every answer, and free messages to start.' },
  { id: 'dev', name: 'Developers', icon: 'key', blurb: 'The same models over an OpenAI-compatible API, for one person or a whole team.' },
  { id: 'tg', name: 'Telegram', icon: 'ghost', blurb: 'Chat from a DM, and a group that runs on chain events.' },
  { id: 'holders', name: '$GHOST holders', icon: 'clock', blurb: 'Trading fees turned into AI credit every hour, with every step on-chain.' },
];

// d = tanggal rilis (YYYY-MM-DD) atau null untuk yang sudah ada sebelum token
const F = [
  // Chat
  { a: 'chat', t: '200+ models, zero data retention', p: 'GPT, Claude, Gemini, DeepSeek, Llama, Qwen and more. Only providers that keep nothing after answering, read live from OpenRouter\'s zero-retention list.', l: '/models', c: 'See the models', d: null },
  { a: 'chat', t: 'Voice input', p: 'Press the mic, speak up to 2 minutes, and edit the text before sending. Audio goes once to a zero-retention audio model and is not stored. 20 free clips a day without signing in.', l: '/app', c: 'Try the mic', d: '2026-12-04' },
  { a: 'chat', t: 'Encrypted history', p: 'Sync chats and personas across devices, locked in your browser with a key from your wallet signature. Our server holds only ciphertext it cannot open. Or download a locked backup file.', l: '/app', c: 'Turn on sync', d: '2026-12-02' },
  { a: 'chat', t: 'Private images', p: 'Make images with zero-retention image models only. The image comes straight back to your browser; we keep the model, cost and time, never the prompt or the image. Also on the API.', l: '/images', c: 'Make an image', d: '2026-12-01' },
  { a: 'chat', t: 'Side-by-side answers', p: 'Ask two or three models once and read the answers next to each other, each with its own cost. Keep the one you like.', l: '/app', c: 'Compare models', d: '2026-11-29' },
  { a: 'chat', t: 'Search, edit, regenerate', p: 'Search every chat in this browser with ⌘K, edit your last message, regenerate any answer, export a chat as Markdown.', l: '/app', c: 'Open the chat', d: '2026-11-29' },
  { a: 'chat', t: 'Ghost mode', p: 'A chat that is never saved, not even in your browser. Close it and it is gone.', l: '/app', c: 'Start a ghost chat', d: '2026-11-29' },
  { a: 'chat', t: 'Chat with your PDFs', p: 'The text is pulled out in your browser and sent like anything you type. The file itself is never uploaded.', l: '/app', c: 'Attach a PDF', d: '2026-11-27' },
  { a: 'chat', t: 'Web search, off by default', p: 'Switch it on for one message. Sources are listed, and the screen says plainly that the search provider keeps its own logs.', l: '/docs#web-search', c: 'How it works', d: '2026-11-28' },
  { a: 'chat', t: 'Personas in your browser', p: 'Save a model with your own instructions. Stored in this browser, not in our database.', l: '/app', c: 'Make a persona', d: '2026-11-26' },
  { a: 'chat', t: 'Confidential models', p: 'Models that run inside hardware enclaves (TEE), labelled, locked to that provider, with a link to their attestation.', l: '/models?conf=1', c: 'See Confidential models', d: '2026-11-27' },
  // Privasi & bukti
  { a: 'privacy', t: 'Masking before sending', p: 'Emails, phone numbers, IBANs, 0x addresses and your wallet become placeholders in your browser before the request leaves. Add your own patterns.', l: '/docs#masking', c: 'How it works', d: '2026-12-14' },
  { a: 'privacy', t: 'Privacy inspector', p: 'See the exact request a model would receive before you send anything. No wallet, no IP, no device in it.', l: '/privacy', c: 'Open the inspector', d: null },
  { a: 'privacy', t: 'We keep the bill, not the chat', p: 'Stored: model, tokens, cost, time. Never stored: prompts, answers, IP, device. Your chat history stays in your browser.', l: '/privacy', c: 'What we store', d: null },
  { a: 'privacy', t: 'Proof page', p: 'Every claim on this site next to a way to check it, most of them with a script you can run yourself.', l: '/proof', c: 'Open the proof', d: null },
  { a: 'privacy', t: 'Live server = public code', p: 'The running server publishes a fingerprint of its code. Recompute it from the public repo and compare.', l: '/proof#build', c: 'Check the build', d: '2026-11-29' },
  { a: 'privacy', t: 'Download everything we store', p: 'One JSON file with every row we keep for your wallet. Open it: there are no prompts or answers in it.', l: '/account#export', c: 'Your account', d: null },
  // Harga
  { a: 'price', t: 'OpenRouter\'s price, no markup', p: 'Each model shows its list price next to ours. The Compare button checks both numbers from your own browser.', l: '/models', c: 'Compare prices', d: null },
  { a: 'price', t: 'A receipt for every answer', p: 'Generation ID, exact cost and a hash of what was sent. One click checks it against OpenRouter\'s own record; export it all as CSV.', l: '/app', c: 'Try it in the chat', d: '2026-11-26' },
  { a: 'price', t: '10 free messages, no wallet', p: 'Try any budget model before you sign in. Top up with USDG or ETH on Robinhood Chain, credited 1:1 with no fee.', l: '/app', c: 'Start chatting', d: null },
  // Developer
  { a: 'dev', t: 'OpenAI-compatible API', p: 'Change one line: the base URL. Every call carries the same receipt as the chat.', l: '/docs#quickstart', c: 'Read the docs', d: null },
  { a: 'dev', t: 'Team workspaces', p: 'One shared balance, a key and a daily limit per member. Invite by link; members sign in with their own wallet. You see spend per member, never prompts.', l: '/account#team', c: 'Start a team', d: '2026-11-30' },
  { a: 'dev', t: 'Spend caps and expiry on keys', p: 'Give a key a daily USD limit and an expiry date before you hand it to an agent or a script.', l: '/account#keys', c: 'Set a limit', d: '2026-11-26' },
  // Telegram
  { a: 'tg', t: 'Telegram mode', p: 'Chat with the same 200+ models in a DM with @ghostkeyai_bot, billed to your account. Connect in one click. Labelled convenient, not private.', l: '/account#telegram', c: 'Connect Telegram', d: '2026-11-30' },
  { a: 'tg', t: 'A group agent, not a script', p: 'Our bot answers product questions in the group from the same facts as this site and keeps fake admins and promo spam out.', l: 'https://t.me/ghostkeyai', c: 'Join the group', d: '2026-11-25' },
  { a: 'tg', t: 'On-chain alerts in the group', p: 'Every buy and every hourly Ghost Credit payout is posted straight from chain events, with the transaction linked.', l: 'https://t.me/ghostkeyai', c: 'See them live', d: '2026-11-25' },
  // Holder
  { a: 'holders', t: 'Ghost Credit, every hour', p: '25% of the creator fees is credited every hour to wallets holding 100,000+ $GHOST, by average balance.', l: '/token', c: 'How it works', d: '2026-11-25' },
  { a: 'holders', t: 'GhostLedger', p: 'One Merkle root per hour on Robinhood Chain. No owner, no upgrades, source verified on Sourcify.', l: '/token#ledger', c: 'Watch the ledger', d: null },
  { a: 'holders', t: 'Holder perks', p: '30 free messages a day instead of 10 in total, 30 free API calls a day, and 600 API requests a minute instead of 120.', l: '/docs#limits', c: 'See the limits', d: '2026-11-25' },
  { a: 'holders', t: 'My Ghost Credit', p: 'Your next-run estimate, share and rank, progress to 100K, and what your credit buys in messages.', l: '/token#check', c: 'Check a wallet', d: '2026-11-29' },
  { a: 'holders', t: 'Live creator-fee meter', p: 'What is waiting in escrow and what has been split 25% to holders and 75% to the team, read from the chain.', l: '/token#fees', c: 'Open the meter', d: '2026-11-25' },
  { a: 'holders', t: 'Monthly fee report', p: 'Fees in, Ghost Credit out, team share out, for every month. Nine checks run before it shows, and a public script re-runs them.', l: '/report', c: 'Open the report', d: '2026-11-26' },
  { a: 'holders', t: 'Graduation diplomas', p: 'Every wallet holding when the curve closed at 4.2 ETH on Nov 28 gets a diploma, read from the chain.', l: '/graduation', c: 'Find yours', d: '2026-11-28' },
  { a: 'holders', t: 'Suggest the next model', p: 'Hold 100,000 $GHOST and pick one model OpenRouter has that GHOSTKEY does not. One wallet, one signal. Totals public at /api/suggest, wallets never shown.', l: '/models#suggest', c: 'Signal a model', d: '2026-12-09' },
];

const DAY = 86400_000;
const fmt = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
let area = 'all', q = '';

function card(f) {
  const ext = /^https?:/.test(f.l);
  const fresh = f.d && Date.now() - Date.parse(f.d + 'T00:00:00Z') < 2 * DAY;   // "New" = rilis 2 hari terakhir saja
  return `<article class="ft-card">
    <div class="top">${fresh ? '<span class="new">New</span>' : '<span></span>'}<span class="since">${f.d ? `Since ${fmt(f.d)}` : 'Since launch'}</span></div>
    <h3>${esc(f.t)}</h3>
    <p>${esc(f.p)}</p>
    <a class="proof-link go" href="${esc(f.l)}"${ext ? ' target="_blank" rel="noopener"' : ''}>${esc(f.c)}</a>
  </article>`;
}

function render() {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (f) => (area === 'all' || f.a === area) && words.every((w) => `${f.t} ${f.p} ${f.c}`.toLowerCase().includes(w));
  const html = AREAS.map((A) => {
    const list = F.filter((f) => f.a === A.id && hit(f));
    if (!list.length) return '';
    return `<section class="ft-area" id="${A.id}">
      <div class="ft-area-h"><h2>${pix(A.icon, 22)}${esc(A.name)}</h2><p>${esc(A.blurb)}</p></div>
      <div class="ft-grid">${list.map(card).join('')}</div>
    </section>`;
  }).join('');
  $('#ft-list').innerHTML = html || `<div class="ft-empty">No feature matches "${esc(q)}". Try another word, or check the <a class="link" href="/roadmap">roadmap</a>.</div>`;
  for (const b of document.querySelectorAll('#ft-chips button')) b.setAttribute('aria-pressed', String(b.dataset.a === area));
}

async function main() {
  chrome();
  const latest = F.map((f) => f.d).filter(Boolean).sort().at(-1);
  const week = F.filter((f) => f.d && Date.now() - Date.parse(f.d + 'T00:00:00Z') < 7 * DAY).length;
  $('#ft-stats').innerHTML = `<div><b>${F.length}</b><span>features live</span></div><div><b>${AREAS.length}</b><span>areas</span></div><div><b>${week}</b><span>shipped in the last 7 days</span></div><div><b>${fmt(latest)}</b><span>last shipped</span></div>`;
  $('#ft-chips').innerHTML = [['all', 'All', F.length], ...AREAS.map((A) => [A.id, A.name, F.filter((f) => f.a === A.id).length])]
    .map(([id, n, c]) => `<button type="button" data-a="${id}" aria-pressed="false">${esc(n)}<i>${c}</i></button>`).join('');
  $('#ft-chips').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    area = b.dataset.a; render();
    if (area !== 'all') document.getElementById(area)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('#ft-q').oninput = (e) => { q = e.target.value; render(); };
  const h = location.hash.slice(1);
  render();
  paintIcons();
  if (AREAS.some((A) => A.id === h)) document.getElementById(h)?.scrollIntoView();
}
main();

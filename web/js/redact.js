// Penyamaran di browser: data pribadi diganti penanda ([email-1], [phone-1], …) SEBELUM permintaan meninggalkan halaman.
// Aturan disimpan di localStorage browser ini saja; server GHOSTKEY tidak pernah melihat aturan maupun teks aslinya.
// Modul murni (tanpa DOM) supaya bisa diuji di Node: tools/test-redact.mjs.

export const RULE_KEY = 'gk_redact_v1';

// Aturan bawaan: semuanya menyala sejak awal (permintaan FamB #3, 14 Des)
export const DEFAULT_KINDS = [
  { id: 'wallet', label: 'Your own wallet', tag: 'my-wallet', hint: 'The wallet you signed in with' },
  { id: 'address', label: '0x addresses', tag: 'address', hint: '0x followed by 40 hex characters' },
  { id: 'email', label: 'Email addresses', tag: 'email', hint: 'name@example.com' },
  { id: 'phone', label: 'Phone numbers', tag: 'phone', hint: '+1 415 555 0132, 0812-3456-7890' },
  { id: 'iban', label: 'IBANs', tag: 'iban', hint: 'Bank account numbers that pass the IBAN checksum' },
];

export const defaultRules = () => ({ on: true, kinds: Object.fromEntries(DEFAULT_KINDS.map((k) => [k.id, true])), custom: '' });

// Baca/tulis aturan. Browser yang menolak localStorage → aturan bawaan di memori tab ini.
let mem = null;
export function loadRules(storage = globalThis.localStorage) {
  if (mem) return mem;
  try {
    const raw = storage?.getItem(RULE_KEY);
    if (raw) {
      const j = JSON.parse(raw), d = defaultRules();
      return { on: j.on !== false, kinds: { ...d.kinds, ...(j.kinds || {}) }, custom: String(j.custom || '').slice(0, 4000) };
    }
  } catch {}
  return defaultRules();
}
export function saveRules(rules, storage = globalThis.localStorage, { memoryOnly = false } = {}) {
  const r = { on: !!rules.on, kinds: { ...rules.kinds }, custom: String(rules.custom || '').slice(0, 4000) };
  if (memoryOnly) { mem = r; return r; }
  mem = null;
  try { storage?.setItem(RULE_KEY, JSON.stringify(r)); } catch { mem = r; }
  return r;
}

// Baris pola milik pengguna: teks biasa (tanpa beda huruf besar/kecil) atau /regex/flag.
// Baris rusak dilewati dan dilaporkan, tidak membuat pengiriman gagal.
export function parseCustom(text) {
  const out = [], bad = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^\/(.+)\/([a-z]*)$/);
    if (m) {
      try {
        const flags = [...new Set((m[2].replace(/[gy]/g, '') + 'g').split(''))].join('');
        const re = new RegExp(m[1], flags);
        if (re.test('')) { bad.push(line); continue; }        // pola yang cocok dengan string kosong → abaikan
        re.lastIndex = 0;
        out.push(re);
      } catch { bad.push(line); }
    } else if (line.length >= 2) {
      out.push(new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));
    } else bad.push(line);
  }
  return { patterns: out.slice(0, 50), bad };
}

// IBAN sah = lolos cek mod-97 (ISO 13616). Tanpa cek ini, kode produk acak ikut tersamar.
function ibanOk(s) {
  const v = s.replace(/\s+/g, '').toUpperCase();
  if (v.length < 15 || v.length > 34 || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(v)) return false;
  const moved = v.slice(4) + v.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

// Nomor telepon: cukup ketat supaya angka biasa (jumlah token, harga, tanggal, IP, desimal) tidak ikut tersamar.
function phoneOk(s) {
  const digits = s.replace(/\D/g, '');
  const plus = s.startsWith('+');
  if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}/.test(s) || /^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/.test(s)) return false;   // tanggal (juga "2026-12-14 10")
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return false;                                                         // alamat IP
  if (/^\d+[.,]\d+$/.test(s)) return false;                                                                    // desimal
  const seps = /[\s().-]/.test(s);
  if (plus) return digits.length >= 8 && digits.length <= 15;
  if (seps) return digits.length >= 9 && digits.length <= 15 && !/^\d{1,3}(,\d{3})+$/.test(s);
  return /^0\d{8,12}$/.test(digits);              // tanpa + dan tanpa pemisah: hanya gaya nomor lokal (diawali 0)
}

// Kandidat IBAN rakus bisa menelan kata sesudahnya ("DE89 … 00 THANKS") → potong mundur sampai lolos mod-97
function ibanFit(v) {
  for (let n = v.length; n >= 15; n--) { const c = v.slice(0, n); if (!/\s$/.test(c) && ibanOk(c)) return c; }
  return null;
}

const RX = {
  address: /\b0x[a-fA-F0-9]{40}\b/g,
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
  iban: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g,
  phone: /(?<![\w+])\+?\(?\d[\d\s().-]{6,}\d(?![\w])/g,
};

// Cari semua kecocokan di satu teks. Urutan aturan = prioritas saat bertumpuk (dompet sendiri menang dari 0x umum).
export function findMatches(text, rules, ctx = {}) {
  const s = String(text || '');
  if (!rules?.on || !s) return [];
  const k = rules.kinds || {};
  const found = [];
  // fit(v) → potongan yang diterima (string) atau null
  const add = (re, kind, fit = (v) => v) => {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) {
      const v = m[0] ? fit(m[0]) : null;
      if (!v) continue;
      found.push({ start: m.index, end: m.index + v.length, kind, value: v });
    }
  };
  const wallet = typeof ctx.wallet === 'string' && /^0x[a-fA-F0-9]{40}$/.test(ctx.wallet) ? ctx.wallet : null;
  if (k.wallet && wallet) add(new RegExp(wallet.replace(/^0x/i, '0x'), 'gi'), 'wallet');
  if (k.address) add(RX.address, 'address');
  if (k.email) add(RX.email, 'email');
  if (k.iban) add(RX.iban, 'iban', ibanFit);
  if (k.phone) add(RX.phone, 'phone', (v) => (phoneOk(v) ? v : null));
  for (const re of parseCustom(rules.custom).patterns) add(re, 'custom');
  // buang tumpang-tindih: yang ditemukan lebih dulu (prioritas lebih tinggi) menang
  const taken = [];
  const byPrio = [...found].sort((a, b) => prio(a.kind) - prio(b.kind) || a.start - b.start);
  for (const m of byPrio) if (!taken.some((t) => m.start < t.end && t.start < m.end)) taken.push(m);
  return taken.sort((a, b) => a.start - b.start);
}
const PRIO = { wallet: 0, address: 1, email: 2, iban: 3, phone: 4, custom: 5 };
const prio = (k) => PRIO[k] ?? 9;
const TAG = { wallet: 'my-wallet', address: 'address', email: 'email', iban: 'iban', phone: 'phone', custom: 'redacted' };

// Satu "sesi penomoran": nilai yang sama → penanda yang sama di seluruh riwayat ([email-1] tetap [email-1]).
export function makeNamer() {
  const seen = new Map(), count = {};
  return (kind, value) => {
    if (kind === 'wallet') return '[my-wallet]';
    const key = kind + '\u0000' + (kind === 'custom' ? value.toLowerCase() : value.replace(/\s+/g, '').toLowerCase());
    if (!seen.has(key)) { count[kind] = (count[kind] || 0) + 1; seen.set(key, `[${TAG[kind]}-${count[kind]}]`); }
    return seen.get(key);
  };
}

// Samarkan satu teks. Mengembalikan teks yang akan dikirim + daftar potongan (untuk pratinjau).
export function redactText(text, rules, ctx = {}, namer = makeNamer()) {
  const s = String(text ?? '');
  const hits = findMatches(s, rules, ctx);
  if (!hits.length) return { text: s, hits: [], parts: [{ t: s }] };
  let out = '', at = 0;
  const parts = [];
  for (const h of hits) {
    if (h.start > at) { out += s.slice(at, h.start); parts.push({ t: s.slice(at, h.start) }); }
    h.tag = namer(h.kind, h.value);
    out += h.tag; parts.push({ t: h.value, tag: h.tag, kind: h.kind });
    at = h.end;
  }
  if (at < s.length) { out += s.slice(at); parts.push({ t: s.slice(at) }); }
  return { text: out, hits, parts };
}

// Samarkan seluruh riwayat yang akan dikirim. Jawaban model (assistant) tidak disentuh:
// model memang hanya pernah melihat versi tersamar. Persona (system) ikut disamarkan karena ditulis pengguna.
export function redactMessages(messages, rules, ctx = {}) {
  const namer = makeNamer();
  let total = 0;
  const kinds = {};
  const out = (messages || []).map((m) => {
    if (!m || m.role === 'assistant' || typeof m.content !== 'string') return m;
    const r = redactText(m.content, rules, ctx, namer);
    total += r.hits.length;
    for (const h of r.hits) kinds[h.kind] = (kinds[h.kind] || 0) + 1;
    return r.hits.length ? { ...m, content: r.text } : m;
  });
  return { messages: out, total, kinds };
}

export const KIND_LABEL = { wallet: 'your wallet', address: '0x address', email: 'email', iban: 'IBAN', phone: 'phone number', custom: 'custom pattern' };
const PLURAL = { address: '0x addresses', email: 'emails', iban: 'IBANs', phone: 'phone numbers', custom: 'custom patterns' };
export function kindsSummary(kinds) {
  return Object.entries(kinds).map(([k, n]) => (k === 'wallet' ? 'your wallet' : n === 1 ? `1 ${KIND_LABEL[k] || k}` : `${n} ${PLURAL[k] || k}`)).join(', ');
}

// Pratinjau HTML: aslinya dicoret, penanda yang dikirim tampak di sebelahnya.
export function previewHtml(parts, esc) {
  return parts.map((p) => p.tag ? `<span class="rd-hit"><del>${esc(p.t)}</del><ins>${esc(p.tag)}</ins></span>` : esc(p.t)).join('');
}

// Pratinjau pesan yang sedang ditulis dengan penomoran yang SAMA seperti saat dikirim:
// riwayat sebelumnya ikut dinomori dulu, jadi [email-2] di pratinjau = [email-2] yang terkirim.
export function previewFor(prefix, text, rules, ctx = {}) {
  const namer = makeNamer();
  for (const m of prefix || []) if (m && m.role !== 'assistant' && typeof m.content === 'string') redactText(m.content, rules, ctx, namer);
  return redactText(text, rules, ctx, namer);
}

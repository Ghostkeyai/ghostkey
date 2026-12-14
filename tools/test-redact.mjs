// Uji penyamaran di browser (web/js/redact.js): yang harus tersamar, yang TIDAK boleh tersamar, penomoran, aturan.
// Jalankan: node tools/test-redact.mjs
import { redactText, redactMessages, findMatches, defaultRules, parseCustom, loadRules, saveRules, kindsSummary, RULE_KEY } from '../web/js/redact.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) pass++; else { fail++; console.log('GAGAL:', name, extra); } };
const R = defaultRules();
const W = '0x1111111111111111111111111111111111111111';
const red = (s, rules = R, ctx = { wallet: W }) => redactText(s, rules, ctx).text;

// --- harus tersamar
ok(red('mail me at jane.doe+x@mail.example.co.uk now') === 'mail me at [email-1] now', 'email', red('mail me at jane.doe+x@mail.example.co.uk now'));
ok(red('send to 0xAbCdEf0123456789abcdef0123456789ABCDEF01 please') === 'send to [address-1] please', '0x address');
ok(red(`my wallet ${W}`) === 'my wallet [my-wallet]', 'own wallet');
ok(red(`my wallet ${W.toUpperCase().replace('0X', '0x')}`) === 'my wallet [my-wallet]', 'own wallet, other case');
ok(red('call +1 415 555 0132 today') === 'call [phone-1] today', 'phone +1', red('call +1 415 555 0132 today'));
ok(red('wa 0812-3456-7890 ya') === 'wa [phone-1] ya', 'phone local dashes', red('wa 0812-3456-7890 ya'));
ok(red('hp 081234567890') === 'hp [phone-1]', 'phone local no separators');
ok(red('(415) 555-0132') === '[phone-1]', 'phone US parens', red('(415) 555-0132'));
ok(red('+442071838750') === '[phone-1]', 'phone + no spaces');
ok(red('IBAN DE89 3704 0044 0532 0130 00 thanks') === 'IBAN [iban-1] thanks', 'iban spaced', red('IBAN DE89 3704 0044 0532 0130 00 thanks'));
ok(red('GB82WEST12345698765432') === '[iban-1]', 'iban compact');
ok(red('DE89 3704 0044 0532 0130 00 THANKS') === '[iban-1] THANKS', 'iban followed by caps word', red('DE89 3704 0044 0532 0130 00 THANKS'));

// --- TIDAK boleh tersamar
const keep = [
  'Supply is 1,000,000,000 tokens', 'price 0.000123456 ETH', 'on 2026-12-14 10:00 UTC', 'date 14/12/2026', 'ip 192.168.100.200',
  'block 31234567', 'pi is 3.14159265', 'tx 0x' + 'a'.repeat(64), 'DE00 1234 5678 9012 3456 78', 'version 1.2.3', '100000 GHOST',
  'call me maybe', 'the year 2026', 'ABCD1234EFGH5678IJ', 'hour 499234',
];
for (const s of keep) ok(red(s) === s, 'keep: ' + s, '→ ' + red(s));

// --- penomoran konsisten di seluruh riwayat
const h = redactMessages([
  { role: 'system', content: 'Reply to a@b.io politely' },
  { role: 'user', content: 'Email a@b.io and c@d.io' },
  { role: 'assistant', content: 'Sure, writing to [email-1]. Also x@y.io' },
  { role: 'user', content: 'Again a@b.io' },
], R, {});
ok(h.messages[0].content === 'Reply to [email-1] politely', 'persona masked');
ok(h.messages[1].content === 'Email [email-1] and [email-2]', 'numbering 2', h.messages[1].content);
ok(h.messages[2].content.includes('x@y.io'), 'assistant untouched');
ok(h.messages[3].content === 'Again [email-1]', 'same value same tag');
ok(h.total === 4 && h.kinds.email === 4, 'totals', JSON.stringify(h));
ok(kindsSummary({ email: 2, phone: 1, wallet: 1 }) === '2 emails, 1 phone number, your wallet', 'summary text', kindsSummary({ email: 2, phone: 1, wallet: 1 }));

// --- aturan: matikan semuanya / satu jenis / pola milik sendiri
ok(red('a@b.io', { ...R, on: false }) === 'a@b.io', 'master off');
ok(red('a@b.io +1 415 555 0132', { ...R, kinds: { ...R.kinds, email: false } }) === 'a@b.io [phone-1]', 'email off only');
const cust = { ...R, custom: 'Project Falcon\n/ACC-\\d{6}/\n# komentar\n/[/\nx' };
ok(red('Project falcon uses ACC-123456', cust) === '[redacted-1] uses [redacted-2]', 'custom literal + regex', red('Project falcon uses ACC-123456', cust));
const pc = parseCustom(cust.custom);
ok(pc.patterns.length === 2 && pc.bad.length === 2, 'bad custom lines reported', JSON.stringify(pc.bad));
ok(parseCustom('/a*/').bad.length === 1, 'empty-matching regex rejected');
ok(red(`${W} 0x2222222222222222222222222222222222222222`) === '[my-wallet] [address-1]', 'wallet wins over generic address');
ok(red(W, { ...R, kinds: { ...R.kinds, wallet: false } }) === '[address-1]', 'wallet off → still an address');
ok(findMatches('', R).length === 0, 'empty text');

// --- simpan/muat (localStorage tiruan)
const store = new Map(); const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
ok(loadRules(ls).on === true && loadRules(ls).kinds.iban === true, 'defaults all on');
saveRules({ on: false, kinds: { ...R.kinds, phone: false }, custom: 'secret' }, ls);
const back = loadRules(ls);
ok(back.on === false && back.kinds.phone === false && back.kinds.email === true && back.custom === 'secret', 'saved + loaded');
ok(JSON.parse(store.get(RULE_KEY)).custom === 'secret', 'stored under key');

// --- kecepatan: 30 pesan × 4.000 karakter tetap cepat (dipanggil tiap ketikan untuk pratinjau)
const big = Array.from({ length: 30 }, (_, i) => ({ role: 'user', content: ('lorem ipsum 12345 a@b.io +1 415 555 0132 ' + i).repeat(100) }));
const t0 = performance.now(); redactMessages(big, R, { wallet: W }); const dt = performance.now() - t0;
ok(dt < 400, 'speed', dt.toFixed(0) + 'ms');

console.log(`\n${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);

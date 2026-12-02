// Riwayat terenkripsi (roadmap "Encrypted history you control").
// Browser mengunci chat + persona dengan AES-256-GCM memakai kunci yang dibuat dari tanda tangan dompet pengguna.
// Server hanya menyimpan SATU amplop tersegel per akun: ciphertext + iv + versi. Tidak ada kunci, tidak ada teks.
// Penjaga: amplop wajib berbentuk persis, dompetnya harus dompet akun, dan isinya harus terlihat acak (ciphertext),
// supaya tempat ini tidak bisa dipakai menyimpan teks biasa.
import { q, db, now } from './db.mjs';

db.exec(`CREATE TABLE IF NOT EXISTS vaults (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
  rev INTEGER NOT NULL,             -- naik 1 tiap simpan; dipakai untuk mendeteksi tabrakan antar perangkat
  size INTEGER NOT NULL,            -- panjang amplop (byte)
  sealed TEXT NOT NULL,             -- amplop JSON: { v, alg, kdf, wallet, iv, z, ct } — ct = ciphertext base64
  updated_at INTEGER NOT NULL
)`);

export const VAULT_MAX = 5 * 1024 * 1024;            // amplop maks 5 MB
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const KEYS = ['alg', 'ct', 'ghostkeyHistory', 'iv', 'kdf', 'v', 'wallet', 'z'];

// Entropi byte (bit per byte). Ciphertext AES-GCM ≈ 8; teks biasa ≈ 4–5.
function entropy(buf) {
  const n = new Array(256).fill(0);
  for (const b of buf) n[b]++;
  let h = 0;
  for (const c of n) if (c) { const p = c / buf.length; h -= p * Math.log2(p); }
  return h;
}

// Periksa amplop dari browser → { sealed (string kanonik), size } atau { error }
export function checkSealed(x, wallet) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { error: 'bad_vault' };
  if (Object.keys(x).sort().join(',') !== KEYS.join(',')) return { error: 'bad_vault' };
  if (x.ghostkeyHistory !== 1 || x.v !== 1 || x.alg !== 'AES-256-GCM' || x.kdf !== 'wallet' || (x.z !== 0 && x.z !== 1)) return { error: 'bad_vault' };
  if (String(x.wallet).toLowerCase() !== wallet) return { error: 'vault_wallet' };
  if (typeof x.iv !== 'string' || !B64.test(x.iv) || Buffer.from(x.iv, 'base64').length !== 12) return { error: 'bad_vault' };
  if (typeof x.ct !== 'string' || !B64.test(x.ct)) return { error: 'bad_vault' };
  const ct = Buffer.from(x.ct, 'base64');
  if (ct.length < 17) return { error: 'bad_vault' };                       // minimal 1 byte + tag 16 byte
  if (ct.length >= 1024 && entropy(ct.subarray(0, 64 * 1024)) < 7.5) return { error: 'not_encrypted' };
  const sealed = JSON.stringify({ ghostkeyHistory: 1, v: 1, alg: x.alg, kdf: x.kdf, wallet, iv: x.iv, z: x.z, ct: x.ct });
  if (sealed.length > VAULT_MAX) return { error: 'vault_too_big' };
  return { sealed, size: sealed.length };
}

const view = (r) => r && { rev: r.rev, size: r.size, updatedAt: r.updated_at, sealed: JSON.parse(r.sealed) };
export const vaultGet = (accountId) => view(q.one('SELECT * FROM vaults WHERE account_id=?', accountId));
export const vaultMeta = (accountId) => { const r = q.one('SELECT rev, size, updated_at FROM vaults WHERE account_id=?', accountId); return r && { rev: r.rev, size: r.size, updatedAt: r.updated_at }; };

// Simpan bila baseRev cocok (optimistic lock). Tabrakan → 409 + versi terbaru agar browser menggabungkan lalu mencoba lagi.
export function vaultPut(account, body = {}) {
  const c = checkSealed(body.sealed, account.wallet);
  if (c.error) return [c.error === 'vault_too_big' ? 413 : 400, { error: c.error, message: VAULT_ERR[c.error] }];
  const base = Number.isInteger(body.baseRev) ? body.baseRev : -1;
  const cur = q.one('SELECT rev FROM vaults WHERE account_id=?', account.id);
  if ((cur?.rev ?? 0) !== base) return [409, { error: 'conflict', message: VAULT_ERR.conflict, current: vaultGet(account.id) }];
  const rev = base + 1, t = now();
  q.run(`INSERT INTO vaults(account_id, rev, size, sealed, updated_at) VALUES(?,?,?,?,?)
         ON CONFLICT(account_id) DO UPDATE SET rev=excluded.rev, size=excluded.size, sealed=excluded.sealed, updated_at=excluded.updated_at`,
        account.id, rev, c.size, c.sealed, t);
  return { rev, size: c.size, updatedAt: t };
}

export function vaultDelete(account) {
  const r = q.run('DELETE FROM vaults WHERE account_id=?', account.id);
  return { ok: true, deleted: r.changes > 0 };
}

export const VAULT_ERR = {
  bad_vault: 'That is not a sealed GHOSTKEY history envelope.',
  vault_wallet: 'The envelope was locked for a different wallet than the one signed in.',
  not_encrypted: 'The envelope does not look encrypted, so it was refused. Only ciphertext is accepted.',
  vault_too_big: 'Encrypted history is limited to 5 MB.',
  conflict: 'Another device saved first. Merge and try again.',
};

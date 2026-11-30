// Ruang kerja tim: satu saldo bersama (milik pemilik tim), satu kunci per anggota.
// - Anggota = satu baris api_keys di akun PEMILIK dengan member_account_id = akun anggota. Jadi biaya anggota
//   otomatis memotong saldo pemilik, dan batas harian per anggota memakai mesin batas kunci yang sudah ada.
// - Batas harian anggota berlaku untuk web DAN API sekaligus (satu penghitung belanja: keyspend:<id baris>).
// - Pemilik melihat belanja per anggota (model, token, biaya, waktu). Isi chat tetap tidak pernah disimpan.
// - Satu akun hanya bisa memiliki satu tim ATAU menjadi anggota satu tim, tidak dua-duanya.
import { createHash, randomBytes } from 'node:crypto';
import { q, tx, now, today } from './db.mjs';
import { keySpendKey, parseKeyLimits } from './auth.mjs';
import { available } from './billing.mjs';
import { microToUsd } from './config.mjs';

export const MAX_MEMBERS = 25;
export const INVITE_DAYS = 7;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const short = (w) => w ? `${w.slice(0, 6)}…${w.slice(-4)}` : null;
const cleanName = (v) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
const spentToday = (keyId) => q.one('SELECT micro FROM daily_counters WHERE day=? AND key=?', today(), keySpendKey(keyId))?.micro || 0;

export const teamOwned = (accountId) => q.one('SELECT * FROM teams WHERE owner_account_id=?', accountId) || null;
// Keanggotaan aktif akun ini (baris kunci + tim + akun pemilik)
export function membership(accountId) {
  const k = q.one('SELECT * FROM api_keys WHERE member_account_id=? AND revoked_at IS NULL', accountId);
  if (!k) return null;
  const t = q.one('SELECT * FROM teams WHERE owner_account_id=?', k.account_id);
  if (!t) return null;
  return { key: k, team: t, owner: q.one('SELECT * FROM accounts WHERE id=?', k.account_id) };
}
// Objek "kunci" untuk chat web atas nama tim (bentuk sama dengan resolveBearer)
export function teamPayer(accountId) {
  const m = membership(accountId);
  if (!m || !m.owner) return null;
  return { account: m.owner, key: { id: m.key.id, prefix: m.key.prefix, capMicro: m.key.daily_cap_micro, spentMicro: spentToday(m.key.id), memberId: accountId } };
}

const memberView = (k) => {
  const acct = q.one('SELECT wallet FROM accounts WHERE id=?', k.member_account_id);
  const s = q.one('SELECT COALESCE(SUM(cost_micro),0) total, COUNT(*) n, MAX(created_at) last FROM usage WHERE account_id=? AND member_id=? AND created_at>?',
    k.account_id, k.member_account_id, now() - 30 * 86400_000);
  return {
    id: k.id, label: k.label || null, wallet: short(acct?.wallet), joinedAt: k.created_at,
    dailyCapUsd: k.daily_cap_micro == null ? null : k.daily_cap_micro / 1e6,
    spentTodayUsd: spentToday(k.id) / 1e6, spent30dUsd: microToUsd(s.total), requests30d: s.n, lastUsedAt: s.last || null,
    hasKey: !k.key_hash.startsWith('unissued:'),
  };
};

// Ringkasan untuk /api/me/team (dan potongan kecil untuk /api/me)
export function teamView(account) {
  const own = teamOwned(account.id);
  if (own) {
    const members = q.all('SELECT * FROM api_keys WHERE account_id=? AND member_account_id IS NOT NULL AND revoked_at IS NULL ORDER BY id', account.id).map(memberView);
    const invites = q.all('SELECT * FROM team_invites WHERE team_id=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>? ORDER BY id', own.id, now())
      .map((i) => ({ id: i.id, label: i.label, dailyCapUsd: i.daily_cap_micro == null ? null : i.daily_cap_micro / 1e6, expiresAt: i.expires_at }));
    return { role: 'owner', name: own.name, createdAt: own.created_at, balanceUsd: microToUsd(available(account.id)), members, invites, maxMembers: MAX_MEMBERS,
      spentTodayUsd: members.reduce((a, m) => a + m.spentTodayUsd, 0), spent30dUsd: members.reduce((a, m) => a + m.spent30dUsd, 0) };
  }
  const m = membership(account.id);
  if (m) {
    const capLeft = m.key.daily_cap_micro == null ? null : Math.max(0, m.key.daily_cap_micro - spentToday(m.key.id));
    const bal = available(m.owner.id);
    return { role: 'member', name: m.team.name, owner: short(m.owner.wallet), label: m.key.label || null, joinedAt: m.key.created_at,
      dailyCapUsd: m.key.daily_cap_micro == null ? null : m.key.daily_cap_micro / 1e6, spentTodayUsd: spentToday(m.key.id) / 1e6,
      teamBalanceUsd: microToUsd(bal), spendableUsd: microToUsd(capLeft == null ? bal : Math.min(bal, capLeft)),
      keyPrefix: m.key.key_hash.startsWith('unissued:') ? null : m.key.prefix };
  }
  return { role: null };
}

export function createTeam(account, body = {}) {
  const name = cleanName(body.name);
  if (!name) return { error: 'bad_name' };
  if (teamOwned(account.id)) return { error: 'already_owner' };
  if (membership(account.id)) return { error: 'already_member' };
  q.run('INSERT INTO teams(owner_account_id,name,created_at) VALUES(?,?,?)', account.id, name, now());
  return { ok: true };
}
export function renameTeam(account, body = {}) {
  const name = cleanName(body.name);
  if (!name) return { error: 'bad_name' };
  const r = q.run('UPDATE teams SET name=? WHERE owner_account_id=?', name, account.id);
  return r.changes ? { ok: true } : { error: 'no_team' };
}

// Undangan sekali pakai, 7 hari. Kode 144 bit; yang disimpan hanya hash-nya.
export function createInvite(account, body = {}) {
  const t = teamOwned(account.id);
  if (!t) return { error: 'no_team' };
  const lim = parseKeyLimits({ label: body.label, dailyCapUsd: body.dailyCapUsd ?? 5 });
  if (lim.error) return lim;
  const active = q.one('SELECT COUNT(*) n FROM api_keys WHERE account_id=? AND member_account_id IS NOT NULL AND revoked_at IS NULL', account.id).n;
  const pending = q.one('SELECT COUNT(*) n FROM team_invites WHERE team_id=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>?', t.id, now()).n;
  if (active + pending >= MAX_MEMBERS) return { error: 'team_full', max: MAX_MEMBERS };
  const code = randomBytes(18).toString('base64url');
  const exp = now() + INVITE_DAYS * 86400_000;
  q.run('INSERT INTO team_invites(team_id,code_hash,label,daily_cap_micro,created_at,expires_at) VALUES(?,?,?,?,?,?)', t.id, sha(code), lim.label, lim.capMicro, now(), exp);
  return { ok: true, code, expiresAt: exp };
}
export function cancelInvite(account, id) {
  const t = teamOwned(account.id);
  if (!t) return { error: 'no_team' };
  const r = q.run('UPDATE team_invites SET cancelled_at=? WHERE id=? AND team_id=? AND used_at IS NULL AND cancelled_at IS NULL', now(), Number(id) || 0, t.id);
  return r.changes ? { ok: true } : { error: 'not_found' };
}
const openInvite = (code) => {
  const i = q.one('SELECT * FROM team_invites WHERE code_hash=?', sha(String(code || '')));
  if (!i || i.used_at || i.cancelled_at || i.expires_at <= now()) return null;
  return { invite: i, team: q.one('SELECT * FROM teams WHERE id=?', i.team_id) };
};
// Pratinjau undangan (sebelum masuk): nama tim + batas harian, tanpa data pemilik selain dompet singkat
export function previewInvite(code) {
  const o = openInvite(code);
  if (!o?.team) return { error: 'invite_invalid' };
  const owner = q.one('SELECT wallet FROM accounts WHERE id=?', o.team.owner_account_id);
  return { team: o.team.name, owner: short(owner?.wallet), label: o.invite.label, dailyCapUsd: o.invite.daily_cap_micro == null ? null : o.invite.daily_cap_micro / 1e6, expiresAt: o.invite.expires_at };
}
export function joinTeam(account, code) {
  return tx(() => {
    const o = openInvite(code);
    if (!o?.team) return { error: 'invite_invalid' };
    if (o.team.owner_account_id === account.id) return { error: 'own_team' };
    if (teamOwned(account.id)) return { error: 'already_owner' };
    if (membership(account.id)) return { error: 'already_member' };
    // baris kunci anggota dibuat tanpa rahasia yang bisa dipakai ("unissued:"); anggota menerbitkan kuncinya sendiri nanti
    q.run('INSERT INTO api_keys(account_id,key_hash,prefix,created_at,label,daily_cap_micro,expires_at,member_account_id) VALUES(?,?,?,?,?,?,?,?)',
      o.team.owner_account_id, 'unissued:' + randomBytes(16).toString('hex'), 'gk_live_team', now(), o.invite.label, o.invite.daily_cap_micro, null, account.id);
    q.run('UPDATE team_invites SET used_at=?, used_by=? WHERE id=?', now(), account.id, o.invite.id);
    return { ok: true, team: o.team.name };
  });
}
// Anggota menerbitkan / memutar kunci API tim-nya. Baris yang sama dipakai supaya penghitung belanja hari ini tetap.
export function issueMemberKey(account) {
  const m = membership(account.id);
  if (!m) return { error: 'not_member' };
  const key = `gk_live_${randomBytes(24).toString('base64url')}`;
  q.run('UPDATE api_keys SET key_hash=?, prefix=? WHERE id=?', sha(key), key.slice(0, 14), m.key.id);
  return { ok: true, apiKey: key, prefix: key.slice(0, 14) };
}
export function updateMember(account, body = {}) {
  const k = q.one('SELECT * FROM api_keys WHERE id=? AND account_id=? AND member_account_id IS NOT NULL AND revoked_at IS NULL', Number(body.id) || 0, account.id);
  if (!k) return { error: 'not_found' };
  const lim = parseKeyLimits(body, { partial: true });
  if (lim.error) return lim;
  q.run('UPDATE api_keys SET label=?, daily_cap_micro=? WHERE id=?', 'label' in lim ? lim.label : k.label, 'capMicro' in lim ? lim.capMicro : k.daily_cap_micro, k.id);
  return { ok: true, member: memberView(q.one('SELECT * FROM api_keys WHERE id=?', k.id)) };
}
// Pemilik mengeluarkan anggota: kuncinya langsung mati (web dan API)
export function removeMember(account, id) {
  const r = q.run('UPDATE api_keys SET revoked_at=? WHERE id=? AND account_id=? AND member_account_id IS NOT NULL AND revoked_at IS NULL', now(), Number(id) || 0, account.id);
  return r.changes ? { ok: true } : { error: 'not_found' };
}
export function leaveTeam(account) {
  const r = q.run('UPDATE api_keys SET revoked_at=? WHERE member_account_id=? AND revoked_at IS NULL', now(), account.id);
  return r.changes ? { ok: true } : { error: 'not_member' };
}
// Tutup tim: semua kunci anggota dicabut, undangan dibatalkan. Saldo pemilik tidak berubah.
export function closeTeam(account) {
  const t = teamOwned(account.id);
  if (!t) return { error: 'no_team' };
  return tx(() => {
    q.run('UPDATE api_keys SET revoked_at=? WHERE account_id=? AND member_account_id IS NOT NULL AND revoked_at IS NULL', now(), account.id);
    q.run('UPDATE team_invites SET cancelled_at=? WHERE team_id=? AND used_at IS NULL AND cancelled_at IS NULL', now(), t.id);
    q.run('DELETE FROM team_invites WHERE team_id=?', t.id);
    q.run('DELETE FROM teams WHERE id=?', t.id);
    return { ok: true };
  });
}

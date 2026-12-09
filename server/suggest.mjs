// Holders suggest models: pemegang $GHOST (≥ HOLDER_MIN_TOKENS) memberi SATU sinyal untuk model OpenRouter yang belum ada di GHOSTKEY.
// Satu dompet = satu sinyal (boleh dipindah atau ditarik). Hitungan dipublikasikan di /api/suggest, TANPA dompet.
// Status dihitung dari katalog live: model yang kemudian mendapat jalur ZDR otomatis masuk katalog → ditandai "added",
// jumlah sinyal saat itu dibekukan, dan sinyal para pemberinya dilepas supaya bisa dipakai untuk model lain.
// Kepemilikan dicek ulang tiap jam: dompet yang turun di bawah batas → sinyalnya tidak dihitung (aktif lagi bila naik kembali).
import { db, q } from './db.mjs';

db.exec(`
CREATE TABLE IF NOT EXISTS model_signals (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id),   -- satu baris per akun = satu dompet satu sinyal
  model_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,                         -- 0 = dompet sedang di bawah batas pemegang
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, checked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS model_signals_model ON model_signals(model_id, active);
CREATE TABLE IF NOT EXISTS suggest_models (
  model_id TEXT PRIMARY KEY,
  name TEXT, lab TEXT,
  first_signal_at INTEGER NOT NULL,
  added_at INTEGER, signals_at_add INTEGER
);
`);

export const SUGGEST_RULES = {
  oneWalletOneSignal: true,
  recheck: 'Holder balances are re-read on-chain every hour. A wallet below the minimum stops counting until it is back above it.',
  publishes: 'Counts only. Which wallet signalled which model is never published.',
  added: 'A model is added when OpenRouter lists at least one Zero Data Retention provider for it. Its signals are then released so holders can signal again.',
  notGovernance: 'A request list, not governance. It decides what we ask providers for and look at first, nothing else.',
};

const WHY = {
  no_zdr: 'No zero-retention provider on OpenRouter yet',
  unsupported: 'Has a zero-retention provider, but its output type or pricing is not supported here yet',
  gone: 'No longer listed on OpenRouter',
};

const liveIds = (cat) => new Set([...(cat?.list || []).map((m) => m.id), ...(cat?.images || []).map((m) => m.id)]);
const liveInfo = (cat, id) => cat?.byId?.get(id) || cat?.imageById?.get(id) || null;

// Tandai model yang sudah live → bekukan hitungan, lepas sinyalnya. Mengembalikan daftar model yang baru saja ditambahkan.
export function settleAdded(cat, now = Date.now()) {
  if (!cat?.list?.length) return [];          // katalog kosong (gagal ambil) → jangan menyimpulkan apa pun
  const live = liveIds(cat), added = [];
  for (const row of q.all('SELECT * FROM suggest_models WHERE added_at IS NULL')) {
    if (!live.has(row.model_id)) continue;
    const n = q.one('SELECT COUNT(*) n FROM model_signals WHERE model_id=? AND active=1', row.model_id).n;
    q.run('UPDATE suggest_models SET added_at=?, signals_at_add=? WHERE model_id=?', now, n, row.model_id);
    q.run('DELETE FROM model_signals WHERE model_id=?', row.model_id);
    added.push({ id: row.model_id, name: liveInfo(cat, row.model_id)?.name || row.name, signals: n, addedAt: now });
  }
  return added;
}

export function suggestTally(cat) {
  settleAdded(cat);
  const missing = cat?.missingById || new Map();
  const counts = new Map(q.all('SELECT model_id, COUNT(*) n FROM model_signals WHERE active=1 GROUP BY model_id').map((r) => [r.model_id, r.n]));
  const waiting = [], added = [];
  for (const row of q.all('SELECT * FROM suggest_models ORDER BY first_signal_at')) {
    if (row.added_at) {
      const m = liveInfo(cat, row.model_id);
      added.push({ id: row.model_id, name: m?.name || row.name, lab: m?.lab || row.lab, signals: row.signals_at_add, since: row.first_signal_at, addedAt: row.added_at,
        href: cat?.imageById?.has(row.model_id) ? '/images' : '/app' });
      continue;
    }
    const n = counts.get(row.model_id) || 0;
    if (!n) continue;                                           // tanpa sinyal aktif → tidak ditampilkan
    const m = missing.get(row.model_id);
    const why = m ? m.why : 'gone';
    waiting.push({ id: row.model_id, name: m?.name || row.name, lab: m?.lab || row.lab, signals: n, since: row.first_signal_at, status: 'waiting', why, whyText: WHY[why] });
  }
  waiting.sort((a, b) => b.signals - a.signals || a.since - b.since);
  added.sort((a, b) => b.addedAt - a.addedAt);
  const t = q.one('SELECT COUNT(*) n, COALESCE(SUM(active),0) a FROM model_signals');
  return { rules: SUGGEST_RULES, totals: { activeSignals: t.a, pausedSignals: t.n - t.a, models: waiting.length, added: added.length },
    waiting, added, updatedAt: Date.now() };
}

export function suggestCandidates(cat) {
  return (cat?.missing || []).map((m) => ({ id: m.id, name: m.name, lab: m.lab, created: m.created, why: m.why, whyText: WHY[m.why] }));
}

export function mySignal(accountId, cat) {
  const s = q.one('SELECT model_id, active, updated_at FROM model_signals WHERE account_id=?', accountId);
  if (!s) return null;
  const m = cat?.missingById?.get(s.model_id) || q.one('SELECT name, lab FROM suggest_models WHERE model_id=?', s.model_id);
  return { model: s.model_id, name: m?.name || s.model_id, active: !!s.active, since: s.updated_at };
}

// holder: hasil isHolder(akun) yang sudah dicek pemanggil (on-chain)
export function setSignal(accountId, modelId, { holder, cat, now = Date.now() }) {
  const id = String(modelId || '').trim();
  if (!holder) return [403, { error: 'not_holder', message: 'Only wallets holding the $GHOST minimum can signal a model.' }];
  if (liveIds(cat).has(id)) return [409, { error: 'already_live', message: 'This model is already on GHOSTKEY.' }];
  const m = cat?.missingById?.get(id);
  if (!m) return [400, { error: 'unknown_model', message: 'Pick a model from the OpenRouter list that GHOSTKEY does not offer yet.' }];
  q.run(`INSERT INTO suggest_models(model_id, name, lab, first_signal_at) VALUES(?,?,?,?)
         ON CONFLICT(model_id) DO UPDATE SET name=excluded.name, lab=excluded.lab`, id, m.name, m.lab, now);
  // model yang pernah "added" lalu hilang lagi dari katalog: mulai hitungan baru
  q.run('UPDATE suggest_models SET added_at=NULL, signals_at_add=NULL, first_signal_at=? WHERE model_id=? AND added_at IS NOT NULL', now, id);
  const prev = q.one('SELECT model_id FROM model_signals WHERE account_id=?', accountId);
  q.run(`INSERT INTO model_signals(account_id, model_id, active, created_at, updated_at, checked_at) VALUES(?,?,1,?,?,?)
         ON CONFLICT(account_id) DO UPDATE SET model_id=excluded.model_id, active=1, updated_at=excluded.updated_at, checked_at=excluded.checked_at`,
        accountId, id, now, now, now);
  return [200, { ok: true, signal: { model: id, name: m.name, active: true, since: now }, moved: prev && prev.model_id !== id ? prev.model_id : null }];
}

export function withdrawSignal(accountId) {
  return { ok: true, removed: q.run('DELETE FROM model_signals WHERE account_id=?', accountId).changes > 0 };
}

// Cek ulang kepemilikan. checkHolder(wallet) → true | false | null (null = RPC gagal → biarkan apa adanya)
export async function recheckHolders(checkHolder, now = Date.now()) {
  const rows = q.all('SELECT s.account_id, s.active, a.wallet FROM model_signals s JOIN accounts a ON a.id = s.account_id');
  let changed = 0;
  for (const r of rows) {
    let ok = null;
    try { ok = await checkHolder(r.wallet); } catch {}
    if (ok == null) continue;
    const want = ok ? 1 : 0;
    q.run('UPDATE model_signals SET active=?, checked_at=? WHERE account_id=?', want, now, r.account_id);
    if (want !== r.active) changed++;
  }
  return { checked: rows.length, changed };
}

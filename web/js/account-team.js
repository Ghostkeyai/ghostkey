// Bagian "Team" di halaman akun: satu saldo bersama, satu kunci per anggota.
// Pemilik: buat tim, undang (tautan sekali pakai 7 hari), atur batas harian, lihat belanja per anggota, keluarkan.
// Anggota: lihat sisa batas hari ini, terbitkan/putar kunci API tim, keluar. Tautan undangan: /account?join=<kode>.
import { api, me, usd, int, ago, when, esc, copy, toast, pix } from '/js/common.js';

const $ = (s, el = document) => el.querySelector(s);
let ctx = null;                 // { acct, doSignIn, onChange }
let team = null;
let inviteLink = null;          // tautan undangan terakhir (hanya di memori, sekali tampil)
let memberKey = null;           // kunci anggota yang baru diterbitkan (sekali tampil)
const joinCode = new URLSearchParams(location.search).get('join');

const capTxt = (v) => v == null ? 'No limit' : `${usd(v)}/day`;
const ERR = {
  bad_name: 'Give the team a name.', already_owner: 'You already run a team.', already_member: 'You are already in a team. Leave it first.',
  own_team: 'This is your own team.', invite_invalid: 'This invite was used, cancelled or is older than 7 days. Ask for a new one.',
  team_full: 'A team can have 25 members (including pending invites).', bad_cap: 'Daily limit must be at least $0.01, or empty for none.',
  slow_down: 'Too many changes in a short time. Try again in a few minutes.',
};
const fail = (e, what) => toast(e.status === 401 ? 'Session ended. Sign in again.' : ERR[e.body?.error] || `${what}: ${e.message}`);
const readCap = (el) => {
  const raw = el.value.trim().replace(/^\$/, '');
  if (raw === '') return { cap: null };
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0.01 ? { cap: n } : { error: true };
};

export async function mountTeam(c) {
  ctx = c;
  if (!$('#team-body')) return;
  await load();
}
async function load() {
  if (ctx.acct) { try { team = await api('/api/me/team'); } catch { team = null; } }
  render();
}

function render() {
  const el = $('#team-body');
  const head = `<div class="panel-h">${pix('key', 18)} Team workspace</div>`;
  if (!ctx.acct) {
    el.innerHTML = head + (joinCode ? '<div id="tm-invite"></div>' : '') + `<p class="body-p" style="margin-top:8px">One balance for the whole team. Every member signs in with their own wallet and gets their own key and daily limit. You see what each member spends, never what they write.</p>
      <div style="margin-top:18px"><button class="btn small" data-signin type="button">${joinCode ? 'Sign in to join' : 'Sign in to start a team'}</button></div>`;
    el.querySelector('[data-signin]').onclick = ctx.doSignIn;
    if (joinCode) previewInto($('#tm-invite', el));
    return;
  }
  if (joinCode && team?.role == null) return renderJoin(el, head);
  if (team?.role === 'owner') return renderOwner(el, head);
  if (team?.role === 'member') return renderMember(el, head);
  el.innerHTML = head + `${joinCode ? `<div class="notice" style="margin-top:12px">You opened an invite, but you are ${team?.role === 'owner' ? 'running a team' : 'already in a team'}. One account can be in one team.</div>` : ''}
    <p class="body-p" style="margin-top:8px">Top up once, then invite people. Each member signs in with their own wallet, chats on the web or through their own API key, and stops at the daily limit you set.</p>
    <div class="tm-row"><div class="field grow"><label for="tm-name">Team name</label><input class="input" id="tm-name" maxlength="40" placeholder="e.g. Research desk"></div>
      <button class="btn small" id="tm-create" type="button">Start a team</button></div>`;
  $('#tm-create', el).onclick = async () => {
    const name = $('#tm-name', el).value.trim();
    if (!name) return toast(ERR.bad_name);
    try { await api('/api/me/team', { method: 'POST', body: { name } }); await afterChange(); toast('Team created'); } catch (e) { fail(e, 'Could not create the team'); }
  };
}

async function previewInto(box) {
  try {
    const p = await api(`/api/team/invite/${encodeURIComponent(joinCode)}`);
    box.innerHTML = `<div class="tm-invite"><span class="label">Invite</span><b>${esc(p.team)}</b><span>${p.label ? `As ${esc(p.label)} · ` : ''}paid by the team · ${capTxt(p.dailyCapUsd)}</span><span class="sub">Owner ${esc(p.owner || '')} · expires ${when(p.expiresAt)}</span></div>`;
    return p;
  } catch { box.innerHTML = `<div class="notice bad" style="margin-top:12px">${ERR.invite_invalid}</div>`; return null; }
}
async function renderJoin(el, head) {
  el.innerHTML = head + '<div id="tm-invite"></div><div class="tm-row" id="tm-join-row" hidden><button class="btn small" id="tm-join" type="button">Join team</button><a class="btn small ghost" href="/account">Not now</a></div>';
  const p = await previewInto($('#tm-invite', el));
  if (!p) return;
  $('#tm-join-row', el).hidden = false;
  $('#tm-join', el).onclick = async () => {
    try {
      const r = await api('/api/me/team/join', { method: 'POST', body: { code: joinCode } });
      history.replaceState(null, '', '/account#team');
      toast(`You joined ${r.team}`);
      location.reload();
    } catch (e) { fail(e, 'Could not join'); }
  };
}

function renderOwner(el, head) {
  const t = team;
  const rows = t.members.map((m) => `<tr>
      <td><b>${esc(m.label || 'Member')}</b><span class="sub mono">${esc(m.wallet || '')}</span></td>
      <td class="num">${capTxt(m.dailyCapUsd)}<span class="sub"><button class="linkbtn" data-cap="${m.id}" data-v="${m.dailyCapUsd ?? ''}" type="button">Change</button></span></td>
      <td class="r num">${usd(m.spentTodayUsd, { max: 4 })}</td>
      <td class="r num hide-m">${usd(m.spent30dUsd, { max: 4 })}<span class="sub">${int(m.requests30d)} requests</span></td>
      <td class="hide-m">${m.lastUsedAt ? `<span title="${esc(when(m.lastUsedAt))}">${ago(m.lastUsedAt)}</span>` : '<span class="dim">Not yet</span>'}<span class="sub">${m.hasKey ? 'Web + API key' : 'Web only so far'}</span></td>
      <td class="r"><button class="btn small ghost" data-remove="${m.id}" data-name="${esc(m.label || 'this member')}" type="button">Remove</button></td>
    </tr>`).join('');
  const invites = t.invites.map((i) => `<li><span>${esc(i.label || 'Unnamed invite')} · ${capTxt(i.dailyCapUsd)}<small>Waiting · expires ${when(i.expiresAt)}</small></span><button class="linkbtn" data-cancel="${i.id}" type="button">Cancel</button></li>`).join('');
  el.innerHTML = head + `
    <div class="tm-top">
      <div><span class="label">Team</span><b class="tm-name">${esc(t.name)}</b><button class="linkbtn" id="tm-rename" type="button">Rename</button></div>
      <div><span class="label">Shared balance</span><b>${usd(t.balanceUsd)}</b><a class="linkbtn" href="#topup">Add balance</a></div>
      <div><span class="label">Members today</span><b>${usd(t.spentTodayUsd, { max: 4 })}</b><span class="sub">${int(t.members.length)} of ${int(t.maxMembers)} seats</span></div>
    </div>
    <div class="tm-invite-form">
      <span class="label">Invite a member</span>
      <div class="tm-row">
        <div class="field grow"><label for="tm-label">Name (only you see it)</label><input class="input" id="tm-label" maxlength="40" placeholder="e.g. Rin, research"></div>
        <div class="field"><label for="tm-cap">Daily limit (USD)</label><input class="input mono" id="tm-cap" inputmode="decimal" value="5.00"></div>
        <button class="btn small" id="tm-invite-btn" type="button">Make invite link</button>
      </div>
      ${inviteLink ? `<div class="tm-link"><input class="input mono" readonly value="${esc(inviteLink)}" aria-label="Invite link"><button class="btn small" id="tm-copy" type="button">Copy</button></div>
        <p class="hint">Works once, for 7 days. Send it to one person. They sign in with their own wallet and press Join.</p>` : ''}
    </div>
    ${t.members.length ? `<div class="table-scroll" style="margin-top:22px"><table class="table tm-table">
      <thead><tr><th>Member</th><th>Daily limit</th><th class="r">Today</th><th class="r hide-m">30 days</th><th class="hide-m">Last used</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : `<div class="empty" style="margin-top:22px">${pix('ghost', 36)}<span>No members yet. Make an invite link above and send it to someone.</span></div>`}
    ${invites ? `<ul class="tm-invites">${invites}</ul>` : ''}
    <div class="tm-foot"><button class="linkbtn danger" id="tm-close" type="button">Close team</button><span class="hint">Removes every member and their key. Your balance stays.</span></div>`;

  $('#tm-invite-btn', el).onclick = async () => {
    const c = readCap($('#tm-cap', el));
    if (c.error) return toast(ERR.bad_cap);
    try {
      const r = await api('/api/me/team/invite', { method: 'POST', body: { label: $('#tm-label', el).value.trim(), dailyCapUsd: c.cap } });
      inviteLink = r.link;
      await load();
      copy(inviteLink, 'Invite link copied');
    } catch (e) { fail(e, 'Could not make an invite'); }
  };
  const cp = $('#tm-copy', el); if (cp) cp.onclick = () => copy(inviteLink, 'Invite link copied');
  $('#tm-rename', el).onclick = async () => {
    const name = prompt('Team name', t.name);
    if (!name || name.trim() === t.name) return;
    try { await api('/api/me/team/rename', { method: 'POST', body: { name } }); await load(); } catch (e) { fail(e, 'Could not rename'); }
  };
  el.querySelectorAll('[data-cap]').forEach((b) => b.onclick = async () => {
    const v = prompt('Daily limit in USD for this member (empty = no limit)', b.dataset.v);
    if (v === null) return;
    const c = readCap({ value: v });
    if (c.error) return toast(ERR.bad_cap);
    try { await api('/api/me/team/member', { method: 'POST', body: { id: Number(b.dataset.cap), dailyCapUsd: c.cap } }); await load(); toast('Limit updated'); } catch (e) { fail(e, 'Could not change the limit'); }
  });
  el.querySelectorAll('[data-remove]').forEach((b) => b.onclick = async () => {
    if (!confirm(`Remove ${b.dataset.name}? Their key stops working at once.`)) return;
    try { await api('/api/me/team/remove', { method: 'POST', body: { id: Number(b.dataset.remove) } }); await afterChange(); toast('Member removed'); } catch (e) { fail(e, 'Could not remove'); }
  });
  el.querySelectorAll('[data-cancel]').forEach((b) => b.onclick = async () => {
    try { await api('/api/me/team/invite/cancel', { method: 'POST', body: { id: Number(b.dataset.cancel) } }); await load(); } catch (e) { fail(e, 'Could not cancel'); }
  });
  $('#tm-close', el).onclick = async () => {
    if (!confirm(`Close ${t.name}? Every member is removed and their keys stop. Your balance stays.`)) return;
    try { await api('/api/me/team/close', { method: 'POST' }); inviteLink = null; await afterChange(); toast('Team closed'); } catch (e) { fail(e, 'Could not close the team'); }
  };
}

function renderMember(el, head) {
  const t = team;
  el.innerHTML = head + `
    <div class="tm-top">
      <div><span class="label">Team</span><b class="tm-name">${esc(t.name)}</b><span class="sub">Owner ${esc(t.owner || '')}</span></div>
      <div><span class="label">You can spend today</span><b>${usd(t.spendableUsd, { max: 4 })}</b><span class="sub">${t.dailyCapUsd == null ? 'No daily limit' : `${usd(t.spentTodayUsd, { max: 4 })} of ${usd(t.dailyCapUsd)} used`}</span></div>
      <div><span class="label">Shared balance</span><b>${usd(t.teamBalanceUsd)}</b><span class="sub">Topped up by the owner</span></div>
    </div>
    <p class="body-p" style="margin-top:16px">In <a class="link" href="/app">Chat</a>, tap the balance and pick <b>Team</b>. Through the API, use your team key below. The owner sees what you spend, never what you write.</p>
    ${memberKey ? `<div class="tm-link"><input class="input mono" readonly value="${esc(memberKey)}" aria-label="Team API key"><button class="btn small" id="tm-copykey" type="button">Copy</button></div>
      <p class="hint">Shown once. We only keep its hash.</p>` : ''}
    <div class="tm-row">
      <button class="btn small" id="tm-key" type="button">${t.keyPrefix ? 'Replace team key' : 'Create team key'}</button>
      ${t.keyPrefix ? `<span class="hint">Active key <span class="mono">${esc(t.keyPrefix)}…</span></span>` : ''}
    </div>
    <div class="tm-foot"><button class="linkbtn danger" id="tm-leave" type="button">Leave team</button><span class="hint">Your team key stops. Your own balance is not touched.</span></div>`;
  $('#tm-key', el).onclick = async () => {
    if (t.keyPrefix && !confirm('Replace your team key? The current one stops working at once.')) return;
    try { const r = await api('/api/me/team/key', { method: 'POST' }); memberKey = r.apiKey; await load(); copy(memberKey, 'Team key copied'); } catch (e) { fail(e, 'Could not create a key'); }
  };
  const ck = $('#tm-copykey', el); if (ck) ck.onclick = () => copy(memberKey, 'Team key copied');
  $('#tm-leave', el).onclick = async () => {
    if (!confirm(`Leave ${t.name}? Your team key stops working.`)) return;
    try { await api('/api/me/team/leave', { method: 'POST' }); memberKey = null; await afterChange(); toast('You left the team'); } catch (e) { fail(e, 'Could not leave'); }
  };
}

async function afterChange() {
  const fresh = await me(true); if (fresh) ctx.acct = fresh;
  await load();
  ctx.onChange?.();
}

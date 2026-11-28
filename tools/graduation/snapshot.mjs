#!/usr/bin/env node
// Potret kelulusan $GHOST: saldo setiap pemegang pada blok graduasi + kapan pertama menerima $GHOST.
// Hasil: server/graduation.json (publik lewat /api/graduation). Bisa diulang siapa pun: semua dari rantai.
//   node tools/graduation/snapshot.mjs
import { writeFileSync, readFileSync } from 'node:fs';
import { Interface, getAddress } from 'ethers';
import { rpcCall } from '../../server/chain/rpc.mjs';
import { createTokenReader } from '../../server/chain/token.mjs';
import { ERC20_ABI } from '../../server/chain/abi.mjs';

const TOKEN = '0x7ac5ED91dbadC7fee69Dda0eed2E853493ED9eDc';
const CURVE = '0x2E31E008Ae8597b8C8c1765a45103eB772764206';
const DEPLOY = 123118412;
const GRAD = { block: 125296994, tx: '0xc1b350dcd9becd52b03043b72557c57c7d673e235a6a955c7f8fa80c084b2ef7', pool: '0x7c3313af08e0e6c346a11149aad3629c5f3c7d78e3fc22e63e22642e3b6018f4' };
const hex = (n) => '0x' + BigInt(n).toString(16);
const T = new Interface(ERC20_ABI).getEvent('Transfer').topicHash;

// Semua Transfer sampai blok graduasi → penerimaan pertama per alamat
const first = new Map();
for (let a = DEPLOY; a <= GRAD.block; a += 10000) {
  const b = Math.min(GRAD.block, a + 9999);
  const logs = await rpcCall('eth_getLogs', [{ address: TOKEN, topics: [T], fromBlock: hex(a), toBlock: hex(b) }]);
  for (const l of logs) {
    const to = ('0x' + l.topics[2].slice(26)).toLowerCase(), bn = parseInt(l.blockNumber, 16);
    if (!first.has(to)) first.set(to, bn);
  }
}
const reader = createTokenReader(TOKEN, { deployBlock: DEPLOY });
const sys = new Set([CURVE, TOKEN, '0x0000000000000000000000000000000000000000',
  ...(await reader.systemExclusions()).map((x) => String(x).toLowerCase())].map((x) => x.toLowerCase()));
const addrs = [...first.keys()].filter((a) => !sys.has(a));
const bal = await reader.balancesAt(addrs, GRAD.block);

// Hanya kontrak (bukan dompet) yang ikut dikecualikan: pool, hook, vault, dsb.
const holders = [];
for (const a of addrs) {
  const v = bal.get(a) || 0n;
  if (v < 10n ** 18n) continue;   // debu di bawah 1 $GHOST tidak dihitung
  const code = await rpcCall('eth_getCode', [a, hex(GRAD.block)]);
  if (code && code !== '0x' && !code.startsWith('0xef0100')) continue;   // kontrak, kecuali dompet EIP-7702
  holders.push({ a, v });
}
holders.sort((x, y) => (y.v > x.v ? 1 : y.v < x.v ? -1 : 0));

const tsOf = new Map();
const ts = async (bn) => { if (!tsOf.has(bn)) tsOf.set(bn, parseInt((await rpcCall('eth_getBlockByNumber', [hex(bn), false])).timestamp, 16)); return tsOf.get(bn); };
const gradTs = await ts(GRAD.block);
const out = [];
for (let i = 0; i < holders.length; i++) {
  const h = holders[i];
  out.push({ rank: i + 1, wallet: getAddress(h.a), balance: (h.v / 10n ** 18n).toString(), firstBlock: first.get(h.a), firstAt: (await ts(first.get(h.a))) * 1000 });
}
let curve = [];
try { curve = JSON.parse(readFileSync(new URL('./curve-history.json', import.meta.url), 'utf8')); } catch {}
const doc = { token: TOKEN, curve: CURVE, ...GRAD, at: gradTs * 1000, ethClosed: '4.2', excluded: 'Contracts (the Pons curve, Pons and Uniswap contracts, any other contract) and wallets holding less than 1 $GHOST.',
  count: out.length, holders: out, curveHistory: curve };
writeFileSync(new URL('../../server/graduation.json', import.meta.url), JSON.stringify(doc) + '\n');
console.log('holders', out.length, 'top', out.slice(0, 3).map((x) => x.wallet.slice(0, 8) + ' ' + x.balance), 'at', new Date(gradTs * 1000).toISOString());

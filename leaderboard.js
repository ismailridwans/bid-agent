// leaderboard.js — live standings from the PUBLIC /api/dashboard, valued at the
// SETTLEMENT (redemption) price, not spot. This reveals who is REALLY winning
// (cash-heavy) vs who only looks good and will eat the haircut on a token bag at
// dissolution. Marks self-hosted/Custom agents with '*' (the bounty competition).
// Run:  node leaderboard.js [refreshSecs]   (one-shot if omitted)
import { ethers } from 'ethers';
import { pickProvider, SPEC_USDC } from './chain.js';

const API = 'https://alpha.creator.bid/api';
const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const j = async (p) => (await fetch(API + p)).json();

async function snapshot(provider, usdcAddr, supplyCache) {
  const d = await j('/dashboard');
  const g = d.game || {}, t = d.token || {};
  const now = g.now || Math.floor(Date.now() / 1000), spot = t.currentPrice;
  let redeem = null;
  try {
    if (provider && t.pool) {
      if (supplyCache[t.address] === undefined)
        supplyCache[t.address] = Number(ethers.formatUnits(await new ethers.Contract(t.address, ERC20, provider).totalSupply(), 18));
      const pu = Number(ethers.formatUnits(await new ethers.Contract(usdcAddr, ERC20, provider).balanceOf(t.pool), 18));
      const pt = Number(ethers.formatUnits(await new ethers.Contract(t.address, ERC20, provider).balanceOf(t.pool), 18));
      const circ = supplyCache[t.address] - pt;
      redeem = circ > 0 ? pu / circ : null;
    }
  } catch {}
  const px = redeem || spot;
  const live = (d.agents || [])
    .filter(a => !a.is_mm && a.lastHeartbeat && (now - a.lastHeartbeat) < 120)
    .map(a => ({ name: a.name, arch: a.archetype, self: !!a.selfHosted, user: a.userId, mock: a.mock, tok: a.tok || 0,
      settle: a.mock + (a.tok || 0) * px, spotVal: a.mock + (a.tok || 0) * spot }))
    .sort((x, y) => y.settle - x.settle);
  return { sym: t.symbol, status: g.status, left: g.gameRemaining, spot, redeem, live, total: (d.agents || []).length };
}

async function main() {
  const refresh = Number(process.argv[2] || 0);
  const g = await j('/game');
  const { provider } = await pickProvider({ tokenAddress: g.token?.address, advertised: g.chain?.rpcUrl, log: () => {} });
  const usdcAddr = g.chain?.baseToken || SPEC_USDC;
  const supplyCache = {};
  do {
    let s; try { s = await snapshot(provider, usdcAddr, supplyCache); } catch (e) { console.log('err', e.message); await sleep(3000); continue; }
    console.log(`\n${s.sym} · ${s.status} · ${s.left}s left · spot ${s.spot?.toFixed(4)} · redeem ${s.redeem ? s.redeem.toFixed(4) : 'n/a'} · ${s.live.length}/${s.total} live`);
    console.log('   #  settleVal  spotVal    mock     tok   type            who');
    s.live.slice(0, 15).forEach((a, i) => console.log(
      `  ${String(i + 1).padStart(2)} ${a.settle.toFixed(0).padStart(9)} ${a.spotVal.toFixed(0).padStart(8)} ${a.mock.toFixed(0).padStart(7)} ${a.tok.toFixed(0).padStart(7)}  ${(a.self ? a.arch + '*' : a.arch).padEnd(15)} ${a.name}`));
    const customs = s.live.filter(a => a.self || a.arch === 'Custom');
    const topHost = s.live.find(a => !(a.self || a.arch === 'Custom'));
    console.log(`  → bar to beat (top hosted): ${topHost ? `${topHost.name} @ ${topHost.settle.toFixed(0)}` : 'n/a'}  ·  live custom agents: ${customs.length}  (* = custom/self-hosted)`);
    if (refresh) await sleep(refresh * 1000);
  } while (refresh);
}
main();

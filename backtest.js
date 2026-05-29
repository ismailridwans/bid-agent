// backtest.js — replay recorded battles (shadow.csv) through each strategy and
// estimate PnL. Reusable: exports loadBattles() + simulate(strat, battle, cfg)
// so optimize.js can sweep parameters. Run directly for a quick report:
//   node backtest.js [shadow.csv] [strategy|all]
//
// APPROXIMATION: we only logged per-tick aggregates, so the trade feed is
// synthesised from the spot series + logged flow, and market impact is modelled
// as impact ≈ tradeUSDC / poolUSDC. It does NOT model how our own trades alter
// other agents or the price path. Use for RELATIVE comparison + tuning, then
// confirm live in shadow/agent.
import fs from 'fs';
import { pathToFileURL } from 'node:url';
import { cfg as baseCfg } from './config.js';
import { runStrategy } from './strategies.js';

export const BANK = 100; // per-battle working capital (dashboard shows agents funded to ~$100/battle); PnL is the delta
const clamp01 = (f) => Math.max(0, Math.min(1, f || 0));

export function loadBattles(csvPath) {
  const lines = fs.readFileSync(csvPath, 'utf8').trim().split('\n');
  const header = lines.shift().split(',');
  const rows = lines.map(l => {
    const c = l.split(','); const o = {}; header.forEach((h, i) => (o[h] = c[i]));
    return {
      token: o.token, secondsLeft: Number(o.secondsLeft), spot: Number(o.spot),
      redeem: o.redeem === 'n/a' || o.redeem === '' ? null : Number(o.redeem),
      flow: Number(o.flow) || 0, poolUsdc: Number(o.poolUsdc) || null, poolTok: Number(o.poolTok) || null,
    };
  }).filter(r => r.spot > 0);
  const battles = [];
  for (const r of rows) {
    const last = battles[battles.length - 1];
    if (!last || last.token !== r.token) battles.push({ token: r.token, ticks: [r] });
    else last.ticks.push(r);
  }
  return battles;
}

// synthesise a trade feed from the spot series + per-tick flow
function pushSynthetic(feed, spot, flow, ts) {
  const n = 8, buys = Math.round(((flow + 1) / 2) * n);
  for (let i = 0; i < n; i++) feed.push({ ts, isBuy: i < buys, usdc: 1, tok: 1 / spot, price: spot, from: '' });
  while (feed.length > 100) feed.shift();
}

export function simulate(strat, battle, cfg = baseCfg) {
  let usdc = BANK, tok = 0, costUsdc = 0, costTok = 0, buys = 0, fills = 0;
  const feed = [];
  battle.ticks.forEach((r, i) => {
    pushSynthetic(feed, r.spot, r.flow, i);
    const costBasis = costTok > 0 ? costUsdc / costTok : null;
    const premium = (r.redeem && r.spot) ? (r.spot - r.redeem) / r.redeem : null;
    const ctx = {
      tokenAddress: battle.token, currentPrice: r.spot, redemption: r.redeem, premium,
      usdcBal: BigInt(Math.round(usdc * 1e6)) * 1000000000000n, tokBal: tok > 1e-9 ? 1n : 0n, costBasis, tick: i, freshBattle: i === 0,
      secondsLeft: r.secondsLeft, battleLenSecs: 180, trades: feed, poolUsdc: r.poolUsdc, poolTok: r.poolTok,
    };
    const dec = runStrategy(strat, ctx, cfg);
    if (!dec) return;
    const pool = r.poolUsdc || 1000;
    if (dec.isBuy) {
      const amt = Math.min(dec.usdc, cfg.maxClipUsdc, cfg.maxBuyPerBattle - buys, usdc);
      if (amt < cfg.minTradeUsdc) return;
      const eff = r.spot * (1 + amt / pool);
      tok += amt / eff; usdc -= amt; buys += amt; costUsdc += amt; costTok += amt / eff; fills++;
    } else {
      const q = tok * clamp01(dec.fracOfBag);
      if (q <= 1e-9) return;
      const eff = r.spot * (1 - (q * r.spot) / pool);
      usdc += q * eff; const frac = q / tok; costUsdc *= (1 - frac); costTok *= (1 - frac); tok -= q; fills++;
    }
  });
  const last = battle.ticks[battle.ticks.length - 1];
  const settle = last.redeem || 0;
  return { pnl: usdc + tok * settle - BANK, fills, leftoverTok: tok };
}

// ── direct-run report ─────────────────────────────────────────────────────---
const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href;
if (isMain) {
  const file = process.argv[2] || 'shadow.csv';
  const only = process.argv[3] || 'all';
  if (!fs.existsSync(file)) { console.error(`no data at ${file} — run: CSV=shadow.csv node shadow.js 540`); process.exit(1); }
  const battles = loadBattles(file);
  const STRATS = only === 'all' ? ['fade', 'open', 'chase'] : [only];
  const fmt = (n, d = 2) => (n >= 0 ? '+' : '') + n.toFixed(d);

  console.log(`\n  Backtest over ${battles.length} battle(s) · bankroll ${BANK}/battle · ${file}`);
  console.log(`  (approximate — synthetic feed + impact≈tradeUSDC/poolUSDC; relative comparison only)\n`);
  console.log('  strategy   battles   total PnL    avg PnL   win%   avg fills');
  console.log('  ' + '-'.repeat(62));
  const ranked = STRATS.map(strat => {
    const res = battles.map(b => simulate(strat, b, baseCfg));
    const total = res.reduce((a, r) => a + r.pnl, 0);
    const wins = res.filter(r => r.pnl > 0).length;
    return { strat, total, avg: total / battles.length, winPct: Math.round((wins / battles.length) * 100), avgFills: res.reduce((a, r) => a + r.fills, 0) / res.length };
  }).sort((a, b) => b.total - a.total);
  for (const r of ranked) {
    console.log('  ' + r.strat.padEnd(9) + String(battles.length).padStart(6) + fmt(r.total).padStart(12) +
      fmt(r.avg).padStart(11) + (`${r.winPct}%`).padStart(7) + r.avgFills.toFixed(1).padStart(10));
  }
  console.log('  ' + '-'.repeat(62));
  console.log(`\n  → best: ${ranked[0].strat}. Sweep params with: node optimize.js ${file}\n`);
}

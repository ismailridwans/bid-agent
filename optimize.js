// optimize.js — sweep strategy parameters over recorded battles and report the
// strongest AND most-robust config. Robustness matters more than peak PnL on a
// small sample: we pick the config that wins consistently, not the one that
// spikes on a single lucky battle.
// Run:  node optimize.js [shadow.csv] [fade|open]
import fs from 'fs';
import { loadBattles, simulate } from './backtest.js';
import { cfg as baseCfg } from './config.js';

const file = process.argv[2] || 'shadow.csv';
const strat = process.argv[3] || 'fade';
if (!fs.existsSync(file)) { console.error(`no data at ${file} — run: CSV=shadow.csv node shadow.js 540`); process.exit(1); }
const battles = loadBattles(file);
if (!battles.length) { console.error('no battles parsed from ' + file); process.exit(1); }

const GRID = {
  fadeBandPct:    [0.04, 0.06, 0.08, 0.12],
  takeProfitPct:  [0.08, 0.12, 0.18],
  clipFracOfPool: [0.02, 0.03, 0.05],
  meanLookback:   [20, 30, 50],
  flattenSecs:    [8, 12],
};
if (strat === 'open') { GRID.openSnipeSecs = [4, 6, 10]; GRID.openPremiumMax = [0.3, 0.5, 1.0]; }

function* cartesian(keys, grid, acc = {}, i = 0) {
  if (i === keys.length) { yield { ...acc }; return; }
  for (const v of grid[keys[i]]) yield* cartesian(keys, grid, { ...acc, [keys[i]]: v }, i + 1);
}

const keys = Object.keys(GRID);
const results = [];
for (const combo of cartesian(keys, GRID)) {
  const cfg = { ...baseCfg, ...combo };
  const pnls = battles.map(b => simulate(strat, b, cfg).pnl);
  const total = pnls.reduce((a, b) => a + b, 0);
  const wins = pnls.filter(p => p > 0).length;
  results.push({ combo, total, avg: total / battles.length, min: Math.min(...pnls), winPct: Math.round((wins / battles.length) * 100) });
}

const fmt = (n, d = 2) => (n >= 0 ? '+' : '') + n.toFixed(d);
const byTotal = [...results].sort((a, b) => b.total - a.total);

console.log(`\n  Optimizing '${strat}' over ${battles.length} battles · ${results.length} configs · ${file}\n`);
console.log('  rank    total     avg      min   win%   params');
console.log('  ' + '-'.repeat(82));
byTotal.slice(0, 10).forEach((r, i) => {
  const p = Object.entries(r.combo).map(([k, v]) => `${k}=${v}`).join(' ');
  console.log('  ' + String(i + 1).padStart(3) + fmt(r.total).padStart(10) + fmt(r.avg).padStart(9) + fmt(r.min).padStart(9) + (`${r.winPct}%`).padStart(6) + '  ' + p);
});

// robust pick: among the most-consistent configs (best win%), the best worst-case (min), then total.
const bestWin = Math.max(...results.map(r => r.winPct));
const robust = results.filter(r => r.winPct === bestWin).sort((a, b) => (b.min - a.min) || (b.total - a.total))[0];

const ENVMAP = {
  fadeBandPct: ['FADE_BAND_PCT', 100], takeProfitPct: ['TAKE_PROFIT_PCT', 100],
  clipFracOfPool: ['CLIP_FRAC_OF_POOL', 1], meanLookback: ['MEAN_LOOKBACK', 1],
  flattenSecs: ['FLATTEN_SECS', 1], openSnipeSecs: ['OPEN_SNIPE_SECS', 1], openPremiumMax: ['OPEN_PREMIUM_MAX', 100],
};
const env = Object.entries(robust.combo).map(([k, v]) => {
  const [name, mult] = ENVMAP[k] || [k, 1];
  return `${name}=${+(v * mult).toFixed(4)}`;
}).join(' ');

console.log('  ' + '-'.repeat(82));
console.log(`\n  Most ROBUST config — win% ${robust.winPct}, worst battle ${fmt(robust.min)}, total ${fmt(robust.total)}:`);
console.log(`    STRATEGY=${strat} ${env} node agent.js\n`);
console.log('  ⚠ Small samples overfit. Favour a config that is good across MANY battles over the single highest total.\n');

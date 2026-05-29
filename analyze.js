// analyze.js — read journal.jsonl and rank the strategies by realized PnL.
// Run:  node analyze.js   (or: npm run analyze)
// This is how you let the data pick the winner before committing to one edge.
import fs from 'fs';
import { cfg } from './config.js';

const file = process.argv[2] || cfg.journalFile;
if (!fs.existsSync(file)) { console.error(`no journal at ${file} — run the agent first`); process.exit(1); }

const rows = fs.readFileSync(file, 'utf8').trim().split('\n')
  .map(l => { try { return JSON.parse(l); } catch { return null; } })
  .filter(Boolean);

const battles = rows.filter(r => r.type === 'battle');
if (!battles.length) { console.log('no settled battles yet — let it run a few rounds'); process.exit(0); }

const fmt = (n, d = 2) => (n >= 0 ? '+' : '') + n.toFixed(d);

const byStrat = {};
for (const b of battles) {
  const s = (byStrat[b.strategy] ||= { n: 0, total: 0, wins: 0, best: -Infinity, worst: Infinity });
  s.n++; s.total += b.pnl;
  if (b.pnl > 0) s.wins++;
  s.best = Math.max(s.best, b.pnl);
  s.worst = Math.min(s.worst, b.pnl);
}

console.log(`\n  Strategy A/B over ${battles.length} settled battles  (journal: ${file})\n`);
console.log('  strategy    battles   total PnL    avg PnL   win%     best     worst');
console.log('  ' + '-'.repeat(72));
const ranked = Object.entries(byStrat).sort((a, b) => b[1].total - a[1].total);
for (const [name, s] of ranked) {
  console.log(
    '  ' + name.padEnd(11) +
    String(s.n).padStart(6) +
    fmt(s.total).padStart(12) +
    fmt(s.total / s.n).padStart(11) +
    (`${Math.round((s.wins / s.n) * 100)}%`).padStart(7) +
    fmt(s.best).padStart(10) +
    fmt(s.worst).padStart(10)
  );
}

const grand = battles.reduce((a, b) => a + b.pnl, 0);
const first = battles[0].startUsdc, last = battles[battles.length - 1].endUsdc;
console.log('  ' + '-'.repeat(72));
console.log(`  cumulative PnL across all strategies: ${fmt(grand)} USDC`);
if (first != null && last != null) console.log(`  bankroll trajectory: ${first.toFixed(2)} → ${last.toFixed(2)}`);
console.log(`\n  → lock in the top strategy with:  STRATEGY=${ranked[0][0]} node agent.js\n`);

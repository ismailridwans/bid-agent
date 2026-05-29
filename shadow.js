// shadow.js — READ-ONLY validator. Polls the live game, reads the pool on-chain,
// computes the SAME signals + redemption value the agent uses, and prints what
// each strategy WOULD do — without trading, a wallet, or a USER_JWT.
//
// This de-risks everything before you spend an access code: it proves the data
// pipeline (API + on-chain reads + redemption math + strategy signals) is sound.
//
// Run:  node shadow.js [seconds]     (default 120)
import fs from 'fs';
import { ethers } from 'ethers';
import { cfg } from './config.js';
import { normalizeTrades, priceNow, momentum, flowImbalance, runStrategy } from './strategies.js';
import { pickProvider, SPEC_USDC } from './chain.js';

const API = 'https://alpha.creator.bid/api';
const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
];
const STRATS = ['terminal', 'momentum', 'sniper'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fmt = (n, d = 6) => (n == null || Number.isNaN(n) ? 'n/a' : Number(n).toFixed(d));

async function api(path) {
  const r = await fetch(API + path);
  const t = await r.text();
  if (!r.ok) throw new Error(`${path} → ${r.status}`);
  return JSON.parse(t);
}

let provider, USDC, chainOk = false;
const supplyCache = {};

async function boot() {
  const game = await api('/game');
  const chain = game.chain || {};
  USDC = process.env.USDC || chain.baseToken || SPEC_USDC;
  const picked = await pickProvider({ tokenAddress: game.token?.address, advertised: chain.rpcUrl, log: (m) => console.log('[shadow]', m) });
  provider = picked.provider;
  console.log(`[shadow] API ok · rpc ${picked.rpc} · usdc ${USDC}`);
  try {
    const bn = await provider.getBlockNumber();
    chainOk = true;
    console.log(`[shadow] chain ok · block ${bn}`);
  } catch (e) {
    console.log(`[shadow] ⚠ chain read FAILED (${e.shortMessage || e.message}) — redemption will show n/a`);
  }
  return game;
}

async function snapshot() {
  const game = await api('/game');
  const token = game.token || {};
  const now = game.now || Math.floor(Date.now() / 1000);
  const secondsLeft = Math.max(0, (game.endAt || now) - now);
  const battleLenSecs = Math.max(1, (game.endAt || 0) - (game.mmEndAt || 0)) || 180;

  let trades = [];
  try { if (token.address) trades = normalizeTrades(await api(`/tokens/${token.address}/trades?limit=100`)); } catch {}

  let redemption = null, poolUsdc = null, poolTok = null, circ = null;
  if (chainOk && token.address && token.pool) {
    try {
      if (supplyCache[token.address] === undefined) {
        const ts = await new ethers.Contract(token.address, ERC20_ABI, provider).totalSupply();
        supplyCache[token.address] = Number(ethers.formatUnits(ts, 18));
      }
      poolUsdc = Number(ethers.formatUnits(await new ethers.Contract(USDC, ERC20_ABI, provider).balanceOf(token.pool), 18));
      poolTok = Number(ethers.formatUnits(await new ethers.Contract(token.address, ERC20_ABI, provider).balanceOf(token.pool), 18));
      circ = supplyCache[token.address] - poolTok;
      redemption = circ > 0 ? poolUsdc / circ : null;
    } catch {}
  }

  const fallback = (token.currentPrice != null && Number(token.currentPrice) > 0) ? Number(token.currentPrice) : null;
  const spot = priceNow(trades, fallback);
  return { game, token, secondsLeft, battleLenSecs, trades, redemption, poolUsdc, poolTok, circ, spot };
}

async function main() {
  const durationSecs = Number(process.argv[2] || process.env.SHADOW_SECS || 120);
  const csv = process.env.CSV;
  await boot();
  if (csv && !fs.existsSync(csv)) fs.writeFileSync(csv, 'token,secondsLeft,spot,redeem,gap,mom,flow,poolUsdc,poolTok,trades\n');
  const stopAt = Date.now() + durationSecs * 1000;
  let lastStatus = null, ticks = 0, redemptionSeen = 0, signalsSeen = 0;

  while (Date.now() < stopAt) {
    let s;
    try { s = await snapshot(); } catch (e) { console.log('snapshot err:', e.message); await sleep(2000); continue; }
    const g = s.game;

    if (g.status !== lastStatus) {
      console.log(`\n=== ${String(g.status).toUpperCase()} === ${s.token.symbol || ''} ${s.token.address || ''}  (agents ${g.agentCount})`);
      lastStatus = g.status;
    }
    if (!g.tradingOpen) {
      console.log(`  [${g.status}] tradingOpen=false · public opens in ~${g.mmRemaining ?? '?'}s · gameRemaining ${g.gameRemaining}s`);
      await sleep(3000); continue;
    }

    ticks++;
    if (s.redemption != null) redemptionSeen++;
    const mom = momentum(s.trades, cfg.tradeLookback);
    const flow = flowImbalance(s.trades, cfg.tradeLookback);
    const gap = (s.redemption && s.spot) ? (s.redemption - s.spot) / s.spot : null;

    console.log(
      `  t-${String(s.secondsLeft).padStart(3)}s  spot ${fmt(s.spot)}  redeem ${fmt(s.redemption)}  ` +
      `gap ${gap == null ? 'n/a' : ((gap >= 0 ? '+' : '') + (gap * 100).toFixed(1) + '%')}  ` +
      `mom ${(mom * 100).toFixed(1)}%  flow ${flow.toFixed(2)}  pool[$${fmt(s.poolUsdc, 0)}/${fmt(s.poolTok, 0)}t]  trades ${s.trades.length}`
    );
    if (csv) fs.appendFileSync(csv, [s.token.symbol, s.secondsLeft, fmt(s.spot), fmt(s.redemption), gap == null ? '' : gap.toFixed(4), mom.toFixed(4), flow.toFixed(3), fmt(s.poolUsdc, 2), fmt(s.poolTok, 2), s.trades.length].join(',') + '\n');

    // Dry-run each strategy. Flat book (tokBal=0): you'll mostly see BUY/HOLD —
    // SELL branches are gated on holdings, so they show "—" here by design.
    const ctx = {
      tokenAddress: s.token.address, currentPrice: s.spot, usdcBal: 0n, tokBal: 0n,
      tick: ticks, freshBattle: false, secondsLeft: s.secondsLeft, battleLenSecs: s.battleLenSecs,
      trades: s.trades, redemption: s.redemption, costBasis: null,
    };
    const acts = STRATS.map(name => {
      const d = runStrategy(name, ctx, cfg);
      if (d) signalsSeen++;
      const label = !d ? '—'
        : d.isBuy ? `BUY $${Math.round(Math.min(d.usdc, cfg.maxClipUsdc))} (${d.reason})`
          : `SELL ${Math.round((d.fracOfBag || 0) * 100)}% (${d.reason})`;
      return `${name}: ${label}`;
    });
    console.log(`      would → ${acts.join('   |   ')}`);

    if (s.secondsLeft <= cfg.endgameSecs && gap != null) {
      const regime = gap > cfg.edgeMarginPct ? 'BUY tokens (redeem > spot)'
        : gap < -cfg.edgeMarginPct ? 'EXIT to USDC (spot > redeem)' : 'no edge (within margin)';
      console.log(`      ↳ endgame regime: ${regime}`);
    }

    await sleep(2500);
  }

  console.log(`\n[shadow] done. ticks=${ticks} · redemption-resolved=${redemptionSeen}/${ticks} · strategy-signals=${signalsSeen}`);
  if (!chainOk) console.log('[shadow] NOTE: chain reads failed, so redemption (the terminal edge) was unvalidated. Check RPC reachability / set RPC=...');
}
main();

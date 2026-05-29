// strategies.js — the trading edge, redesigned around live measurements.
//
// WHAT WE LEARNED (verified on-chain over full battles):
//   • redemption (pool USDC ÷ circulating tokens) is the dissolution payout.
//   • spot trades ~40–60% ABOVE redemption for the WHOLE battle, incl. the last
//     seconds — it never converges. So holding tokens to close ≈ 50% loss.
//   • the pool is tiny (~$1k USDC) → clips must be a small fraction of it.
//   • spot oscillates ±25%+ around its short mean → fading it beats the ~6%
//     round-trip cost. Beating the house = harvest that swing AND never eat the
//     settlement haircut (which un-disciplined MeanReversion agents do).
//
// Each strategy is (ctx, cfg) => decision | null:
//   { isBuy:true,  usdc:<number> , reason }   — buy that much USDC of token
//   { isBuy:false, fracOfBag:<0..1>, reason }  — sell that fraction of the bag
//   null                                        — do nothing
// Strategies deal only in human numbers; agent.js handles BigInt/caps/clamps.
// runStrategy() applies the universal exit overlay to EVERY strategy's output.
//
// ctx: currentPrice(spot), redemption, premium, usdcBal, tokBal(BigInt),
//      costBasis, tick, freshBattle, secondsLeft, battleLenSecs, trades,
//      poolUsdc, poolTok.

// ── shared signal helpers ────────────────────────────────────────────────────
export function normalizeTrades(raw) {
  if (!Array.isArray(raw)) return [];
  const arr = raw.map(r => {
    const isBuy = Number(r.is_buy) === 1;
    const inN = Number(r.amount_in) / 1e18;
    const outN = Number(r.amount_out) / 1e18;
    return { ts: Number(r.timestamp), isBuy, usdc: isBuy ? inN : outN, tok: isBuy ? outN : inN, price: Number(r.price), from: (r.tx_from || '').toLowerCase() };
  });
  return arr.sort((a, b) => a.ts - b.ts); // oldest → newest (stable: equal ts keep feed order)
}

export function priceNow(trades, fallback) { return trades.length ? trades[trades.length - 1].price : fallback; }

export function meanPrice(trades, n) {
  if (!trades.length) return null;
  const tail = trades.slice(-n);
  return tail.reduce((a, t) => a + t.price, 0) / tail.length;
}

// Fractional price change across the last n trades. >0 = rising.
export function momentum(trades, n) {
  if (trades.length < 2) return 0;
  const tail = trades.slice(-n);
  const p0 = tail[0].price, p1 = tail[tail.length - 1].price;
  return p0 ? (p1 - p0) / p0 : 0;
}

// Buy/sell pressure over the last n trades by USDC volume. Range -1..+1.
export function flowImbalance(trades, n) {
  const tail = trades.slice(-n);
  let buy = 0, sell = 0;
  for (const t of tail) (t.isBuy ? (buy += t.usdc) : (sell += t.usdc));
  const tot = buy + sell;
  return tot ? (buy - sell) / tot : 0;
}

const clampFrac = (f) => Math.max(0, Math.min(1, f || 0));

// Pool-relative clip size: ~clipFracOfPool of pool USDC, capped, with a fallback
// when pool size is unknown. This is what keeps us from self-slipping the price.
export function sizeClip(ctx, cfg) {
  const pool = ctx.poolUsdc;
  const base = (pool && pool > 0) ? pool * cfg.clipFracOfPool : cfg.baseClipUsdc;
  const bal = Number(ctx.usdcBal || 0n) / 1e18;                 // adapt to our actual capital (~$100/battle)
  const balCap = bal > 0 ? bal * (cfg.clipFracOfBal ?? 1) : Infinity;
  return Math.max(cfg.minTradeUsdc, Math.min(cfg.maxClipUsdc, base, balCap));
}

// ── strategy 1: fade (PRIMARY) — harvest oscillation around the short mean ────
export function fade(ctx, cfg) {
  const spot = ctx.currentPrice;
  const ref = meanPrice(ctx.trades, cfg.meanLookback);
  if (!spot || !ref) return null;
  const dev = (spot - ref) / ref;
  if (ctx.tokBal > 0n) {
    if (dev > cfg.fadeBandPct) return { isBuy: false, fracOfBag: 0.6, reason: `fade:sell-rip ${(dev * 100).toFixed(1)}%` };
    if (ctx.costBasis && spot > ctx.costBasis * (1 + cfg.takeProfitPct)) return { isBuy: false, fracOfBag: 0.5, reason: 'fade:take-profit' };
  }
  if (dev < -cfg.fadeBandPct) return { isBuy: true, usdc: sizeClip(ctx, cfg), reason: `fade:buy-dip ${(dev * 100).toFixed(1)}%` };
  return null;
}

// ── strategy 2: open — snipe the cheap open, then distribute into strength ────
// At the very open spot briefly sits near/below redemption before the swarm
// pumps it. Grab it cheap, sell into the rise; the exit overlay flattens by close.
export function open(ctx, cfg) {
  const spot = ctx.currentPrice, red = ctx.redemption;
  const elapsed = ctx.battleLenSecs - ctx.secondsLeft;
  if (elapsed <= cfg.openSnipeSecs) {
    if (spot && red && spot <= red * (1 + cfg.openPremiumMax)) return { isBuy: true, usdc: sizeClip(ctx, cfg) * 2, reason: 'open:snipe-cheap' };
    return null;
  }
  if (ctx.tokBal > 0n && ctx.costBasis && spot > ctx.costBasis * (1 + cfg.takeProfitPct))
    return { isBuy: false, fracOfBag: 0.5, reason: 'open:distribute' };
  return fade(ctx, cfg); // otherwise behave like the fader
}

// ── strategy 3: chase — naive momentum FOMO (CONTROL, expected to LOSE) ───────
// Buys the structural premium; the exit overlay then dumps near close. Kept in
// the A/B so the backtest can CONFIRM the edge of fade/open is real.
export function chase(ctx, cfg) {
  const mom = momentum(ctx.trades, cfg.tradeLookback);
  const flow = flowImbalance(ctx.trades, cfg.tradeLookback);
  if (mom > cfg.momentumPct && flow > 0.1) return { isBuy: true, usdc: sizeClip(ctx, cfg), reason: 'chase:fomo' };
  return null;
}

// ── universal exit / risk overlay (applied to ALL strategies) ─────────────────
// Spot is structurally above redemption, so tokens held at dissolution lose
// ~50%. Flatten hard near close, and never open a buy we can't exit in time.
export function applyExitOverlay(decision, ctx, cfg) {
  const spot = ctx.currentPrice, red = ctx.redemption;
  if (ctx.tokBal > 0n && ctx.secondsLeft <= cfg.flattenSecs) {
    // Default to flattening: holding into settlement is a ~50% loss here. Only
    // SKIP if we positively know redemption ≥ spot (never observed live). This
    // FAILS SAFE — it still flattens when the redemption read failed (null),
    // which is the worst case to get stuck holding a bag.
    const holdIsBetter = red && spot && red >= spot;
    if (!holdIsBetter) return { isBuy: false, fracOfBag: 1, reason: `exit:flatten@${ctx.secondsLeft}s` };
  }
  if (decision && decision.isBuy && ctx.secondsLeft <= cfg.noBuySecs) return null;
  return decision;
}

// ── router ────────────────────────────────────────────────────────────────---
const TABLE = { fade, open, chase };

export function pickStrategy(name, battleIndex, cfg) {
  if (name !== 'auto') return name;
  const rot = cfg.autoRotation.length ? cfg.autoRotation : ['fade'];
  return rot[battleIndex % rot.length];
}

export function runStrategy(name, ctx, cfg) {
  const fn = TABLE[name] || fade;
  let dec = fn(ctx, cfg);
  dec = applyExitOverlay(dec, ctx, cfg);
  if (dec && !dec.isBuy) dec.fracOfBag = clampFrac(dec.fracOfBag);
  return dec;
}

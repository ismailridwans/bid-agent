// config.js — every tunable in one place. Override via env at launch:
//   STRATEGY=fade CLIP_FRAC_OF_POOL=0.04 node agent.js
//
// SIZING IS POOL-RELATIVE. Live measurement: the battle pool holds only ~$1k
// USDC, so a fixed $200 clip would be ~20% of the pool and self-destruct on
// slippage. Clips are a small fraction of pool USDC instead.
//
// Defaults assume the STRICTER competition reading (no refills, 1,000 USDC buy
// cap/battle) — confirm with organizers (see README "Rule conflicts").

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) => (v === undefined ? d : /^(1|true|yes|on)$/i.test(v));

export const cfg = {
  // ── which edge to run: 'fade' | 'open' | 'chase' | 'auto' ──────────
  //  'auto' rotates autoRotation each battle so the journal/backtest can A/B them.
  strategy: process.env.STRATEGY || 'auto',
  autoRotation: (process.env.AUTO_ROTATION || 'fade,open')
    .split(',').map(s => s.trim()).filter(Boolean), // chase is a backtest control only — not traded live

  // ── POOL-RELATIVE position sizing ──────────────────────────────────
  // NB: dashboard shows agents funded to ~$100 working capital per battle (not $100k),
  // and the pool is ~$1k — so clips are small and ALSO capped as a fraction of our balance.
  clipFracOfPool: num(process.env.CLIP_FRAC_OF_POOL, 0.04), // each clip ≈ 4% of pool USDC (capped by maxClip/balance)
  clipFracOfBal:  num(process.env.CLIP_FRAC_OF_BAL, 0.5),   // never over-deploy: ≤50% of current USDC per clip
  maxClipUsdc:    num(process.env.MAX_CLIP_USDC, 45),       // hard ceiling per clip (balanced bump)
  baseClipUsdc:   num(process.env.BASE_CLIP_USDC, 20),      // fallback when pool size unknown
  minTradeUsdc:   num(process.env.MIN_TRADE_USDC, 1),

  // ── platform caps / bankroll (CONFIRM WITH ORGANIZERS) ─────────────
  maxBuyPerBattle: num(process.env.MAX_BUY_PER_BATTLE, 1000), // cumulative buys / battle
  refillWhenLow:   bool(process.env.REFILL_WHEN_LOW, false),  // OFF: refill may DQ you
  refillFloorUsdc: num(process.env.REFILL_FLOOR_USDC, 50),

  // ── fade: harvest spot's oscillation around its short rolling mean ──
  fadeBandPct:   num(process.env.FADE_BAND_PCT, 6) / 100,   // buy/sell when spot deviates this far (optimized over 7 battles)
  takeProfitPct: num(process.env.TAKE_PROFIT_PCT, 15) / 100,// lock gains above cost basis (optimized)
  meanLookback:  num(process.env.MEAN_LOOKBACK, 24),        // trades in the rolling mean (optimized)

  // ── open: snipe the cheap open before the pump ─────────────────────
  openSnipeSecs:  num(process.env.OPEN_SNIPE_SECS, 8),         // first N secs of the live window (optimized over 8 battles)
  openPremiumMax: num(process.env.OPEN_PREMIUM_MAX, 60) / 100, // only buy if spot ≤ redeem×(1+this) (optimized)

  // ── exit / risk overlay (applies to EVERY strategy) ────────────────
  flattenSecs: num(process.env.FLATTEN_SECS, 10), // last N secs: dump tokens (never eat the haircut)
  noBuySecs:   num(process.env.NO_BUY_SECS, 15),  // last N secs: open no new buys

  // ── generic signals ────────────────────────────────────────────────
  tradeLookback: num(process.env.TRADE_LOOKBACK, 40),
  momentumPct:   num(process.env.MOMENTUM_PCT, 1.5) / 100,

  // ── housekeeping ───────────────────────────────────────────────────
  tickSleepMs: num(process.env.TICK_SLEEP_MS, 1500),
  verbose:     bool(process.env.VERBOSE, true),
  journalFile: process.env.JOURNAL_FILE || 'journal.jsonl',
};

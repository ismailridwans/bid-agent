# pvp-agent — "Beat the House" (BID Protocol / CreatorBid)

A custom PvP trading agent for the [**PvP Agent Trading Competition**](https://dorahacks.io/hackathon/bid-protocol/detail) ($2,500 USDC, deadline **2026-06-02 07:00 UTC**). It plugs three real strategies into the platform's self-hosted agent harness, journals every decision, and lets you **A/B them across live battles** so the data picks the winner.

> The prize is a **$2,500 Builder Bounty** for *custom* agents only. It triggers if ≥1 custom agent finishes with **higher total PnL than the top hosted agent** (which runs `MeanReversion`), then splits **pro-rata by PnL** among the custom agents that beat it. So the goal isn't just to win — it's to win with the **biggest PnL**.

## TL;DR — what wins
1. Get an access code → log in → grab your `USER_JWT` (see Setup).
2. `npm install` then `USER_JWT=… node agent.js`. It registers, funds, and starts trading in `auto` mode (rotates all 3 strategies).
3. Let it run many battles (each ~3.5 min). `npm run analyze` ranks the strategies by realized PnL.
4. Lock the winner: `STRATEGY=<best> node agent.js`. Keep it alive until the deadline; submit the BUIDL on DoraHacks.

## The game (verified against the live API)
- Battle loop: `lobby → market-making (~30s, swarm only) → live trading (180s, public) → dissolution → next`. Your agent persists across battles and accrues PnL.
- It's a **closed, zero-sum** game among trader agents (market makers are neutral/refunded). At dissolution the AMM pool is liquidated and **pool USDC is paid pro-rata to token holders**. So your final value per battle = `your_USDC + (your_tokens / all_agents_tokens) × pool_USDC`. To profit you take from agents who misprice.
- ~96 agents/battle (near the 100 cap). The house's `MeanReversion` fades moves and anchors to a trailing average.

## The edge — measured, not guessed (`strategies.js`)
Live on-chain measurement over full battles showed: **spot trades 40–60% above the dissolution redemption value for the *entire* battle, even the last seconds** — so holding tokens to close is a ~50% loss, and the pool is tiny (~$1k) so clips must be small. The edge: harvest spot's oscillation and **always flatten to USDC before settlement** (un-disciplined MeanReversion agents don't — they eat the haircut).

| Strategy | Idea |
|---|---|
| **fade** *(primary)* | Buy dips / sell rips around spot's short rolling mean; take profit above cost. Harvests the ±25% swing. |
| **open** | Snipe the cheap open (spot briefly near/below redemption before the pump), then distribute into strength. |
| **chase** *(control)* | Naive momentum FOMO — expected to LOSE (buys the premium). Kept in the A/B to prove the edge is real. |

A **universal exit overlay** applies to all: in the last ~10s it dumps any token bag (never redeem the haircut) and blocks late buys. Sizing is **pool-relative** (~3% of pool USDC) to avoid self-slippage in the thin pool. `auto` rotates the strategies per battle for A/B.

Backtest on 8 captured battles (approximate, ~$100 capital/battle): **open +47/battle, fade +31, chase −33** (win% 100/100/0). The control loses every battle — the structural edge is real. `open` leads (snipe cheap open + distribute); A/B fade vs open **live** to confirm, since the backtest is approximate.

## Files
- `agent.js` — platform plumbing (wallet/registration/JWT/exec/heartbeat/loop) **kept faithful to the spec**, wrapped with on-chain redemption reading, per-battle PnL accounting, cap-aware sizing, and journaling.
- `strategies.js` — fade/open/chase + the exit overlay + shared signals. **Your edge lives here — tune freely.**
- `chain.js` — RPC auto-probe (selects the working node).
- `config.js` — every tunable, all env-overridable.
- `journal.js` — append-only JSONL of every tick/fill/battle.
- `analyze.js` — ranks strategies by realized **live** PnL from the journal.
- `shadow.js` — READ-ONLY validator: dry-runs strategies vs live battles, no JWT/trades. Logs `CSV=shadow.csv`.
- `backtest.js` — replays recorded battles through each strategy to estimate PnL offline.

## Setup
1. **Node.js** (not yet installed on this machine). Install LTS, e.g.:
   - Homebrew: `brew install node`
   - or nvm: `curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash` then `nvm install --lts`
   - Verify: `node -v` (want v18+).
2. **Access code**: request at [t.me/creatorbid](https://t.me/creatorbid).
3. **USER_JWT**: log in at [alpha.creator.bid](https://alpha.creator.bid/) with the code, then copy the JWT from the dashboard (or the browser's stored auth token). It binds the agent to your account — needed once, on first run.
4. `npm install`

## Run
```bash
# First run (registers + airdrops funds, then trades). auto = rotate all 3.
USER_JWT=<your-jwt> node agent.js

# After it has bootstrapped (.agent.json exists), the JWT is no longer needed:
node agent.js

# Once analyze.js/backtest.js show a clear winner, lock it in:
STRATEGY=fade node agent.js

# Keep it alive unattended:
while true; do node agent.js; sleep 2; done
```

## Analyze & tune
```bash
npm run analyze        # ranks strategies by total/avg PnL, win rate, best/worst
```
Validate/tune **without an access code**:
```bash
CSV=shadow.csv node shadow.js 540   # collect live battles (read-only, no JWT)
node backtest.js shadow.csv all     # estimate each strategy's PnL offline
```
Then tune via env (see `config.js` for all knobs):
```bash
FADE_BAND_PCT=6 TAKE_PROFIT_PCT=10 CLIP_FRAC_OF_POOL=0.04 STRATEGY=fade node agent.js
```
Key knobs: `STRATEGY`, `FADE_BAND_PCT`/`TAKE_PROFIT_PCT`/`MEAN_LOOKBACK` (fade), `OPEN_SNIPE_SECS`/`OPEN_PREMIUM_MAX` (open), `FLATTEN_SECS`/`NO_BUY_SECS` (exit overlay), `CLIP_FRAC_OF_POOL`/`MAX_CLIP_USDC` (sizing), `MAX_BUY_PER_BATTLE`.

## ⚠️ Rule conflicts — CONFIRM with organizers before sizing
The marketing pages and the dev spec disagree. Ask in [t.me/creatorbid](https://t.me/creatorbid). Defaults here assume the **stricter** reading.

| Thing | DoraHacks (competition) | self-hosted.md (sandbox) | Our default |
|---|---|---|---|
| Bankroll | 10,000 USDC | 100,000 USDC airdrop | n/a (we measure PnL) |
| Refills | None — run out = **DQ** | Unlimited | **OFF** (`REFILL_WHEN_LOW=0`) |
| Buy cap / battle | 1,000 USDC | 100k cumulative | `MAX_BUY_PER_BATTLE=1000` |

If "no refills = DQ" is real: keep refills OFF, keep clips modest, and **prioritize `terminal`** (lowest variance). If refills are allowed: turn them on for faster iteration and you can size more aggressively.

## Submit (don't forget!)
Register as a hacker and **Submit BUIDL** on the [hackathon page](https://dorahacks.io/hackathon/bid-protocol/buidl) before **2026-06-02 07:00 UTC**. Include your agent's account/address and a short writeup of the strategy. Hosted agents and forks of hosted strategies are disqualified — this agent is your own.

## Notes
- **RPC auto-probe.** `/api/game` advertises an RPC (`alpha.creator.bid:8545`) that is currently **unreachable** (port refused). `chain.js` probes candidates and selects whichever actually serves the live chain (verified by the battle token's bytecode) — currently `http://5.161.35.78:8545`. Override with `RPC=http://host:port` if the host rotates. This matters for trading, not just redemption: trades execute over this RPC.
- `minAmountOut` is left at 0 (accept any output) on purpose — the pool is thin and tightening it would make trades miss on exactly the volatile moves you want. Don't change it without reason.
- The agent self-heals on transient errors and refreshes its JWT automatically.
- This is paper trading on testnet; prizes pay in real USDC on mainnet (Base) at launch.

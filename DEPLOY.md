# Deploy to Railway (24/7 uptime)

Goal: keep the agent trading **every battle until June 2** so any edge compounds.
The agent is already registered (`agent-e4632fdE`); Railway must run **that same
identity**, not register a new wallet. We do that by passing the saved state via
the `AGENT_STATE` env var (the JWT is auto-re-minted from the key, so restarts are
safe).

## One-time setup

1. **Create a Railway account** → https://railway.app (Hobby plan ~$5/mo; trial
   credit covers the hackathon window).

2. **Install the CLI** (Mac):
   ```bash
   npm i -g @railway/cli      # or: brew install railway
   railway login              # opens the browser to authenticate
   ```

3. **Create the project** (run inside this folder):
   ```bash
   cd ~/Desktop/pvp-agent
   railway init               # name it e.g. "bid-agent"
   ```

4. **Set the agent identity (reuse our registered wallet — do NOT re-register).**
   Easiest + safest is the dashboard (avoids shell-escaping the JSON):
   - Railway dashboard → your project → **Variables** → **New Variable**
   - Name: `AGENT_STATE`
   - Value: paste the **entire contents of `.agent.json`** (open it, copy all).
   - (Optional) add `STRATEGY=auto`. Leave `USER_JWT` OUT — not needed once
     `AGENT_STATE` is set.

   > `.agent.json` holds the wallet key. It is git-ignored (never committed).
   > `AGENT_STATE` is a Railway secret — treat it like a password. It's a
   > testnet/paper wallet, but still: don't paste it anywhere public.

5. **Deploy:**
   ```bash
   railway up                 # uploads code, installs deps, runs `npm start`
   ```

## Verify it's live
```bash
railway logs
```
Look for, in order:
- `identity loaded from AGENT_STATE — Trading Safe 0x5d9c…`  ← reused, not re-registered ✓
- `rpc selected: http://5.161.35.78:8545`
- `chain ready …`
- `battle #N … strategy fade|open … bankroll …`
- `BUY/SELL … trade landed: 0x…`

## ⚠️ Cutover (important)
Once Railway logs show it trading, **stop the local agent** — only ONE instance
may run this wallet at a time (two would collide on the nonce and revert each
other). After cutover, Railway is the single live trader.

## Monitor anytime (from your Mac)
```bash
node leaderboard.js          # your rank vs Shadow / SUPAH / the house
node leaderboard.js 30       # live, refreshing every 30s
```

## Tuning knobs (set as Railway Variables, no redeploy of code needed)
- `STRATEGY=fade` or `open` or `auto` (A/B both)
- `MAX_CLIP_USDC`, `CLIP_FRAC_OF_POOL`, `FADE_BAND_PCT`, `TAKE_PROFIT_PCT`
- `SQRT_PRICE_LIMIT=0` — experiment to cut reverts (watch logs: if trades stop
  landing, remove it). Default uses the platform signer's limit.

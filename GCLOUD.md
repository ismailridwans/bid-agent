# Run the agent 24/7 on Google Cloud "Always Free" e2-micro — your Google login

Free-forever VM, browser SSH (no SSH keys to manage), ~20–30 min total.
You do the browser clicks; I guide each one. The server work is one script.

---

## Step 1 — Open the console & make a project (~5 min)
- Go to https://console.cloud.google.com — sign in with **your existing Google
  account** (the Gmail you're already logged into).
- Top bar → project dropdown → **New Project** → name it `bid-agent` → Create.
- You'll be asked to **enable billing** (add a card). Like Oracle, the card is for
  verification — **the Always Free e2-micro never charges** within limits, and new
  accounts get **$300 free credit / 90 days** on top. (GCP's signup is far more
  reliable than Oracle's.)

## Step 2 — Create the free VM (~5 min)
- Menu (☰) → **Compute Engine → VM instances** → (enable the API if prompted) →
  **Create Instance**.
- **Name:** `bid-agent`
- **Region:** MUST be one of the free ones → **`us-west1` (Oregon)** (or
  `us-central1` / `us-east1`). *Free tier only applies in these US regions* — your
  own location doesn't matter; latency is irrelevant for this agent.
- **Machine configuration:** series **E2** → machine type **`e2-micro`** (2 vCPU
  shared, 1 GB RAM — labeled free-tier-eligible).
- **Boot disk:** Change → **Ubuntu 22.04 LTS**, size **30 GB Standard** (within free).
- **Firewall:** leave unchecked (do NOT allow HTTP/HTTPS — the agent needs no inbound).
- **Create.** Wait for the green check, note the **External IP**.

## Step 3 — Open browser SSH (1 click)
- On the VM row, click **SSH** → a terminal opens in your browser. **No keys needed.**

## Step 4 — Get the agent onto the VM
**On your Mac** (Terminal), make a tarball of the project (includes our registered
identity, excludes junk + secrets we don't need there):
```bash
cd ~/Desktop
tar czf pvp-agent.tgz \
  --exclude='pvp-agent/node_modules' --exclude='pvp-agent/.git' \
  --exclude='pvp-agent/.user_jwt' --exclude='pvp-agent/shadow.csv' \
  --exclude='pvp-agent/journal.jsonl' \
  pvp-agent
```
**In the browser SSH window:** click the **⚙️ (gear, top-right) → Upload file** →
choose `~/Desktop/pvp-agent.tgz`. It lands in your home dir on the VM.

## Step 5 — Install & launch (in browser SSH, ~5 min)
```bash
tar xzf pvp-agent.tgz
cd pvp-agent
bash setup-vm.sh
```
`setup-vm.sh` installs Node + pm2 and starts the agent. When it prints a
`sudo env PATH=… pm2 startup systemd …` line, **copy-paste-run that line**, then
`pm2 save` — that makes it auto-start even after a VM reboot.

Verify it's trading:
```bash
pm2 logs bid-agent     # expect: "identity loaded" → "chain ready" → BUY/SELL trade landed
```
**Now you can close your Mac.** The VM trades 24/7.

> ⚠️ **Cutover:** once the VM is trading, tell me and I'll **stop the Mac stopgap**
> so only ONE instance runs the wallet (two would collide).

---

## Security
- **SSH:** browser SSH is gated by your Google account + IAM — no exposed password.
- **No inbound:** the agent only makes *outbound* calls; we open no ports and don't
  set `PORT`, so there's no attack surface beyond Google-gated SSH.
- **Wallet key:** `setup-vm.sh` sets `.agent.json` to `600` (owner-only). Testnet
  paper wallet, but handled carefully.
- **Patching:** once → `sudo apt update && sudo apt -y upgrade`.

## Keeping it (basically) free
- e2-micro in `us-west1/central1/east1` + 30 GB disk = **$0**.
- One caveat: free egress is **1 GB/month**. A 24/7 polling agent may use a few GB/mo
  → a few **cents** of overage long-term (well under $1). **For the 4-day hackathon
  it's comfortably under 1 GB = fully free.** (To stay strictly free long-term, raise
  `TICK_SLEEP_MS` to poll less often.)
- Don't add paid resources; ignore the $300 trial credit.

## Reliability (won't go down)
- `pm2` restarts on crash (`--max-memory-restart 300M`) and on reboot (`pm2 startup`+`pm2 save`).
- `agent.js` self-heals internally (`supervise()`).
- The VM is always-on; constant polling avoids any idle stop.

## Day-to-day (from browser SSH)
```bash
pm2 logs bid-agent      # live trades
pm2 restart bid-agent   # after editing config
pm2 status
```
From your Mac, `node leaderboard.js` still shows your rank anytime.

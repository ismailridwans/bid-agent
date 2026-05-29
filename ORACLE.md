# Run the agent 24/7 on Oracle Cloud "Always Free" — $0 forever

You don't keep a machine on; this VM does. Free, secure, auto-restarting.
Total setup ≈ 30–45 min. The only hard parts are the account + VM (you do those
in the browser); the VM side is one script.

---

## Step 1 — Create an Oracle Cloud account (~10 min)
- Go to https://www.oracle.com/cloud/free/ → **Start for free**.
- You'll need a **real credit/debit card** (NOT virtual/prepaid) for identity
  verification. **Always Free resources are never charged** — the card is only to
  prove you're human. You may also get a $300 / 30-day trial credit (separate;
  ignore it).
- Pick a **Home Region** close to you (this is permanent; some regions have more
  free capacity — a large metro region usually helps).

## Step 2 — Create an Always Free VM (~10 min)
- Console → **Menu → Compute → Instances → Create Instance**.
- **Image & shape → Edit:**
  - Image: **Canonical Ubuntu 22.04**.
  - Shape: pick one **labeled "Always Free-eligible"**:
    - First try **Ampere (VM.Standard.A1.Flex)** — set **1 OCPU / 6 GB** (well within free; overkill for us).
    - If you get **"Out of host capacity"** (common for ARM), use **VM.Standard.E2.1.Micro** (AMD, 1/8 OCPU, 1 GB) — also Always Free and almost always available. 1 GB is plenty for this agent.
- **Add SSH keys → Generate a key pair → Download the private key** (e.g.
  `oracle_key.key`). Keep it safe on your Mac — it's how you log in.
- Leave networking default (it creates a VCN that allows SSH). **Create**.
- When it's running, copy the **Public IP address**.

> "Out of capacity" on ARM? Either retry every few mins, switch Availability
> Domain, or just use the AMD micro — it works fine for us.

## Step 3 — Copy the agent onto the VM (from your Mac, ~2 min)
Turn your Mac on just for setup. In Terminal (adjust the key path + IP):
```bash
chmod 600 ~/Downloads/oracle_key.key            # lock the SSH key
rsync -av --exclude node_modules --exclude '.git' \
  ~/Desktop/pvp-agent/ ubuntu@<PUBLIC_IP>:~/pvp-agent/ \
  -e "ssh -i ~/Downloads/oracle_key.key"
```
This sends the code **and** `.agent.json` (our registered identity) so the VM runs
the SAME agent — no re-registration.

## Step 4 — Install & launch (on the VM, ~5 min)
```bash
ssh -i ~/Downloads/oracle_key.key ubuntu@<PUBLIC_IP>
cd ~/pvp-agent
bash setup-vm.sh
```
`setup-vm.sh` installs Node + pm2 and starts the agent. When it prints a
`sudo env PATH=… pm2 startup systemd …` line, **copy-paste-run that one line**,
then `pm2 save` — that makes it restart even if the VM reboots.

Verify it's trading:
```bash
pm2 logs bid-agent           # expect: "identity loaded" / "chain ready" / BUY/SELL trade landed
```
**Now you can close your Mac.** The VM keeps trading 24/7.

---

## Security (locking it down)
- **SSH keys only** — Oracle defaults to this (no passwords). Keep the `.key` file
  safe; never share it.
- **Firewall** — the agent only makes *outbound* connections (API + RPC). It needs
  **no inbound** ports. Leave the security list at SSH-only (default). Do **not**
  set a `PORT` env var on the VM (so the optional health server stays off / unexposed).
- **Wallet key** — `.agent.json` holds the trading EOA key; `setup-vm.sh` sets it
  to `600` (owner-only). It's a testnet/paper wallet, but treat it carefully.
- **Patching** — once: `sudo apt update && sudo apt -y upgrade`. Optional:
  `sudo apt -y install unattended-upgrades`.
- (Optional hardening) restrict SSH ingress to your IP in the VCN security list.

## Keeping it free
- Use only **Always Free-eligible** shapes (the console labels them). One VM + its
  boot volume = **$0**.
- Don't create paid resources. Ignore the $300 trial credit.
- **Idle reclamation** won't hit us — Oracle only reclaims instances idle for 7
  days (low CPU + network + memory). Our agent polls every ~1.5 s and trades, so
  it's never idle.

## Reliability (why it won't go down)
- `pm2` restarts the agent on crash (`--max-memory-restart 300M`) and on reboot
  (via `pm2 startup` + `pm2 save`).
- `agent.js` also self-heals internally (`supervise()` re-enters on transient errors).
- The Oracle VM is always-on.

## Day-to-day
```bash
pm2 logs bid-agent      # live trade log
pm2 restart bid-agent   # after editing config/strategy
pm2 status              # health
```
Tune live by editing `config.js` (or set env in `pm2 start … --env`). From your
Mac you can still run `node leaderboard.js` anytime to see your rank.

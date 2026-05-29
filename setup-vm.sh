#!/usr/bin/env bash
# setup-vm.sh — run this ON the Oracle Ubuntu VM (after the project is copied here).
# Installs Node 20 + deps, then runs the agent 24/7 under pm2 with auto-restart
# on crash AND on reboot. Idempotent — safe to re-run.
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Node 20"
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node -v

echo "==> Dependencies"
npm install --no-audit --no-fund

echo "==> pm2 (process manager)"
sudo npm install -g pm2

echo "==> Secure the wallet state"
if [ -f .agent.json ]; then chmod 600 .agent.json; echo "  .agent.json locked (600)";
else echo "  WARNING: .agent.json missing — copy it here, or set AGENT_STATE in ecosystem env"; fi

echo "==> Start agent under pm2 (auto-restart, mem cap)"
pm2 delete bid-agent >/dev/null 2>&1 || true
pm2 start agent.js --name bid-agent --time --max-memory-restart 300M
pm2 save

echo
echo "==> Survive reboots: run the sudo command pm2 prints below, then  pm2 save"
pm2 startup systemd || true
echo
pm2 status
echo
echo "Done. Watch it trade with:   pm2 logs bid-agent"

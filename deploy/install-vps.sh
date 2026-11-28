#!/usr/bin/env bash
# One-time setup on a fresh Ubuntu 22.04/24.04 VPS. Run as root from the unzipped elyf folder:  bash deploy/install-vps.sh elyf.yourdomain.com
set -euo pipefail
DOMAIN="${1:?usage: bash deploy/install-vps.sh your.domain}"
apt-get update -y
apt-get install -y curl ca-certificates debian-keyring debian-archive-keyring apt-transport-https gnupg
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
id -u elyf >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin elyf
mkdir -p /opt/elyf && cp -r . /opt/elyf/ && mkdir -p /opt/elyf/data /opt/elyf/backups
[ -f /opt/elyf/.env ] || cp /opt/elyf/.env.example /opt/elyf/.env
chown -R elyf:elyf /opt/elyf
sed "s/elyf.yourdomain.com/${DOMAIN}/" deploy/Caddyfile > /etc/caddy/Caddyfile
cp deploy/elyf.service /etc/systemd/system/elyf.service
systemctl daemon-reload
systemctl reload caddy || systemctl restart caddy
echo
echo "Next: edit /opt/elyf/.env (PUBLIC_URL=https://${DOMAIN}, contract addresses, START_BLOCK),"
echo "then: cd /opt/elyf && sudo -u elyf node scripts/check.mjs && systemctl enable --now elyf"
echo "Backups: sudo -u elyf crontab /opt/elyf/deploy/crontab.txt"

#!/usr/bin/env bash
# Provisions a single per-market droplet for ai-cs-platform.
# Idempotent — safe to re-run.
#
# Usage on the droplet (as root, fresh Ubuntu 24.04):
#   curl -sSL https://raw.githubusercontent.com/ferr-96/ai-cs-platform/main/scripts/deploy-droplet.sh \
#     | MARKET=PH GIT_REF=v1.3.0 bash
#
# Or after `git clone`:
#   sudo MARKET=PH bash scripts/deploy-droplet.sh
#
# Required env:
#   MARKET           — e.g. PH, BD, PK, MX
# Optional env:
#   GIT_REF          — git ref to check out (default: main)
#   GIT_REPO         — repo URL (default: https://github.com/ferr-96/ai-cs-platform.git)
#   INSTALL_DIR      — install path (default: /opt/aics)
#   AICS_USER        — system user (default: aics)
#   POSTGRES_DB      — db name (default: aics)
#   POSTGRES_USER    — db user (default: aics)

set -euo pipefail

MARKET="${MARKET:?MARKET env var required (PH|BD|PK|MX)}"
GIT_REF="${GIT_REF:-main}"
GIT_REPO="${GIT_REPO:-https://github.com/ferr-96/ai-cs-platform.git}"
INSTALL_DIR="${INSTALL_DIR:-/opt/aics}"
AICS_USER="${AICS_USER:-aics}"
POSTGRES_DB="${POSTGRES_DB:-aics}"
POSTGRES_USER="${POSTGRES_USER:-aics}"

if [[ "$EUID" -ne 0 ]]; then
  echo "must run as root" >&2
  exit 1
fi

log() { echo -e "\033[36m[deploy:$MARKET]\033[0m $*"; }

# 1. OS prerequisites
log "apt update + base packages"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  curl ca-certificates gnupg lsb-release \
  postgresql-16 postgresql-16-pgvector \
  redis-server \
  ufw \
  git

# 2. Node 20 via Nodesource
if ! command -v node >/dev/null 2>&1 || [[ "$(node --version)" != v20.* ]]; then
  log "installing Node 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y -qq nodejs
fi

# 3. PM2 global
if ! command -v pm2 >/dev/null 2>&1; then
  log "installing PM2"
  npm install -g pm2
fi

# 4. Cloudflared
if ! command -v cloudflared >/dev/null 2>&1; then
  log "installing cloudflared"
  mkdir -p /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
    | tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared $(lsb_release -cs) main" \
    > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -qq
  apt-get install -y -qq cloudflared
fi

# 5. Service user + install dir
if ! id "$AICS_USER" >/dev/null 2>&1; then
  log "creating user $AICS_USER"
  useradd --system --create-home --shell /bin/bash "$AICS_USER"
fi
mkdir -p "$INSTALL_DIR"
chown -R "$AICS_USER:$AICS_USER" "$INSTALL_DIR"

# 6. Postgres role + database
log "configuring Postgres"
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='$POSTGRES_USER'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE ROLE $POSTGRES_USER LOGIN PASSWORD '$POSTGRES_USER';"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='$POSTGRES_DB'" | grep -q 1 || \
  sudo -u postgres createdb -O "$POSTGRES_USER" "$POSTGRES_DB"
sudo -u postgres psql -d "$POSTGRES_DB" -c "CREATE EXTENSION IF NOT EXISTS vector;"

# 7. Clone or update repo
if [[ ! -d "$INSTALL_DIR/.git" ]]; then
  log "cloning repo"
  sudo -u "$AICS_USER" git clone "$GIT_REPO" "$INSTALL_DIR"
fi
cd "$INSTALL_DIR"
sudo -u "$AICS_USER" git fetch --tags origin
sudo -u "$AICS_USER" git checkout "$GIT_REF"
sudo -u "$AICS_USER" git pull --ff-only || true

# 8. .env scaffold (does NOT overwrite existing)
if [[ ! -f "$INSTALL_DIR/.env" ]]; then
  log "writing .env scaffold (populate secrets manually before starting)"
  sudo -u "$AICS_USER" tee "$INSTALL_DIR/.env" >/dev/null <<EOF
NODE_ENV=production
PORT=3000
LOG_LEVEL=info
MARKET_CODE=$MARKET
DATABASE_URL=postgres://$POSTGRES_USER:$POSTGRES_USER@127.0.0.1:5432/$POSTGRES_DB

# Populate after this script finishes — do NOT commit:
LIVECHAT_PAT=
LIVECHAT_CLIENT_ID=
LIVECHAT_WEBHOOK_SECRET_$MARKET=
ANTHROPIC_API_KEY=
EOF
  chmod 0600 "$INSTALL_DIR/.env"
  chown "$AICS_USER:$AICS_USER" "$INSTALL_DIR/.env"
fi

# 9. npm install + migrations
log "npm install"
sudo -u "$AICS_USER" --preserve-env=NODE_ENV bash -lc "cd $INSTALL_DIR && npm ci --omit=dev || npm install --omit=dev"

log "running migrations"
sudo -u "$AICS_USER" --preserve-env=NODE_ENV bash -lc "cd $INSTALL_DIR && npx tsx src/db/migrate.ts"

# 10. PM2 start + persist
log "starting under PM2"
sudo -u "$AICS_USER" bash -lc "cd $INSTALL_DIR && pm2 start ecosystem.config.cjs --update-env"
sudo -u "$AICS_USER" bash -lc "pm2 save"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$AICS_USER" --hp "/home/$AICS_USER" >/tmp/pm2-startup.cmd || true
bash /tmp/pm2-startup.cmd || true

# 11. Firewall — SSH only by default. Cloudflare Tunnel handles public ingress.
log "firewall"
ufw --force reset
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw --force enable

log "done. Next steps:"
log "  1. populate $INSTALL_DIR/.env with LiveChat + Anthropic secrets"
log "  2. pm2 restart ai-cs-platform"
log "  3. authenticate cloudflared: cloudflared tunnel login"
log "  4. cloudflared tunnel create aics-$MARKET"
log "  5. cloudflared tunnel route dns aics-$MARKET aics-$MARKET.<your-zone>"
log "  6. cloudflared service install <tunnel-token>"
log "  7. smoke test: npm run sim -- --market $MARKET --text 'hello'"

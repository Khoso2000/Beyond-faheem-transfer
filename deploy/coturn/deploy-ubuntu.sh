#!/usr/bin/env bash
set -euo pipefail

# Beyond Faheem Transfer — Ubuntu VPS coturn Setup Script
# Usage:
#   TURN_DOMAIN=turn.yourdomain.com CERTBOT_EMAIL=ops@yourdomain.com sudo -E bash deploy-ubuntu.sh

if [[ $EUID -ne 0 ]]; then
  echo "Run this script as root (sudo -E bash deploy-ubuntu.sh)." >&2
  exit 1
fi

TURN_DOMAIN="${TURN_DOMAIN:-}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"

if [[ -z "$TURN_DOMAIN" || -z "$CERTBOT_EMAIL" ]]; then
  echo "ERROR: Set TURN_DOMAIN and CERTBOT_EMAIL environment variables first." >&2
  exit 1
fi

SHARED_SECRET="$(openssl rand -hex 32)"

apt-get update -y
apt-get install -y coturn certbot ufw openssl

# Enable coturn systemd daemon
sed -i 's/^#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn || true
grep -q '^TURNSERVER_ENABLED=1' /etc/default/coturn || echo 'TURNSERVER_ENABLED=1' >> /etc/default/coturn

# Obtain Let's Encrypt certificate (requires DNS A record pointing TURN_DOMAIN to this VPS)
certbot certonly --standalone --non-interactive --agree-tos \
  --email "$CERTBOT_EMAIL" -d "$TURN_DOMAIN"

# Ensure turnserver user can read TLS certs via renewal hook
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat <<'HOOK' > /etc/letsencrypt/renewal-hooks/deploy/coturn-reload.sh
#!/usr/bin/env bash
chmod -R a+rX /etc/letsencrypt/live /etc/letsencrypt/archive || true
systemctl restart coturn
HOOK
chmod +x /etc/letsencrypt/renewal-hooks/deploy/coturn-reload.sh
chmod -R a+rX /etc/letsencrypt/live /etc/letsencrypt/archive

# Install hardened coturn config
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cp "$SCRIPT_DIR/turnserver.conf" /etc/turnserver.conf
sed -i "s|realm=turn.yourdomain.com|realm=$TURN_DOMAIN|g" /etc/turnserver.conf
sed -i "s|server-name=turn.yourdomain.com|server-name=$TURN_DOMAIN|g" /etc/turnserver.conf
sed -i "s|turn.yourdomain.com|$TURN_DOMAIN|g" /etc/turnserver.conf
sed -i "s|REPLACE_WITH_MIN_32_CHAR_RANDOM_SECRET|$SHARED_SECRET|g" /etc/turnserver.conf

# Firewall rules
ufw allow 3478/udp
ufw allow 3478/tcp
ufw allow 5349/tcp
ufw allow 49152:65535/udp

systemctl enable coturn
systemctl restart coturn

echo ""
echo "=========================================================="
echo "coturn TURN relay deployed for $TURN_DOMAIN"
echo "Copy these values into your signaling backend secrets:"
echo "  TURN_REALM=$TURN_DOMAIN"
echo "  TURN_SERVER_URLS=turn:$TURN_DOMAIN:3478?transport=udp,turn:$TURN_DOMAIN:3478?transport=tcp,turns:$TURN_DOMAIN:5349?transport=tcp"
echo "  TURN_SHARED_SECRET=$SHARED_SECRET"
echo "=========================================================="

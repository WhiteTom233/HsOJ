#!/usr/bin/env bash
set -euo pipefail
if [[ "$(id -u)" -ne 0 ]]; then echo "Run as root" >&2; exit 1; fi
apt-get update
apt-get install -y bubblewrap g++ gcc libc6-dev make ca-certificates
if ! grep -q 'cgroup2' /proc/mounts; then echo "cgroup v2 is required" >&2; exit 1; fi
id hsoj-judger >/dev/null 2>&1 || useradd --system --home /var/lib/hsoj-judger --create-home --shell /usr/sbin/nologin hsoj-judger
install -d -o hsoj-judger -g hsoj-judger -m 0700 /var/lib/hsoj-judger
install -m 0644 judger/deploy/hsoj-judger.service /etc/systemd/system/hsoj-judger.service
if [[ ! -f /etc/hsoj-judger.env ]]; then
  install -m 0600 /dev/null /etc/hsoj-judger.env
  cat > /etc/hsoj-judger.env <<'EOF'
HSOJ_BASE_URL=https://YOUR-HSOJ-SITE
HSOJ_NODE_TOKEN=REPLACE_WITH_LONG_RANDOM_SECRET
HSOJ_CACHE_GIB=4
HSOJ_WORKERS=2
EOF
fi
systemctl daemon-reload
echo "Edit /etc/hsoj-judger.env, then run: systemctl enable --now hsoj-judger"

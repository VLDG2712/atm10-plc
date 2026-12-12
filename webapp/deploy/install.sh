#!/usr/bin/env bash
# atm10-plc webapp: install or update on Debian 13+ / Ubuntu 24.04+ as a systemd service.
# Works on bare metal, in a VM and in a Proxmox LXC. Run it again to update; your settings
# (/etc/atm10-plc/webapp.env) and data (/var/lib/atm10-plc) are kept.
#
#   curl -fsSL https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/webapp/deploy/install.sh | sudo bash
#   sudo atm10-plc-webapp                 # update later (installed by the first run)
#   sudo atm10-plc-webapp --uninstall     # remove the app, keep data and settings (--purge: everything)
#
# Options (or the same names as environment variables): --ref <branch|tag>, --port <n>, --src <checkout>
set -euo pipefail
# a fresh container may not have the locale the caller's session asks for (apt/perl warnings)
export LANG=C.UTF-8 LC_ALL=C.UTF-8
unset LANGUAGE

REPO_URL=${REPO_URL:-https://github.com/VLDG2712/atm10-plc}
REF=${REF:-main}
PORT=${PORT:-8080}
BIND=${BIND:-0.0.0.0}
SRC=${SRC:-}
APP_DIR=/opt/atm10-plc
DATA_DIR=/var/lib/atm10-plc
ENV_DIR=/etc/atm10-plc
ENV_FILE=$ENV_DIR/webapp.env
SERVICE=atm10-plc-webapp
SVC_USER=atm10plc
NODE_MIN=20.19
ACTION=install

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,10p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --ref) REF=$2; shift 2 ;;
    --port) PORT=$2; shift 2 ;;
    --bind) BIND=$2; shift 2 ;;
    --src) SRC=$(cd "$2" && pwd); shift 2 ;;
    --uninstall) ACTION=uninstall; shift ;;
    --purge) ACTION=purge; shift ;;
    -h|--help) usage ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
command -v apt-get >/dev/null || die "this script is for Debian/Ubuntu; use Docker elsewhere (see webapp/README.md)"
has_systemd() { [ -d /run/systemd/system ]; }

# ------------------------------------------------------------------ uninstall
if [ "$ACTION" != install ]; then
  if has_systemd; then
    systemctl disable --now "$SERVICE" 2>/dev/null || true
    rm -f "/etc/systemd/system/$SERVICE.service"
    systemctl daemon-reload
  fi
  rm -rf "$APP_DIR" "/usr/local/sbin/$SERVICE"
  if [ "$ACTION" = purge ]; then
    rm -rf "$DATA_DIR" "$ENV_DIR"
    userdel "$SVC_USER" 2>/dev/null || true
    say "removed the app, its data and settings"
  else
    say "removed the app; kept $DATA_DIR (database) and $ENV_FILE (settings). --purge removes them too"
  fi
  exit 0
fi

# ------------------------------------------------------------------ packages
say "installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends python3 python3-venv git curl ca-certificates xz-utils >/dev/null

python3 -c 'import sys; sys.exit(sys.version_info < (3, 12))' \
  || die "needs Python 3.12 or newer (this system has $(python3 -V 2>&1)). Use Debian 13 / Ubuntu 24.04+, or Docker"

# ------------------------------------------------------------------ source
mkdir -p "$APP_DIR"
if [ -n "$SRC" ]; then
  say "copying the source from $SRC"
  rm -rf "$APP_DIR/src"
  mkdir -p "$APP_DIR/src"
  tar -C "$SRC" --exclude=.git --exclude=node_modules --exclude=dist --exclude=dist-demo --exclude=data \
      --exclude=.venv --exclude=__pycache__ -cf - . | tar -C "$APP_DIR/src" -xf -
elif [ -d "$APP_DIR/src/.git" ]; then
  say "updating the source to $REF"
  git -C "$APP_DIR/src" fetch -q --depth 1 origin "$REF"
  git -C "$APP_DIR/src" checkout -q -f FETCH_HEAD
else
  say "downloading $REPO_URL ($REF)"
  rm -rf "$APP_DIR/src"
  git clone -q --depth 1 --branch "$REF" "$REPO_URL" "$APP_DIR/src"
fi
WEB=$APP_DIR/src/webapp
[ -f "$WEB/backend/requirements.txt" ] || die "no webapp/ in the source; wrong --src or --ref?"
VERSION=$(git -C "$APP_DIR/src" rev-parse --short HEAD 2>/dev/null || echo local)

# ------------------------------------------------------------------ build the web UI (Node only for the build)
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }
NODE_BIN=
if command -v node >/dev/null && version_ge "$(node -v | tr -d v)" "$NODE_MIN"; then
  NODE_BIN=$(dirname "$(command -v node)")
else
  case "$(uname -m)" in
    x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) die "no Node.js build for $(uname -m); install Node $NODE_MIN+ yourself" ;;
  esac
  base=https://nodejs.org/dist/latest-v22.x
  file=$(curl -fsSL "$base/SHASUMS256.txt" | awk -v a="linux-$arch.tar.xz" '$2 ~ a"$" {print $2}')
  [ -n "$file" ] || die "could not find Node.js 22 for linux-$arch on nodejs.org"
  if [ ! -x "$APP_DIR/node/${file%.tar.xz}/bin/node" ]; then
    say "downloading ${file%.tar.xz} (only used to build the web UI)"
    rm -rf "$APP_DIR/node" && mkdir -p "$APP_DIR/node"
    curl -fsSL -o "$APP_DIR/node/$file" "$base/$file"
    (cd "$APP_DIR/node" && curl -fsSL "$base/SHASUMS256.txt" | grep " $file\$" | sha256sum -c --quiet -) \
      || die "Node.js download failed its checksum"
    tar -C "$APP_DIR/node" -xJf "$APP_DIR/node/$file" && rm "$APP_DIR/node/$file"
  fi
  NODE_BIN=$APP_DIR/node/${file%.tar.xz}/bin
fi
say "building the web UI (a minute or two)"
(
  cd "$WEB/frontend"
  export PATH="$NODE_BIN:$PATH"
  npm ci --no-audit --no-fund --loglevel=error >/tmp/atm10-plc-build.log 2>&1
  npm run build >>/tmp/atm10-plc-build.log 2>&1
  rm -rf node_modules
) || { tail -20 /tmp/atm10-plc-build.log >&2; die "the web UI build failed (low memory? it needs about 1 GB)"; }

# ------------------------------------------------------------------ Python environment
say "installing the server"
python3 -m venv "$APP_DIR/venv"
"$APP_DIR/venv/bin/pip" install -q --upgrade pip
"$APP_DIR/venv/bin/pip" install -q -r "$WEB/backend/requirements.txt"

# ------------------------------------------------------------------ user, data, settings
id "$SVC_USER" >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SVC_USER"
mkdir -p "$DATA_DIR" "$ENV_DIR"
chown "$SVC_USER:$SVC_USER" "$DATA_DIR" && chmod 750 "$DATA_DIR"
FIRST=0
if [ ! -f "$ENV_FILE" ]; then
  FIRST=1
  cp "$WEB/.env.example" "$ENV_FILE"
  chown "root:$SVC_USER" "$ENV_FILE" && chmod 640 "$ENV_FILE"
fi
install -m 755 "$WEB/deploy/install.sh" "/usr/local/sbin/$SERVICE"
chmod -R a+rX "$APP_DIR"

# ------------------------------------------------------------------ service
UNIT=/etc/systemd/system/$SERVICE.service
cat > "$UNIT" <<EOF
[Unit]
Description=atm10-plc webapp (control room for CC:Tweaked PLCs)
After=network-online.target
Wants=network-online.target

[Service]
User=$SVC_USER
Group=$SVC_USER
Environment=DATA_DIR=$DATA_DIR STATIC_DIR=$WEB/frontend/dist
EnvironmentFile=$ENV_FILE
WorkingDirectory=$WEB/backend
ExecStart=$APP_DIR/venv/bin/uvicorn app.main:create_app --factory --host $BIND --port $PORT --proxy-headers --ws-max-size 1048576
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=$DATA_DIR
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes

[Install]
WantedBy=multi-user.target
EOF

if ! has_systemd; then
  warn "no systemd here: not starting a service. Run it yourself with:"
  echo "  sudo -u $SVC_USER env \$(grep -v '^#' $ENV_FILE | xargs) DATA_DIR=$DATA_DIR STATIC_DIR=$WEB/frontend/dist \\"
  echo "    $APP_DIR/venv/bin/uvicorn --app-dir $WEB/backend app.main:create_app --factory --host $BIND --port $PORT --proxy-headers"
  exit 0
fi

systemctl daemon-reload
systemctl enable -q "$SERVICE"
systemctl restart "$SERVICE"
say "waiting for the server"
ok=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || die "the server didn't start; see: journalctl -u $SERVICE -n 50"

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
say "atm10-plc webapp $VERSION is running: http://${IP:-<this-host>}:$PORT"
if [ "$FIRST" = 1 ]; then
  pw=$(journalctl -u "$SERVICE" --no-pager -o cat 2>/dev/null | grep -o 'First admin: .*' | tail -1 || true)
  [ -n "$pw" ] && echo "    $pw   (change it under Settings > Account)"
  echo "    Settings: $ENV_FILE  (set FORWARDED_ALLOW_IPS and PUBLIC_URL, then: systemctl restart $SERVICE)"
fi
echo "    Logs: journalctl -u $SERVICE -f    Update: sudo $SERVICE    Data: $DATA_DIR"

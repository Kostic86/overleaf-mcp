#!/usr/bin/env bash
# Install or update overleaf-mcp next to an Overleaf Toolkit installation.
#
# Usage:
#   deploy/install.sh <toolkit-dir> --email you@example.org --public-url https://tex.example.org
#
# Options:
#   --email EMAIL         Overleaf account whose projects the server works with
#   --public-url URL      Address under which /mcp will be reachable (no /mcp)
#   --token-in-path       Also accept the token in the URL (needed for claude.ai)
#   --backup-dir DIR      Back up Overleaf daily into DIR (deploy/backup.sh, systemd
#                         timer) and show the backups on /mcp/admin/status
#   --backup-time HH:MM   Time of the daily backup (default 03:17)
#   --yes                 Do not ask for confirmation
#
# What it does (each step is skipped if already done):
#   1. Checks the toolkit and that the Overleaf account exists
#   2. Saves TeX Live packages installed into the running container as an image
#   3. Backs up <toolkit>/config
#   4. Fixes the five Overleaf secrets in config/variables.env and adds a
#      menu entry "AI & Tools" that leads to /mcp/tools
#   5. Writes config/overleaf-mcp.env and config/docker-compose.override.yml
#   6. Rebuilds overleaf-mcp and recreates the containers (short downtime)
#   7. With --backup-dir: installs the daily backup
#   8. Checks the server and prints the reverse proxy and client settings

set -euo pipefail

REPO_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
TOOLKIT=""
EMAIL=""
PUBLIC_URL=""
TOKEN_IN_PATH=false
ASSUME_YES=false
BACKUP_DIR=""
BACKUP_TIME="03:17"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --email) EMAIL="$2"; shift 2 ;;
    --public-url) PUBLIC_URL="${2%/}"; shift 2 ;;
    --token-in-path) TOKEN_IN_PATH=true; shift ;;
    --backup-dir) BACKUP_DIR="${2%/}"; shift 2 ;;
    --backup-time) BACKUP_TIME="$2"; shift 2 ;;
    --yes) ASSUME_YES=true; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    -*) echo "Unknown option: $1" >&2; exit 1 ;;
    *) TOOLKIT="$1"; shift ;;
  esac
done

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
confirm() {
  $ASSUME_YES && return 0
  read -r -p "$1 [y/N] " answer
  [[ "$answer" =~ ^[YyJj]$ ]]
}
random_secret() { openssl rand -hex "${1:-24}"; }

# Read KEY=value from an env-style file (last occurrence, no sourcing)
get_var() {
  local file="$1" key="$2"
  [[ -f "$file" ]] || return 0
  grep -E "^${key}=" "$file" | tail -n 1 | cut -d= -f2- || true
}

# ---------------------------------------------------------------------------
say "1. Checking the toolkit"
# ---------------------------------------------------------------------------
[[ -n "$TOOLKIT" ]] || fail "Give the toolkit directory, e.g. deploy/install.sh /srv/overleaf-toolkit"
TOOLKIT=$(cd "$TOOLKIT" && pwd)
# Accept <toolkit>/lib, which docker inspect shows as the compose directory
if [[ ! -f "$TOOLKIT/config/overleaf.rc" && "$(basename "$TOOLKIT")" == "lib" && -f "$TOOLKIT/../config/overleaf.rc" ]]; then
  TOOLKIT=$(dirname "$TOOLKIT")
fi
CONFIG="$TOOLKIT/config"
[[ -x "$TOOLKIT/bin/up" && -f "$CONFIG/overleaf.rc" ]] || fail "$TOOLKIT does not look like an initialised Overleaf Toolkit"
command -v docker >/dev/null || fail "docker not found"
command -v openssl >/dev/null || fail "openssl not found"
command -v curl >/dev/null || fail "curl not found"

[[ "$(get_var "$CONFIG/overleaf.rc" SERVER_PRO)" == "true" ]] && fail "This is for the Community Edition; Server Pro has its own git integration"
docker inspect sharelatex >/dev/null 2>&1 || fail "Container 'sharelatex' not found. Start Overleaf first (bin/up -d)."
[[ "$(docker inspect -f '{{.State.Running}}' sharelatex)" == "true" ]] || fail "Container 'sharelatex' is not running"

LISTEN_IP=$(get_var "$CONFIG/overleaf.rc" OVERLEAF_LISTEN_IP)
LISTEN_IP=${LISTEN_IP:-127.0.0.1}
PROXY_IP=$LISTEN_IP
[[ "$PROXY_IP" == "0.0.0.0" ]] && PROXY_IP=127.0.0.1
MONGO_URL=$(get_var "$CONFIG/overleaf.rc" MONGO_URL)
MONGO_URL=${MONGO_URL:-mongodb://mongo/sharelatex}
echo "Toolkit:        $TOOLKIT"
echo "Overleaf image: $(docker inspect -f '{{.Config.Image}}' sharelatex)"
echo "Listen IP:      $LISTEN_IP"

EXISTING_ENV="$CONFIG/overleaf-mcp.env"
[[ -z "$EMAIL" ]] && EMAIL=$(get_var "$EXISTING_ENV" OVERLEAF_USER_EMAIL)
[[ -z "$PUBLIC_URL" ]] && PUBLIC_URL=$(get_var "$EXISTING_ENV" PUBLIC_URL)
if [[ -z "$EMAIL" ]]; then read -r -p "E-mail of your Overleaf account: " EMAIL; fi
if [[ -z "$PUBLIC_URL" ]]; then read -r -p "Public address of Overleaf, e.g. https://tex.example.org: " PUBLIC_URL; PUBLIC_URL=${PUBLIC_URL%/}; fi
EMAIL=$(echo "$EMAIL" | tr '[:upper:]' '[:lower:]')
[[ "$PUBLIC_URL" =~ ^https?:// ]] || fail "Public address must start with https://"

if docker inspect mongo >/dev/null 2>&1; then
  found=$(docker exec mongo mongosh --quiet sharelatex --eval "print(db.users.countDocuments({email: '$EMAIL'}))" 2>/dev/null || echo "?")
  [[ "$found" == "1" ]] || fail "No Overleaf account with e-mail $EMAIL (or MongoDB not readable: $found)"
  echo "Account:        $EMAIL found"
else
  echo "Account:        $EMAIL (not checked: no 'mongo' container)"
fi

# ---------------------------------------------------------------------------
say "2. Checking TeX Live packages in the running container"
# ---------------------------------------------------------------------------
IMAGE=$(docker inspect -f '{{.Config.Image}}' sharelatex)
count_tlmgr='tlmgr info --only-installed 2>/dev/null | grep -c "^i " || true'
in_container=$(docker exec sharelatex bash -c "$count_tlmgr" | tr -d '[:space:]')
in_image=$(docker run --rm --entrypoint /bin/bash "$IMAGE" -c "$count_tlmgr" | tr -d '[:space:]')
echo "TeX Live packages: $in_container in the container, $in_image in the image $IMAGE"
if [[ "$in_container" =~ ^[0-9]+$ && "$in_image" =~ ^[0-9]+$ && "$in_container" -gt "$in_image" ]]; then
  VERSION=$(tr -d '[:space:]' < "$CONFIG/version")
  NEW_TAG="${VERSION}-with-texlive-$(date +%Y%m%d)"
  echo "The container has packages that the image does not have. Recreating the"
  echo "container (step 6) would lose them. They can be saved as image"
  echo "sharelatex/sharelatex:$NEW_TAG, which config/version will then point to."
  if confirm "Save the packages as an image now?"; then
    docker commit sharelatex "sharelatex/sharelatex:$NEW_TAG" >/dev/null
    cp "$CONFIG/version" "$CONFIG/version.before-overleaf-mcp"
    echo "$NEW_TAG" > "$CONFIG/version"
    echo "Saved. config/version is now $NEW_TAG (previous value in config/version.before-overleaf-mcp)."
  else
    fail "Stopped so the installed packages are not lost. Save them first, see doc/ce-upgrading-texlive.md in the toolkit."
  fi
else
  echo "Nothing to save."
fi

# ---------------------------------------------------------------------------
say "3. Backing up the toolkit config"
# ---------------------------------------------------------------------------
BACKUP="$TOOLKIT/config.backup-$(date +%Y%m%d-%H%M%S)"
cp -a "$CONFIG" "$BACKUP"
echo "Backup: $BACKUP"

# ---------------------------------------------------------------------------
say "4. Fixing the Overleaf secrets and adding the menu entry in config/variables.env"
# ---------------------------------------------------------------------------
VARS="$CONFIG/variables.env"
touch "$VARS"
added=()
staging=$(get_var "$VARS" STAGING_PASSWORD)
v1=$(get_var "$VARS" V1_HISTORY_PASSWORD)
if [[ -n "$staging" && -n "$v1" && "$staging" != "$v1" ]]; then
  fail "STAGING_PASSWORD and V1_HISTORY_PASSWORD differ in $VARS; they must be equal"
fi
history_secret=${staging:-${v1:-$(random_secret)}}
{
  if [[ -z "$(get_var "$VARS" WEB_API_PASSWORD)" ]]; then echo "WEB_API_PASSWORD=$(random_secret)"; added+=(WEB_API_PASSWORD); fi
  if [[ -z "$staging" ]]; then echo "STAGING_PASSWORD=$history_secret"; added+=(STAGING_PASSWORD); fi
  if [[ -z "$v1" ]]; then echo "V1_HISTORY_PASSWORD=$history_secret"; added+=(V1_HISTORY_PASSWORD); fi
  if [[ -z "$(get_var "$VARS" CRYPTO_RANDOM)" ]]; then echo "CRYPTO_RANDOM=$(random_secret)"; added+=(CRYPTO_RANDOM); fi
  if [[ -z "$(get_var "$VARS" OT_JWT_AUTH_KEY)" ]]; then echo "OT_JWT_AUTH_KEY=$(random_secret)"; added+=(OT_JWT_AUTH_KEY); fi
} > "$VARS.new-secrets"
if [[ -s "$VARS.new-secrets" ]]; then
  { echo ""; echo "# Fixed so they survive container recreation (needed by overleaf-mcp)"; cat "$VARS.new-secrets"; } >> "$VARS"
  echo "Added: ${added[*]}"
  if [[ " ${added[*]} " == *" CRYPTO_RANDOM "* && -z "$(get_var "$VARS" OVERLEAF_SESSION_SECRET)" ]]; then
    echo "Note: all users will be logged out once when the containers are recreated."
  fi
else
  echo "Already set."
fi
rm -f "$VARS.new-secrets"
WEB_API_PASSWORD=$(get_var "$VARS" WEB_API_PASSWORD)
WEB_API_USER=$(get_var "$VARS" WEB_API_USER)
WEB_API_USER=${WEB_API_USER:-$(docker exec sharelatex cat /etc/container_environment/WEB_API_USER 2>/dev/null || echo overleaf)}

# Menu entry in Overleaf's top bar that leads to the tools and personal keys
NAV_LINK='[{"text":"AI & Tools","url":"/mcp/tools"}]'
OLD_NAV_LINKS=(
  '[{"text":"Claude & ChatGPT","url":"/mcp/keys"}]'
  '[{"text":"Claude verbinden","url":"/mcp/keys"}]'
)
existing_extras=$(get_var "$VARS" OVERLEAF_HEADER_EXTRAS)
old_link=""
for link in "${OLD_NAV_LINKS[@]}"; do
  if [[ "$existing_extras" == "$link" ]]; then old_link=$link; fi
done
if [[ -n "$old_link" ]]; then
  # Our own earlier entry: rename it. Names that people chose themselves stay
  grep -vxF "OVERLEAF_HEADER_EXTRAS=$old_link" "$VARS" > "$VARS.tmp" && cat "$VARS.tmp" > "$VARS" && rm -f "$VARS.tmp"
  echo "OVERLEAF_HEADER_EXTRAS=$NAV_LINK" >> "$VARS"
  echo "Renamed the menu entry to \"AI & Tools\"."
elif [[ -z "$existing_extras" ]]; then
  { echo ""; echo "# Menu entry for overleaf-mcp (tools, personal keys, how to connect Claude)"; echo "OVERLEAF_HEADER_EXTRAS=$NAV_LINK"; } >> "$VARS"
  echo "Added the menu entry \"AI & Tools\" (OVERLEAF_HEADER_EXTRAS)."
elif [[ "$existing_extras" != *"/mcp/"* ]]; then
  echo "OVERLEAF_HEADER_EXTRAS is already set. To get a menu entry for overleaf-mcp,"
  echo "add this item to the JSON list in $VARS:"
  echo '    {"text":"AI & Tools","url":"/mcp/tools"}'
fi

# ---------------------------------------------------------------------------
say "5. Writing the overleaf-mcp configuration"
# ---------------------------------------------------------------------------
MCP_TOKEN=$(get_var "$EXISTING_ENV" MCP_TOKEN)
[[ ${#MCP_TOKEN} -ge 32 ]] || MCP_TOKEN=$(random_secret 32)
if [[ -f "$EXISTING_ENV" && "$(get_var "$EXISTING_ENV" ALLOW_TOKEN_IN_PATH)" == "true" ]]; then
  TOKEN_IN_PATH=true
fi
USER_KEYS=$(get_var "$EXISTING_ENV" USER_KEYS)
USER_KEYS=${USER_KEYS:-true}
# Keep the backup folder of an earlier run
[[ -z "$BACKUP_DIR" ]] && BACKUP_DIR=$(get_var "$EXISTING_ENV" BACKUP_HOST_DIR)
if [[ -n "$BACKUP_DIR" ]]; then
  [[ "$BACKUP_DIR" == /* ]] || fail "--backup-dir needs an absolute path"
  [[ "$BACKUP_TIME" =~ ^[0-2][0-9]:[0-5][0-9]$ ]] || fail "--backup-time needs HH:MM"
  mkdir -p "$BACKUP_DIR"
  chmod 711 "$BACKUP_DIR"
fi
umask 077
cat > "$EXISTING_ENV" <<EOF
# Written by overleaf-mcp/deploy/install.sh; see deploy/overleaf-mcp.env.example
MCP_TOKEN=$MCP_TOKEN
OVERLEAF_USER_EMAIL=$EMAIL
WEB_API_USER=$WEB_API_USER
WEB_API_PASSWORD=$WEB_API_PASSWORD
PUBLIC_URL=$PUBLIC_URL
ALLOW_TOKEN_IN_PATH=$TOKEN_IN_PATH
MONGO_URL=$MONGO_URL
USER_KEYS=$USER_KEYS
EOF
[[ -n "$BACKUP_DIR" ]] && echo "BACKUP_HOST_DIR=$BACKUP_DIR" >> "$EXISTING_ENV"
umask 022
echo "Wrote $EXISTING_ENV"

OVERRIDE="$CONFIG/docker-compose.override.yml"
OURS_MARKER="# Overleaf Toolkit override that adds the MCP server as a sidecar."
if [[ ! -f "$OVERRIDE" ]] || [[ "$(head -n 1 "$OVERRIDE")" == "$OURS_MARKER" ]]; then
  sed "s#\.\./\.\./overleaf-mcp#$REPO_DIR#" "$REPO_DIR/deploy/docker-compose.override.yml" > "$OVERRIDE"
  # The volumes list of overleaf-mcp ends the file
  [[ -n "$BACKUP_DIR" ]] && echo "      - $BACKUP_DIR:/backups:ro" >> "$OVERRIDE"
  echo "Wrote $OVERRIDE (build from $REPO_DIR)"
elif grep -q "overleaf-mcp:" "$OVERRIDE"; then
  echo "Keeping your own $OVERRIDE, which already has overleaf-mcp."
else
  echo "There already is $OVERRIDE without overleaf-mcp."
  echo "Merge the services from $REPO_DIR/deploy/docker-compose.override.yml into it"
  echo "(replace the build path with $REPO_DIR) and run this script again."
  fail "Override needs a manual merge"
fi

# ---------------------------------------------------------------------------
say "6. Building overleaf-mcp and recreating the containers"
# ---------------------------------------------------------------------------
echo "Overleaf will be unavailable for about a minute."
confirm "Continue?" || fail "Stopped before restarting. Run the script again to continue."
(cd "$TOOLKIT" && bin/docker-compose build overleaf-mcp && bin/up -d)

# ---------------------------------------------------------------------------
say "7. Daily backup"
# ---------------------------------------------------------------------------
if [[ -z "$BACKUP_DIR" ]]; then
  echo "Skipped (no --backup-dir)."
elif command -v systemctl >/dev/null && [[ -d /etc/systemd/system && -w /etc/systemd/system ]]; then
  cat > /etc/systemd/system/overleaf-backup.service <<UNIT
[Unit]
Description=Overleaf backup (overleaf-mcp deploy/backup.sh)
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
ExecStart=$REPO_DIR/deploy/backup.sh --dest $BACKUP_DIR --toolkit $TOOLKIT
Nice=10
IOSchedulingClass=idle
UNIT
  cat > /etc/systemd/system/overleaf-backup.timer <<UNIT
[Unit]
Description=Daily Overleaf backup

[Timer]
OnCalendar=*-*-* $BACKUP_TIME
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now overleaf-backup.timer
  echo "Daily backup at $BACKUP_TIME into $BACKUP_DIR (systemd timer overleaf-backup.timer)."
  if [[ ! -f "$BACKUP_DIR/status.json" ]] && confirm "Make the first backup now?"; then
    if systemctl start overleaf-backup.service; then
      echo "First backup done."
    else
      echo "Backup failed, see: journalctl -u overleaf-backup"
    fi
  fi
else
  echo "No systemd here. Add this line to root's crontab (crontab -e):"
  echo "    ${BACKUP_TIME#*:} ${BACKUP_TIME%:*} * * * $REPO_DIR/deploy/backup.sh --dest $BACKUP_DIR --toolkit $TOOLKIT >> /var/log/overleaf-backup.log 2>&1"
fi

# ---------------------------------------------------------------------------
say "8. Checking"
# ---------------------------------------------------------------------------
ok=false
for _ in $(seq 1 60); do
  if curl -fsS "http://$PROXY_IP:8090/mcp/health" >/dev/null 2>&1; then ok=true; break; fi
  sleep 2
done
$ok || { docker logs --tail 30 overleaf-mcp || true; fail "overleaf-mcp does not answer on $PROXY_IP:8090"; }
echo "overleaf-mcp answers on $PROXY_IP:8090"
docker logs overleaf-mcp 2>&1 | grep listening | tail -n 1

for _ in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://$PROXY_IP:${OVERLEAF_PORT:-$(get_var "$CONFIG/overleaf.rc" OVERLEAF_PORT)}/login" || true)
  [[ "$code" == "200" ]] && break
  sleep 2
done
echo "Overleaf login page: HTTP $code"

cat <<EOF

$(printf '\033[1m')Done. Remaining steps:$(printf '\033[0m')

a) Reverse proxy. In the Caddy site block for ${PUBLIC_URL#*://}, add this
   line next to the existing reverse_proxy (Caddy puts the /mcp rule first):

       reverse_proxy /mcp* $PROXY_IP:8090

   then: sudo systemctl reload caddy   (or: caddy reload)

   If Caddy runs in a Docker container that shares a network with
   sharelatex, use sharelatex:8090 instead of $PROXY_IP:8090.

   Check from anywhere:  curl $PUBLIC_URL/mcp/health

b) Smoke test (creates a project "overleaf-mcp smoke test ..."):

       docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs

c) Personal keys: everybody with an Overleaf account can create their own
   key and find instructions at

       $PUBLIC_URL/mcp/keys

   (menu entry "AI & Tools" in Overleaf). Or use the server token:

   Connect Claude Code:

       claude mcp add --transport http overleaf $PUBLIC_URL/mcp --header "Authorization: Bearer $MCP_TOKEN"
EOF
if $TOKEN_IN_PATH; then
  cat <<EOF

   claude.ai (Settings > Connectors > Add custom connector), URL:

       $PUBLIC_URL/mcp/$MCP_TOKEN
EOF
fi
cat <<EOF

The token is stored in $EXISTING_ENV. Treat it like a password.
EOF

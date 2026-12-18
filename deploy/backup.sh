#!/usr/bin/env bash
# Back up an Overleaf Toolkit installation while it keeps running.
#
# Usage:
#   deploy/backup.sh [--dest DIR] [--toolkit DIR] [--keep-daily N] [--keep-weekly N]
#
# Options:
#   --dest DIR         Where backups go (default /var/backups/overleaf)
#   --toolkit DIR      Toolkit folder; its config/ (with the secrets) is saved too
#   --keep-daily N     Keep the newest backup of each of the last N days (default 7)
#   --keep-weekly N    Keep the newest backup of each of the last N weeks (default 4)
#
# Each run makes DEST/YYYY-MM-DD_HHMMSS/ with
#   mongo.archive.gz        all of MongoDB (mongodump --archive --gzip)
#   redis.rdb               Redis snapshot (unsaved edits, history queue)
#   overleaf-data.tar.gz    files and history from /var/lib/overleaf/data,
#                           without compile output and caches
#   toolkit-config.tar.gz   <toolkit>/config, only with --toolkit
#   manifest.json, SHA256SUMS
# and updates DEST/status.json, which the admin page /mcp/admin/status reads
# (mount DEST read-only at /backups in the overleaf-mcp container).
#
# Before dumping, documents that are open in the editor are written from
# Redis to MongoDB. Restore: see "Backups" in the README.

set -euo pipefail

DEST=/var/backups/overleaf
TOOLKIT=""
KEEP_DAILY=7
KEEP_WEEKLY=4
SHARELATEX=${SHARELATEX_CONTAINER:-sharelatex}
MONGO=${MONGO_CONTAINER:-mongo}
REDIS=${REDIS_CONTAINER:-redis}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dest) DEST="${2%/}"; shift 2 ;;
    --toolkit) TOOLKIT="${2%/}"; shift 2 ;;
    --keep-daily) KEEP_DAILY="$2"; shift 2 ;;
    --keep-weekly) KEEP_WEEKLY="$2"; shift 2 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done
[[ "$KEEP_DAILY" =~ ^[0-9]+$ && "$KEEP_WEEKLY" =~ ^[0-9]+$ ]] || { echo "--keep-daily and --keep-weekly need numbers" >&2; exit 1; }
(( KEEP_DAILY + KEEP_WEEKLY > 0 )) || { echo "Keep at least one backup" >&2; exit 1; }

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
json_string() {
  local s=$1
  s=${s//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\n'/\\n}; s=${s//$'\r'/}; s=${s//$'\t'/ }
  printf '"%s"' "$s"
}
iso_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

umask 077
mkdir -p "$DEST"
# Others may enter DEST to read status.json, but not list or read backups
chmod 711 "$DEST"

exec 9>"$DEST/.lock"
if command -v flock >/dev/null && ! flock -n 9; then
  echo "Another backup is running" >&2
  exit 1
fi

NAME=$(date +%Y-%m-%d_%H%M%S)
WORK="$DEST/$NAME.partial"
STARTED=$(iso_now)
STEP="starting"
LAST_ERROR=""

# --------------------------------------------------------------------------
# status.json: last run and the list of complete backups
# --------------------------------------------------------------------------
write_status() {
  local status=$1 finished=$2 error=$3
  local list="" dir name bytes started first=true
  for dir in $(ls -1d "$DEST"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9] 2>/dev/null | sort -r); do
    [[ -f "$dir/manifest.json" ]] || continue
    name=$(basename "$dir")
    bytes=$(du -sb "$dir" | cut -f1)
    started=$(sed -n 's/.*"startedAt":"\([^"]*\)".*/\1/p' "$dir/manifest.json")
    $first || list+=","
    first=false
    list+="{\"name\":\"$name\",\"startedAt\":$(json_string "$started"),\"bytes\":$bytes}"
  done
  local tmp="$DEST/.status.json.tmp"
  {
    printf '{"lastRun":{"status":%s,"name":%s,"startedAt":%s,"finishedAt":%s,"error":%s},' \
      "$(json_string "$status")" "$(json_string "$NAME")" "$(json_string "$STARTED")" \
      "$(json_string "$finished")" "$(json_string "$error")"
    printf '"dest":%s,"keepDaily":%s,"keepWeekly":%s,"backups":[%s]}\n' \
      "$(json_string "$DEST")" "$KEEP_DAILY" "$KEEP_WEEKLY" "$list"
  } > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$DEST/status.json"
}

on_error() {
  local code=$?
  [[ -n "$WORK" ]] && rm -rf "$WORK"
  log "FAILED while $STEP (exit $code)"
  write_status failed "$(iso_now)" "Failed while $STEP${LAST_ERROR:+: $LAST_ERROR}"
  exit "$code"
}
trap on_error ERR

# Run a command, keeping its stderr for the error message
run() {
  local errfile="$WORK/.stderr"
  if ! "$@" 2>"$errfile"; then
    LAST_ERROR=$(tail -n 3 "$errfile" | tr '\n' ' ')
    return 1
  fi
  rm -f "$errfile"
}

# --------------------------------------------------------------------------
STEP="checking the containers"
# --------------------------------------------------------------------------
rm -rf "$DEST"/*.partial
mkdir -p "$WORK"
for c in "$SHARELATEX" "$MONGO" "$REDIS"; do
  if [[ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" != "true" ]]; then
    LAST_ERROR="container $c is not running"
    false
  fi
done
log "Backup $NAME to $DEST"

# --------------------------------------------------------------------------
STEP="writing open documents to MongoDB"
# --------------------------------------------------------------------------
run docker exec "$SHARELATEX" bash -c 'cd /overleaf/services/document-updater && node scripts/flush_all.js --log-progress 1000000 >/dev/null'
log "Open documents written to MongoDB"

# --------------------------------------------------------------------------
STEP="dumping MongoDB"
# --------------------------------------------------------------------------
run docker exec "$MONGO" mongodump --quiet --archive --gzip > "$WORK/mongo.archive.gz"
log "MongoDB: $(du -h "$WORK/mongo.archive.gz" | cut -f1)"

# --------------------------------------------------------------------------
STEP="saving Redis"
# --------------------------------------------------------------------------
run docker exec "$REDIS" sh -c 'redis-cli SAVE >/dev/null && cat "$(redis-cli --raw CONFIG GET dir | tail -n 1)/$(redis-cli --raw CONFIG GET dbfilename | tail -n 1)"' > "$WORK/redis.rdb"
[[ -s "$WORK/redis.rdb" ]] || { LAST_ERROR="empty Redis snapshot"; false; }
log "Redis: $(du -h "$WORK/redis.rdb" | cut -f1)"

# --------------------------------------------------------------------------
STEP="packing /var/lib/overleaf/data"
# --------------------------------------------------------------------------
# Compile output and caches are rebuilt on the next compile. GNU tar exits
# with 1 when files change while being read, which is fine for a live copy.
docker exec "$SHARELATEX" bash -c '
  cd /var/lib/overleaf
  tar --create --gzip --file - --warning=no-file-changed --warning=no-file-removed \
    --exclude=data/compiles --exclude=data/output --exclude=data/cache \
    data
  code=$?
  [ "$code" -le 1 ] || exit "$code"
' > "$WORK/overleaf-data.tar.gz" 2>"$WORK/.stderr" || { LAST_ERROR=$(tail -n 3 "$WORK/.stderr" | tr '\n' ' '); false; }
rm -f "$WORK/.stderr"
gzip -t "$WORK/overleaf-data.tar.gz" || { LAST_ERROR="data archive is damaged"; false; }
log "Files: $(du -h "$WORK/overleaf-data.tar.gz" | cut -f1)"

# --------------------------------------------------------------------------
if [[ -n "$TOOLKIT" ]]; then
  STEP="packing the toolkit config"
  run tar -C "$TOOLKIT" -czf "$WORK/toolkit-config.tar.gz" config
  log "Toolkit config saved"
fi

# --------------------------------------------------------------------------
STEP="writing the manifest"
# --------------------------------------------------------------------------
image=$(docker inspect -f '{{.Config.Image}}' "$SHARELATEX" 2>/dev/null || true)
version=""
[[ -n "$TOOLKIT" && -f "$TOOLKIT/config/version" ]] && version=$(tr -d '[:space:]' < "$TOOLKIT/config/version")
files=""
(cd "$WORK" && sha256sum -- *.gz *.rdb > SHA256SUMS)
for f in "$WORK"/*.gz "$WORK"/*.rdb; do
  [[ -n "$files" ]] && files+=","
  files+="{\"name\":$(json_string "$(basename "$f")"),\"bytes\":$(stat -c %s "$f")}"
done
printf '{"name":%s,"startedAt":%s,"finishedAt":%s,"overleafImage":%s,"overleafVersion":%s,"files":[%s]}\n' \
  "$(json_string "$NAME")" "$(json_string "$STARTED")" "$(json_string "$(iso_now)")" \
  "$(json_string "$image")" "$(json_string "$version")" "$files" > "$WORK/manifest.json"
mv "$WORK" "$DEST/$NAME"
WORK=""

# --------------------------------------------------------------------------
STEP="removing old backups"
# --------------------------------------------------------------------------
declare -A seen_day=() seen_week=()
days=0
weeks=0
for dir in $(ls -1d "$DEST"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9] 2>/dev/null | sort -r); do
  name=$(basename "$dir")
  day=${name%%_*}
  week=$(date -d "$day" +%G-W%V)
  keep=false
  if [[ -z "${seen_day[$day]:-}" && $days -lt $KEEP_DAILY ]]; then
    seen_day[$day]=1; days=$((days + 1)); keep=true
  fi
  if [[ -z "${seen_week[$week]:-}" && $weeks -lt $KEEP_WEEKLY ]]; then
    seen_week[$week]=1; weeks=$((weeks + 1)); keep=true
  fi
  # Never remove the backup just made
  [[ "$name" == "$NAME" ]] && keep=true
  if ! $keep; then
    rm -rf "$dir"
    log "Removed old backup $name"
  fi
done

trap - ERR
write_status ok "$(iso_now)" ""
log "Done: $DEST/$NAME ($(du -sh "$DEST/$NAME" | cut -f1))"

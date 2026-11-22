#!/usr/bin/env bash
# Datum backup (item 179). One command, one tarball, 0600.
#
#   ops/datum-backup.sh [output.tgz]
#
# The signing key (data/session-secret), node_modules, .next and logs are
# excluded: the first is a credential, the rest are rebuildable and make the
# archive tens of megabytes of noise.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$HOME/datum-backup-$(date +%Y%m%d-%H%M%S).tgz}"

case "$OUT" in
  "$DIR"/*) echo "refusing to write the backup inside the project: $OUT" >&2; exit 2 ;;
esac

umask 077
tar -C "$DIR" \
  --exclude='./node_modules' \
  --exclude='./.next' \
  --exclude='./out-*' \
  --exclude='./_bak*' \
  --exclude='./data/session-secret' \
  --exclude='./data/*.log' \
  --exclude='./data/datum-user.pid' \
  -czf "$OUT" .
chmod 600 "$OUT"
echo "wrote $OUT ($(stat -c%s "$OUT") bytes, mode $(stat -c%a "$OUT"))"

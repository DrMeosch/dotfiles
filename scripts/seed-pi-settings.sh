#!/usr/bin/env bash
# Give this machine its own, writable Pi settings.json, filled from the repo's defaults.
#
# Pi and /compact-at write to settings.json, so it must not be a link into the checkout:
# every change would be a local edit of a tracked file, which `make update` refuses.
#
#   no file yet    copy the defaults
#   file exists    add the settings it lacks; whatever it already has stays as it is
#   a link, or a file that is not a JSON object    leave it alone and say so
#
# home/common.nix runs this on every rebuild. Needs jq.
# Usage: seed-pi-settings.sh <defaults.json> <settings.json>
set -euo pipefail

defaults="$1" settings="$2"

if [ -L "$settings" ]; then
  echo "warning: $settings is a link, not seeding Pi's settings" >&2
  exit 0
fi
mkdir -p "$(dirname "$settings")"
if [ ! -e "$settings" ]; then
  cp "$defaults" "$settings"
  chmod u+w "$settings"
  exit 0
fi
if ! jq -e 'type == "object"' "$settings" >/dev/null 2>&1; then
  echo "warning: $settings is not a JSON object, leaving Pi's settings alone" >&2
  exit 0
fi
# Objects are merged key by key and the machine's value wins; lists are taken whole.
merged="$(jq -s '.[0] * .[1]' "$defaults" "$settings")"
if [ "$(jq -S . <<<"$merged")" != "$(jq -S . "$settings")" ]; then
  tmp="$(mktemp "$settings.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  printf '%s\n' "$merged" >"$tmp"
  chmod --reference="$settings" "$tmp"
  mv "$tmp" "$settings"
  echo "Added new defaults to $settings"
fi

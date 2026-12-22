#!/usr/bin/env bash
# Tests scripts/seed-pi-settings.sh in a throwaway directory, with the settings.json the repo ships. Needs jq.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
defaults="$REPO/home/.pi/agent/settings.json"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
file="$work/agent/settings.json"
seed() { "$REPO/scripts/seed-pi-settings.sh" "$defaults" "$file" 2>&1; }

fail=0
check() { local what="$1"; shift; if "$@"; then echo "ok:   $what"; else echo "FAIL: $what"; fail=1; fi; }

seed
check "a missing file is a copy of the defaults" cmp -s "$defaults" "$file"
check "it is a plain writable file" test -f "$file" -a ! -L "$file" -a -w "$file"

# A machine with values of its own, and without a default that was added since.
jq '.theme = "mine" | .extra = 1 | .packages = [] | del(.quietStartup)
  | .compaction.modelOverrides["openai-codex/gpt-6.1-sol"].reserveTokens = 1
  | del(.compaction.modelOverrides["openai-codex/gpt-6.2-sol"])' "$defaults" >"$file"
seed
check "the machine's own values stay" jq -e '.theme == "mine" and .extra == 1 and .packages == []
  and .compaction.modelOverrides["openai-codex/gpt-6.1-sol"].reserveTokens == 1' "$file"
check "missing defaults are added, nested ones too" jq -e --slurpfile d "$defaults" '.quietStartup == $d[0].quietStartup
  and .compaction.modelOverrides["openai-codex/gpt-6.2-sol"] == $d[0].compaction.modelOverrides["openai-codex/gpt-6.2-sol"]' "$file"

cp "$file" "$work/before"
check "a second run says nothing" test -z "$(seed)"
check "and changes nothing" cmp -s "$file" "$work/before"

for text in '{ broken' '[1]' ''; do
  printf '%s' "$text" >"$file"
  out="$(seed)"
  check "not a JSON object ('$text'): left alone with a warning" test "$(cat "$file")" = "$text" -a -n "$out"
done

rm "$file"
echo '{}' >"$work/target"
ln -s "$work/target" "$file"
seed >/dev/null
check "a link is not written through" test -L "$file" -a "$(cat "$work/target")" = '{}'

exit "$fail"

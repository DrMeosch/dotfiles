#!/usr/bin/env bash
# Runs post-changelog.sh for every merged pull request behind the pushed commits.
# Reads from env: COMMITS (space-separated SHAs) GH_REPO GH_TOKEN. One failing
# pull request does not stop the others, but fails the run.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

found=""
for sha in $COMMITS; do
  found+="$(gh api "repos/${GH_REPO}/commits/${sha}/pulls" --jq '.[] | select(.merged_at != null) | .number')"$'\n'
done
numbers="$(printf '%s' "$found" | sort -nu)"
[ -n "$numbers" ] || { echo "skip: no merged pull request in this push"; exit 0; }

status=0
for number in $numbers; do
  pr="$(gh api "repos/${GH_REPO}/pulls/${number}")"
  field() { jq -r "$1 // \"\"" <<<"$pr"; }
  PR_NUMBER="$number" PR_URL="$(field .html_url)" PR_TITLE="$(field .title)" PR_BODY="$(field .body)" \
    MERGE_SHA="$(field .merge_commit_sha)" MERGED_AT="$(field .merged_at)" \
    "$here/post-changelog.sh" || status=1
done
exit "$status"

#!/usr/bin/env bash
# Say that the mirror failed, in one issue that is reused: opened by the first
# run that fails, closed by the first that does not (mirror.yml).
#
# Reads TITLE, FAILED ("true" or "false"), OUTCOMES and GH_TOKEN.
set -euo pipefail

run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
# Only one this workflow opened: anybody can open an issue with this title.
# Asked of the API by creator: `gh issue list --app github-actions` finds none.
open=$(gh api "repos/$GITHUB_REPOSITORY/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100" \
    | jq -r --arg title "$TITLE" '[.[] | select(.title == $title)][0].number // empty')

if [ "$FAILED" = "true" ]; then
    [ -z "$open" ] || { echo "already reported in #$open"; exit 0; }
    gh issue create -R "$GITHUB_REPOSITORY" --title "$TITLE" --body "A mirror run failed: $run

$OUTCOMES

Nothing here is affected, only the copy. The next run tries again and closes this issue once it succeeds. docs/mirrors.md says what each error means."
elif [ -n "$open" ]; then
    gh issue close -R "$GITHUB_REPOSITORY" "$open" --comment "Up to date again: $run"
fi

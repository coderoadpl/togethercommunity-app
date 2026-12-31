#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_SHA:?Release commit is required}"
: "${GITHUB_REPOSITORY:?Repository is required}"
: "${REQUIRED_CI_WORKFLOWS:?Required CI workflows are required}"
: "${GH_TOKEN:?GitHub token is required}"
if [[ ! "$GITHUB_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "Invalid repository for commit $GITHUB_SHA" >&2
  exit 1
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
jq -n --arg sha "$GITHUB_SHA" --argjson workflows "$REQUIRED_CI_WORKFLOWS" \
  '{sha: $sha, workflows: $workflows, runs: []}' \
  | jq -c -f "$script_dir/verify-release-ci.jq" >/dev/null
scratch="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/release-ci.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
printf '[]\n' > "$scratch/runs.json"
while IFS= read -r workflow; do
  if ! gh api --method GET --paginate --slurp \
    "repos/$GITHUB_REPOSITORY/actions/workflows/${workflow##*/}/runs?head_sha=$GITHUB_SHA&event=push&per_page=100" \
    > "$scratch/pages.json"; then
    echo "Cannot verify $workflow for commit $GITHUB_SHA: GitHub workflow run request failed." >&2
    exit 1
  fi
  jq -e 'if type == "array" and all(.[]; .workflow_runs | type == "array")
    then [.[] | .workflow_runs[]] else error("Invalid workflow run pages") end' \
    "$scratch/pages.json" > "$scratch/page-runs.json"
  jq -s '.[0] + .[1]' "$scratch/runs.json" "$scratch/page-runs.json" > "$scratch/next.json"
  mv "$scratch/next.json" "$scratch/runs.json"
done < <(jq -r '.[]' <<< "$REQUIRED_CI_WORKFLOWS")
jq -n --arg sha "$GITHUB_SHA" --argjson workflows "$REQUIRED_CI_WORKFLOWS" \
  --slurpfile runs "$scratch/runs.json" '{sha: $sha, workflows: $workflows, runs: $runs[0]}' \
  | jq -c -f "$script_dir/verify-release-ci.jq" > "$scratch/verdict.json"
if ! jq -e '.failures | length == 0' "$scratch/verdict.json" >/dev/null; then
  jq -r '.failures[]' "$scratch/verdict.json" >&2
  exit 1
fi
jq -r --arg repository "$GITHUB_REPOSITORY" --arg sha "$GITHUB_SHA" \
  '.accepted[] | "Accepted CI run \(.id) (https://github.com/\($repository)/actions/runs/\(.id)) for commit \($sha)"' \
  "$scratch/verdict.json"

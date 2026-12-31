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
fetch_page() {
  local url="$1" output="$2" context="${3:-workflow run}" attempt status result transient
  for attempt in 1 2 3; do
    result=0
    status="$(curl --proto '=https' --tlsv1.2 --silent --show-error \
      --connect-timeout 5 --max-time 15 --output "$output" --write-out '%{http_code}' \
      --header 'Accept: application/vnd.github+json' \
      --header @<(printf 'Authorization: Bearer %s\n' "$GH_TOKEN") --header 'X-GitHub-Api-Version: 2022-11-28' \
      "$url")" || result=$?
    if [ "$result" -eq 0 ] && [[ "$status" =~ ^2[0-9][0-9]$ ]]; then
      return 0
    fi
    transient=false
    if [ "$result" -eq 0 ]; then
      if [[ "$status" =~ ^5[0-9][0-9]$ ]]; then transient=true; fi
    else
      case "$result" in
        5|6|7|16|18|28|35|52|55|56|92) transient=true ;;
      esac
    fi
    if [ "$transient" != true ] || [ "$attempt" -eq 3 ]; then
      echo "Cannot verify $workflow for commit $GITHUB_SHA: GitHub $context request failed (HTTP $status, curl exit $result, attempt $attempt)." >&2
      return 1
    fi
    if [ "$attempt" -eq 1 ]; then sleep 0.25; else sleep 0.5; fi
  done
}

printf '[]\n' > "$scratch/runs.json"
while IFS= read -r workflow; do
  page=1
  while true; do
    fetch_page "https://api.github.com/repos/$GITHUB_REPOSITORY/actions/workflows/${workflow##*/}/runs?head_sha=$GITHUB_SHA&event=push&per_page=100&page=$page" \
      "$scratch/page.json"
    jq -e 'if type == "object" and (.workflow_runs | type == "array")
      then .workflow_runs else error("Invalid workflow run page") end' \
      "$scratch/page.json" > "$scratch/page-runs.json"
    jq -n --arg sha "$GITHUB_SHA" --argjson workflows "$REQUIRED_CI_WORKFLOWS" \
      --slurpfile runs "$scratch/page-runs.json" '{sha: $sha, workflows: $workflows, runs: $runs[0]}' \
      | jq -c -f "$script_dir/verify-release-ci.jq" >/dev/null
    jq -s '.[0] + .[1]' "$scratch/runs.json" "$scratch/page-runs.json" > "$scratch/next.json"
    mv "$scratch/next.json" "$scratch/runs.json"
    if [ "$(jq 'length' "$scratch/page-runs.json")" -lt 100 ]; then break; fi
    page=$((page + 1))
  done
done < <(jq -r '.[]' <<< "$REQUIRED_CI_WORKFLOWS")
printf '[]\n' > "$scratch/attempts.json"
judge_evidence() {
  jq -n --arg sha "$GITHUB_SHA" --argjson workflows "$REQUIRED_CI_WORKFLOWS" \
    --slurpfile runs "$scratch/runs.json" --slurpfile attempts "$scratch/attempts.json" \
    '{sha: $sha, workflows: $workflows, runs: $runs[0], attempts: $attempts[0]}' \
    | jq -c -f "$script_dir/verify-release-ci.jq" > "$scratch/verdict.json"
}
judge_evidence
jq -r '.required_attempts[] | [.workflow, .run_id, .run_attempt] | @tsv' \
  "$scratch/verdict.json" > "$scratch/attempt-requests.tsv"
while IFS=$'\t' read -r workflow run_id number; do
  fetch_page "https://api.github.com/repos/$GITHUB_REPOSITORY/actions/runs/$run_id/attempts/$number" \
    "$scratch/attempt.json" "earlier attempt $number of run $run_id"
  if ! jq -s '.[0] + [.[1]]' "$scratch/attempts.json" "$scratch/attempt.json" > "$scratch/next-attempts.json"; then
    echo "Cannot verify CI ($workflow) for commit $GITHUB_SHA: earlier attempt $number returned invalid JSON; a rerun to green is not release evidence." >&2
    exit 1
  fi
  mv "$scratch/next-attempts.json" "$scratch/attempts.json"
  if ! judge_evidence; then
    echo "Cannot verify CI ($workflow) for commit $GITHUB_SHA: earlier attempt $number returned invalid evidence; a rerun to green is not release evidence." >&2
    exit 1
  fi
done < "$scratch/attempt-requests.tsv"
if ! jq -e '.failures | length == 0' "$scratch/verdict.json" >/dev/null; then
  jq -r '.failures[]' "$scratch/verdict.json" >&2
  exit 1
fi
jq -r --arg repository "$GITHUB_REPOSITORY" --arg sha "$GITHUB_SHA" \
  '.accepted[] | "Accepted CI run \(.id) (https://github.com/\($repository)/actions/runs/\(.id)) for commit \($sha)"' \
  "$scratch/verdict.json"

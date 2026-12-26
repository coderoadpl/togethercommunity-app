import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verdictSchema } from './oss-hygiene-review.js';

const expression = (body: string) => `\${{ ${body} }}`;
const slots = Array.from({ length: 7 }, (_, index) => index + 1);

const setup = (pinned = false) => `      - name: Pin event revisions
        id: target
        env:
          GH_TOKEN: \${{ github.token }}
          PIN_BASE: ${pinned ? expression('needs.oss-hygiene-plan.outputs.trusted-base') : "''"}
          PIN_HEAD: ${pinned ? expression('needs.oss-hygiene-plan.outputs.head') : "''"}
          PIN_NEW: ${pinned ? expression('needs.oss-hygiene-plan.outputs.new') : "''"}
        run: |
          if [ -n "$PIN_BASE" ]; then
            [[ "$PIN_BASE" =~ ^[0-9a-f]{40}$ ]] && [[ "$PIN_HEAD" =~ ^[0-9a-f]{40}$ ]] || exit 1
            printf 'base=%s\\nhead=%s\\nnew=%s\\n' "$PIN_BASE" "$PIN_HEAD" "$PIN_NEW" >> "$GITHUB_OUTPUT"
            exit 0
          fi
          head="$(jq -er '.pull_request.head.sha // .after | select(test("^[0-9a-f]{40}$") and . != "0000000000000000000000000000000000000000")' "$GITHUB_EVENT_PATH")"
          base="$(jq -r '.pull_request.base.sha // .before // empty' "$GITHUB_EVENT_PATH")"
          new=false
          if [ -z "$base" ] || [ "$base" = 0000000000000000000000000000000000000000 ]; then
            base="$(gh api "repos/$GITHUB_REPOSITORY/commits/$(jq -r .repository.default_branch "$GITHUB_EVENT_PATH")" --jq .sha)"
            new=true
          fi
          [[ "$base" =~ ^[0-9a-f]{40}$ ]] || exit 1
          printf 'base=%s\\nhead=%s\\nnew=%s\\n' "$base" "$head" "$new" >> "$GITHUB_OUTPUT"

      - name: Check out trusted base code only
        uses: actions/checkout@08eba0b27e820071cde6df949e0beb9ba4906955
        with:
          ref: \${{ steps.target.outputs.base }}
          fetch-depth: 0
          persist-credentials: false
          submodules: false
          lfs: false

      - name: Provision pinned TypeScript runtime
        uses: oven-sh/setup-bun@735343b667d3e6f658f44d0eca948eb6282f2b76 # v2.0.2
        with:
          bun-version: 1.3.6

      - name: Assert runtime version
        run: test "$(bun --version)" = 1.3.6

      - name: Require scanner rejection and acceptance canaries
        run: |
          set +e
          printf 'op:/%s/%s/%s\\n' /synthetic-vault synthetic-item field | bun app/scripts/oss-hygiene.ts --stdin
          bad=$?
          printf 'https://example.com 192.0.2.1\\n' | bun app/scripts/oss-hygiene.ts --stdin
          good=$?
          set -e
          test "$bad" = 1
          test "$good" = 0

      - name: Fetch head as inert Git data
        id: range
        env:
          BASE_SHA: \${{ steps.target.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
          NEW_BRANCH: \${{ steps.target.outputs.new }}
        run: |
          git -c core.hooksPath=/dev/null -c protocol.file.allow=never fetch --no-tags --no-recurse-submodules origin "$HEAD_SHA"
          test "$(git rev-parse FETCH_HEAD)" = "$HEAD_SHA"
          base="$BASE_SHA"
          if [ "$GITHUB_EVENT_NAME" = pull_request_target ] || [ "$NEW_BRANCH" = true ]; then
            base="$(git merge-base "$BASE_SHA" "$HEAD_SHA")"
          fi
          printf 'base=%s\\n' "$base" >> "$GITHUB_OUTPUT"
          test -f app/scripts/oss-hygiene.ts
          test -f app/scripts/oss-hygiene-review.ts
          test -f .github/oss-hygiene/policy.json`;

const attempts = slots.map((slot, index) => {
  const previous = slots.slice(0, index).flatMap((prior) => [
    `steps.classify${String(prior)}.outputs.outcome != 'pass'`,
    `steps.classify${String(prior)}.outputs.outcome != 'block'`,
  ]);
  return `      - name: AI hygiene token slot ${String(slot)}
        id: try${String(slot)}
        if: ${expression(["steps.prepare.outputs.prepared == 'true'", '!cancelled()', `steps.capacity.outputs.slot${String(slot)} == 'true'`, ...previous].join(' && '))}
        continue-on-error: true
        timeout-minutes: 10
        uses: anthropics/claude-code-action/base-action@1d6de8cb0c237e7c15e9e1bdf973826ebae490cc
        env:
          CLAUDE_WORKING_DIR: \${{ runner.temp }}/oss-hygiene-input
          AI_REVIEW_INPUT_ROOT: \${{ runner.temp }}/oss-hygiene-input
        with:
          claude_code_oauth_token: ${expression(`secrets.CLAUDE_CODE_OAUTH_TOKEN_${String(slot)}`)}
          prompt: \${{ steps.prepare.outputs.prompt }}
          settings: \${{ steps.prepare.outputs.settings }}
          show_full_output: false
          use_node_cache: false
          plugins: ''
          plugin_marketplaces: ''
          claude_args: >-
            --model claude-sonnet-5-5
            --effort high
            --max-turns 50
            --tools "Read,Grep,Glob"
            --allowedTools "Read,Grep,Glob"
            --setting-sources ""
            --strict-mcp-config
            --mcp-config '{"mcpServers":{}}'
            --no-session-persistence
            --json-schema '${JSON.stringify(verdictSchema)}'

      - name: Classify token slot ${String(slot)}
        id: classify${String(slot)}
        if: \${{ always() && steps.prepare.outputs.prepared == 'true' }}
        env:
          TRY_OUTCOME: ${expression(`steps.try${String(slot)}.outcome`)}
          EXECUTION_FILE: ${expression(`steps.try${String(slot)}.outputs.execution_file`)}
        run: bun app/scripts/oss-hygiene-review.ts classify`;
});

export const renderOssHygieneWorkflow = () => `name: oss-hygiene
on:
  push:
    branches: ['**']
  pull_request_target:
    types: [opened, synchronize, reopened, ready_for_review, edited]
permissions:
  contents: read
concurrency:
  group: oss-hygiene-\${{ github.event_name }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: \${{ github.event_name == 'pull_request_target' }}
jobs:
  oss-hygiene-deterministic:
    name: \${{ github.event_name == 'pull_request_target' && 'oss-hygiene-deterministic' || 'oss-hygiene-push-deterministic' }}
    if: github.event.deleted != true
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: read
    steps:
${setup()}

      - name: Scan added text and change metadata
        id: scan
        env:
          SCAN_BASE: \${{ steps.range.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
          OSS_HYGIENE_PRIVATE_TERMS: \${{ (github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.event.pull_request.base.repo.full_name) && secrets.OSS_HYGIENE_PRIVATE_TERMS || '' }}
        run: |
          jq '{title: (.pull_request.title // ""), body: (.pull_request.body // "")}' "$GITHUB_EVENT_PATH" > "$RUNNER_TEMP/oss-hygiene-pr.json"
          bun app/scripts/oss-hygiene.ts --diff "$SCAN_BASE" "$HEAD_SHA" --pr-file "$RUNNER_TEMP/oss-hygiene-pr.json"

      - name: Require positive scanner completion
        if: \${{ always() }}
        env:
          COMPLETED: \${{ steps.scan.outputs.completed }}
          FINDINGS: \${{ steps.scan.outputs.findings }}
          LINES: \${{ steps.scan.outputs.lines }}
        run: |
          test "$COMPLETED" = true
          test "$FINDINGS" = 0
          [[ "$LINES" =~ ^[0-9]+$ ]]

  oss-hygiene-plan:
    name: oss-hygiene-plan
    if: github.event.deleted != true
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: read
    outputs:
      trusted-base: \${{ steps.target.outputs.base }}
      head: \${{ steps.target.outputs.head }}
      new: \${{ steps.target.outputs.new }}
      mode: \${{ steps.plan.outputs.mode }}
      matrix: \${{ steps.plan.outputs.matrix }}
      count: \${{ steps.plan.outputs.count }}
      planned: \${{ steps.plan.outputs.planned }}
      evidence: \${{ steps.plan.outputs.evidence }}
    steps:
${setup()}

      - name: Identify pushes covered by an open pull request
        id: coverage
        if: github.event_name == 'push' && github.repository == 'coderoadpl/togethercommunity-app'
        env:
          GH_TOKEN: \${{ github.token }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
        run: |
          gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/commits/$HEAD_SHA/pulls?per_page=100" > "$RUNNER_TEMP/oss-hygiene-pulls.json"
          open="$(jq -r --arg sha "$HEAD_SHA" --arg repo "$GITHUB_REPOSITORY" 'any(.[][]; .state == "open" and .head.sha == $sha and .head.repo.full_name == $repo)' "$RUNNER_TEMP/oss-hygiene-pulls.json")"
          printf 'open=%s\\n' "$open" >> "$GITHUB_OUTPUT"

      - name: Plan bounded input parts
        id: plan
        env:
          GH_TOKEN: \${{ github.token }}
          SCAN_BASE: \${{ steps.range.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
          OPEN_PR: \${{ steps.coverage.outputs.open }}
        run: bun app/scripts/oss-hygiene-review.ts plan

  oss-hygiene-parts:
    name: oss-hygiene-\${{ github.event_name == 'push' && 'push-' || '' }}part-\${{ matrix.part }}
    needs: oss-hygiene-plan
    if: needs.oss-hygiene-plan.outputs.mode == 'evaluate'
    runs-on: ubuntu-24.04
    timeout-minutes: 80
    permissions:
      contents: read
    strategy:
      fail-fast: false
      max-parallel: 2
      matrix: \${{ fromJSON(needs.oss-hygiene-plan.outputs.matrix) }}
    steps:
${setup(true)}

      - name: Prepare complete inert change input
        id: prepare
        env:
          SCAN_BASE: \${{ steps.range.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
          PART: \${{ matrix.part }}
          PART_COUNT: \${{ needs.oss-hygiene-plan.outputs.count }}
          EVIDENCE: \${{ needs.oss-hygiene-plan.outputs.evidence }}
        run: bun app/scripts/oss-hygiene-review.ts prepare

      - name: Detect token capacity
        id: capacity
        env:
${slots.map((slot) => `          SLOT${String(slot)}: ${expression(`secrets.CLAUDE_CODE_OAUTH_TOKEN_${String(slot)}`)}`).join('\n')}
        run: |
${slots.map((slot) => `          [ -n "$SLOT${String(slot)}" ] && echo "slot${String(slot)}=true" >> "$GITHUB_OUTPUT" || echo "slot${String(slot)}=false" >> "$GITHUB_OUTPUT"`).join('\n')}

${attempts.join('\n\n')}

      - name: Revalidate pull request metadata
        if: \${{ always() && github.event_name == 'pull_request_target' }}
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          pr="$(jq -er .number "$GITHUB_EVENT_PATH")"
          gh api "repos/$GITHUB_REPOSITORY/pulls/$pr" > "$RUNNER_TEMP/oss-hygiene-current.json"
          jq -e --slurpfile current "$RUNNER_TEMP/oss-hygiene-current.json" '
            .pull_request as $event | $current[0] as $now |
            $now.state == "open" and $now.base.sha == $event.base.sha and
            $now.head.sha == $event.head.sha and $now.title == $event.title and
            ($now.body // "") == ($event.body // "")
          ' "$GITHUB_EVENT_PATH" > /dev/null

      - name: Require independent AI verdict for this part
        id: part-gate
        if: \${{ always() }}
        env:
${slots.map((slot) => `          OUTCOME_${String(slot)}: ${expression(`steps.classify${String(slot)}.outputs.outcome`)}`).join('\n')}
        run: bun app/scripts/oss-hygiene-review.ts gate

      - name: Require positive part completion
        if: \${{ always() }}
        env:
          PREPARED: \${{ steps.prepare.outputs.prepared }}
          VERDICT: \${{ steps.part-gate.outputs.verdict }}
        run: test "$PREPARED" = true && test "$VERDICT" = pass

  oss-hygiene-ai:
    name: \${{ github.event_name == 'pull_request_target' && 'oss-hygiene-ai' || 'oss-hygiene-push-ai' }}
    needs: [oss-hygiene-plan, oss-hygiene-parts]
    if: \${{ always() && github.event.deleted != true }}
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - name: Require every planned part to pass
        env:
          PLAN_RESULT: \${{ needs.oss-hygiene-plan.result }}
          PLANNED: \${{ needs.oss-hygiene-plan.outputs.planned }}
          MODE: \${{ needs.oss-hygiene-plan.outputs.mode }}
          COUNT: \${{ needs.oss-hygiene-plan.outputs.count }}
          PARTS_RESULT: \${{ needs.oss-hygiene-parts.result }}
          EVENT_NAME: \${{ github.event_name }}
        run: |
          test "$PLAN_RESULT" = success
          test "$PLANNED" = true
          case "$MODE" in
            evaluate)
              [[ "$COUNT" =~ ^[1-8]$ ]] && test "$PARTS_RESULT" = success
              ;;
            open-pr|outside-repository)
              test "$EVENT_NAME" = push
              test "$PARTS_RESULT" = skipped
              printf '%s\\n' 'OSS hygiene AI: no model evaluation for this event.'
              ;;
            fork)
              printf '%s\\n' 'OSS hygiene AI: a maintainer must import this change onto a branch of this repository.'
              exit 1
              ;;
            *) exit 1 ;;
          esac
`;

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', 'oss-hygiene.yml'), renderOssHygieneWorkflow());
}

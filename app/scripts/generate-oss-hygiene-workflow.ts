import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verdictSchema } from './oss-hygiene-review.js';

const expression = (body: string) => `\${{ ${body} }}`;
const slots = Array.from({ length: 7 }, (_, index) => index + 1);

const setup = `      - name: Pin event revisions
        id: target
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          head="$(jq -er '.pull_request.head.sha // .after | select(test("^[0-9a-f]{40}$") and . != "0000000000000000000000000000000000000000")' "$GITHUB_EVENT_PATH")"
          base="$(jq -r '.pull_request.base.sha // .before // empty' "$GITHUB_EVENT_PATH")"
          if [ -z "$base" ] || [ "$base" = 0000000000000000000000000000000000000000 ]; then
            base="$(gh api "repos/$GITHUB_REPOSITORY/commits/$(jq -r .repository.default_branch "$GITHUB_EVENT_PATH")" --jq .sha)"
          fi
          [[ "$base" =~ ^[0-9a-f]{40}$ ]] || exit 1
          printf 'base=%s\\nhead=%s\\n' "$base" "$head" >> "$GITHUB_OUTPUT"

      - name: Check out trusted base code only
        uses: actions/checkout@08eba0b27e820071cde6df949e0beb9ba4906955
        with:
          ref: \${{ steps.target.outputs.base }}
          fetch-depth: 0
          persist-credentials: false
          submodules: false
          lfs: false

      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version: 24

      - name: Install pinned TypeScript runtime
        run: npm install --global bun@1.3.6 --ignore-scripts

      - name: Fetch head as inert Git data
        id: range
        env:
          BASE_SHA: \${{ steps.target.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
        run: |
          git -c core.hooksPath=/dev/null -c protocol.file.allow=never fetch --no-tags --no-recurse-submodules origin "$HEAD_SHA"
          test "$(git rev-parse FETCH_HEAD)" = "$HEAD_SHA"
          base="$BASE_SHA"
          if [ "$GITHUB_EVENT_NAME" = pull_request ]; then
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
            --max-turns 20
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
          RAW: ${expression(`steps.try${String(slot)}.outputs.structured_output`)}
          TRY_OUTCOME: ${expression(`steps.try${String(slot)}.outcome`)}
          EXECUTION_FILE: ${expression(`steps.try${String(slot)}.outputs.execution_file`)}
        run: bun app/scripts/oss-hygiene-review.ts classify`;
});

export const renderOssHygieneWorkflow = () => `name: oss-hygiene
on:
  push:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, edited]
permissions:
  contents: read
concurrency:
  group: oss-hygiene-\${{ github.event_name }}-\${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  oss-hygiene-deterministic:
    name: oss-hygiene-deterministic
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: read
    steps:
${setup}

      - name: Scan added text and change metadata
        env:
          SCAN_BASE: \${{ steps.range.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
          OSS_HYGIENE_PRIVATE_TERMS: \${{ secrets.OSS_HYGIENE_PRIVATE_TERMS }}
        run: |
          jq '{title: (.pull_request.title // ""), body: (.pull_request.body // "")}' "$GITHUB_EVENT_PATH" > "$RUNNER_TEMP/oss-hygiene-pr.json"
          bun app/scripts/oss-hygiene.ts --diff "$SCAN_BASE" "$HEAD_SHA" --pr-file "$RUNNER_TEMP/oss-hygiene-pr.json"

  oss-hygiene-ai:
    name: oss-hygiene-ai
    runs-on: ubuntu-24.04
    timeout-minutes: 80
    permissions:
      contents: read
    steps:
${setup}

      - name: Prepare complete inert change input
        id: prepare
        env:
          SCAN_BASE: \${{ steps.range.outputs.base }}
          HEAD_SHA: \${{ steps.target.outputs.head }}
        run: bun app/scripts/oss-hygiene-review.ts prepare

      - name: Detect token capacity
        id: capacity
        env:
${slots.map((slot) => `          SLOT${String(slot)}: ${expression(`secrets.CLAUDE_CODE_OAUTH_TOKEN_${String(slot)}`)}`).join('\n')}
        run: |
${slots.map((slot) => `          [ -n "$SLOT${String(slot)}" ] && echo "slot${String(slot)}=true" >> "$GITHUB_OUTPUT" || echo "slot${String(slot)}=false" >> "$GITHUB_OUTPUT"`).join('\n')}

${attempts.join('\n\n')}

      - name: Revalidate pull request metadata
        if: \${{ always() && github.event_name == 'pull_request' }}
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

      - name: Require independent AI verdict
        if: \${{ always() }}
        env:
${slots.map((slot) => `          OUTCOME_${String(slot)}: ${expression(`steps.classify${String(slot)}.outputs.outcome`)}`).join('\n')}
        run: bun app/scripts/oss-hygiene-review.ts gate
`;

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', 'oss-hygiene.yml'), renderOssHygieneWorkflow());
}

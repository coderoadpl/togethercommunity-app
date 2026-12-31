def sha_value:
  if type == "string" then test("^[0-9a-f]{40}$") else false end;
def positive_integer:
  if type == "number" then . > 0 and floor == . else false end;
def valid_run:
  type == "object"
  and (.id | positive_integer)
  and (.run_attempt | positive_integer)
  and (.head_sha | sha_value)
  and (.path | type == "string")
  and (.event | type == "string")
  and (.status | type == "string")
  and has("head_branch") and (.head_branch | type == "string" or . == null)
  and has("conclusion") and (.conclusion | type == "string" or . == null);
def valid_input:
  (.sha | sha_value)
  and (.workflows | if type == "array" then
    length > 0 and length == (unique | length)
    and all(.[]; if type == "string" then test("^\\.github/workflows/[A-Za-z0-9_.-]+\\.ya?ml$") else false end)
    else false end)
  and (.runs | if type == "array" then all(.[]; valid_run) else false end)
  and ((.attempts // []) | if type == "array" then all(.[]; valid_run) else false end);
if valid_input then
  . as $evidence
  | [.workflows[] as $workflow
     | ($evidence.runs
        | map(select(.head_sha == $evidence.sha and .path == $workflow
                     and .event == "push" and .head_branch == "main"))
        | sort_by([.id, .run_attempt]) | last) as $run
     | {workflow: $workflow, run: $run}] as $selected
  | [$selected[] | .workflow as $workflow | .run as $run
     | if $run == null then
         {failure: "\($workflow) (main push) is missing for commit \($evidence.sha)"}
       elif $run.conclusion == "cancelled" then
         {failure: "CI (\($workflow)) for commit \($evidence.sha) was cancelled. Newer pushes to main cancel CI for earlier commits through the ci-refs/heads/main concurrency group. Only rerun CI if this commit is still the current main head, and wait for success. If main has advanced, release its newer commit after that commit's CI succeeds."}
       elif $run.status != "completed" or $run.conclusion != "success" then
         {failure: "\($workflow) (main push) is \($run.status)/\($run.conclusion // "no conclusion") for commit \($evidence.sha)"}
       else
         [range(1; $run.run_attempt) as $number
          | [($evidence.attempts // [])[] | select(.id == $run.id and .run_attempt == $number)] as $prior
          | if ($prior | length) != 1 then
              {failure: "Cannot verify CI (\($workflow)) for commit \($evidence.sha): earlier attempt \($number) is missing or ambiguous; a rerun to green is not release evidence."}
            elif $prior[0].head_sha != $evidence.sha or $prior[0].path != $workflow
              or $prior[0].event != "push" or $prior[0].head_branch != "main"
              or $prior[0].status != "completed" or $prior[0].conclusion != "cancelled" then
              {failure: "CI (\($workflow)) for commit \($evidence.sha) failed on attempt \($number) and was rerun; a rerun to green is not release evidence (\($prior[0].status)/\($prior[0].conclusion // "no conclusion")). Only completed cancelled earlier attempts are allowed."}
            else empty end] as $history_failures
         | if ($history_failures | length) > 0 then $history_failures[] else {accepted: $run} end
       end] as $verdicts
  | {accepted: ($verdicts | map(.accepted // empty)), failures: ($verdicts | map(.failure // empty)),
     required_attempts: [$selected[] | .workflow as $workflow | .run as $run | select($run != null)
       | range(1; $run.run_attempt) | {workflow: $workflow, run_id: $run.id, run_attempt: .}]}
else error("Invalid release CI evidence") end

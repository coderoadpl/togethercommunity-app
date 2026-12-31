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
  and (.runs | if type == "array" then all(.[]; valid_run) else false end);
if valid_input then
  . as $evidence
  | [.workflows[] as $workflow
     | ($evidence.runs
        | map(select(.head_sha == $evidence.sha and .path == $workflow
                     and .event == "push" and .head_branch == "main"))
        | sort_by([.id, .run_attempt]) | last) as $run
     | if $run == null then
         {failure: "\($workflow) (main push) is missing for commit \($evidence.sha)"}
       elif $run.conclusion == "cancelled" then
         {failure: "CI (\($workflow)) for commit \($evidence.sha) was cancelled. Newer pushes to main cancel CI for earlier commits through the ci-refs/heads/main concurrency group. Only rerun CI if this commit is still the current main head, and wait for success. If main has advanced, release its newer commit after that commit's CI succeeds."}
       elif $run.status != "completed" or $run.conclusion != "success" then
         {failure: "\($workflow) (main push) is \($run.status)/\($run.conclusion // "no conclusion") for commit \($evidence.sha)"}
       else {accepted: $run} end]
  | {accepted: map(.accepted // empty), failures: map(.failure // empty)}
else error("Invalid release CI evidence") end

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
        | sort_by([.id, .run_attempt])) as $runs
     | if ($runs | length) == 0 then
         {failure: "\($workflow) (main push) is missing for commit \($evidence.sha)"}
       else
         $runs[] as $run
         | "CI (\($workflow)) run \($run.id) for commit \($evidence.sha)" as $label
         | "Release a newer commit whose CI passes on its first attempt." as $recovery
         | if $run.run_attempt != 1 then
             {failure: "\($label) is on attempt \($run.run_attempt); a rerun is not release evidence. \($recovery)"}
           elif $run.status != "completed" then
             {failure: "\($label) is unfinished (\($run.status)/\($run.conclusion // "no conclusion"))."}
           elif $run.conclusion == "cancelled" then
             {failure: "\($label) was cancelled. \($recovery)"}
           elif $run.conclusion != "success" then
             {failure: "\($label) did not succeed (\($run.conclusion // "no conclusion")). \($recovery)"}
           else {accepted: $run} end
       end] as $verdicts
  | {accepted: ($verdicts | map(.accepted // empty)), failures: ($verdicts | map(.failure // empty))}
else error("Invalid release CI evidence") end

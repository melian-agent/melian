#!/usr/bin/env bash
# Refuses unless rulesets keep the default branch and melian/state from a job that holds a token to write contents. A
# rule applies only when GitHub says it does, and each ruleset that applies one must let this token bypass it never.
# Takes GH_TOKEN and REPOSITORY, and is run from the default branch's own checkout.
set -e
default=$(gh api "repos/$REPOSITORY" --jq .default_branch) || default=""
if [ -z "$default" ]; then
  echo "::error::GitHub did not answer which branch is the default, so nothing is written"
  exit 1
fi
for branch in "$default" melian/state; do
  # A message quotes no name or value GitHub gave, which could make a public log misread.
  want="deletion non_fast_forward"; shown=melian/state
  if [ "$branch" = "$default" ]; then want="$want pull_request merge_queue"; shown="the default branch"; fi
  name=${branch//%/%25}; name=${name//#/%23}; name=${name//\?/%3F}
  rules=$(gh api "repos/$REPOSITORY/rules/branches/$name" --jq '.[] | "\(.type) \(.ruleset_id)"') || {
    echo "::error::GitHub did not answer which rules apply to $shown, so nothing is written"
    exit 1
  }
  for type in $want; do
    if ! grep -qE "^$type [0-9]+$" <<< "$rules"; then
      echo "::error::no ruleset applies $type to $shown, so nothing is written"
      exit 1
    fi
  done
  for id in $(cut -d " " -f 2 <<< "$rules" | sort -u); do
    if ! [[ "$id" =~ ^[0-9]+$ ]]; then echo "::error::a rule on $shown names no ruleset ID"; exit 1; fi
    bypass=$(gh api "repos/$REPOSITORY/rulesets/$id" --jq .current_user_can_bypass) || bypass=""
    if [ "$bypass" != never ]; then
      echo "::error::ruleset $id on $shown is not known to keep this job's token from bypassing it, so nothing is written"
      exit 1
    fi
  done
done

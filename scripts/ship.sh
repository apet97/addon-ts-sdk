#!/bin/sh
# Usage: scripts/ship.sh
# Pushes HEAD to main (and to the current branch), never with force, then follows every CI run of that commit.
# Run it again on the same commit to follow a rerun: the push is then a no-op.
# Exit codes: 0 every run is green, 1 a run is not green, 2 nothing was pushed.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "ship: commit or revert the changed files first. Only HEAD is pushed." >&2
  exit 2
fi
git fetch --quiet origin || exit 2
if ! git merge-base --is-ancestor origin/main HEAD; then
  echo "ship: origin/main is not an ancestor of HEAD. Merge origin/main first. Do not force." >&2
  exit 2
fi
sha=$(git rev-parse HEAD)
branch=$(git branch --show-current)
if [ -n "$branch" ] && [ "$branch" != main ]; then
  git push origin HEAD:main "HEAD:$branch" || exit 2
else
  git push origin HEAD:main || exit 2
fi
if [ "$(git rev-parse origin/main)" != "$sha" ]; then
  echo "ship: origin/main is not at $sha after the push." >&2
  exit 2
fi

# One line per run of this commit on main. The commit can also have a run of another branch, for example a test of the
# same tree before the push: that run says nothing about main. Empty output means the request failed, so the caller
# asks again.
runs() {
  gh run list --commit "$sha" --limit 40 --json databaseId,status,conclusion,workflowName,headBranch \
    --jq "[.[] | select(.headBranch == \"main\")] | $1" 2>/dev/null
}
pause=${SHIP_POLL_SECONDS:-30}
tries=0
until [ "$(runs 'length')" -gt 0 ] 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -gt 20 ]; then
    echo "ship: pushed $sha, but GitHub lists no run for it." >&2
    exit 1
  fi
  sleep "$pause"
done
echo "ship: pushed $sha. Waiting for $(runs 'length') runs."
until [ "$(runs '[.[] | select(.status != "completed")] | length')" = 0 ]; do
  sleep "$pause"
done

# The scheduled checks run on their own days, so no run of this commit shows them. Name each one whose latest run is red.
# This commit did not cause it, so the exit code stays. A workflow that this commit no longer has is left out.
if scheduled=$(gh run list --branch main --event schedule --limit 40 \
  --json databaseId,status,conclusion,workflowName,createdAt --jq '[.[] | select(.status == "completed")]
    | group_by(.workflowName) | map(max_by(.createdAt)) | .[] | select(.conclusion != "success" and .conclusion != "skipped")
    | "\(.databaseId) \(.conclusion) \(.createdAt[0:10]) \(.workflowName)"' 2>/dev/null); then
  echo "$scheduled" | while read -r id result day name; do
    [ -n "$name" ] || continue
    { ls .github/workflows/*; grep -h '^name:' .github/workflows/*; } | grep -qF -- "$name" || continue
    echo "ship: the scheduled check $name ended with $result on $day, not because of this push. Read it: gh run view $id"
  done
else
  echo "ship: GitHub did not list the scheduled runs, so their state is unknown."
fi

bad=$(runs '.[] | select(.conclusion != "success" and .conclusion != "skipped") | .databaseId')
if [ -z "$bad" ]; then
  echo "ship: every run of $sha is green."
  exit 0
fi
for id in $bad; do
  gh run view "$id" --json workflowName,conclusion,jobs --jq \
    '"ship: \(.workflowName) run '"$id"' is \(.conclusion).", (.jobs[] | select(.conclusion != "success" and .conclusion != "skipped") | "  job \(.name): \(.conclusion); failed steps: \([.steps[] | select(.conclusion == "failure") | .name] | join(", "))")'
  # Four failures that do not come from the commit. Read the log before you trust the hint.
  git fetch --quiet origin
  if [ "$(gh run view "$id" --json conclusion --jq .conclusion)" = cancelled ] && [ "$(git rev-parse origin/main)" != "$sha" ]; then
    echo "  hint: a newer push to main replaced this run. Follow that commit: $(git rev-parse origin/main)"
  fi
  if [ "$(gh run view "$id" --json jobs --jq '[.jobs[] | select(.conclusion != "success" and .conclusion != "skipped" and (.steps | length) == 0)] | length')" != 0 ]; then
    echo "  hint: a job ran no step, so it got no runner. Rerun: gh run rerun $id --failed"
  fi
  if [ "$(gh run view "$id" --json jobs --jq '[.jobs[].steps[] | select(.conclusion == "failure" and (.name | test("Deploy to GitHub Pages")))] | length')" != 0 ]; then
    echo "  hint: a failed Pages deploy cannot be rerun (the rerun finds two artifacts). Start a fresh run: gh workflow run docs.yml --ref main"
  fi
  if gh run view "$id" --log-failed 2>/dev/null | grep -q "ETARGET"; then
    echo "  hint: npm answered ETARGET, so a dependency was published minutes ago. Rerun: gh run rerun $id --failed"
  fi
  echo "  log: gh run view $id --log-failed"
done
exit 1

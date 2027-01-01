#!/usr/bin/env bash
# Runs a repo's GitHub Actions workflow in local containers, without contacting GitHub Actions.
# No runner is registered and no token enters a container. The commit must already be on GitHub
# in a public repo; the workflow file can be a local, unpushed edit.
# Usage: run.sh OWNER/REPO COMMIT WORKFLOW.yml arm64|amd64 [OUTDIR]
#   arm64: gha-indie-worker's runner image in the `atto-ci` Lima VM, with its usual limits.
#   amd64: the official actions-runner image in Docker, emulated on Apple silicon. NOT YET PROVEN:
#          the only attempt so far was cut off by a full disk before any job finished.
set -euo pipefail
[ $# -ge 4 ] || { sed -n '2,9p' "$0" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
arch=$4
out=${5:-$(mktemp -d)}
mkdir -p "$out"
case $arch in
  arm64)
    image=indiebuild-runner:2.338.2-ready
    want=indiebuild-runner@sha256:6c241aa7944a536aaf0117ea7ecfb6e1973177330bd8976f11a819bc5f46b3cd
    engine=(limactl shell atto-ci -- nerdctl)
    [ "$("${engine[@]}" image inspect "$image" --format '{{index .RepoDigests 0}}')" = "$want" ] ||
      { echo 'Runner image digest differs from the admitted image.' >&2; exit 2; }
    opts=(--pull=never) ;;
  amd64)
    image=ghcr.io/actions/actions-runner:2.338.2
    engine=(docker)
    opts=(--platform linux/amd64) ;;
  *) echo 'arch must be arm64 or amd64' >&2; exit 2 ;;
esac
scripts=$(ruby "$here/workflow-to-script.rb" "$1" "$2" "$3" "$arch" "$out") || exit 2
[ -n "$scripts" ] || { echo "no $arch jobs" >&2; exit 2; }
# Containers write to this computer's disk, and a full disk takes Docker down with it.
# START_GB: free space needed to begin. STOP_GB: below this, our own containers are stopped.
START_GB=${LOCAL_CI_START_GB:-20}
STOP_GB=${LOCAL_CI_STOP_GB:-10}
JOBS=${LOCAL_CI_JOBS:-2}
free_gb() { df -Pk "$HOME" | awk 'NR==2 {print int($4 / 1048576)}'; }
need_space() {
  [ "$(free_gb)" -ge "$START_GB" ] || { echo "Only $(free_gb) GB free, need $START_GB. Not starting." >&2; exit 3; }
}
names=() pids=() failed=0
# A container may still be starting when this is called, so repeat until every client has exited.
stop_ours() {
  local i n p alive
  for i in 1 2 3 4 5 6 7 8 9 10; do
    for n in "${names[@]}"; do "${engine[@]}" rm -f "$n" >/dev/null 2>&1 </dev/null || true; done
    alive=0
    for p in "${pids[@]}"; do if kill -0 "$p" 2>/dev/null; then alive=1; fi; done
    [ $alive = 1 ] || return 0
    sleep 1
  done
  echo "Could not confirm these stopped: ${names[*]}" >&2
}
trap 'stop_ours; exit 130' INT TERM
finish_batch() {
  local p alive=1
  while [ $alive = 1 ]; do
    alive=0
    for p in "${pids[@]}"; do if kill -0 "$p" 2>/dev/null; then alive=1; fi; done
    if [ $alive = 1 ] && [ "$(free_gb)" -lt "$STOP_GB" ]; then
      echo "Under $STOP_GB GB free: stopping these jobs." >&2
      stop_ours
      exit 3
    fi
    sleep 1
  done
  for p in "${pids[@]}"; do wait "$p" || failed=1; done
  names=() pids=()
}
need_space
while IFS= read -r f; do
  name="local-ci-$(basename "$f" .sh)-$$"
  # /tmp is a real disk: the image's layered filesystem has no O_TMPFILE.
  "${engine[@]}" run "${opts[@]}" --rm -i --name "$name" --cpus=2 --memory=4g --pids-limit=1024 \
    -v /tmp "$image" /bin/bash -c \
    'cat > "$HOME/job.sh"; exec timeout 60m bash "$HOME/job.sh" </dev/null' < "$f" > "${f%.sh}.log" 2>&1 &
  names+=("$name") pids+=($!)
  if [ "${#pids[@]}" -ge "$JOBS" ]; then finish_batch; need_space; fi
done <<< "$scripts"
[ "${#pids[@]}" = 0 ] || finish_batch
while IFS= read -r f; do
  echo "== ${f%.sh}.log"
  grep -aE '^::(ENV|RESULT|SETUP|JOB)' "${f%.sh}.log" || tail -5 "${f%.sh}.log"
done <<< "$scripts"
exit $failed

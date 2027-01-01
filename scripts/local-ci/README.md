# Local CI

Runs a public repo's GitHub Actions workflow in local containers, without contacting GitHub Actions.

```sh
scripts/local-ci/run.sh atto-lang/atto-native-deps-abi.c <full commit SHA> path/to/test.yml arm64
```

Exit codes: 0 all jobs passed, 1 a job failed, 2 bad input or setup, 3 not enough disk space.

- `arm64` needs gha-indie-worker's `atto-ci` Lima VM and its admitted runner image.
- `amd64` uses Docker and has not completed a run yet.
- Only `ubuntu-*` runners and the checkout, setup-node and setup-java actions are supported. Other features stop with an error.
- Jobs run on Ubuntu 24.04, whatever Ubuntu version the workflow names.
- `gcc -m32` always fails on arm64, because ARM GCC has no such option.
- A local pass is not a GitHub check. It does not satisfy a required status.

It refuses to start with under 20 GB free and stops its own containers under 10 GB. Change these with `LOCAL_CI_START_GB` and `LOCAL_CI_STOP_GB`. It runs two jobs at a time (`LOCAL_CI_JOBS`).

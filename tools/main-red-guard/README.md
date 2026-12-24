# The main-red guard

A pull request's own `ci.yml` run skips what its change reaches nothing of:
the `e2e` shards where `tools/e2e-reach/` says so, and the Windows and macOS
`harness` legs where `.claude/scripts/harness-legs.py` says so. The push to
`main` runs both whole, so a pull request whose checks passed can still turn
`main` red, and the first to see it is `main-red`, after the merge. The guard
runs that difference once at merge time instead, on the pull request's merge
ref, and `/ship` step 6 lands only on its green.

```bash
cd tools/main-red-guard && py -3.12 -m unittest      # its suite
```

**Who starts it.** `.github/workflows/main-red-guard.yml` is started by
`workflow_dispatch` on `main`, with the pull request's number, the reviewed
head, a nonce its `run-name` ends with and an optional `since`, by the
harness's `.claude/scripts/main-red-guard.sh`, which `/ship` step 6 runs once.
It is not a required check, and no review round runs it.

**What it runs.** `guard.py` prints three outputs, which the workflow hands on:

| | |
|---|---|
| `e2e=true` | the pull request's run skipped the shards, and the merge changes a path |
| `harness=true` | that run skipped the off-Linux legs, and the merge changes a path |
| `causes=[...]` | each entry of `.github/main-red-guard/causes.json` whose `paths` prefix a changed path |

The two verdicts are asked on the merge ref as that run asked them: the e2e
decision as the base holds it, and the legs decision as the merge does. With
either true, the workflow calls `main`'s own `ci.yml` on the merge commit
with `ref`, `e2e` and `harness`. Called, `ci.yml` runs `e2e-reach` and `e2e`
on every call, the shards only where `e2e` is true, and the `harness` legs
only where `harness` is true, its Linux leg running no suite, since the pull
request's run ran it; `!inputs.ref` skips every other job, and `commits` and
`main-red` are skipped by their own event conditions. Each cause runs its
`run` line on its `os`. A merge changing nothing, or neither skipped and no
cause touched, passes at once.

**`since` narrows what runs, never whether a leg was skipped.** It is the
head the guard last passed on: only what the head changed after it counts, and
a `since` that is not in its history, as after a rebase, counts the whole
merge. The pull request's run decided over the whole merge, so its verdicts
stand.

**A cause** is one that turned `main` red more than once, which the Red main
tracker counts: an entry holds exactly `issue`, its issue's number; `paths`,
the path prefixes that reach it; `os`, one of `ubuntu-latest`,
`macos-latest` and `windows-latest`; and `run`, the bash line that checks it.
A file holding any other shape is refused whole, and the guard turns red.

**The base decides.** `guard.py` and `causes.json` are read as the merge's
first parent holds them, as the e2e decision is, so a pull request cannot edit
its own guard away, and a cause it adds runs once it lands; a base holding
neither runs the merge's `guard.py` and no cause. The legs decision is the
merge's, as the pull request's run read it, so it runs in a job of its own,
whose one verdict `guard.py` refuses unless `true` or `false`, and the drift
gate refuses an edit to that managed file. That job also pins the merge
commit, once it merges the reviewed head, and every later job checks out that
commit rather than the ref, which a push rebuilds. The workflow sets
`cache-mode: read`, which a called `ci.yml` cannot widen, so no job of the run
saves a cache of any kind: the run is `main`'s and a cache it saved would be
`main`'s too. `tools/cache-scope/README.md` owns that rule. A pull request whose head is not a branch of this repository is
refused before anything is checked out. What is left runs the pull request's
code in `main`'s scope on the word of whoever dispatched it, which takes write
access: under `/ship`, the reviewed head about to land, which `main`'s push
runs there once it does.

**The model.** `blueprint-harness`'s `main-red-guard.yml`,
`harness_sync/guard.py` and `causes.json` are the model; that one calls its
`ci.yml` whole, where this one calls only the legs skipped, since nearly every
pull request here skips one of the two.

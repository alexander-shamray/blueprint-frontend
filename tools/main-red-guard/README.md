# The main-red guard

A pull request's own `ci.yml` run skips what its change reaches nothing of:
the `e2e` shards where `tools/e2e-reach/` says so, and the Windows and macOS
`harness` legs where `.claude/scripts/harness-legs.py` says so. The push to
`main` skips neither for what the change reaches, so a pull request whose
checks passed can still turn `main` red, and the first to see it is
`main-red`, after the merge. The guard runs that difference once at merge time
instead, on the pull request's merge ref, and `/ship` step 6 lands only on its
green.

```bash
cd tools/main-red-guard && py -3.14 -m unittest      # its suite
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
on every call, the shards and the screenshots only where `e2e` is true, and the
`harness` legs only where `harness` is true, each skipping where `main` has already passed it
over the same files (`tools/harness-slices/README.md`), and its Linux leg
running no suite, since the pull request's run ran it; `!inputs.ref` skips
every other job, and `commits` and `main-red` are skipped by their own event
conditions. Each cause runs its `run` line on its `os`. A merge changing
nothing, or neither skipped and no cause touched, passes at once.

**`since` narrows what runs, never whether a leg was skipped.** It is the
head the guard last passed on: only what the head changed after it counts. A
`since` that is not in its history, as after a rebase, counts the whole merge,
and so does one that lacks a commit of `main` this run reads, since its pass
says nothing of the earlier commits beside that one, nor of a cause it listed.
The pull request's run decided over the whole merge, so its verdicts stand.

**A cause** is one that turned `main` red more than once, which the Red main
tracker counts: an entry holds exactly `issue`, its issue's number; `paths`,
the path prefixes that reach it; `os`, one of `ubuntu-latest`,
`macos-latest` and `windows-latest`; and `run`, the bash line that checks it.
A file holding any other shape is refused whole, and the guard turns red.

**A merge built on an older `main` asks for a rebase.** GitHub does not build
the merge ref again when `main` moves, while the run is `main`'s: its `ci.yml`
could ask an older merge for a script only the newer `main` holds. So where
the merge lacks the commit of `main` the run is of, `guard.py` refuses it if
the head no longer merges with that commit, if a skipped leg is to run and
`main` has since changed `ci.yml`, or if the merge touches a cause and `main`
has since changed `causes.json`, whose newer list is then the one read. The
refusal is an error in the `decide` job saying `rebase the branch onto main`,
which `main-red-guard.sh` reads as a rebase owed and not a red
(`docs/commands/ship.md`, *Step 6: the guard*). An older merge that lacks
neither is tested as it was built.

**The base decides.** `guard.py` is read as the run's own commit of `main`
holds it, `causes.json` as the merge's first parent does, or as that commit
does where the merge lacks it, and the e2e decision as the first parent does,
so a pull request cannot edit its own guard away, and a cause it adds runs once
it lands; a base holding no list runs no cause. The legs decision is
the merge's, as the pull request's run read it, so it runs in a job of its
own, whose one verdict `guard.py` refuses unless `true` or `false`, and the
drift gate refuses an edit to that managed file. That job also pins the merge
commit, once it merges the reviewed head, and every later job checks out that
commit rather than the ref, which a push rebuilds. The workflow sets
`cache-mode: read`, which a called `ci.yml` cannot widen, so no job of the run
saves a cache of any kind: the run is `main`'s and a cache it saved would be
`main`'s too. `tools/cache-scope/README.md` owns that rule. A pull request
whose head is not a branch of this repository is refused before anything is
checked out. What is left runs the pull request's code in `main`'s scope on
the word of whoever dispatched it, which takes write access: under `/ship`,
the reviewed head about to land, which `main`'s push runs there once it does.

**The model.** `blueprint-harness`'s `main-red-guard.yml`,
`harness_sync/guard.py` and `causes.json` are the model; that one calls its
`ci.yml` whole, where this one calls only the legs skipped, since nearly every
pull request here skips one of the two.

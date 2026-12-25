# The e2e shards

CI's `e2e-shard` jobs each run a part of the Playwright suite on a stack of
their own. Playwright's `--shard` divides by the count of tests, and one
accessibility walk takes longer than all the wire-drift checks together, so
its shards were 278 and 112 seconds of tests at the median (#979). This
divides the suite by the time each part took on `main`.

```bash
py -3.12 tools/e2e-shards/e2e_shards.py plan 1 2 <listing>   # shard 1 of 2's test list
cd tools/e2e-shards && py -3.12 -m unittest                  # its suite
```

| Command | Prints | Where it runs |
|---|---|---|
| `times` | each unit's seconds, from `main` | once, in `e2e-reach`, whose output every shard is handed |
| `plan <shard> <total> <listing>` | the shard's `--test-list` file | each shard, before its tests |
| `record <shard> <total> <listing> <report>` | the shard's own times | each shard, after its tests pass |

**A unit is one spec file in one project.** It is the least that
`--test-list` names without a test's title, which may hold the delimiter the
list is split on. The longest unit goes first, each to the shard with the
least time so far. A unit nobody has timed counts as the median of those
timed, and with no times at all the units divide by count.

**Every unit runs once.** Each shard computes the whole division from the same
listing and the same times and takes its own part, so the parts cannot overlap
or leave a unit out. That is why the times are read once and handed on: two
shards reading for themselves could read different runs. `record` then fails a
shard whose report is not its plan, test for test, since Playwright passes a
test list that matches nothing.

**The times are the median over the newest green runs on `main`**, as many as
`RUNS` says, not one run's: the runners' speed varies by more than the shards
may differ, and a slow runner's times would hand its units to the other shard
next time. A run counts only when each of its shards left an `e2e-times-<n>`
artifact, which a shard does after its tests pass, and only on a push. A
pull request's run and `main-red-guard.yml`'s, which tests a pull request's
code on `main`, read the times and leave none.

**The times are an aid, never a gate.** Where they cannot be read, the step
warns and the shards divide by count.

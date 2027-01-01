# The e2e decision

CI's `e2e-shard` jobs start the backend's Compose stack and run Playwright
against it, which takes minutes, and `e2e-screenshots` draws every page. A pull request that changes only the
harness, the documents or the native projects changes nothing those jobs
install, build, serve or run, so their run proves nothing about the change
(#750). Drift in the backend, which the wire-drift specs catch, shows on the
next run that tests, at the latest the push to `main`. This decides whether
the shards and the screenshots run, and `ci.yml`'s `e2e-reach` job runs it.

```bash
py -3.14 tools/e2e-reach/e2e_reach.py            # prints test=true or test=false
cd tools/e2e-reach && py -3.14 -m unittest       # its suite
```

**It is a list of what the job never reads, not of what it does.** A path
outside every entry tests, so a file added later, at the root or in a new
tree, is under test until somebody names it here; a list of what the job reads
would skip it silently, which is the failure `.harness/agent-rules.md`, *Hard
rules*, says recurs most. The cost of the direction is a run nobody needed,
never a skip nobody earned.

It prints `test=false` only when all of these hold, and `test=true` otherwise:

| | |
|---|---|
| the event is `pull_request` | a push to `main` always tests, so `main-red` judges every commit that lands |
| `HEAD` is a merge, and git answers | the pull request's merge commit, read against its first parent, so `main`'s own moves are not counted; a checkout with no second parent, or a git that fails, tests |
| the diff names at least one path | an empty diff is no evidence |
| every path, both sides of a move, is under `TREES` or is one of `FILES` | case is exact, so a near miss tests |
| no path is in `KEPT` | `.github/workflows/ci.yml` is the job's own definition, though `.github/` is listed |

**The suite holds the list to the job's reads.** Each listed entry skips alone
and tests beside a path outside it; and no quoted path in `package.json`,
`angular.json`, `tsconfig*.json`, `playwright.config.*` or `.npmrc`, and no
relative import in a spec under `e2e/`, falls under a listed tree. Adding a
tree the job reads to `TREES` fails it.

**A pull request is judged by its base's copy.** The job runs the script as
the merge commit's first parent holds it, as the `audit` job runs the
lockfile check, so a pull request that edits this decision cannot use the
edit to skip its own run. A base that holds no copy tests.

**The job still reports.** A workflow-level `paths` filter would leave the
required `e2e` check unreported, which blocks the merge, so the decision is
a job and the `e2e` check is the one that reads it:
`docs/client-architecture.md` §14 says how the check passes.

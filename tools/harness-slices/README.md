# The harness job's slices

CI's `harness` job runs the harness's own suite on three hosts, and the
Windows leg was the slowest job in the workflow, so a pull request waited as
long as it took: process start-up is what a Windows run spends its time on
(`docs/testing.md`). That leg now runs as several legs, each
`shard-harness-suite.py --slice <i>/<N>`: one part of the suite, cut by the
runner's recorded weights. The runner refuses a cut that drops or doubles a
test or leaves a part empty, but each leg sees only its own part, so it
cannot see a leg that is missing from the workflow. This suite reads the
workflow and holds the legs to what the runner cannot.

```bash
cd tools/harness-slices && py -3.14 -m unittest      # its suite
```

**The claim: the Windows legs are slices 1 to N of one N, with N above 1,
and Windows is the only host sliced.** A slice dropped from the list, or two
counts in it, passes every leg over tests no leg ran. Beside that it holds:

| | |
|---|---|
| the matrix is its `include` list alone | beside a base axis such as `os: [...]`, GitHub merges every Windows entry into the one Windows combination and the last `slice` wins, so one leg would run one slice and the rest none |
| a whole leg keeps its name | `harness (ubuntu-latest)` and `harness (macos-latest)` are required checks, matched by name, so the job's `name` expression adds a slice only to a sliced leg |
| each leg runs its own slice | the suite step passes `--slice` from the leg's matrix entry, and nothing on a whole leg |
| every slice asks the decision | each slice is a Windows leg, so it runs `harness-legs.py` and skips the suite only on its answer or on `main`'s proof of the leg, the next row (`docs/harness-boundaries.md`, *The harness legs decision*); under `main-red-guard.yml`'s call the guard's verdict stands in for its `test=`, and Linux, which asks nothing, runs the suite on every other event |
| a leg skips on a record only where `main` passed it | a push to `main` whose leg passed records its run in the Actions cache under the `key=` the decision prints, and a later push or guard's call that finds the record skips that leg and names the run in the job's summary (`docs/harness-boundaries.md`, *A leg already proved*); the key names the leg with its slice, a record that names no run is no proof, and every step of the proof may fail without failing the leg |
| `harness (windows-latest)` still reports | no slice carries that name, so the `harness-windows` job does: it needs the whole `harness` matrix, runs under `if: always()` but for `main-red-guard.yml`'s call, which reports no check, and passes only when that matrix passed |
| `main-red` reads it | a red Windows check on `main` files the issue as any other red job does |

**The required check is the aggregator, not a ruleset change.** The ruleset
in `blueprint-harness` stays as it is, and so does the list
`docs/harness-local.md` *Ship checks* gives. A job its own condition skips
passes a required check, which is why the aggregator runs on every outcome:
a cancelled or unstarted slice turns it red rather than vanishing. `needs`
reads the matrix as one result, so a red Linux or macOS leg turns the
Windows check red beside its own; that costs a second red, never a pass.
blueprint-harness's own `payload-suites` job is the shape this copies.

**It reads the text, not a YAML parser's view.** CI's Python has no YAML
library, and a gate that needs a `pip install` gets skipped, so it parses
the lines `ci.yml` writes, comments removed, and a reshaped matrix fails it
rather than slipping past. `ci.yml`'s `gate-suites-all` job runs it.

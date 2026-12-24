# The cache-scope gate

A run on `main` saves its caches in `main`'s scope, and every later run
restores from there: other pull requests' runs, and `main`'s own. A pull
request's own run saves only to its merge ref. So a workflow that checks out a
pull request's code and runs on `main` could leave that code a cache to
poison, and `main-red-guard.yml` is such a workflow by design
(`tools/main-red-guard/README.md`, *The base decides*).

```bash
cd tools/cache-scope && py -3.12 -m unittest      # its suite
py -3.12 tools/cache-scope/cache_scope.py         # the gate
```

**The claim: a workflow that can check out a commit its event does not name,
on any event but `pull_request`, sets `cache-mode: read` or `none` for the
whole workflow, and nothing it reaches sets another mode.** GitHub's
[`cache-mode`](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)
binds the run's cache access itself, so it covers npm's cache, Gradle's and an
action's own alike.

## What it reads

Every file under `.github/workflows/`, as text without its comment
lines; a command named in a trailing comment is read as one, and refused:

| | |
|---|---|
| a commit the event does not name | a `ref` or `repository` key holding an expression other than `github.sha`, `github.ref`, `github.ref_name` or the default branch; a `pull/` ref; `gh pr checkout`; a `git` fetch, pull or clone of a `pull/` ref on one line |
| an `inputs.` ref | foreign on `workflow_dispatch`, and otherwise the caller's to answer for, since no other event sets it |
| a called workflow | read through every local `uses:`, however deep, because a caller's explicit mode caps what it calls |
| the cap | a line at the workflow's level; one on a job alone is refused, since the next job would not have it |

It fails closed: a workflow whose `on` it cannot read is refused, a computed
`ref` is foreign whatever it computes, and a run that read no workflow fails.

## What it stands in for

`codeql.yml` filters out CodeQL's `actions/cache-poisoning/poisonable-step`.
That query judges a workflow by its trigger and reads no `cache-mode`, so it
reports each step the guard reaches, and each step added to one, however the
run is capped. A filter covers the whole repository, so this gate holds what
the query was there for. The suite holds the filter to that one query, and
CodeQL's other cache-poisoning queries still run.

## What it does not claim

- It does not see a commit a script fetches by an id it was handed, a
  checkout inside a local action or another repository's workflow, or an
  artifact of a pull request's run that a later run unpacks and executes.
- It does not judge what else such a run may do. Its token is the workflow's
  `permissions`, and who may start it is the guard's own check.
- It reads the text, not a YAML parser's view, as
  `tools/harness-slices/README.md` argues.

`actionlint`'s pinned version does not know the key, so
`.github/actionlint.yaml` ignores that one message; drop the file once the pin
moves to a version that does. `ci.yml`'s `gate-suites-all` job runs the suite
and the gate.

# Change locality — the operating contract

How an agent works this repository so that a fix or a small feature touches
its own slice and nothing shared, so that code is the source of trust, and so
that several agents can run at once, including inside one area, without
meeting in the same file.

This file does not replace the spec. Where a spec section and compiled code
with green tests disagree about a **fact**, the code is right, and
[`client-architecture.md`](client-architecture.md) §12 is where that is
recorded rather than argued twice. A document is amended when a **rule**
moved, never to restate a fact the code already owns.

## 1. Source of trust, in order

A lower layer cites a higher one by name. It never copies the value.

1. **Gates and tests.** Green means the claim they cover is true. Here that
   is `npm run lint`, the Vitest suite, the Playwright smoke, the `android`
   job's two-direction assertion of the emulator relaxations, and the
   `harness` job's run of the agent harness's whole suite on each runner
   that runs it. `client-architecture.md` §14 owns which
   jobs exist and what each runs; this list
   names what a green one means rather than restating them.
2. **Code.** Types, providers, guards, interceptors, environment files,
   route definitions, the ESLint boundary rules. A value a document needs
   lives in one named symbol; the document names the symbol.
3. **[`docs/client-architecture.md`](client-architecture.md)** — "The
   client's arguments". One numbered section per decision, each
   starting from a fact somebody else decided and ending at the file here
   that answers it. This is the repository's ADR trail: sections are
   superseded in place with the old claim kept, never silently rewritten.
4. **The design spec**, `docs/superpowers/plans/`'s companion at
   [`docs/superpowers/specs/2026-09-10-blueprint-frontend-design.md`](superpowers/specs/2026-09-10-blueprint-frontend-design.md)
   — §1–§11, the rule and the reason. **It is outranked by item 3 of this
   list — `client-architecture.md` — wherever that document's §12 says so**,
   and §12 exists precisely because
   execution found several of the spec's claims untrue. Read §12 before
   citing a spec section as settled.
5. **Git.** The commit body argues the change, the PR body is the house form,
   `git log` and `gh pr list` are the index. This is the change record.
6. **`CLAUDE.md`** and the files it points at. How to act here. Nothing that
   moves when a PR lands.

**`docs/superpowers/plans/` is a delivery record, not a specification.** Tasks
0–20 are complete; the plan states what was built and in what order, and it is
cited for a task's title and its order, never as the current truth about the
code. Do not edit it to match what the code became — that is §12's job.

## 2. The rule

**Every fact has exactly one owner, and every other mention cites the owner.**
A document may say "the rate-limit window is `rate-limit.ts`'s, keyed per
route (`client-architecture.md` §10)". It may not say "sixty seconds" unless
it is the file that defines sixty seconds.

So a change to a fact is one edit plus a search for the **symbol**, not a
search for the value across the corpus. The obligation to reconcile every
restatement is withdrawn. If you meet a stale restatement while doing
something else, leave it: removing restatements is its own change, and fixing
one in passing widens your touch set for no gain.

Never write, in any document:

- a number of tests, specs, components, routes or lines;
- a package version outside `package.json` and `package-lock.json`, except
  in the spec's §11 and the plan's *Versions* table, where the version
  itself is the decision, as Class E says;
- a timeout, retry count, port, TTL, window or bundle budget as a raw
  integer in a second place — the budgets live in `angular.json`, the
  windows in `src/app/core/errors/`, and a document names the symbol;
- "since PR-NN", "this used to say", or the history of how a rule was
  corrected. `client-architecture.md` is the history.

A measurement is not a restatement. A commit body, a PR body or an issue may
state a count or a value **as of a named date or commit**, because a record of
what was true when it was taken is not a claim that it is true now, and
nothing has to keep it current. `client-architecture.md`'s own header does
exactly this — it names the backend commit it was checked against. The
prohibition is on a document stating a fact in the present tense in a second
place.

## 3. Change classes

Name the class and the touch set before editing. Do not grow the set "just in
case". Until the pull request opens, a file the work turns out to need is one
of two things: inside the class's tree set, in which case it is **added to the
row with its reason beside it** — a review found it, a test needed it — and
the widening is on the record rather than rewritten out; or outside the
class's tree set, in which case the class is wrong, so change the class, not
the set. **Once the pull request is open the class is final**, and whether the
touch set row may still grow, and for what, is `.claude/commands/pr.md`'s,
*The class and the touch set*: a file outside what that admits, a review
finding's fix included, is answered by a narrower diff, or the fix is filed
rather than made. A widened token's reason goes in
parentheses after a backticked token, as `/pr` writes it,
`` `docs/x.md` (added: why) ``, and `pr-locality.sh` refuses one anywhere else
or holding a backtick or a nested parenthesis
([`harness-boundaries.md`](harness-boundaries.md), *Pull request reads and the
locality verdict*). A change that genuinely needs two classes names both —
`C+E` for a rule that brings a package, `A+D` for a feature change whose native
config moved — and its touch set is the union.

**The tree set each class may reach is
[`.github/locality-gate/classes.yml`](../.github/locality-gate/classes.yml)'s**,
held once in the grammar the backend's locality gate reads; the table below
states each class's rule in words and cites that file for the paths.
**There is no locality gate in CI here, and that is a gap rather than a
decision.** The backend carries `.github/locality-gate/`, which reads that
file and fails a PR on a path outside either set. Nothing here does. What
stands instead is `bash .claude/scripts/pr-locality.sh <n>`, which
`/review-branch` and `/ship` run against an open PR and which prints one
verdict per changed path: `outside-class` where no row can admit it — the
class map does not, or the path is the owner's or one the tree ignores —
`outside` where the Touch set row does not, and `inside` otherwise
([`harness-boundaries.md`](harness-boundaries.md), *Pull request reads and the
locality verdict*, says when each prints). An `outside-class` line is answered
only by a narrower diff or by filing the fix, since the class is final and no
row can admit the path; an `outside` line as the paragraph above says. It is a
check somebody runs, not one that runs itself. Porting the gate is a follow-up
worth having. The map is deliberately coarse: it says what a class may reach in
this repository, not "one feature slice" or "one core area", which is a
property of the change, so the PR body's `| Touch set |` row is the sharper
check.

| Class | Examples | May touch | Never touches |
|---|---|---|---|
| **A — local** | fix a page's rendering, tighten a spec, add a form field the wire type already has, correct a label | one feature slice, `src/app/features/<name>/**`, and its `.spec.ts` files; the one `e2e/` step if the flow's visible steps changed | any other feature — the ESLint boundary refuses the import, and a change that wants one is not this class; `src/app/core/**`; any document; `CLAUDE.md`; the harness |
| **B — shared mechanism** | change the error mapper, the rate-limit window, the auth interceptor, the cart store's persistence, a `shared/` component | one area under `src/app/core/<area>/**` or `src/app/shared/**`, and its specs; the *one* feature spec that proves the wiring; `src/app/core/boundaries.spec.ts` when the import rules themselves moved; the one `client-architecture.md` paragraph that states the rule; under `public/**`, `silent-refresh.html` when the auth mechanism is the area, since it is that mechanism's other half (`WebAuthStrategy.silentRefreshRedirectUri`) | every section that *mentions* the mechanism; two core areas in one PR; the spec; the plan |
| **C — a rule moved** | a guard must refuse where it admitted; a 409 gains a third meaning; the client may now compute something it could not | code and specs; `e2e/wire-drift.ts`, whose `CHECKED` table names the schema each wire type is held to, so a type and its drift row move together as a `.spec.ts` moves with its file; one new or superseded `client-architecture.md` section; the single spec section that section amends; Class E's set beside it, as `C+E`, when the rule brings a package | every historical paragraph describing the old rule — the new section is the correction and the spec points at it; the plan; `CLAUDE.md` |
| **D — docs or harness** | a new `/command`, a style pass, a CI job, a native manifest change, this contract | only the documents, `.claude/**`, `.harness/**`, `.github/**`, `.vscode/**`, `android/**`, `ios/**`, `public/**`, `e2e/**`, `projects/**` or `tools/**` tree the issue names, `CLAUDE.md`, and the repository's own configuration files at the root — or, when no issue was filed, the paths the touch-set row declares | inventories "while we are here"; application code |
| **E — dependency graph** | add a package, raise a pin, add a path alias | `package.json` and `package-lock.json` together for a change the manifest states — the pin exact; `package-lock.json` alone for a transitive resolution inside every parent's range; `angular.json` and `tsconfig.json` when a path alias or a budget moved; the spec's §11 and the plan's *Versions* table, where the version is the decision | the sections that use the package |

Notes that decide the edge cases:

- **Crossing two features in one PR is not Class A and it is not Class B
  either** — it is the import boundary telling you the shared part belongs in
  `core/`. `eslint.config.js` refuses the import and
  `src/app/core/boundaries.spec.ts` is the precise check; read that file's
  comment before deciding the rule is wrong.
- **`src/app/app.routes.ts`, `src/app/app.config.ts` and
  `src/app/tabs/tabs.page.ts` are the composition roots**, and a Class A
  change that has to edit one has outgrown its class. Adding a route for a
  new feature is Class B for the routing surface.
- **A `.spec.ts` is not a separate slice.** It belongs to the file it covers
  and moves with it, in the same PR (§6).
- **`capacitor.config.ts` is native configuration and web configuration at
  once**, which is why it is a repo-wide mutex below. A change to it plus a
  feature change is `A+D`, never Class A with a quiet extra file.
- **A dependency change the manifest states moves `package.json` and
  `package-lock.json` together or not at all.** For a package added or a pin
  moved, one file without the other is the drift `npm ci` fails on, and it
  fails in CI rather than locally. A transitive resolution that stays inside
  every parent's range, or inside the override that replaces one, is not such
  a change: it moves `package-lock.json` alone.
- **A script or a build configuration added or renamed in `package.json` or
  `angular.json`, or a compiler option in `tsconfig.json`, with no pin or path
  alias moved and no lockfile change, is a root configuration edit**, which
  Class D admits, so the class map lists the three files under `D` as well as
  `E`. A rule that moves with one is `C+D`, never
  a third letter: `pr-locality.sh` admits at most two letters, or `A+D+E`.
  A pin, a path alias or a budget is still Class E's.
- **`android/` and `ios/` are committed, not generated here.** CI compiles the
  same manifest a developer edits (`ci.yml`'s `android` job says so in as many
  words), so a regenerated project is a diff somebody has to read, not a
  refresh.

## 4. Parallel work

### Partitions

One worktree and one branch per agent, via `/branch`. Safe to run at once:

| Agent owns | Notes |
|---|---|
| one slice under `src/app/features/**` and its specs | one directory each under `features/`; the tree is the inventory |
| one area under `src/app/core/**` and its specs | never two agents on `core/errors` or `core/auth` at once |
| `src/app/shared/**` | one agent only; every feature imports it |
| one of `.github/**`, `android/**`, `ios/**`, or one document under `docs/` | one document per agent, but for the shared documents below |
| `.claude/**` | one agent only: `ship.md` is one file |

**A shared document is no agent's.** `.harness/config.json` names them under
`shared_documents`, and `docs/commands/dispatch.md` *Shared documents* says how
two groups amend one at once. What earns a document its place is that changes
add to it. `client-architecture.md` qualifies although some changes edit a
paragraph in place: a decision is a new section, and an old one is superseded
with its claim kept (§6), so most changes only insert. `FEATURES.md` is a
list with an entry per capability. A document whose changes mostly edit the
paragraphs already there, as `testing.md`'s do, stays one agent's.

### Two agents inside one area

Safe when neither needs the same mutex. The mutexes are:

- `src/app/app.config.ts` — the provider composition root;
- `src/app/app.routes.ts` and `src/app/tabs/tabs.page.ts` — the routing surface;
- `src/app/core/config/environment*.ts` — one agent per environment change;
- `src/app/core/api/types.ts` — the wire types every client reads;
- `src/vitest-setup.ts` and `e2e/smoke.spec.ts`.

A new component, service or guard needs none of those five. Say in the issue —
or in the touch-set row, when there is no issue — which mutex a task needs. Do
not start a second agent on the same one.

### Repo-wide mutex surfaces

Edited by one agent at a time, and named in the issue — or in the touch-set
row, when there is no issue — when a task needs one:

```
package.json                    package-lock.json
angular.json                    tsconfig.json / tsconfig.app.json / tsconfig.spec.json
eslint.config.js                .prettierrc                    .editorconfig
capacitor.config.ts             .github/workflows/ci.yml
src/app/core/api/types.ts       src/app/app.config.ts
```

`capacitor.config.ts` is on that list for a reason worth stating: it is the
one file that decides what `cap sync` writes into `android/` and `ios/`, both
of which are committed. Two agents editing it produce a conflict in three
trees rather than one.

## 5. The procedure

What an agent does instead of touring the corpus:

1. Read the issue. Name the class and the touch set before the first edit —
   in the issue, or in the first commit's body when there is none — and copy
   them into the PR body's `| Class |` and `| Touch set |` rows when `/pr`
   opens it, with any file added mid-work and its reason (§3). Nothing in CI
   reads that pair; `pr-locality.sh` is what does, when somebody runs it.
2. Search **code** for the symbol: `rg` over `src/` and `e2e/`.
3. Open the owning `client-architecture.md` section only for Class B or C,
   and only the paragraph that states the rule. Open the spec only to cite
   it, and read §12 first in case execution already overrode it.
4. Write the test first, then the change.
5. Run the smallest gate that can fail for this class:
   `bash .claude/scripts/npm-checks.sh fast` for anything under `src/`,
   `all` before the PR opens. [`testing.md`](testing.md) has the rest,
   including what the Playwright suite needs that a laptop does not have.
6. After a change to `capacitor.config.ts`, `android/**` or `ios/**`, say
   plainly that the `android` job is the check and that it runs in CI — lint,
   the unit suite and the web build cover none of it.
7. Commit with `/commit`; the body argues the change and, when the change
   closes an issue, carries a bare `Closes #n` line. Open the PR with `/pr`.
8. In the review, a finding that asks for a restated count, a
   "since PR-NN" sentence, or a corpus-wide rename of something whose owner
   site is already correct is answered by citing this file, not by editing.
9. Stop. Do not open `CLAUDE.md` looking for a sentence that still names the
   old type.

## 6. What still applies

Locality waives one rule: that every mention of a fact must be rewritten in
the same PR. It waives nothing else. In particular:

- specs ship in the same PR as the code they cover;
- exact pins in `package.json`, with `package-lock.json` in the same commit;
- the import boundaries: a feature never imports another feature, and `core`
  knows nothing about screens (spec §3), enforced by `eslint.config.js` and
  proved by `src/app/core/boundaries.spec.ts`;
- the dialect in [`style-guide.md`](style-guide.md): British prose, identifiers keep their real spelling, one line
  width for prose and code;
- `client-architecture.md` sections superseded with the old claim kept, never
  rewritten;
- `main` stays green, and a red `main` is reverted first and fixed forward
  second, as `docs/harness/working-rules.md` *CI* says. A pull request is
  not tested against the newest `main` before it lands, so two that pass
  apart can fail together, and a push to `main` is where that shows.
  `ci.yml` runs every job on that push but `commits`, and `gates.yml`
  none: both judge a pull request's own commits, their trailers and that
  each one builds. A replay onto a newer
  `main` can leave an intermediate commit that no longer builds, which costs
  `git bisect` that commit's whole range (`ci.yml`'s comment on `commits`)
  but is not a red `main`, because `web` builds the head. The gap is
  accepted: building each commit on the push could only fault history the
  ruleset forbids rewriting, so it would report what nobody can fix, and
  `git bisect skip` steps over the commit it would have named.
  When a job on a push to `main` fails, times out or finds no runner,
  `main-red-rerun.yml` reruns the run's failed jobs once and comments them on
  the *Flaky tests tracker*; when the second attempt is red too, `ci.yml`'s
  `main-red` job opens an issue titled `main is red: ci`, or comments on the
  open one, as `main-red-rerun.yml` itself does for a rerun that never started,
  so a red run nobody watched still reaches the repository's watchers and every
  `gh issue list`. Each filing, not a comment on an open one, runs
  `.github/main-red/record.sh`, which records it on the open *Red main
  tracker*; a comment runs it with `--beside`, which records nothing and says
  on the open issue which jobs no runner took. The issue is closed on its
  cause once `main` is green, as `docs/harness/working-rules.md` *CI* says: a
  pull request closing it carries a `| Cause |` row, and a close by hand a
  `Cause:` line in its closing comment.
  `/ship` step 6 runs `main-red-guard.yml` once on a pull request's merge ref
  before it lands, for the legs `main`'s push runs that its own run skipped and
  each recurring cause it touches, as `tools/main-red-guard/README.md` says;
- every commit carries `PR: #<n>`, as `docs/harness/working-rules.md`
  *Commits* says, and every intermediate commit lints and builds as its pull
  request carried it: the `commits` job lints and builds each commit but the
  head, which `web` covers, so `git bisect` meets only commits that build,
  short of a replay that changed one (above);
- a Dependabot pull request (`.github/dependabot.yml`) is the exception
  `docs/harness/working-rules.md` *Pull requests* names: the commit gate
  stands down only where Dependabot's address is every commit's author and
  GitHub's (`noreply@github.com`) its committer, the other jobs in `ci.yml`
  run on it as on any pull request, and it lands as the section says. **Rebase a
  Dependabot branch with `@dependabot rebase`, not locally**: a local rebase
  or amend keeps Dependabot as the author but makes you the committer, so
  the gate runs, and so it does for a commit anyone else pushes, which then
  needs the trailer like any other. A merge commit from *Update branch* is
  refused whatever it carries, so it is dropped with `@dependabot recreate`,
  which drops the other kind too. A commit that only claims both addresses
  is a deliberate bypass, which branch protection and the owner's review
  bound, not this check (blueprint-admin#400);
- when a change closes an issue, `Closes #n` as a bare line, not only inside
  a table cell;
- a kind label and a severity label on every issue;
- no real credentials, in a sample or in source; the local-development
  defaults the spec names are the one stated exception;
- the harness boundaries in [`harness-boundaries.md`](harness-boundaries.md)
  before touching anything under `.claude/`: its index names the section a
  change needs.

### The working rules

The working rules every repository on the harness shares are
`.harness/agent-rules.md`'s, imported by `CLAUDE.md`, uncommitted work and
the task list's moments among them, and their detail is
[`docs/harness/working-rules.md`](harness/working-rules.md)'s: commit
messages and `Closes #n`, the trailer, branch updates, a red `main`, the
Dependabot exception, review threads and managed files. Beside them, what
only this repository has:

- **Read before you edit**: the claim you are about to change is usually
  stated more than once. `app.config.ts` and `app.routes.ts` are the
  composition roots, and a Class A change that has to edit one has outgrown
  its class.
- **The issue vocabulary is `docs/harness/working-rules.md`'s**, *Issues and
  the task list*: the kinds, the severities and the areas. The issue form
  under `.github/ISSUE_TEMPLATE/` offers it, and `.github/issue-form-gate/`
  holds the form to that file. A severity in the body and the label both have
  to say it: the helpers' `## Severity`, or the form's dropdown, whose answer
  the triager copies onto the label because an answer cannot attach one. The
  form offers `documentation` as an area too, so a finding in a document can
  pick both; either answer names the one label.
- **Auto-merge only while the ruleset requires checks.** The landing is the
  rebase `docs/harness/working-rules.md` *Commits* names. GitHub's
  auto-merge waits only for the checks the ruleset requires, and with none
  required it merges at once, red or not. So a pull request merged by hand
  gets auto-merge when its review is done only while the ruleset requires
  checks, and `/ship` never uses it: its step 6 waits for every check itself
  and merges directly.
- **The task list is `.todo/blueprint-frontend.md` in the main checkout's
  parent directory: outside every checkout, local, never committed**, the
  path `.harness/config.json` names under `task_list`. It is for the user.
  Where it lives, its shape, which section holds a row, and how a row is
  written are the harness's, not this section's: where it lives is
  `.harness/agent-rules.md`'s, *Working in a target*, and the rest is
  `docs/harness/task-list.md`'s, *The shape*, *Where a row sits* and *The
  events and their calls*. This section owns why it lives outside the
  checkout, and the `TODO.md` link below.
  It lives outside the checkout because Claude Code's isolation refuses a
  session moved into `.claude/worktrees/` with `EnterWorktree` every path
  in the main checkout outside that worktree — *"Edit the worktree copy of
  this file instead of the shared-checkout path"* — and admits one that no
  checkout contains (blueprint-frontend#362). `guard-edit-target.py`
  admits a path outside every checkout unless one of its own rules refuses
  it, and none refuses the task list (`harness-boundaries.md`, *The
  edit-target guard*). The permission check still sees a path outside the
  project: under `acceptEdits` the write prompts unless the user's own
  settings list the directory under `additionalDirectories`, and auto mode
  wrote it unprompted when blueprint-backend#1590 measured the rule. The
  main checkout's root may hold `TODO.md`, gitignored, as a link to the
  file for the user's editor; no session writes the file through the link,
  which the same guard refuses because the target resolves out of the
  checkout.
- **A bare `#NN` inside a managed file is not an issue here**: it names one
  in `blueprint-backend`, where most of that machinery was built, or in
  `blueprint-harness`. `CLAUDE.md` repeats this, because it reaches every
  session before this file is opened; this section owns it.

## 7. Checklist

```
[ ] Class named (A/B/C/D/E) in the PR body
[ ] Touch set listed there; nothing outside it is edited
[ ] Symbol searched in src/ and e2e/, not the value in docs/
[ ] client-architecture.md paragraph opened only for Class B or C, and §12
    read before citing a spec section
[ ] Test written first; npm-checks.sh fast green, and all before the PR
[ ] A native change names the android job as its check, and says it runs in CI
[ ] A client-architecture.md section appended or superseded only if a rule
    moved; nothing in it rewritten
[ ] No present-tense count, version or raw value written outside its owner;
    no "since PR-NN"
[ ] The spec, the plan, style-guide.md, testing.md and CLAUDE.md untouched
    unless the class names one
[ ] Mutex surfaces this PR needs are named in the issue, or in the touch-set
    row when there is none
```

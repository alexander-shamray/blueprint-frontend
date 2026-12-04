# Token usage — the measurements

[`token-plan.md`](token-plan.md) is the plan these figures serve; the report is
[`tools/token-usage/`](../tools/token-usage/README.md). **Every figure here is
a record of the day it was taken**, against the commit it names, and nothing in
this file is kept current: a later measurement is a new section under the
last, never an edit to an earlier one.

Columns are the report's own. `mean_context` is what one API call sent on
average (fresh input, cache writes and cache reads together), the context a
turn re-sends. `input_equivalent` prices the input side as uncached input
(writes at 1.25× or 2×, reads at 0.1×), so it is the one number that compares
two rows. `woken_equivalent` is the part of it spent after a wake, before the
next typed prompt. **A total's `contexts` is a count of distinct contexts**,
so it is not the sum of the rows above it: a prompt and the subagents it
started are one context in the total and one in each of their rows.

## 2026-10-19 — the baseline, the owner's machine

**Taken against `main` at `77951c9`**, with 119 transcript directories read:
this checkout's, and every worktree and `claude -p` run beside it. The first
response counted is 2026-09-19.

### All history, 2026-09-19 to 2026-10-19

| | |
|---|---|
| Contexts | 1,243 |
| Calls | 18,204 |
| `mean_context` | 173,544 |
| `cache_write` | 78.5 M |
| `cache_read` | 3,080.6 M |
| `output` | 9.6 M |
| `input_equivalent` | 434.3 M |
| `woken_equivalent` | 226.2 M (52 % of `input_equivalent`) |

### The last week, 2026-10-12 to 2026-10-19

| | |
|---|---|
| Contexts | 687 |
| Calls | 8,896 |
| `mean_context` | 180,314 |
| `input_equivalent` | 212.2 M |
| `woken_equivalent` | 95.0 M (45 % of `input_equivalent`) |

### Who spent it, all history

The six rows that matter, by `input_equivalent`. **A command owns everything
until the next prompt a person types**, so `(no command)` is the work a
session did that no slash command started: most of it is a session continuing
after a compaction or a resume.

| Row | Contexts | Calls | `mean_context` | `input_equivalent` |
|---|---|---|---|---|
| `(no command)`, `main` | 567 | 4,567 | 215,751 | 126.0 M |
| `/ship`, `main` | 46 | 4,028 | 223,618 | 108.8 M |
| `skill:ship`, `main` | 21 | 1,571 | 289,304 | 51.9 M |
| `/ship`, `branch-reviewer` | 96 | 1,294 | 86,619 | 19.8 M |
| `quality-sets:sweep`, `bug-auditor` | 100 | 744 | 64,851 | 19.1 M |
| `skill:commit`, `main` | 7 | 469 | 266,393 | 13.6 M |

**`main` carries the cost.** Its rows are 73 % of `input_equivalent`, and a
`main` call re-sends 215 k to 289 k tokens where a reviewer's re-sends 59 k to
87 k. What a session keeps resident is therefore the lever, and the
subagents are not.

The `quality-sets:*` rows are runs of blueprint-backend's runner reading this
repository's transcripts directory; the runner is not ported here
(`token-plan.md`, *Owed*).

### What tool results put into main sessions, since 2026-10-12

A result stays in the context for every later turn, so characters here are
the best predictor of `mean_context`. Tokens are a quarter of the characters.

| Command | Tool | Results | Characters | About tokens |
|---|---|---|---|---|
| `quality-sets:sweep` | `Read` | 1,176 | 8.13 M | 2.03 M |
| `(no command)` | `Read` | 642 | 3.87 M | 0.97 M |
| `/ship` | `Bash` | 2,302 | 3.69 M | 0.92 M |
| `/ship` | `Read` | 261 | 1.38 M | 0.35 M |
| `(no command)` | `Bash` | 950 | 0.88 M | 0.22 M |
| `(no command)` | `Grep` | 498 | 0.80 M | 0.20 M |

**A `/ship` run's shell results are the largest thing it keeps** that it did
not choose to read: 2,302 results averaging 1.6 k characters. They are the
checks' output, `git` reads and the helpers' reports.

### One named `/ship` session

The session that ran the harness groups through `/ship` with the reviewer in
house (id `918fe0f0-921a-47f2-a859-b6a7574ddcfc`), measured on 2026-10-19
part-way through, at 653 calls. A session spans compactions and resumes, so
this is one named run's cost and not a per-pull-request one.

| Row | Contexts | Calls | `mean_context` | `input_equivalent` |
|---|---|---|---|---|
| `(no command)`, `main` | 10 | 437 | 368,243 | 17.6 M |
| `skill:ship`, `main` | 2 | 108 | 154,400 | 2.0 M |
| `(no command)`, `branch-reviewer` | 17 | 90 | 46,230 | 1.2 M |
| `skill:ship`, `branch-reviewer` | 3 | 12 | 27,760 | 0.1 M |
| `skill:pr`, `main` | 1 | 6 | 182,874 | 0.1 M |
| Total | 30 | 653 | 280,534 | 21.1 M |

**`mean_context` of 368 k on a session's own turns** is what a long session
re-sends after compactions and worktree switches. A reviewer round
costs a 46 k context, about an eighth of a `main` turn: the in-house review
is not where this session's tokens went.

### What is resident, by size

Bytes over four is close for prose and code.

| | Bytes | About tokens |
|---|---|---|
| `docs/harness-boundaries.md` | 164,060 | 41 k |
| `.claude/commands/ship.md` | 33,847 | 8.5 k |
| `.claude/commands/bug-sweep.md` | 18,983 | 4.7 k |
| `CLAUDE.md` | 17,316 | 4.3 k |
| `.claude/commands/security-sweep.md` | 13,438 | 3.4 k |
| `.claude/commands/pr.md` | 12,830 | 3.2 k |
| `.claude/commands/review-branch.md` | 10,791 | 2.7 k |

**`CLAUDE.md` is in every turn of every session**, and the commands above it
are in every turn from the moment they load. `harness-boundaries.md` is read
whole on the strength of one sentence in `CLAUDE.md`, which is the largest
single cost the table shows.

## What this baseline cannot say

- **The quality bar.** Steps that cut text must hold recall against issues
  earlier sweeps filed and findings earlier review rounds raised. The sets are
  owed (`token-plan.md`, *Owed*), so a step here is measured on tokens and
  argued on recall until they exist.
- **Whether a cut worked.** One machine and one owner's habits make a single
  week noisy; a step's evidence is its row against these, over a window of the
  same length.

## 2026-10-20 — step 3, what is resident now

**Taken against `main` at `7c5839b` plus this change.** Only sizes, because a
step's effect on `mean_context` needs a window of sessions run after it
merges; that comparison is the next section of this file, not this one.
Bytes over four.

| | Before | After |
|---|---|---|
| `CLAUDE.md`, in every turn of every session | 17,316 bytes, 4.3 k tokens | 10,755 bytes, 2.7 k tokens |
| What a session reads to touch `.claude/` | 164,060 bytes, 41 k tokens | the section its index names, 0.3 k to 6.8 k tokens |

`harness-boundaries.md` gained sixteen headings and an index and lost no
paragraph, so the whole file is about 3 k bytes larger. The saving is that
`CLAUDE.md` no longer sends every session to read it whole, and that a session
that does need it can read one section.

**The target for `CLAUDE.md` was under 2 k tokens and it is 2.7 k.** What is
left is the owner table, the tree and the style rules that have to be true
before any other file is opened. The target stands, and whether to cut those
further or to withdraw it is for the next measurement to say.

## 2026-10-20 — step 2, what the briefing rules cost

**Taken against `main` at `80c4301` plus this change.** Step 2 moves rules
into `CLAUDE.md` that were in the owner's user-level memory, so it is the one
step that makes the file larger: 10,755 bytes become 12,497, 2.7 k tokens
become 3.1 k, which is every turn of every session. **The target for
`CLAUDE.md` stays under 2 k tokens, and this step moves away from it.** What it
buys is not a size. Only one of its rules meets a cost the baseline measured:
a wait's re-sent context is the `woken_equivalent` share, 52 % of all
history. The baseline found the subagents and the in-house review are *not*
where the spend is, so the briefing and review-round rules are there so every
session does the same thing, and no saving is claimed for them. Whether the
wake share moved is the next window's to show, not this section's.

## 2026-11-12 — steps 7 and 7d, the days since the harness brought them

**Taken against `main` at `d2b37ec`**, with 90 transcript directories read,
over the responses from 2026-11-08, the day the shared harness's first sync
(#382) brought both steps' rules here, to 2026-11-12. That is four days
against the baseline's month, so it says which way each exit points and
settles none of them. `token-plan.md`, *Steps 7 and 7d*, says where each
part lives.

| | |
|---|---|
| Contexts | 232 |
| Calls | 2,895 |
| `mean_context` | 114,036 |
| `input_equivalent` | 55,882,497 |
| `woken_equivalent` | 23,716,690, 42 % |

**Step 7.**

- **A `/ship` session's own turns send 135,579 a call**, against the
  baseline's 223,618 and a target a fifth lower: it passes. A `/ship` loaded
  through the `Skill` tool rather than typed sends 218,910 over four
  sessions, and is not the row the target names.
- **The wake share is 42 %**, against 52 % over the baseline's history and an
  exit under 40 %: it fails, and the exit stays.
- **Every plan dated since the planning rule is within its limit**: CI's
  plan-size gate holds it on every pull request, and no plan was added in
  the window.
- **`/validate-blueprint` has no subject here**: this repository has no such
  command, so its part of the step's exit reads nothing.

**Step 7d**, from `--models`.

- **Every `branch-reviewer` round ran on Opus**, 65 contexts, the profile's
  pin; so did the 21 `bug-auditor` contexts of a sweep's fan-out.
- **A sweep's re-verification ran on Sonnet**: 89 `bug-auditor` contexts at
  22,257 a call, the spawn's `model` overriding the profile, which is the
  row the table marks as already so.
- **No `Explore` or `general-purpose` agent ran in the window**, so the rows
  that move a search to a cheaper model have nothing to show yet.
- **Whether the input equivalent priced per model fell** is not read here:
  four days of sweeps and rounds are no span to price against the baseline's
  month. That half of the exit, and the rows the backend still holds behind
  the gates of blueprint-backend#845, wait on blueprint-backend#857.

## 2026-12-04 — steps 7 and 7d, three weeks on

**Taken against `main` at `e6e580d`**, with 79 transcript directories read,
over the responses from 2026-11-13, the day after the last section, to
2026-12-04: three weeks, against that section's four days, which it said
settle no exit. It is the longer span of the wake share #370 asked for, and
the first with blueprint-backend#857 closed, so step 7d's table is the
settled one.

| | |
|---|---|
| Contexts | 559 |
| Calls | 9,586 |
| `mean_context` | 110,695 |
| `input_equivalent` | 163,226,555 |
| `woken_equivalent` | 67,160,626, 41 % |

**Step 7.**

- **A `/ship` session's own turns send 118,456 a call** over 98 sessions,
  against the baseline's 223,618 and a target a fifth lower: it passes
  again, and by more than over the four days.
- **The wake share is 41 %**, against 42 % over the four days and an exit
  under 40 %: it fails, and the exit stays. `/dispatch`'s own sessions
  carry 13,049,819 of the woken total, 81 % of their spend, since a
  dispatcher's work is waiting on its executors; without them the share is
  37 %. That is a reading of where the miss sits, not a narrower exit.
- **No plan was added in the window**, and CI's plan-size gate holds the
  limit on every pull request.
- **`/validate-blueprint` still has no subject here.**

**Step 7d**, from `--models`.

- **Every `branch-reviewer` round ran on Opus**, 136 contexts, and so did
  the sweeps' fan-out: 64 `bug-auditor` and 28 `security-auditor`
  contexts. None ran on anything else while 54 of the 98 `/ship` sessions
  ran on Sonnet: the case blueprint-backend#1294 pinned the profiles for.
- **A sweep's re-verification ran on Sonnet**: 158 `bug-auditor` and 11
  `security-auditor` contexts, the spawn's `model` overriding the profile.
- **The one `Explore` agent in the window ran on Opus**, 29,738 of input
  equivalent, where the table names Haiku or Sonnet: its spawn named no
  model, so it took its parent's. No `general-purpose` agent ran.
- **The priced comparison is not taken.** The report prices the cache, not
  the model, and the backend's *Step 7d* left its own priced exit owed
  when blueprint-backend#857 closed; it waits here with the two Sonnet rows,
  on the quality sets.

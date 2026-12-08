# Duplication baseline

[`baseline.json`](../.github/duplication-gate/baseline.json) holds how many
duplicated lines each slice of this repository may carry, and owns those counts.
The `duplication-gate` check fails a pull request that takes a slice above its
count. The gate's [`README.md`](../.github/duplication-gate/README.md) owns how
it counts, what it does not see, and the commands that measure and record. This
file holds why the slices are the ones they are, and what was measured before
the gate arrived.

## The slices

- **`production`** is the TypeScript under `src/` without the specs. The test
  helpers there that are not specs, `src/vitest-setup.ts` and the `testing/`
  directories, count with it: moving them to `tests` changed neither count on
  the day the baseline was recorded, 2026-12-08.
- **`tests`** is the specs and the TypeScript under `e2e/`. It names `.mts`
  beside `.ts` because the gate warns of an unread file only where some slice
  reads its extension, so the `.mts` scripts there would have gone uncounted
  with no warning.
- **Outside both** are the root's `*.config.ts` files and the TypeScript under
  `tools/`, which is the packages' consumer check. Neither is the application
  nor a test of it.

## Before the gate

On 2026-12-08 blueprint-frontend#819 was filed with 75 duplicated lines in
production and 467 in the specs and `e2e/`, from
`npx jscpd@4 --min-tokens 70 --min-lines 8`. The extraction that closed it
(`client-architecture.md` §22) came after. Those counts are not to be set
beside the gate's: a plain `jscpd` leaves out a file over its own size limits,
which the gate lifts.

Comments that differ hide a clone, from that run and from the gate alike.
Ignoring them, the same production code measured 231 duplicated lines, not 75.

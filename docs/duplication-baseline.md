# Duplication baseline

What copy-paste in this repository measured at, for the ratchet
`blueprint-harness` is to ship (blueprint-harness#918): it fails a pull request
only when a slice's duplicated lines rise above the target's recorded baseline.
Nothing reads this file yet, and the ratchet decides the format it will read.

Measured on 2026-12-08, at that day's `main`, with
`npx jscpd@4 --min-tokens 70 --min-lines 8`, generated code excluded:

| Slice | Lines | Duplicated lines | Share | Clones |
|---|---|---|---|---|
| Production TypeScript | 13,974 | 75 | 0.54% | 7 |
| Specs and `e2e/` | 22,905 | 467 | 2.04% | 47 |

**The figures are the ones blueprint-frontend#819 was filed with**, and predate
the extraction that closed it (`client-architecture.md` §22). Nobody has
repeated the measurement since, so the production baseline is expected to be
too high. Measure again and lower it when the ratchet arrives.

Two limits of the tool bear on what the numbers mean. It reads a backtick
template as one token, so an Angular inline template is not measured. And
comments that differ hide a clone: ignoring them, production measured 231
duplicated lines rather than 75.

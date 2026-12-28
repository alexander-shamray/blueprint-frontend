# packages

What turns `npm run build:packages`'s output into something that may be
published. `docs/client-architecture.md` §21 owns the cut, the version and who
publishes; `projects/` holds each package's manifest and the README its
consumers read.

```bash
npm run build:packages
py -3.14 tools/packages/packages.py stamp 1.2.3
bash tools/packages/consume.sh
```

## `packages.py stamp <version>`

The manifests under `projects/` carry `0.0.0-PLACEHOLDER` for the version and
for every peer. The stamp writes both into `dist/packages/`:

- the three packages take one version, and name each other at exactly it;
- every other peer takes a caret range on the pin in the root `package.json`,
  so a consumer is asked for what the package was built and tested with, and a
  Dependabot bump moves the range with no second edit.

It writes all three or none, and refuses:

| Refused | Because |
|---|---|
| A bundle or a declaration importing a package its manifest has no peer for, an `@core/` alias included | It resolves here, from the root `node_modules`, and in no consumer |
| A peer neither imports | A consumer would install it for nothing |
| A peer that is not an exact pin in the root `dependencies` | There is no version to ask for |
| A manifest already stamped, or with a range written by hand | Two owners for one value; build again |
| A `publishConfig` naming any registry but GitHub Packages | A publish would go to it |

Exit 0 stamped, 1 refused, 2 a usage error or a file it cannot read. A version
that is not `x.y.z`, with or without a semver pre-release, is a usage error.

## `consume.sh`

Packs each stamped package, unpacks the tarballs where an install would put
them, and compiles and runs `consumer/consumer.ts` against them. It shows that
the tarballs hold what their `exports` name, that their types compile, and that
the three share one `ENVIRONMENT`: a request leaves the auth package with a
bearer only for the host given to core's token.

It does not build an Angular application, sign in, or install from the
registry, and every peer comes from this repository's `node_modules`.

## Run the suite

```bash
cd tools/packages && py -3.14 -m unittest
```

CI's `web` job runs the suite, the build, the stamp and `consume.sh`, and
`publish-packages.yml` runs the last three again at the version it publishes,
and its `publish` job refuses an artifact that holds anything but the three
tarballs at that version.

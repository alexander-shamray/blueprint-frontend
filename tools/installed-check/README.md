# The installed check

`tools/lockfile-check/` judges what `package-lock.json` says. What `npm ci`
then installs depends on more than the fields it reads: an
`npm-shrinkwrap.json`, which npm prefers to the lockfile, a dependency given as
a tarball's URL, and the root `.npmrc`. This check judges the settings before
the install, and what was installed after it (#1033, #1005).

```bash
py -3.14 tools/installed-check/installed_check.py settings    # before `npm ci`
py -3.14 tools/installed-check/installed_check.py installed   # after it, before a package is loaded
cd tools/installed-check && py -3.14 -m unittest              # its suite
```

Each takes the directory to judge as a second argument, the current one by
default. Exit 0 is clean, 1 a refusal, each an `::error::` line, and 2 a file
the check cannot read, which is never reported clean.

## The settings

**Every line of the root `.npmrc` that is no comment and not in `SETTINGS` is
refused.** npm's settings are many, and naming a few on the command line leaves
the rest. Tried with npm 11.7.0: `offline=true` makes `npm audit` answer that
nothing is wrong without asking, `metadata` and all; `dry-run=true` makes
`npm ci` install nothing and exit 0; and `registry=` fetches from another host
while npm's record still names the public one, so `installed` cannot see it.
`omit=dev` and `loglevel=error` narrow the audit and hide a deprecated package.
A line is compared whole, so a new spelling of an admitted one is refused too.

A setting is added to `SETTINGS` in a pull request before the one that sets it,
since the base commit's copy judges that one.

**`ignore-scripts=true` must be there**, and a missing file exits 2. Without it
`npm ci` runs the scripts of the root `package.json` as well as each package's,
and one of them could rewrite npm's record, or the copy of this check that is
about to read it.

## The install

npm writes `node_modules/.package-lock.json`, its record of what it installed.
It is refused when:

| | |
|---|---|
| an entry's `name`, `version`, `resolved` or `integrity` is not the lockfile's | another package, or another tarball, is at that path |
| an entry has no `integrity`, even where the lockfile has none either | it was fetched with no hash, as a package marked `inBundle` that its parent does not carry is |
| an entry is not in the lockfile | npm resolved it for itself, or read another file |
| the lockfile's entry was not installed, and is neither `optional` nor `devOptional` | the install was narrowed |

**npm's record leaves out an optional package built for another platform, and
one whose fetch or hash failed**, so such an entry passes unjudged: nothing of
it is in the tree. On this tree every other entry of the lockfile
is in the record, with those four fields equal. What an install on macOS or
Windows adds is therefore not read on CI's Linux; the lockfile check, which
reads every entry whatever its platform, is what judges it.

## Where it runs

`ci.yml`'s `audit` job, for the head, and its `commits` job, for each earlier
commit it installs: both with the base commit's copy, as the lockfile check
runs, and `docs/client-architecture.md` §14 says why. `publish-packages.yml`,
`game-day.yml` and `emulator.yml` run the checkout's own copy round each install. The other
jobs of `ci.yml` install the tree `audit` judges and do not repeat it. The
suite fails when a workflow that is not named there starts to install.

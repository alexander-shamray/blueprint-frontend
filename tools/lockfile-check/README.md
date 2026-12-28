# The lockfile check

`npm ci` installs exactly what `package-lock.json` names: each package from
the URL its `resolved` gives, held to the hash its `integrity` gives. No
install script runs, since the root `.npmrc` sets `ignore-scripts`. A commit
that repoints a `resolved` and rewrites its `integrity` to match still puts
code from anywhere into every install, and that code runs when the build, the
tests or the application load the package. Nothing else reads that:
`npm audit` judges a package by name and version, the `commits` job installs
it, and the sweeps no longer slice the lockfile (`.harness/sweep-rows.tsv`,
blueprint-frontend#448). This check is the one reader, and it reads every
commit CI sees rather than a sample (#449).

```bash
py -3.14 tools/lockfile-check/lockfile_check.py                 # this checkout's lockfile
py -3.14 tools/lockfile-check/lockfile_check.py path/to/package-lock.json
cd tools/lockfile-check && py -3.14 -m unittest                 # its suite
```

What npm installs follows from more than the entries, so three rules read
around them (#1032):

- **An `npm-shrinkwrap.json` beside the lockfile is refused**, whatever it
  holds: npm reads it in place of `package-lock.json`. Its name counts in any
  case, since a developer's filesystem may not tell the spellings apart.
- **A dependency is a range.** In every entry, the root's included, and in the
  `package.json` beside the lockfile, each spec under `dependencies`,
  `devDependencies`, `optionalDependencies` and `peerDependencies` is a range of
  versions. A URL, a path, a git host, an alias (`npm:`) and a tag such as
  `latest` are refused, since npm can fetch what one names in place of the entry
  judged here. `PEER_ALIAS` is the one exception: the alias of `typescript`
  that `@typescript-eslint/typescript-estree` declares as a peer, by package,
  field, name and target, with a range after it. An entry that installed it would
  be an alias, which the table below refuses.
- **An override is a range too**, at any depth of `package.json`'s `overrides`,
  or a `$name`, which stands for a direct dependency and so for a range the rule
  above holds. The spec in a key, as in `x@^2`, is read as well: npm installs it
  where the rule has no `.` value.

Every entry under `packages` but the root is refused, and named, when:

| | |
|---|---|
| its `resolved` does not start with `https://registry.npmjs.org/` | a git, file, link, plain-`http` or other host's URL, including a host that only begins with the registry's name |
| its `resolved` is on the registry but is not its own tarball, `<name>/-/<basename>-<version>.tgz` with the name read from its path | any published package's tarball is on the registry, and `npm audit` would still judge it by this path's name and version |
| its `resolved` is on the registry and its `version` is not plain semver, or its path or `resolved` holds an empty, `.` or `..` segment, a `%`, `\`, `?` or `#` | the tarball is compared by string equality before the URL is normalised, so a `version` carrying `/../` and the same `resolved` passed it and named another package's tarball (#691, item 3) |
| it carries a `name`, which makes it an alias | an alias installs another package at this path, so the rule above cannot say which tarball is its own; none exists today, and the first one wanted teaches the check which is meant |
| it has a `resolved` and no `integrity`, or one that is not `sha512-` and the 88 base64 characters of one digest | the tarball would be taken unhashed, or held to a weak hash or to one that is no hash at all |
| it has no `resolved` | npm would fetch it by name and version with no hash |
| it has an `inBundle` that is not `false` | the flag says that the parent's tarball carries the package, and only that tarball can prove it: npm fetches one the parent does not bundle with no hash. None exists today, and the first dependency to bring one is a review question |
| it has a `bundleDependencies` or `bundledDependencies` that is neither `false` nor empty | the same mark from the parent's side, which npm reads whether or not the bundled entry carries `inBundle` |
| it has a `hasShrinkwrap` that is not `false` | npm unpacks the package and installs the tree that the `npm-shrinkwrap.json` in its tarball names, which this lockfile does not hold. None exists today |
| it has a `hasInstallScript` that is not `false`, and its name, scope included, is not in `INSTALL_SCRIPTS` | `npm ci` runs that script on every install, CI's included, unless `ignore-scripts` stops it, and then a package that relies on it may not work; either way the first package to bring one is a review question rather than a bump (#694, item 5) |
| it is not an object | nothing above can be read from it |

`INSTALL_SCRIPTS` holds names, not versions: a new version of a package
already listed is the bump the rest of this check and `npm audit` read, and a
version pin here would only make every Dependabot bump of esbuild fail a
check that has nothing new to say. A name
is added in a pull request before the one that brings its package, since
the base commit's copy judges that one, and its reviewer reads what the
script does.

Exit 0 is a clean lockfile, 1 a refused one, each entry an `::error::` line,
and 2 a lockfile this check cannot read: missing, not JSON, a
`lockfileVersion` other than 3, a legacy `dependencies` map beside
`packages`, no `packages` map at all, or no readable `package.json` beside it,
where the overrides are. A lockfile it cannot read is never
reported clean, so an npm that writes a fourth version fails here until the
check learns it.

The suite's last class runs the check over this checkout's own lockfile,
which is the file the gate exists to read. `.github/workflows/ci.yml` runs
the check in the `audit` job, before `npm ci`, and the `commits` job runs it
over each earlier commit's lockfile before installing it. On a pull request
both run the base commit's copy, and the head's suite runs after the
verdict, so a change to what the check admits lands in a pull request before
the lockfile that needs it (#694, item 9); `docs/client-architecture.md` §14
says why those two jobs.

# The release check

A production build of this client is green everywhere whether or not it could
ever work. Two ways it can fail are invisible to lint, the unit suite and the
e2e smoke, which runs the development server: a bundle still carrying the
committed placeholder hosts, which never resolve (#698), and a shell whose
inline scripts are not the ones its Content-Security-Policy admits, so the
browser blocks the script that switches the stylesheet on (#703). This check
reads the built artefact for both, and writes the one file that supplies a
release's hosts. `docs/client-architecture.md` §12, *A release build's hosts
are generated, not committed*, owns why the hosts arrive that way.

```bash
py -3.12 tools/release-check/release_check.py environment         # write the release environment
npm run build:release                                             # then build with it
py -3.12 tools/release-check/release_check.py hosts dist/blueprint-frontend/browser
py -3.12 tools/release-check/release_check.py csp dist/blueprint-frontend/browser/index.html
cd tools/release-check && py -3.12 -m unittest                    # its suite
```

A native release then runs `npx cap sync`, which copies that build into
`android/` and `ios/`, before the native build. `npm run build` is not a step
of it: its bundle carries the placeholders. An Android release build refuses
such a bundle, and an emulator sync's, in `android/app/build.gradle`'s
`refuseEmulatorSync`; nothing in the iOS project does.

## `environment`

Writes `src/app/core/config/environment.release.ts`, which `.gitignore` holds
out of the repository, or the path given after it: the committed
`environment.ts` with each placeholder replaced by a variable.

| Variable | Replaces |
|---|---|
| `BLUEPRINT_GATEWAY_URL` | `https://gateway.example.invalid` |
| `BLUEPRINT_ISSUER` | `https://keycloak.example.invalid/realms/commerce` |
| `BLUEPRINT_REDIRECT_URI` | `https://app.example.invalid/` |

Every other value is the committed file's, so a client id or a scope changes
in one place. Nothing is written, and the exit is 1, when:

| | |
|---|---|
| a variable is unset or empty | a release with one host left as a placeholder is the failure this exists to stop |
| a value is not `https://`, a host, an optional port and a plain path | no query, fragment, credentials or quote, so the value is a TypeScript string literal as it stands and cannot be read as code |
| a host is `.invalid` or under it | it never resolves (RFC 6761) |
| the gateway or the issuer ends in `/` | an issuer must equal the realm's `iss`, which has none, and the gateway's base is joined to paths |
| the redirect URI does not end in `/` | the client joins `silent-refresh.html` to it, so without the slash sign-in works and every silent renewal fails |
| `environment.ts` holds a placeholder other than once, or names `example.invalid` beyond the three | the file moved under the check, which must learn the new shape before it writes anything |

An issuer that shares no parent domain with the redirect URI is written with a
`::warning::` and exit 0. The web client renews in a hidden iframe, which needs
the realm to be same-site with the app: elsewhere a browser that blocks
third-party cookies withholds the realm's session, and every web session ends
at its first renewal (`docs/client-architecture.md` §2). The check compares the
last two labels of each host and reads no public suffix list, so two sites
under a suffix such as `co.uk` pass unwarned.

`angular.json`'s `release` configuration replaces `environment.ts` with that
file, and `npm run build:release` builds `production,release`; without the
file the build fails rather than falling back to the placeholders.

## `hosts`

Refuses, and names, every file under the directories given whose bytes hold
`example.invalid`. A directory that is missing or holds no file is exit 2:
a check that read nothing has not passed anything. CI reads its own web
builds under `dist/` with it; no release artefact leaves CI yet, and the
signed Android path #101 adds is to read
`android/app/src/main/assets/public` with it, after its sync, before one does.

## `csp`

Hashes every inline `<script>` in a built `index.html`, one with no `src`
whatever its other attributes, and refuses unless that set equals the
`'sha256-…'` sources the one `script-src` of the one policy `<meta>` admits:
a script the policy does not admit is blocked, and a hash no script has is a
copy that has drifted, the case #703 names. Comments are dropped first, so a
policy or script in one is not read. No policy, two, or no `script-src` is
exit 2.

`src/app/core/config/csp.spec.ts` holds the source's script to its hash and
keeps a copy of the build's, which this check is what compares with a build.

## Where it runs

`.github/workflows/ci.yml`'s `web` job runs the suite, then, after
`npm run build`, `csp` over the built shell, `hosts` over the same bundle,
which must refuse it with exit 1, since it carries the committed placeholders,
and then `environment` with `.test` hosts, `npm run build:release` and
`hosts` again, which must pass. The refusal is the check seen to look at its
subject; the pass is the release path seen to replace every host.

The suite's `TheSourceShell` reads the real `src/index.html`, and
`TheReleaseEnvironment` the real `environment.ts`, so a change to either that
the check cannot read fails here rather than in CI's later steps.

# The browsers' image

CI's `e2e-shard` and `e2e-screenshots` jobs and `game-day.yml`'s `run` jobs drive browsers that need
a long list of system packages. Installed with `playwright install-deps`, they
came from the Ubuntu mirror on every run, and one slow mirror held a shard for
19 minutes (#931). Playwright's own image carries the browsers and the packages
together, so both workflows start it instead and ask no mirror for anything.

```bash
py -3.14 tools/playwright-image/playwright_image.py   # prints the image, or refuses the pin
cd tools/playwright-image && py -3.14 -m unittest     # its suite
bash tools/playwright-image/start.sh                  # a workflow job's step, after `npm ci`
```

| File | Owns |
|---|---|
| `Dockerfile` | the pin, by version and digest; nothing builds it |
| `playwright_image.py` | that the pin is whole, and is the Playwright npm installs |
| `start.sh` | the pull, the server and the address the later steps connect to |

**The browsers run in the container and the tests on the runner.** `start.sh`
starts the image as a Playwright server and puts its address in
`PW_TEST_CONNECT_WS_ENDPOINT`, which Playwright's test runner reads itself and
`e2e/game-day/game-day.mts` reads for the library. Running the tests in the
container too would serve `e2e` and not the game day, whose causes are `docker
compose` commands: that container would need the Docker client and the
runner's socket. It would also run the tests and the dev server under the
image's Node rather than the one `.nvmrc` names.

**The container is on the host's network**, because the app, the gateway and
Keycloak are addressed as `localhost` in the bundle and in the realm. The
server therefore listens on loopback alone, since it asks nobody for a
credential, and on a port the backend's stack does not publish.

**The first page WebKit draws in a fresh container stalls for several seconds**,
in two frames of about three seconds each, and a click made then waits for
them. Mesa draws in software there and compiles the page's shaders into
`~/.cache/mesa_shader_cache`, which a new container has empty: clearing that
directory in a warm one brings the stall back, and clearing the font or the
GStreamer cache does not. It is the image's and not the application's, so
nothing in `src/` answers it (#1003). A test that opens a project under WebKit
needs the room for it.

**The server is the checkout's own `playwright-core`**, mounted read-only, so
nothing is downloaded to start it and its protocol is the client's by
construction. What can still differ is the browser builds, which the image
fixes, so `playwright_image.py` refuses an image whose version is not the one
`package.json` pins and `package-lock.json` locks for `@playwright/test`,
`playwright` and `playwright-core`. `start.sh` asks it first, so a mismatch
fails the shard, and with it the required `e2e` check, before a pull.

**Dependabot moves both in one pull request.** The `playwright` group in
`.github/dependabot.yml` spans npm and Docker, and it is why the pin sits in a
`Dockerfile`: Dependabot reads an image from one and not from a script. The
ordinary npm entry ignores the package's version updates, or it would open a
second pull request. A security update still comes from that entry and moves
npm alone, so its shards fail until the image is moved by hand. To do that,
or to move both by hand, take the digest from
`docker buildx imagetools inspect mcr.microsoft.com/playwright:v<x.y.z>-noble`.

**A new image redraws the screenshots' text.** The committed images under
`e2e/screenshots/` are drawn by this image, so the pull request that moves it
regenerates them where they differ, as `e2e/screenshots/README.md` says.

**This directory is not under `.github/`**, whose changes `tools/e2e-reach/`
lets skip the shards: a new image is under test on the pull request that brings
it.

The suite holds the rule above, the committed pin, that each job which drives a
browser starts the image before it does, that no workflow installs a browser or
its packages, and the Dependabot group. `ci.yml`'s `gate-suites-all` job runs
it. `docs/client-architecture.md` §14 says what was measured and what this
replaced.

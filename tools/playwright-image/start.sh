#!/usr/bin/env bash
# Starts the pinned image as a Playwright server and points the job's later steps at it.
# README.md beside this file owns why the browsers run here and the tests do not.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
: "${GITHUB_ENV:?this runs in a workflow job}"

name=playwright-server
port=9323
image=$(python3 tools/playwright-image/playwright_image.py)

# Bounded and retried, so a registry that stalls costs an attempt and not the job.
pulled=
for attempt in 1 2 3; do
  if timeout 4m docker pull --quiet "$image"; then pulled=1; break; fi
  echo "the pull of $image failed (attempt $attempt)." >&2
  sleep 10
done
[ -n "$pulled" ] || exit 1

# The host's network, because the app, the gateway and Keycloak are all addressed as localhost.
# The server is the checkout's own playwright-core, so nothing is fetched to start it, and it
# listens on loopback alone, since it asks nobody for a credential. `--ipc=host` is Playwright's
# guidance for Chromium, which can run out of shared memory without it.
docker run --detach --init --ipc=host --network=host --user pwuser --name "$name" \
  --volume "$PWD/node_modules:/pw/node_modules:ro" "$image" \
  node /pw/node_modules/playwright-core/cli.js run-server --host 127.0.0.1 --port "$port"

deadline=$((SECONDS + 60))
until curl -fsS --max-time 2 --output /dev/null "http://127.0.0.1:$port/"; do
  why=
  if [ "$(docker inspect --format '{{.State.Running}}' "$name")" != true ]; then
    why='exited before it answered'
  elif [ "$SECONDS" -ge "$deadline" ]; then
    why='did not answer within a minute'
  fi
  if [ -n "$why" ]; then
    echo "::error::the Playwright server $why" >&2
    docker logs "$name" >&2
    exit 1
  fi
  sleep 1
done
echo "PW_TEST_CONNECT_WS_ENDPOINT=ws://127.0.0.1:$port/" >> "$GITHUB_ENV"

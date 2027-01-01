#!/usr/bin/env bash
# Draws every page in CI's browser image and compares it with its baseline; `--update-snapshots`
# writes the baselines instead. Any argument goes to Playwright. README.md owns the procedure.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# A workflow's job has started the image already, by tools/playwright-image/start.sh.
if [ -z "${PW_TEST_CONNECT_WS_ENDPOINT:-}" ]; then
  port=9324
  python=python3
  if command -v py > /dev/null; then python='py -3.14'; fi
  image=$($python tools/playwright-image/playwright_image.py | tr -d '\r')
  # Git Bash would rewrite the container's own paths; Docker wants the host's with its drive.
  root=$(pwd -W 2> /dev/null || pwd)
  name=blueprint-screenshots-$$
  trap 'docker rm --force "$name" > /dev/null' EXIT
  MSYS_NO_PATHCONV=1 docker run --detach --init --ipc=host --user pwuser --name "$name" \
    --publish "127.0.0.1:$port:$port" --volume "$root/node_modules:/pw/node_modules:ro" "$image" \
    node /pw/node_modules/playwright-core/cli.js run-server --host 0.0.0.0 --port "$port" > /dev/null
  deadline=$((SECONDS + 60))
  until curl -fsS --max-time 2 --output /dev/null "http://127.0.0.1:$port/" 2> /dev/null; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "the browsers' container did not answer within a minute" >&2
      docker logs "$name" >&2
      exit 1
    fi
    sleep 1
  done
  export PW_TEST_CONNECT_WS_ENDPOINT="ws://127.0.0.1:$port/"
  # The container is not on the host's network here, so its `localhost` is led back to this one.
  export PW_TEST_CONNECT_EXPOSE_NETWORK='<loopback>'
fi

npx playwright test --config e2e/screenshots/playwright.config.ts "$@"

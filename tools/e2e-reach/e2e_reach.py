#!/usr/bin/env python3
"""Whether CI's `e2e` job tests: prints `test=true` or `test=false` for `$GITHUB_OUTPUT`.

README.md beside this file owns the rule: only a pull request reaching nothing the job reads skips.
"""

import os
import subprocess
import sys

# Trees nothing the `e2e` job installs, builds, serves or runs reads. A path outside them tests,
# so a tree added later is under test until somebody names it here; `test_e2e_reach.py` holds
# each entry to the files the job does read. `.github/` stops at `KEPT`: the job's own workflow.
TREES = (
    ".claude/",
    ".harness/",
    ".github/",
    ".vscode/",
    "android/",
    "docs/",
    "ios/",
    "tools/installed-check/",
    "tools/lockfile-check/",
    "tools/token-usage/",
)
FILES = ("AGENTS.md", "CLAUDE.md", "README.md", ".codeindexignore", ".mcp.json")
KEPT = (".github/workflows/ci.yml",)


def _git(*args):
    # A name git holds is bytes, so one that is not UTF-8 is carried through rather than raised.
    try:
        done = subprocess.run(
            ["git", *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="surrogateescape",
            check=False)
    except OSError:
        return None
    return done.stdout if done.returncode == 0 else None


def changed_paths():
    """What HEAD changes against its first parent, both sides of a move; None unless a merge."""
    if _git("rev-parse", "--verify", "--quiet", "HEAD^2") is None:
        return None
    out = _git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD")
    return None if out is None else [path for path in out.split("\0") if path]


def unread(path):
    """Whether the job never reads `path`; exact case, since a near miss only costs a run."""
    if path in KEPT:
        return False
    return path.startswith(TREES) or path in FILES


def should_test(event, paths):
    if event != "pull_request" or not paths:
        return True
    return not all(unread(path) for path in paths)


def main(argv):
    if len(argv) != 1:
        print("usage: e2e_reach.py        (no arguments: GITHUB_EVENT_NAME says which event)", file=sys.stderr)
        return 2
    event = os.environ.get("GITHUB_EVENT_NAME")
    paths = changed_paths() if event == "pull_request" else None
    print(f"test={'true' if should_test(event, paths) else 'false'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

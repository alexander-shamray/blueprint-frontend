#!/usr/bin/env python3
"""What `main-red-guard.yml` runs at merge time: prints `e2e=`, `harness=` and `causes=`.

README.md beside this file owns the rule.
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

CAUSES = ".github/main-red-guard/causes.json"
CI = ".github/workflows/ci.yml"
RUNNERS = ("ubuntu-latest", "macos-latest", "windows-latest")
# `.claude/scripts/main-red-guard.sh` answers an error holding these words with a rebase, not a stop.
REBASE = "rebase the branch onto main"


class GuardError(Exception):
    pass


def _git(root: Path, *args: str) -> str | None:
    # A name git holds is bytes, so one that is not UTF-8 is carried through rather than raised.
    try:
        done = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True,
                              encoding="utf-8", errors="surrogateescape", check=False)
    except OSError:
        return None
    return done.stdout if done.returncode == 0 else None


def _names(out: str) -> list[str]:
    return [path for path in out.split("\0") if path]


def merge_paths(root: Path) -> list[str]:
    """What the merge ref changes against its first parent, both sides of a move."""
    if _git(root, "rev-parse", "--verify", "--quiet", "HEAD^2") is None:
        raise GuardError("HEAD is not a merge commit, so it is not a pull request's merge ref")
    out = _git(root, "diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD")
    if out is None:
        raise GuardError("git could not diff the merge ref against its first parent")
    return _names(out)


def since_paths(root: Path, since: str) -> list[str] | None:
    """What the head changed after `since`, or None where that commit is not in the head's
    history, as after a rebase."""
    if _git(root, "merge-base", "--is-ancestor", since, "HEAD^2") is None:
        return None
    out = _git(root, "diff", "--name-only", "--no-renames", "-z", since, "HEAD^2")
    return None if out is None else _names(out)


def is_older(root: Path, newest: str) -> bool:
    """Whether the merge lacks `main`'s `newest`, refused where the head no longer merges with it:
    GitHub does not build a merge ref again when `main` moves."""
    if _git(root, "rev-parse", "--verify", "--quiet", f"{newest}^{{commit}}") is None:
        raise GuardError(f"this clone lacks main's {newest}")
    if _git(root, "merge-base", "--is-ancestor", newest, "HEAD^1") is not None:
        return False
    if _git(root, "merge-tree", "--write-tree", newest, "HEAD^2") is None:
        raise GuardError(f"the head does not merge with main's {newest}: {REBASE}")
    return True


def load_causes(root: Path, base: str = "HEAD^1") -> list[dict]:
    """The causes as `base`, a commit of `main`, holds them, so a pull request's own edit to the
    file takes effect once it lands; a base holding no file holds no cause."""
    if _git(root, "cat-file", "-e", f"{base}:{CAUSES}") is None:
        return []
    text = _git(root, "show", f"{base}:{CAUSES}")
    if text is None:
        raise GuardError(f"{CAUSES}: git could not read the base's copy")
    return parse_causes(text)


def parse_causes(text: str) -> list[dict]:
    """Each cause as the file writes it, refused whole on any entry the matrix could not run."""
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise GuardError(f"{CAUSES}: {exc}") from exc
    causes = data.get("causes") if isinstance(data, dict) else None
    if not isinstance(causes, list):
        raise GuardError(f"{CAUSES}: no `causes` list")
    for n, cause in enumerate(causes):
        where = f"{CAUSES}: cause {n}"
        if not isinstance(cause, dict) or set(cause) != {"issue", "paths", "os", "run"}:
            raise GuardError(f"{where} must hold exactly issue, paths, os and run")
        if type(cause["issue"]) is not int or cause["issue"] <= 0:
            raise GuardError(f"{where}: issue is not an issue number")
        paths = cause["paths"]
        if not isinstance(paths, list) or not paths or not all(
                isinstance(p, str) and p for p in paths):
            raise GuardError(f"{where}: paths is not a list of path prefixes")
        if cause["os"] not in RUNNERS:
            raise GuardError(f"{where}: os is not one of {', '.join(RUNNERS)}")
        if not isinstance(cause["run"], str) or not cause["run"].strip():
            raise GuardError(f"{where}: run is empty")
    return causes


def decide(root: Path, e2e_tested: bool, harness_tested: bool, since: str = "",
           newest: str = "HEAD^1") -> dict:
    """The legs the pull request's run skipped, and the causes, for the merge ref at `root`.

    `e2e_tested` and `harness_tested` are that run's verdicts, over the whole merge, so `since`
    narrows what is run and not whether that run skipped a leg. A merge older than `main`'s
    `newest` is refused where `main` has since changed what is to run."""
    paths = reach = merge_paths(root)
    older = is_older(root, newest)
    base = newest if older else "HEAD^1"
    if since and (delta := since_paths(root, since)) is not None:
        paths = delta
        # A cause `main` listed after `since` left it was never asked of what came before `since`.
        # `since`'s own copy is the pull request's word, and no pass of the guard read it.
        fork = (_git(root, "merge-base", since, base) or "").strip()
        if fork and _git(root, "show", f"{fork}:{CAUSES}") == _git(root, "show", f"{base}:{CAUSES}"):
            reach = delta
    causes = [cause for cause in load_causes(root, base)
              if any(path.startswith(tuple(cause["paths"])) for path in reach)]
    e2e, harness = bool(paths) and not e2e_tested, bool(paths) and not harness_tested
    for runs, path in ((e2e or harness, CI), (causes, CAUSES)):
        if older and runs and _git(root, "diff", "--quiet", "HEAD^1", newest, "--", path) is None:
            raise GuardError(f"main has changed {path} since this merge was built: {REBASE}")
    return {"e2e": e2e, "harness": harness, "causes": causes}


def outputs(decision: dict) -> str:
    causes = json.dumps(decision["causes"], separators=(",", ":"))
    return (f"e2e={str(decision['e2e']).lower()}\n"
            f"harness={str(decision['harness']).lower()}\n"
            f"causes={causes}")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="guard.py", description=__doc__.splitlines()[0])
    parser.add_argument("--main", required=True, help="the commit of `main` this run is of")
    parser.add_argument("--e2e-tested", required=True, choices=("true", "false"),
                        help="the pull request's run's `e2e-reach` verdict")
    parser.add_argument("--harness-tested", required=True, choices=("true", "false"),
                        help="the pull request's run's off-Linux harness legs verdict")
    parser.add_argument("--since", default="", help="the head the guard last passed on")
    args = parser.parse_args(argv[1:])
    if not re.fullmatch(r"[0-9a-f]{40}", args.main):
        parser.error("--main is not a 40-hex commit")
    if args.since and not re.fullmatch(r"[0-9a-f]{40}", args.since):
        parser.error("--since is not a 40-hex commit")
    try:
        decision = decide(Path.cwd(), args.e2e_tested == "true", args.harness_tested == "true",
                          args.since, args.main)
    except GuardError as exc:
        print(f"::error::guard.py: {exc}", file=sys.stderr)
        return 1
    print(outputs(decision))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

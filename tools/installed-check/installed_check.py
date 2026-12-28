"""Refuse npm settings that could narrow an install or an audit, and an install that is not the lockfile's.

`settings` runs before `npm ci`, `installed` after it. Exit 0 clean, 1 refused, 2 a file it cannot
read or a misuse. README.md beside this file owns what each refusal means and why.
"""

import json
import sys
from pathlib import Path

# The root .npmrc's settings, as whole lines, and the one it must hold. README.md says how a line is added.
REQUIRED = "ignore-scripts=true"
SETTINGS = frozenset({REQUIRED})
SUPPORTED_VERSION = 3
COMPARED = ("name", "version", "resolved", "integrity")
RECORD = Path("node_modules/.package-lock.json")


class Unreadable(Exception):
    """A file this check could not read, so it checked nothing."""


def read(path):
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise Unreadable(f"cannot read {path}: {error}") from error


def setting_refusals(text):
    """Every line that sets something SETTINGS does not hold, blanks and comments aside, and REQUIRED's absence."""
    lines = [line.strip() for line in text.splitlines()]
    found = [f"{line!r} is not a setting this check admits" for line in lines
             if line and line[0] not in "#;" and line not in SETTINGS]
    return found if REQUIRED in lines else [*found, f"{REQUIRED!r} is not set, so an install would run scripts"]


def packages_of(path):
    """The `packages` map of the version-3 lockfile at `path`, its root entry left out."""
    try:
        document = json.loads(read(path))
    except json.JSONDecodeError as error:
        raise Unreadable(f"cannot read {path}: {error}") from error
    if not isinstance(document, dict) or document.get("lockfileVersion") != SUPPORTED_VERSION:
        raise Unreadable(f"{path} is not a lockfile of version {SUPPORTED_VERSION}")
    packages = document.get("packages")
    if not isinstance(packages, dict):
        raise Unreadable(f"{path} has no `packages` map")
    packages = {where: entry for where, entry in packages.items() if where}
    if not packages or not all(isinstance(entry, dict) for entry in packages.values()):
        raise Unreadable(f"{path} holds no packages, or an entry that is not an object")
    return packages


def install_refusals(locked, installed):
    """Every difference between the lockfile's entries and npm's record of what it installed."""
    found = []
    for where, entry in installed.items():
        if where not in locked:
            found.append(f"{where}: installed, and the lockfile has no such entry")
            continue
        found += [f"{where}: `{field}` is {entry.get(field)!r}, and the lockfile says {locked[where].get(field)!r}"
                  for field in COMPARED if entry.get(field) != locked[where].get(field)]
        integrity = entry.get("integrity")
        if not isinstance(integrity, str) or not integrity.strip():
            found.append(f"{where}: installed with no `integrity`")
    # npm leaves out an optional package built for another platform, or one that failed to install.
    found += [f"{where}: in the lockfile and not installed, and it is not optional"
              for where, entry in locked.items()
              if where not in installed and True not in (entry.get("optional"), entry.get("devOptional"))]
    return found


def check(mode, root):
    """What was read, in words, and the refusals."""
    if mode == "settings":
        path = root / ".npmrc"
        return f"{path} sets {REQUIRED} and nothing this check does not admit", setting_refusals(read(path))
    locked, installed = packages_of(root / "package-lock.json"), packages_of(root / RECORD)
    return (f"{len(installed)} package(s) installed, each the lockfile's; "
            f"{len(locked.keys() - installed.keys())} optional one(s) left out"), install_refusals(locked, installed)


def main(argv):
    if len(argv) not in (1, 2) or argv[0] not in ("settings", "installed"):
        print("usage: installed_check.py settings|installed [root]", file=sys.stderr)
        return 2
    try:
        clean, found = check(argv[0], Path(argv[1] if len(argv) == 2 else "."))
    except Unreadable as error:
        print(f"::error::{error}", file=sys.stderr)
        return 2
    for line in found:
        print(f"::error::{line}")
    if found:
        print(f"{len(found)} refusal(s)", file=sys.stderr)
        return 1
    print(clean)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

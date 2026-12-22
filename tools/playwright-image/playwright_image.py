#!/usr/bin/env python3
"""Print the Playwright image CI runs its browsers from, or refuse it when it is not the Playwright npm installs.

README.md beside this file owns the claim.
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = "@playwright/test"
# What `npm ci` installs: the test runner, and the two packages beneath it that name the browser
# builds they drive. The image carries the builds of one version.
LOCKED = (PACKAGE, "playwright", "playwright-core")
FROM = re.compile(r"^\s*FROM\s+(.*?)\s*$", re.MULTILINE | re.IGNORECASE)
IMAGE = re.compile(r"mcr\.microsoft\.com/playwright:v(\d+\.\d+\.\d+)-[a-z]+@sha256:[0-9a-f]{64}")


def judge(dockerfile, manifest, lock):
    """The image and what is wrong with it: a pin that is not whole, or a version npm does not install."""
    images = FROM.findall(dockerfile)
    if len(images) != 1:
        return None, [f"the Dockerfile has {len(images)} FROM lines, not one"]
    match = IMAGE.fullmatch(images[0])
    if match is None:
        return None, [f"{images[0]!r} is not mcr.microsoft.com/playwright:v<x.y.z>-<distro> with a whole digest"]
    version = match.group(1)
    found = {f"package.json's {PACKAGE}": manifest.get("devDependencies", {}).get(PACKAGE)}
    packages = lock.get("packages", {})
    for name in LOCKED:
        found[f"package-lock.json's {name}"] = packages.get(f"node_modules/{name}", {}).get("version")
    return images[0], [f"the image is Playwright {version}, and {where} is {pin}"
                       for where, pin in found.items() if pin != version]


def main(root=ROOT):
    image, problems = judge(
        (root / "tools/playwright-image/Dockerfile").read_text(encoding="utf-8"),
        json.loads((root / "package.json").read_text(encoding="utf-8")),
        json.loads((root / "package-lock.json").read_text(encoding="utf-8")),
    )
    for problem in problems:
        print(f"::error::playwright-image: {problem}", file=sys.stderr)
    if problems:
        return 1
    print(image)
    return 0


if __name__ == "__main__":
    sys.exit(main())

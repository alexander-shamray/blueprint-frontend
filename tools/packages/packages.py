"""Give the built packages their version and peer ranges, or refuse what cannot be published.
README.md beside this file owns the usage, what is refused and why, and the exit codes.
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCOPE = "@alexander-shamray/blueprint-"
PACKAGES = ("core", "auth", "assistant")
PLACEHOLDER = "0.0.0-PLACEHOLDER"
REGISTRY = "https://npm.pkg.github.com"
# The code a consumer runs and the declarations it compiles: a peer may be named in either.
BUILT = (".mjs", ".d.ts")

NUMBER = r"(?:0|[1-9][0-9]*)"
LABEL = rf"(?:[0-9]*[A-Za-z][0-9A-Za-z-]*|{NUMBER})"
VERSION = re.compile(rf"{NUMBER}\.{NUMBER}\.{NUMBER}(?:-{LABEL}(?:\.{LABEL})*)?")
EXACT = re.compile(rf"{NUMBER}\.{NUMBER}\.{NUMBER}")

# The module specifiers of a built file: `import … from`, `export … from`, a bare or a called
# import, which is also how a declaration names a type in place.
SPECIFIER = re.compile(
    r"""^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']"""
    r"""|^\s*import\s*["']([^"']+)["']"""
    r"""|\bimport\(\s*["']([^"']+)["']""",
    re.M,
)


class Unreadable(Exception):
    """An input this tool cannot judge, so it judged nothing."""


def read_json(path):
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Unreadable(f"cannot read {path}: {error}") from error
    if not isinstance(document, dict):
        raise Unreadable(f"{path} is not a JSON object")
    return document


def package_of(specifier):
    """The package a bare specifier names, its scope included."""
    parts = specifier.split("/")
    return "/".join(parts[:2]) if specifier.startswith("@") else parts[0]


def imported(text):
    """Every package a built file names; a relative specifier is the package's own."""
    found = (next(filter(None, groups)) for groups in SPECIFIER.findall(text))
    return {package_of(name) for name in found if not name.startswith(".")}


def peer_range(name, version, pins):
    """A sibling at exactly this version; anything else from the application's own exact pin."""
    if name.startswith(SCOPE):
        return version
    pin = pins.get(name)
    return f"^{pin}" if isinstance(pin, str) and EXACT.fullmatch(pin) else None


def stamped(area, manifest, built, version, pins):
    """The manifest to publish and the problems that forbid it."""
    name = f"{SCOPE}{area}"
    problems = []
    if manifest.get("name") != name:
        problems.append(f"{area}: the manifest is named {manifest.get('name')!r}, not {name}")
    if manifest.get("version") != PLACEHOLDER:
        problems.append(f"{name}: the version is {manifest.get('version')!r}; build it again")
    if manifest.get("publishConfig") != {"registry": REGISTRY}:
        problems.append(f"{name}: publishConfig does not name {REGISTRY} alone")

    peers = manifest.get("peerDependencies", {})
    ranges = {}
    for peer, value in peers.items():
        if value != PLACEHOLDER:
            problems.append(f"{name}: peer {peer} is {value!r}, and its range is written here")
        ranges[peer] = peer_range(peer, version, pins)
        if ranges[peer] is None:
            problems.append(f"{name}: peer {peer} has no exact pin in package.json's dependencies")

    for suffix in BUILT:
        if not any(file.endswith(suffix) for file in built):
            problems.append(f"{name}: no {suffix} file was built")
    used = set().union(*(imported(text) for text in built.values()))
    for missing in sorted(used - set(peers) - set(manifest.get("dependencies", {}))):
        problems.append(f"{name}: imports {missing} and declares no peer for it")
    for unused in sorted(set(peers) - used):
        problems.append(f"{name}: declares the peer {unused} and imports nothing from it")
    return {**manifest, "version": version, "peerDependencies": ranges}, problems


def stamp(root, version):
    """Stamp every package under `root`, or write none and return the problems."""
    pins = read_json(root / "package.json").get("dependencies", {})
    written, problems = [], []
    for area in PACKAGES:
        output = root / "dist" / "packages" / area
        manifest = read_json(output / "package.json")
        built = {path.name: path.read_text(encoding="utf-8")
                 for path in output.rglob("*") if path.name.endswith(BUILT)}
        document, found = stamped(area, manifest, built, version, pins)
        problems += found
        written.append((output / "package.json", document))
    if not problems:
        for path, document in written:
            path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8", newline="\n")
    return problems


def main(argv, root=ROOT):
    if len(argv) != 2 or argv[0] != "stamp":
        print("usage: packages.py stamp <version>", file=sys.stderr)
        return 2
    version = argv[1]
    if not VERSION.fullmatch(version):
        print(f"::error::{version!r} is not a version such as 1.2.3 or 1.2.3-rc.1", file=sys.stderr)
        return 2
    try:
        problems = stamp(root, version)
    except Unreadable as error:
        print(f"::error::{error}", file=sys.stderr)
        return 2
    for problem in problems:
        print(f"::error::{problem}", file=sys.stderr)
    if problems:
        return 1
    print(f"stamped {len(PACKAGES)} package(s) as {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

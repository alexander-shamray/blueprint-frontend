"""Refuse a package-lock.json that can install anything the registry did not pin.

Exit 0 clean, 1 an entry refused, 2 a lockfile it cannot read. README.md beside
this file owns what each refusal means, which entries are exempt, and why.
"""

import json
import os
import re
import sys
from pathlib import Path

REGISTRY = "https://registry.npmjs.org/"
SUPPORTED_VERSION = 3
# Semantic versioning's shape, a little looser than its grammar (a numeric
# pre-release identifier may lead with zero): no `/` and no empty identifier,
# so nothing a URL could read as a path segment.
IDENTIFIER = r"[0-9A-Za-z-]+"
SEMVER = re.compile(
    rf"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
    rf"(?:-{IDENTIFIER}(?:\.{IDENTIFIER})*)?(?:\+{IDENTIFIER}(?:\.{IDENTIFIER})*)?"
)

# What npm reads as a range of the registry's versions, a little narrower than its own
# grammar: no `:` and no `/`, so no URL, path, git host or alias. A bare word is a tag.
NUMBER = r"(?:[0-9]+|[xX*])"
PARTIAL = (
    rf"v?{NUMBER}(?:\.{NUMBER}(?:\.{NUMBER}"
    rf"(?:-{IDENTIFIER}(?:\.{IDENTIFIER})*)?(?:\+{IDENTIFIER}(?:\.{IDENTIFIER})*)?)?)?"
)
COMPARATOR = rf"(?:~>|[<>]=?|[=~^])? ?{PARTIAL}"
COMPARATORS = re.compile(rf"(?:{PARTIAL} - {PARTIAL}|{COMPARATOR}(?: {COMPARATOR})*)?")
# npm takes a spec that ends so for a file's path, `1.0.0-a.tgz` included.
ARCHIVE = re.compile(r"\.(?:tgz|tar\.gz|tar)$", re.IGNORECASE)
# A sha512 digest is 64 bytes, which base64 writes as 86 characters and two `=`.
INTEGRITY = re.compile(r"sha512-[A-Za-z0-9+/]{86}==")

DEPENDENCY_FIELDS = (
    "dependencies", "devDependencies", "optionalDependencies", "peerDependencies")
# The one alias admitted: the package that declares it, the field and the dependency's name,
# then the package it stands for. An entry that installed it would still be refused.
PEER_ALIAS = ("@typescript-eslint/typescript-estree", "peerDependencies", "@typescript/native")
PEER_ALIAS_TARGET = "npm:typescript@"
SHRINKWRAP = "npm-shrinkwrap.json"

# The packages known to ship an install script, by name; `.npmrc` stops `npm ci` running any.
# README.md says why a name and not a version, and what adding one asks of the reviewer.
INSTALL_SCRIPTS = frozenset({"@parcel/watcher", "esbuild", "fsevents", "lmdb", "msgpackr-extract"})


def default_lockfile():
    """The repository root's lockfile, found only when no path was given, so a copy of
    this script anywhere, `/tmp` included, still runs with an explicit one."""
    return Path(__file__).resolve().parents[2] / "package-lock.json"


class Unreadable(Exception):
    """The lockfile is not one this check reads, so it checked nothing."""


def packages_of(document):
    """The `packages` map of a version-3 lockfile, or Unreadable."""
    if not isinstance(document, dict):
        raise Unreadable("the lockfile is not a JSON object")
    version = document.get("lockfileVersion")
    if version != SUPPORTED_VERSION:
        raise Unreadable(
            f"lockfileVersion is {version!r}, and this check reads only version "
            f"{SUPPORTED_VERSION}'s `packages` map"
        )
    if "dependencies" in document:
        raise Unreadable(
            "the lockfile also carries a legacy `dependencies` map, which this check does not read"
        )
    packages = document.get("packages")
    if not isinstance(packages, dict) or not packages:
        raise Unreadable("the lockfile has no `packages` map, so there is nothing to check")
    return packages


def package_name(path):
    """The name of the package installed at `path`, its scope included."""
    return re.split(r"(?:^|/)node_modules/", path)[-1]


def tarball(path, version):
    """The registry URL npm publishes the package installed at `path` under, at `version`."""
    name = package_name(path)
    return f"{REGISTRY}{name}/-/{name.split('/')[-1]}-{version}.tgz"


def unsafe_url_part(path, resolved):
    """Why `path` or `resolved` could name another package's tarball once normalised, or None.

    The tarball comparison is string equality, so a `..` or an empty segment the
    two share would pass it and still resolve, on the registry, somewhere else."""
    segments = path.split("/") + resolved[len(REGISTRY):].split("/")
    if any(segment in ("", ".", "..") for segment in segments):
        return "an empty, `.` or `..` path segment"
    if any(character in resolved for character in "%\\?#"):
        return "a `%`, `\\`, `?` or `#` in `resolved`"
    return None


def is_range(spec):
    """Whether `spec` can name only versions of the dependency itself, on the registry."""
    if not isinstance(spec, str) or ARCHIVE.search(spec.strip()):
        return False
    return all(COMPARATORS.fullmatch(" ".join(part.split())) for part in spec.split("||"))


def dependency_refusals(where, package, entry):
    """Every dependency `entry` declares by anything but a range, as `where: reason`."""
    found = []
    for field in DEPENDENCY_FIELDS:
        dependencies = entry.get(field, {})
        if not isinstance(dependencies, dict):
            found.append(f"{where}: `{field}` is not an object")
            continue
        for name, spec in dependencies.items():
            judged = spec
            if (package, field, name) == PEER_ALIAS and isinstance(spec, str):
                judged = spec.removeprefix(PEER_ALIAS_TARGET)
            if not is_range(judged):
                found.append(f"{where}: `{field}` has {name!r} at {spec!r}, which is not a range")
    return found


def override_refusals(overrides, where="`overrides`"):
    """Every override that is neither a range nor `$name`, npm's reference to a direct dependency.

    A key's own `@<spec>` is read too: npm installs it where the rule has no `.` value."""
    if not isinstance(overrides, dict):
        return [f"package.json: {where} is not an object"]
    found = []
    for key, value in overrides.items():
        at = key.find("@", 1)
        if at > 0 and not is_range(key[at + 1:]):
            found.append(f"package.json: {where} has the key {key!r}, whose spec is not a range")
        if isinstance(value, dict):
            found += override_refusals(value, f"{where} > {key!r}")
        elif not is_range(value) and not (isinstance(value, str) and value.startswith("$")):
            found.append(f"package.json: {where} sets {key!r} to {value!r}, which is not a range")
    return found


def refusals(packages):
    """Every entry the lockfile would install unpinned or from elsewhere, as `path: reason`."""
    found = []
    for path, entry in packages.items():
        where = path or "the root entry"
        if not isinstance(entry, dict):
            found.append(f"{where}: the entry is not an object")
            continue
        found += dependency_refusals(where, package_name(path), entry)
        if path == "":
            # The project itself, which npm fetches from nowhere.
            continue
        if entry.get("hasInstallScript", False) is not False and (
                package_name(path) not in INSTALL_SCRIPTS):
            found.append(f"{path}: an install script, and the package is not in INSTALL_SCRIPTS")
        bundled = entry.get("inBundle", False) is not False
        if bundled:
            # Only the parent's tarball says whether it carries the package, and
            # npm fetches one it does not carry with no hash to hold it to.
            found.append(f"{path}: `inBundle`, which nothing in the lockfile proves")
        for field in ("bundleDependencies", "bundledDependencies"):
            # The same mark from the parent's side, which its child's entry need not show.
            if entry.get(field, False) not in (False, []):
                found.append(f"{path}: `{field}`, which nothing in the lockfile proves")
        if entry.get("hasShrinkwrap", False) is not False:
            # npm unpacks the package and installs the tree its own shrinkwrap
            # names, none of which this lockfile holds.
            found.append(f"{path}: `hasShrinkwrap`, so npm installs what its tarball lists")
        resolved = entry.get("resolved")
        if resolved is None:
            if not bundled:
                found.append(f"{path}: no `resolved`, so npm fetches it unpinned")
            continue
        if not isinstance(resolved, str) or not resolved.startswith(REGISTRY):
            found.append(f"{path}: `resolved` {resolved!r} is not on {REGISTRY}")
        elif "name" in entry:
            # An alias installs another package under this path, so its tarball
            # is legitimately not this path's; none is admitted until one is
            # wanted and the check is taught which alias is meant.
            found.append(f"{path}: an alias (`name` {entry['name']!r}), which this check refuses")
        elif not isinstance(entry.get("version"), str) or not SEMVER.fullmatch(entry["version"]):
            # Checked before the URL is built from it: a version carrying `/../`
            # paired with the same `resolved` would pass the equality below.
            found.append(f"{path}: `version` {entry.get('version')!r} is not a plain semver")
        elif (unsafe := unsafe_url_part(path, resolved)) is not None:
            found.append(f"{path}: {unsafe}, which could resolve to another package's tarball")
        elif resolved != tarball(path, entry.get("version")):
            # On the registry is not enough: any published package's tarball
            # is, and `npm audit` would still judge it by this path's name.
            found.append(f"{path}: `resolved` {resolved!r} is not this package's own tarball")
        integrity = entry.get("integrity")
        if integrity is None:
            found.append(f"{path}: `resolved` with no `integrity`")
        elif not isinstance(integrity, str) or not INTEGRITY.fullmatch(integrity):
            found.append(f"{path}: `integrity` {integrity!r} is not one whole sha512 digest")
    return found


def read_json(path):
    """The JSON document at `path`, or Unreadable."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise Unreadable(f"cannot read {path}: {error}") from error


def check(lockfile):
    """The checked entry count and the refusals, or Unreadable.

    The package.json beside the lockfile is read as well: npm takes the overrides from
    there, and the direct dependencies a `$name` among them stands for."""
    packages = packages_of(read_json(lockfile))
    directory = Path(lockfile).parent
    manifest = read_json(directory / "package.json")
    if not isinstance(manifest, dict):
        raise Unreadable("the package.json beside the lockfile is not a JSON object")
    found = []
    for name in os.listdir(directory):
        # In any case: CI's filesystem tells the spellings apart, and a developer's may not.
        if name.casefold() == SHRINKWRAP:
            found.append(f"{name}: npm reads it in place of the lockfile this check judges")
    found += dependency_refusals("package.json", None, manifest)
    found += override_refusals(manifest.get("overrides", {}))
    found += refusals(packages)
    return len(packages) - (1 if "" in packages else 0), found


def main(argv):
    if len(argv) > 1:
        print("usage: lockfile_check.py [package-lock.json]", file=sys.stderr)
        return 2
    lockfile = Path(argv[0]) if argv else default_lockfile()
    try:
        checked, found = check(lockfile)
    except Unreadable as error:
        print(f"::error::{error}", file=sys.stderr)
        return 2
    for line in found:
        print(f"::error::{lockfile}: {line}")
    if found:
        print(f"{len(found)} refusal(s) among {checked} package(s)", file=sys.stderr)
        return 1
    print(f"{checked} package(s), every one resolved on {REGISTRY} with an integrity")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

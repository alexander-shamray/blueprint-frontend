"""The lockfile check's suite, over lockfiles written to a temporary directory.

    cd tools/lockfile-check && python -m unittest
"""

import contextlib
import copy
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import lockfile_check
from lockfile_check import REGISTRY, Unreadable, check, default_lockfile, main

DEFAULT = default_lockfile()


def digest(character):
    """An `integrity` of npm's shape, told from another by the character it repeats."""
    return f"sha512-{character * 86}=="


GOOD = {
    "name": "blueprint-frontend",
    "version": "0.0.0",
    "lockfileVersion": 3,
    "requires": True,
    "packages": {
        "": {"name": "blueprint-frontend", "version": "0.0.0"},
        "node_modules/left-pad": {
            "version": "1.3.0",
            "resolved": f"{REGISTRY}left-pad/-/left-pad-1.3.0.tgz",
            "integrity": digest("B"),
        },
        "node_modules/@scope/pkg": {
            "version": "2.0.0",
            "resolved": f"{REGISTRY}@scope/pkg/-/pkg-2.0.0.tgz",
            "integrity": digest("A"),
        },
        "node_modules/@scope/pkg/node_modules/inner": {
            "version": "1.0.0",
            "resolved": f"{REGISTRY}inner/-/inner-1.0.0.tgz",
            "integrity": digest("F"),
        },
    },
}


class Lockfile:
    """A package-lock.json written from a dict or raw text into a temporary directory,
    beside a package.json that is the project's own unless a test writes another."""

    def __init__(self, test):
        temporary = tempfile.TemporaryDirectory()
        test.addCleanup(temporary.cleanup)
        self.dir = Path(temporary.name)
        self.manifest({"name": "blueprint-frontend", "version": "0.0.0"})

    def manifest(self, document):
        (self.dir / "package.json").write_text(json.dumps(document), encoding="utf-8")

    def write(self, document=None, text=None):
        path = self.dir / "package-lock.json"
        path.write_text(text if text is not None else json.dumps(document), encoding="utf-8")
        return path


def with_entry(path, **fields):
    """GOOD with one entry's fields set, a field given None removed."""
    document = copy.deepcopy(GOOD)
    entry = document["packages"].setdefault(path, {"version": "1.0.0"})
    for key, value in fields.items():
        if value is None:
            entry.pop(key, None)
        else:
            entry[key] = value
    return document


class Refusals(unittest.TestCase):
    def setUp(self):
        self.lockfile = Lockfile(self)

    def refused(self, document):
        _, found = check(self.lockfile.write(document))
        return found

    def test_a_clean_lockfile_has_none_and_counts_every_entry_but_the_root(self):
        checked, found = check(self.lockfile.write(GOOD))
        self.assertEqual(found, [])
        self.assertEqual(checked, 3)

    def test_a_resolved_on_another_host_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", resolved="https://evil.example/left-pad-1.3.0.tgz"))
        self.assertEqual(len(found), 1)
        self.assertIn("node_modules/left-pad", found[0])
        self.assertIn("is not on", found[0])

    def test_a_host_that_only_starts_with_the_registry_name_is_refused(self):
        for resolved in (
            "https://registry.npmjs.org.evil.example/left-pad-1.3.0.tgz",
            "https://registry.npmjs.org@evil.example/left-pad-1.3.0.tgz",
            "https://registry.npmjs.org:8443/left-pad-1.3.0.tgz",
        ):
            with self.subTest(resolved=resolved):
                found = self.refused(with_entry("node_modules/left-pad", resolved=resolved))
                self.assertEqual(len(found), 1, found)

    def test_plain_http_to_the_registry_is_refused(self):
        found = self.refused(with_entry(
            "node_modules/left-pad",
            resolved="http://registry.npmjs.org/left-pad-1.3.0.tgz"))
        self.assertEqual(len(found), 1)

    def test_a_git_a_file_and_a_link_resolved_are_refused(self):
        for resolved in (
            "git+ssh://git@github.com/someone/left-pad.git#abc123",
            "file:../left-pad",
            "projects/left-pad",
        ):
            with self.subTest(resolved=resolved):
                found = self.refused(with_entry("node_modules/left-pad", resolved=resolved))
                self.assertEqual(len(found), 1, found)

    def test_another_packages_registry_tarball_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", resolved=f"{REGISTRY}evil-pkg/-/evil-pkg-1.0.0.tgz"))
        self.assertEqual(len(found), 1)
        self.assertIn("not this package's own tarball", found[0])

    def test_a_tarball_of_another_version_than_the_entry_names_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", resolved=f"{REGISTRY}left-pad/-/left-pad-1.2.0.tgz"))
        self.assertEqual(len(found), 1)

    def test_a_scope_swapped_for_another_is_refused(self):
        found = self.refused(with_entry("node_modules/@scope/pkg", resolved=f"{REGISTRY}@other/pkg/-/pkg-2.0.0.tgz"))
        self.assertEqual(len(found), 1)

    def test_an_entry_with_no_version_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", version=None))
        self.assertEqual(len(found), 1)

    def test_a_version_that_walks_the_url_to_another_package_is_refused(self):
        # `version` and `resolved` agree, so string equality alone passed it,
        # and the URL normalises to evil-pkg's tarball on the same registry.
        version = "1.0.0/../../../evil-pkg/-/evil-pkg-1.0.0"
        found = self.refused(with_entry(
            "node_modules/left-pad",
            version=version,
            resolved=f"{REGISTRY}left-pad/-/left-pad-{version}.tgz"))
        self.assertEqual(len(found), 1, found)
        self.assertIn("not a plain semver", found[0])

    def test_versions_that_are_not_plain_semver_are_refused(self):
        for version in ("1.0", "01.0.0", "1.0.0-", "1.0.0-a..b", "1.0.0+", "v1.0.0", 1):
            with self.subTest(version=version):
                found = self.refused(with_entry(
                    "node_modules/left-pad",
                    version=version,
                    resolved=f"{REGISTRY}left-pad/-/left-pad-{version}.tgz"))
                self.assertEqual(len(found), 1, found)
                self.assertIn("not a plain semver", found[0])

    def test_semver_with_prerelease_and_build_is_admitted(self):
        version = "2.0.0-rc.1+build-7"
        document = with_entry(
            "node_modules/left-pad",
            version=version,
            resolved=f"{REGISTRY}left-pad/-/left-pad-{version}.tgz")
        self.assertEqual(self.refused(document), [])

    def test_a_dot_segment_or_an_escape_in_the_path_or_url_is_refused(self):
        for path, resolved in (
            ("node_modules/../evil", f"{REGISTRY}../evil/-/evil-1.0.0.tgz"),
            ("node_modules/@scope//pkg", f"{REGISTRY}@scope//pkg/-/pkg-1.0.0.tgz"),
            ("node_modules/left-pad", f"{REGISTRY}left-pad/-/left-pad-1.0.0.tgz?x=1"),
            ("node_modules/%2e%2e", f"{REGISTRY}%2e%2e/-/%2e%2e-1.0.0.tgz"),
        ):
            with self.subTest(path=path):
                document = with_entry(path, version="1.0.0", resolved=resolved, integrity=digest("D"))
                found = [line for line in self.refused(document) if line.startswith(path)]
                self.assertEqual(len(found), 1, found)
                self.assertIn("another package's tarball", found[0])

    def test_a_nested_scoped_package_resolves_to_its_own_tarball(self):
        document = with_entry(
            "node_modules/left-pad/node_modules/@scope/inner",
            version="0.1.0-rc.1",
            resolved=f"{REGISTRY}@scope/inner/-/inner-0.1.0-rc.1.tgz",
            integrity=digest("C"))
        self.assertEqual(self.refused(document), [])

    def test_a_scope_ending_in_node_modules_is_split_on_the_segment_not_the_substring(self):
        own = with_entry(
            "node_modules/@my-node_modules/x",
            version="1.0.0",
            resolved=f"{REGISTRY}@my-node_modules/x/-/x-1.0.0.tgz",
            integrity=digest("D"))
        self.assertEqual(self.refused(own), [])
        other = with_entry(
            "node_modules/@node_modules/evil",
            version="1.0.0",
            resolved=f"{REGISTRY}evil/-/evil-1.0.0.tgz",
            integrity=digest("E"))
        found = self.refused(other)
        self.assertEqual(len(found), 1)
        self.assertIn("node_modules/@node_modules/evil", found[0])
        self.assertIn("not this package's own tarball", found[0])

    def test_an_alias_is_refused_even_with_the_aliased_packages_tarball(self):
        found = self.refused(with_entry(
            "node_modules/left-pad",
            name="evil-pkg",
            version="1.0.0",
            resolved=f"{REGISTRY}evil-pkg/-/evil-pkg-1.0.0.tgz"))
        self.assertEqual(len(found), 1)
        self.assertIn("alias", found[0])

    def test_a_resolved_that_is_not_a_string_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", resolved=["https://x"]))
        self.assertEqual(len(found), 1)

    def test_a_resolved_with_no_integrity_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", integrity=None))
        self.assertEqual(len(found), 1)
        self.assertIn("no `integrity`", found[0])

    def test_an_integrity_that_is_not_one_whole_sha512_digest_is_refused(self):
        whole = digest("B")
        for integrity in (
            "",
            "   ",
            0,
            "x",
            "sha512-",
            "sha512-BBBB",
            "sha1-" + "B" * 27 + "=",
            "sha256-" + "B" * 43 + "=",
            "sha512-" + "B" * 88,
            "sha512-" + "B" * 85 + "==",
            "sha512-" + "B" * 85 + "!==",
            whole + "\n",
            whole + "?x",
            f"{whole} {digest('C')}",
        ):
            with self.subTest(integrity=integrity):
                found = self.refused(with_entry("node_modules/left-pad", integrity=integrity))
                self.assertEqual(len(found), 1, found)
                self.assertIn("not one whole sha512 digest", found[0])

    def test_both_faults_in_one_entry_are_both_named(self):
        found = self.refused(with_entry("node_modules/left-pad", resolved="https://evil.example/x.tgz", integrity=None))
        self.assertEqual(len(found), 2)

    def test_an_entry_with_no_resolved_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", resolved=None, integrity=None))
        self.assertEqual(len(found), 1)
        self.assertIn("no `resolved`", found[0])

    def test_a_bundled_entry_is_refused_wherever_it_sits(self):
        for path in (
            "node_modules/x",
            "node_modules/left-pad/node_modules/x",
            "node_modules/@scope/pkg/node_modules/inner/node_modules/deeper",
        ):
            with self.subTest(path=path):
                found = self.refused(with_entry(path, inBundle=True))
                self.assertEqual(len(found), 1, found)
                self.assertIn("`inBundle`", found[0])

    def test_a_bundled_entry_is_refused_even_with_its_own_tarball_and_hash(self):
        found = self.refused(with_entry("node_modules/left-pad", inBundle=True))
        self.assertEqual(len(found), 1, found)
        self.assertIn("`inBundle`", found[0])

    def test_an_inbundle_that_is_not_false_counts(self):
        for value in ("yes", 1, None, 0):
            with self.subTest(value=value):
                document = copy.deepcopy(GOOD)
                document["packages"]["node_modules/left-pad"]["inBundle"] = value
                self.assertEqual(len(self.refused(document)), 1)
        self.assertEqual(self.refused(with_entry("node_modules/left-pad", inBundle=False)), [])

    def test_an_entry_that_says_it_bundles_another_is_refused(self):
        for field in ("bundleDependencies", "bundledDependencies"):
            for value in (["inner"], True, {"inner": "1.0.0"}, "inner"):
                with self.subTest(field=field, value=value):
                    found = self.refused(with_entry("node_modules/@scope/pkg", **{field: value}))
                    self.assertEqual(len(found), 1, found)
                    self.assertIn(f"`{field}`", found[0])
            for value in (False, []):
                with self.subTest(field=field, value=value):
                    self.assertEqual(self.refused(with_entry("node_modules/@scope/pkg", **{field: value})), [])

    def test_an_install_script_the_check_does_not_name_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", hasInstallScript=True))
        self.assertEqual(len(found), 1)
        self.assertIn("install script", found[0])

    def test_an_install_script_is_judged_by_the_name_and_not_the_path(self):
        nested = "node_modules/left-pad/node_modules/esbuild"
        named = with_entry(
            nested,
            hasInstallScript=True,
            resolved=(
                f"{REGISTRY}esbuild/-/esbuild-1.0.0.tgz"),
            integrity=digest("C"))
        self.assertEqual(self.refused(named), [])
        unnamed = with_entry(
            "node_modules/esbuild/node_modules/left-pad",
            hasInstallScript=True,
            resolved=f"{REGISTRY}left-pad/-/left-pad-1.0.0.tgz",
            integrity=digest("D"))
        self.assertEqual(len(self.refused(unnamed)), 1)

    def test_a_scoped_name_is_matched_whole(self):
        found = self.refused(with_entry("node_modules/@scope/pkg", hasInstallScript=True))
        self.assertEqual(len(found), 1)
        self.assertIn("install script", found[0])

    def test_an_install_script_flag_that_is_not_false_counts(self):
        for value in ("yes", 1):
            with self.subTest(value=value):
                found = self.refused(with_entry("node_modules/left-pad", hasInstallScript=value))
                self.assertEqual(len(found), 1)
        self.assertEqual(self.refused(with_entry("node_modules/left-pad", hasInstallScript=False)), [])

    def test_the_root_entry_is_read_for_its_dependencies_alone(self):
        document = copy.deepcopy(GOOD)
        document["packages"][""]["resolved"] = "https://evil.example/root.tgz"
        self.assertEqual(self.refused(document), [])
        document["packages"][""]["dependencies"] = {"left-pad": "https://evil.example/x.tgz"}
        found = self.refused(document)
        self.assertEqual(len(found), 1, found)
        self.assertIn("the root entry: `dependencies`", found[0])

    def test_an_entry_that_is_not_an_object_is_refused(self):
        document = copy.deepcopy(GOOD)
        document["packages"]["node_modules/odd"] = "1.0.0"
        self.assertEqual(len(self.refused(document)), 1)

    def test_every_offending_entry_is_named_not_only_the_first(self):
        document = with_entry("node_modules/left-pad", integrity=None)
        document["packages"]["node_modules/@scope/pkg"]["resolved"] = "https://evil.example/p.tgz"
        found = self.refused(document)
        self.assertEqual(len(found), 2)
        self.assertTrue(any("left-pad" in line for line in found))
        self.assertTrue(any("@scope/pkg" in line for line in found))


NOT_RANGES = (
    "https://evil.example/x.tgz",
    "http://evil.example/x",
    "git+ssh://git@github.com/a/b.git",
    "git@github.com:a/b.git",
    "github:a/b",
    "a/b",
    "file:../x",
    "../x",
    "./x",
    "/x",
    "~/x",
    "C:x",
    "npm:evil-pkg@1.0.0",
    "npm:evil-pkg",
    "latest",
    "1.0.0-a.tgz",
    "1.0.0-a.tgz ",
    "1.0.0-a.TAR.GZ",
    "1.0.0-a.tar",
    "^1.0.0 || https://evil.example/x.tgz",
    "^1.0.0 latest",
    "1-beta",
    "1.2.3.4",
    None,
    1,
    ["1.0.0"],
    {"version": "1.0.0"},
)


class Dependencies(unittest.TestCase):
    """A dependency is a range, in the lockfile's entries and in package.json alike."""

    ALIAS = {
        "@typescript/native": "npm:typescript@>=7.1.0-dev.20261009.1 || >=7.1.0-beta <7.1.0-dev"}

    def setUp(self):
        self.lockfile = Lockfile(self)

    def refused(self, document):
        _, found = check(self.lockfile.write(document))
        return found

    def test_a_dependency_that_is_no_range_is_refused(self):
        for spec in NOT_RANGES:
            with self.subTest(spec=spec):
                found = self.refused(with_entry("node_modules/left-pad", dependencies={"x": spec}))
                self.assertEqual(len(found), 1, found)
                self.assertIn("node_modules/left-pad: `dependencies` has 'x'", found[0])

    def test_every_dependency_field_is_read(self):
        for field in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
            with self.subTest(field=field):
                found = self.refused(with_entry(
                    "node_modules/left-pad",
                    **{field: {"x": "https://evil.example/x.tgz"}}))
                self.assertEqual(len(found), 1, found)
                self.assertIn(f"`{field}`", found[0])

    def test_the_ranges_npm_reads_are_admitted(self):
        for spec in (
            "",
            "*",
            "x",
            "3",
            "1.6.x",
            "1.2.3",
            "v1.2.3",
            "=0.157.0",
            "^1.0.0-beta.2+build.7",
            "~> 1.2",
            ">= 3 < 9",
            "1.2.3 - 2.3",
            "^1.7.1 || 2.0.0-beta.2",
            "^3||^4",
            ">=7.24.0  <7.24.7",
            " ^1.0.0 ",
        ):
            with self.subTest(spec=spec):
                self.assertEqual(self.refused(with_entry("node_modules/left-pad", dependencies={"x": spec})), [])

    def test_a_dependency_map_that_is_not_an_object_is_refused(self):
        found = self.refused(with_entry("node_modules/left-pad", dependencies=["x"]))
        self.assertEqual(len(found), 1, found)

    def estree(self, name="@typescript-eslint/typescript-estree", **fields):
        return with_entry(
            f"node_modules/{name}",
            version="1.0.0",
            integrity=digest("C"),
            resolved=f"{REGISTRY}{name}/-/{name.split('/')[-1]}-1.0.0.tgz",
            **fields)

    def test_the_one_peer_alias_is_admitted(self):
        self.assertEqual(self.refused(self.estree(peerDependencies=self.ALIAS)), [])

    def test_the_peer_alias_is_admitted_nowhere_else(self):
        alias = self.ALIAS["@typescript/native"]
        for name, document in {
            "another package": self.estree(name="evil-pkg", peerDependencies=self.ALIAS),
            "another field": self.estree(dependencies=self.ALIAS),
            "another dependency": self.estree(peerDependencies={"typescript": alias}),
            "another target": self.estree(
                peerDependencies={"@typescript/native": "npm:evil-pkg@1.0.0"}),
            "no range": self.estree(
                peerDependencies={"@typescript/native": "npm:typescript@https://evil.example/x"}),
        }.items():
            with self.subTest(name):
                self.assertEqual(len(self.refused(document)), 1)

    def test_a_dependency_of_package_json_that_is_no_range_is_refused(self):
        self.lockfile.manifest({"devDependencies": {"left-pad": "https://evil.example/x.tgz"}})
        found = self.refused(GOOD)
        self.assertEqual(len(found), 1, found)
        self.assertIn("package.json: `devDependencies`", found[0])


class Overrides(unittest.TestCase):
    """`overrides` replaces a dependency's range, so what it names is a range too."""

    def setUp(self):
        self.lockfile = Lockfile(self)

    def refused(self, overrides):
        self.lockfile.manifest({"dependencies": {"left-pad": "1.3.0"}, "overrides": overrides})
        _, found = check(self.lockfile.write(GOOD))
        return found

    def test_an_override_that_is_no_range_is_refused_at_any_depth(self):
        for spec in NOT_RANGES[:-1]:
            for overrides in ({"x": spec}, {"x": {".": spec}}, {"x": {"y": {"z@^1": spec}}}):
                with self.subTest(overrides=overrides):
                    found = self.refused(overrides)
                    self.assertEqual(len(found), 1, found)
                    self.assertIn("package.json: `overrides`", found[0])

    def test_a_key_whose_own_spec_is_no_range_is_refused(self):
        # With no `.` value npm installs the key's spec itself.
        for key in ("x@https://evil.example/x.tgz", "@scope/x@npm:evil-pkg@1.0.0"):
            with self.subTest(key=key):
                found = self.refused({key: {"y": "1.0.0"}})
                self.assertEqual(len(found), 1, found)
                self.assertIn("key", found[0])

    def test_a_range_and_a_reference_to_a_direct_dependency_are_admitted(self):
        self.assertEqual(self.refused({"minimatch": "11.0.10", "@scope/x@^2": {".": "2.1.0", "y": "$left-pad"}}), [])

    def test_overrides_that_are_not_an_object_are_refused(self):
        self.assertEqual(len(self.refused(["x"])), 1)


class Shrinkwrap(unittest.TestCase):
    """npm reads an npm-shrinkwrap.json and not the package-lock.json beside it."""

    def test_one_beside_the_lockfile_is_refused_whatever_it_holds(self):
        for text in (json.dumps(GOOD), ""):
            with self.subTest(text=text[:10]):
                lockfile = Lockfile(self)
                (lockfile.dir / "npm-shrinkwrap.json").write_text(text, encoding="utf-8")
                _, found = check(lockfile.write(GOOD))
                self.assertEqual(len(found), 1, found)
                self.assertIn("npm-shrinkwrap.json", found[0])

    def test_one_in_another_case_is_refused_on_every_filesystem(self):
        lockfile = Lockfile(self)
        (lockfile.dir / "NPM-Shrinkwrap.json").write_text("{}", encoding="utf-8")
        _, found = check(lockfile.write(GOOD))
        self.assertEqual(len(found), 1, found)
        self.assertIn("NPM-Shrinkwrap.json", found[0])

    def test_an_entry_whose_package_brings_its_own_is_refused(self):
        lockfile = Lockfile(self)
        for value in (True, "yes", 1):
            with self.subTest(value=value):
                _, found = check(lockfile.write(
                    with_entry("node_modules/left-pad", hasShrinkwrap=value)))
                self.assertEqual(len(found), 1, found)
                self.assertIn("`hasShrinkwrap`", found[0])
        _, found = check(lockfile.write(
            with_entry("node_modules/left-pad", hasShrinkwrap=False)))
        self.assertEqual(found, [])


class Unreadables(unittest.TestCase):
    """A lockfile this check cannot read is never reported clean."""

    def setUp(self):
        self.lockfile = Lockfile(self)

    def test_another_lockfile_version_is_unreadable(self):
        for version in (1, 2, 4, "3", None):
            with self.subTest(version=version):
                document = copy.deepcopy(GOOD)
                document["lockfileVersion"] = version
                with self.assertRaises(Unreadable):
                    check(self.lockfile.write(document))

    def test_a_legacy_dependencies_map_is_unreadable(self):
        document = copy.deepcopy(GOOD)
        document["dependencies"] = {"left-pad": {"resolved": "https://evil.example/x.tgz"}}
        with self.assertRaises(Unreadable):
            check(self.lockfile.write(document))

    def test_a_missing_empty_or_wrong_packages_map_is_unreadable(self):
        for packages in (None, {}, [], "x"):
            with self.subTest(packages=packages):
                document = copy.deepcopy(GOOD)
                if packages is None:
                    del document["packages"]
                else:
                    document["packages"] = packages
                with self.assertRaises(Unreadable):
                    check(self.lockfile.write(document))

    def test_text_that_is_not_json_or_not_an_object_is_unreadable(self):
        for text in ("", "{", "[]", "3"):
            with self.subTest(text=text):
                with self.assertRaises(Unreadable):
                    check(self.lockfile.write(text=text))

    def test_a_missing_file_is_unreadable(self):
        with self.assertRaises(Unreadable):
            check(self.lockfile.dir / "absent.json")

    def test_a_package_json_that_is_missing_or_not_an_object_is_unreadable(self):
        path = self.lockfile.write(GOOD)
        manifest = self.lockfile.dir / "package.json"
        for text in ("", "{", "[]"):
            with self.subTest(text=text):
                manifest.write_text(text, encoding="utf-8")
                with self.assertRaises(Unreadable):
                    check(path)
        manifest.unlink()
        with self.assertRaises(Unreadable):
            check(path)


class ExitCodes(unittest.TestCase):
    """What CI reads: 0 clean, 1 refused, 2 unreadable or misused."""

    def setUp(self):
        self.lockfile = Lockfile(self)

    def run_main(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_clean_exits_0(self):
        code, out, _ = self.run_main([str(self.lockfile.write(GOOD))])
        self.assertEqual(code, 0)
        self.assertIn("3 package(s)", out)

    def test_a_refusal_exits_1_with_an_error_annotation_per_entry(self):
        document = with_entry("node_modules/left-pad", integrity=None)
        code, out, _ = self.run_main([str(self.lockfile.write(document))])
        self.assertEqual(code, 1)
        self.assertEqual(out.count("::error::"), 1)

    def test_unreadable_exits_2(self):
        code, _, err = self.run_main([str(self.lockfile.write(text="{"))])
        self.assertEqual(code, 2)
        self.assertIn("::error::", err)

    def test_two_arguments_exit_2(self):
        code, _, _ = self.run_main(["a", "b"])
        self.assertEqual(code, 2)

    def test_an_explicit_path_never_computes_the_default(self):
        # A copy fewer than two directories below the root has no `parents[2]`.
        path = self.lockfile.write(GOOD)
        with mock.patch.object(lockfile_check, "default_lockfile", side_effect=IndexError):
            code, _, _ = self.run_main([str(path)])
        self.assertEqual(code, 0)

    def test_the_script_runs_as_ci_runs_it(self):
        path = self.lockfile.write(with_entry("node_modules/left-pad", integrity=None))
        script = Path(lockfile_check.__file__)
        result = subprocess.run([sys.executable, str(script), str(path)], capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 1, result.stderr)


class TheRealLockfile(unittest.TestCase):
    """The subject is what the gate looks at: this checkout's own lockfile."""

    def test_the_default_is_the_repository_root_lockfile(self):
        self.assertEqual(DEFAULT.name, "package-lock.json")
        self.assertTrue((DEFAULT.parent / "package.json").is_file(), DEFAULT)

    def test_it_passes_and_reads_every_entry(self):
        checked, found = check(DEFAULT)
        self.assertEqual(found, [])
        packages = json.loads(DEFAULT.read_text(encoding="utf-8"))["packages"]
        self.assertEqual(checked, len(packages) - 1)
        self.assertGreater(checked, 100, "a lockfile this small is not the one CI installs")


if __name__ == "__main__":
    unittest.main()

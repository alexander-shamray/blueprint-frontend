"""The package stamp's suite: the refusals over a tree built here, and the real manifests.

    cd tools/packages && py -3.14 -m unittest
"""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import packages
from packages import PACKAGES, PLACEHOLDER, REGISTRY, ROOT, SCOPE, imported, main

CORE = f"{SCOPE}core"
PINS = {"@angular/core": "22.3.0", "rxjs": "7.8.2"}
PEERS = {"core": ["@angular/core", "rxjs"], "auth": [CORE, "@angular/core"], "assistant": [CORE]}


class Tree:
    """A built `dist/packages/` and the application's manifest, every part changeable."""

    def __init__(self, root):
        self.root = root
        self.write("package.json", {"dependencies": dict(PINS)})
        for area, peers in PEERS.items():
            self.write(
                f"dist/packages/{area}/package.json",
                {
                    "name": f"{SCOPE}{area}",
                    "version": PLACEHOLDER,
                    "publishConfig": {"registry": REGISTRY},
                    "peerDependencies": {peer: PLACEHOLDER for peer in peers},
                    "dependencies": {"tslib": "^2.3.0"},
                })
            self.bundle(area, "".join(f'import {{ a }} from "{peer}";\n' for peer in peers))

    def path(self, rel):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, rel, document):
        self.path(rel).write_text(json.dumps(document), encoding="utf-8")

    def read(self, area):
        path = self.root / "dist" / "packages" / area / "package.json"
        return json.loads(path.read_text(encoding="utf-8"))

    def change(self, area, **fields):
        self.write(f"dist/packages/{area}/package.json", {**self.read(area), **fields})

    def bundle(self, area, text):
        self.path(f"dist/packages/{area}/fesm2022/{area}.mjs").write_text(text, encoding="utf-8")
        self.types(area, "export {};\n")

    def types(self, area, text):
        self.path(f"dist/packages/{area}/types/{area}.d.ts").write_text(text, encoding="utf-8")


class Stamp(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.tree = Tree(Path(scratch.name))

    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(list(argv), self.tree.root)
        return code, out.getvalue() + err.getvalue()

    def refused(self, expected):
        before = [self.tree.read(area) for area in PACKAGES]
        code, output = self.run_main("stamp", "1.2.3")
        self.assertEqual(1, code, output)
        self.assertIn(expected, output)
        self.assertEqual(before, [self.tree.read(area) for area in PACKAGES], "nothing is written")

    def test_every_package_takes_the_version_and_its_ranges(self):
        code, output = self.run_main("stamp", "1.2.3-rc.1")
        self.assertEqual(0, code, output)
        for area in PACKAGES:
            self.assertEqual("1.2.3-rc.1", self.tree.read(area)["version"])
        self.assertEqual({"@angular/core": "^22.3.0", "rxjs": "^7.8.2"}, self.tree.read("core")["peerDependencies"])
        self.assertEqual({CORE: "1.2.3-rc.1", "@angular/core": "^22.3.0"}, self.tree.read("auth")["peerDependencies"])

    def test_an_import_with_no_peer_is_refused(self):
        self.tree.bundle("assistant", f'import {{ a }} from "{CORE}";\nimport "rxjs";\n')
        self.refused("imports rxjs and declares no peer for it")

    def test_an_alias_left_in_a_bundle_is_refused(self):
        self.tree.bundle("assistant", f'import "{CORE}";\nimport {{ a }} from "@core/api/types";\n')
        self.refused("imports @core/api and declares no peer for it")

    def test_a_peer_nothing_imports_is_refused(self):
        self.tree.bundle("core", 'import { a } from "rxjs";\n')
        self.refused("declares the peer @angular/core and imports nothing from it")

    def test_a_peer_only_a_declaration_names_is_used(self):
        self.tree.bundle("core", 'import { a } from "rxjs";\n')
        self.tree.types("core", 'declare const b: import("@angular/core").Signal<boolean>;\n')
        code, output = self.run_main("stamp", "1.2.3")
        self.assertEqual(0, code, output)

    def test_a_declaration_naming_no_peer_is_refused(self):
        self.tree.types("assistant", 'import { Observable } from "rxjs";\n')
        self.refused("imports rxjs and declares no peer for it")

    def test_a_peer_the_application_does_not_pin_exactly_is_refused(self):
        for pin in ("^7.8.2", "7", None):
            with self.subTest(pin=pin):
                self.tree.write("package.json", {"dependencies": {**PINS, "rxjs": pin}})
                self.refused("peer rxjs has no exact pin")

    def test_a_second_stamp_is_refused(self):
        self.assertEqual(0, self.run_main("stamp", "1.2.3")[0])
        self.refused("build it again")

    def test_a_written_range_is_refused(self):
        self.tree.change("core", peerDependencies={"@angular/core": "*", "rxjs": PLACEHOLDER})
        self.refused("peer @angular/core is '*'")

    def test_another_registry_is_refused(self):
        self.tree.change("auth", publishConfig={"registry": "https://registry.npmjs.org"})
        self.refused("publishConfig does not name")

    def test_another_name_is_refused(self):
        self.tree.change("auth", name="auth")
        self.refused("the manifest is named 'auth'")

    def test_a_package_with_no_bundle_or_no_types_is_refused(self):
        (self.tree.root / "dist/packages/core/fesm2022/core.mjs").unlink()
        (self.tree.root / "dist/packages/auth/types/auth.d.ts").unlink()
        self.refused(f"{CORE}: no .mjs file was built")
        self.refused(f"{SCOPE}auth: no .d.ts file was built")

    def test_a_package_that_was_not_built_is_unreadable(self):
        (self.tree.root / "dist/packages/auth/package.json").unlink()
        self.assertEqual(2, self.run_main("stamp", "1.2.3")[0])

    def test_a_version_npm_would_not_take_is_a_usage_error(self):
        for version in (
            "",
            "1.2",
            "v1.2.3",
            "01.2.3",
            "1.2.3+build",
            "1.2.3-",
            "1.2.3 ",
            "latest",
            "1.2.3\n",
            "1.2.3-01",
            "1.2.3-rc.01",
            "1.2.3-rc..1",
            "$(id)"
        ):
            with self.subTest(version=version):
                self.assertEqual(2, self.run_main("stamp", version)[0])
        self.assertEqual(2, self.run_main()[0])
        self.assertEqual(2, self.run_main("stamp")[0])


class Imports(unittest.TestCase):
    def test_every_way_a_bundle_names_a_module(self):
        bundle = "\n".join([
            'import * as i0 from "@angular/core";',
            'import { HttpClient,\n  HttpHeaders } from "@angular/common/http";',
            "import 'side-effect/deep';",
            'export { a } from "re-export";',
            'const b = () => import("called");',
            'import { c } from "./own.mjs";',
            'const d = "import { e } from \'not-one\'";',
        ])
        self.assertEqual(
            {"@angular/core", "@angular/common", "side-effect", "re-export", "called"},
            imported(bundle))


class RealManifests(unittest.TestCase):
    """What the stamp would refuse in a manifest, read before anything is built."""

    def test_the_packages_are_the_directories_under_projects(self):
        found = {path.parent.name for path in (ROOT / "projects").glob("*/package.json")}
        self.assertEqual(set(PACKAGES), found)

    def test_each_manifest_is_left_for_the_stamp_and_names_a_pinned_peer(self):
        pins = packages.read_json(ROOT / "package.json")["dependencies"]
        for area in PACKAGES:
            manifest = packages.read_json(ROOT / "projects" / area / "package.json")
            with self.subTest(area=area):
                bundle = "".join(f'import "{peer}";\n' for peer in manifest["peerDependencies"])
                built = {"a.mjs": bundle, "a.d.ts": ""}
                _, problems = packages.stamped(area, manifest, built, "1.2.3", pins)
                self.assertEqual([], problems)


if __name__ == "__main__":
    unittest.main()

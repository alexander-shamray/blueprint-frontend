"""The installed check's suite, over trees written to a temporary directory.

    cd tools/installed-check && python -m unittest
"""

import contextlib
import copy
import io
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import installed_check
from installed_check import RECORD, main

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
REGISTRY = "https://registry.npmjs.org/"
PAD = "node_modules/left-pad"
OTHER = "node_modules/@scope/other-platform"

LOCKED = {
    "": {"name": "blueprint-frontend", "version": "0.0.0"},
    PAD: {"version": "1.3.0", "resolved": f"{REGISTRY}left-pad/-/left-pad-1.3.0.tgz", "integrity": "sha512-BBBB"},
    OTHER: {
        "version": "2.0.0",
        "resolved": f"{REGISTRY}@scope/other-platform/-/other-platform-2.0.0.tgz",
        "integrity": "sha512-AAAA",
        "optional": True,
        "os": ["aix"]},
}
INSTALLED = {PAD: LOCKED[PAD]}


class Tree(unittest.TestCase):
    def setUp(self):
        held = tempfile.TemporaryDirectory()
        self.addCleanup(held.cleanup)
        self.root = Path(held.name)

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="")

    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main([*argv])
        return code, out.getvalue() + err.getvalue()

    def installed(self, locked=None, installed=None, version=3):
        for rel, packages in (
            ("package-lock.json", LOCKED if locked is None else locked),
            (RECORD, INSTALLED if installed is None else installed)
        ):
            self.write(rel, json.dumps({"lockfileVersion": version, "packages": packages}))
        return self.run_main("installed", str(self.root))

    def settings(self, text):
        self.write(".npmrc", text)
        return self.run_main("settings", str(self.root))

    def refused(self, result, *said):
        code, printed = result
        self.assertEqual(1, code, printed)
        self.assertEqual(1, printed.count("::error::"), printed)
        for word in said:
            self.assertIn(word, printed)


class Installed(Tree):
    def test_the_lockfiles_own_tree_passes_without_the_other_platforms_package(self):
        code, printed = self.installed()
        self.assertEqual(0, code, printed)
        self.assertIn("1 package(s) installed", printed)
        self.assertIn("1 optional one(s) left out", printed)

    def test_a_changed_name_version_address_or_hash_is_refused(self):
        for field, value in (
            ("name", "right-pad"),
            ("version", "1.3.1"),
            ("resolved", f"{REGISTRY}right-pad/-/right-pad-1.3.0.tgz"),
            ("integrity", "sha512-CCCC")
        ):
            with self.subTest(field=field):
                self.refused(self.installed(installed={PAD: {**LOCKED[PAD], field: value}}), PAD, f"`{field}`", value)

    def test_a_missing_or_blank_hash_is_refused_though_the_lockfile_agrees(self):
        for integrity in ({}, {"integrity": " "}, {"integrity": None}):
            with self.subTest(integrity=integrity):
                entry = {key: value for key, value in LOCKED[PAD].items() if key != "integrity"} | integrity
                self.refused(self.installed({**LOCKED, PAD: entry}, {PAD: entry}), PAD, "no `integrity`")

    def test_a_package_the_lockfile_does_not_hold_is_refused(self):
        self.refused(
            self.installed(installed={**INSTALLED, "node_modules/extra": LOCKED[PAD]}),
            "node_modules/extra",
            "no such entry")

    def test_a_package_left_out_is_refused_unless_it_is_optional(self):
        self.refused(self.installed(installed={OTHER: LOCKED[OTHER]}), PAD, "not optional")
        for kind in ("optional", "devOptional"):
            with self.subTest(kind=kind):
                locked = copy.deepcopy(LOCKED)
                locked[PAD][kind] = True
                self.assertEqual(0, self.installed(locked, {OTHER: LOCKED[OTHER]})[0])

    def test_a_tree_it_cannot_read_exits_2(self):
        self.assertEqual(2, self.run_main("installed", str(self.root))[0])
        self.assertEqual(2, self.installed(version=2)[0])
        self.assertEqual(2, self.installed(installed={})[0])
        self.assertEqual(2, self.installed(installed={PAD: "1.3.0"})[0])
        self.installed()
        self.write(RECORD, "{")
        self.assertEqual(2, self.run_main("installed", str(self.root))[0])


class Settings(Tree):
    def test_comments_blanks_and_the_admitted_line_pass(self):
        code, printed = self.settings("# why\n; and\n\r\n  ignore-scripts=true\r\n")
        self.assertEqual(0, code, printed)

    def test_a_file_without_the_line_that_stops_install_scripts_is_refused(self):
        for text in ("", "# ignore-scripts=true\n"):
            with self.subTest(text=text):
                self.refused(self.settings(text), "ignore-scripts=true", "not set")

    def test_no_file_exits_2(self):
        self.assertEqual(2, self.run_main("settings", str(self.root))[0])

    def test_any_other_line_is_refused(self):
        for line in (
            "registry=https://registry.example.invalid/",
            "@angular:registry=https://registry.example.invalid/",
            "omit=dev",
            "omit[]=dev",
            "loglevel=error",
            "offline=true",
            "dry-run=true",
            "ignore-scripts=false",
            "ignore-scripts = true",
            "[section]",
            "\ufeffomit=dev"
        ):
            with self.subTest(line=line):
                self.refused(self.settings(f"ignore-scripts=true\n{line}\n"))

    def test_a_carriage_return_alone_ends_a_comment_as_it_does_for_npm(self):
        self.refused(self.settings("ignore-scripts=true\n# a comment\romit=dev\n"), "omit=dev")

    def test_a_file_that_is_not_utf_8_exits_2(self):
        (self.root / ".npmrc").write_bytes(b"\xff")
        self.assertEqual(2, self.run_main("settings", str(self.root))[0])


class Misuse(Tree):
    def test_any_other_argument_list_exits_2(self):
        for argv in ((), ("other",), ("settings", ".", ".")):
            with self.subTest(argv=argv):
                self.assertEqual(2, self.run_main(*argv)[0])


class Checkout(Tree):
    """The subject is what CI looks at: this checkout's settings, and every workflow that installs."""

    def test_the_root_settings_pass_as_ci_runs_the_script(self):
        done = subprocess.run(
            [sys.executable, installed_check.__file__, "settings"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False)
        self.assertEqual(0, done.returncode, done.stdout + done.stderr)

    @staticmethod
    def jobs(path):
        """Each job's text by name, comment lines left out."""
        lines = [line for line in path.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#")]
        parts = re.split(r"^  ([\w-]+):$", "\n".join(lines).split("\njobs:\n", 1)[-1], flags=re.MULTILINE)
        return dict(zip(parts[1::2], parts[2::2]))

    def test_every_workflow_that_installs_the_root_tree_is_named(self):
        installing = {path.name for path in WORKFLOWS.glob("*.y*ml")
                      if any("npm ci" in text for text in self.jobs(path).values())}
        # gates.yml installs the duplication gate's own small tree, from a lockfile of its own.
        self.assertEqual({"ci.yml", "publish-packages.yml", "game-day.yml", "emulator.yml", "gates.yml"}, installing)

    def test_the_settings_are_judged_before_each_install_and_the_tree_straight_after(self):
        judged = [("ci.yml", "audit"), ("ci.yml", "commits")]
        judged += [(name, job) for name in ("publish-packages.yml", "game-day.yml", "emulator.yml")
                   for job, text in self.jobs(WORKFLOWS / name).items() if "npm ci" in text]
        self.assertEqual(6, len(judged))
        for name, job in judged:
            with self.subTest(workflow=name, job=job):
                text = self.jobs(WORKFLOWS / name)[job]
                self.assertTrue(self.judged(text))

    def judged(self, text):
        """Whether the job judges its settings, installs once, and judges the tree before any other command of npm's."""
        # The command, not the words: a step's name says them too.
        parts = re.split(r"^ *(?:- run: )?npm ci\b", text, flags=re.MULTILINE)
        if len(parts) != 2 or not re.search(r"installed_check\.py\"? settings$", parts[0], re.MULTILINE):
            return False
        between, *rest = re.split(r"installed_check\.py\"? installed$", parts[1], flags=re.MULTILINE)
        return len(rest) == 1 and not re.search(r"\b(npm (run|test|audit)|npx|node)\b", between)

    def test_a_step_moved_out_of_that_order_is_seen(self):
        settings, install, tree = (
            "      - run: python3 installed_check.py settings\n",
            "      - run: npm ci\n",
            "      - name: What npm ci installed\n        run: python installed_check.py installed\n")
        self.assertTrue(self.judged(settings + install + tree))
        for steps in (
            install + settings + tree,
            install + tree + settings,
            settings + tree + install,
            settings + install,
            settings + install + "      - run: npx cap sync\n" + tree
        ):
            with self.subTest(steps=steps):
                self.assertFalse(self.judged(steps))


if __name__ == "__main__":
    unittest.main()

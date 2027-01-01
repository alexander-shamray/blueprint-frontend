"""The Playwright image's suite: the pin's rule, and that both workflows and Dependabot hold to it.

    cd tools/playwright-image && python -m unittest
"""

import contextlib
import copy
import io
import json
import re
import tempfile
import unittest
from pathlib import Path

import playwright_image
from playwright_image import LOCKED, PACKAGE, ROOT, judge, main

DIGEST = "sha256:" + "a" * 64
IMAGE = f"mcr.microsoft.com/playwright:v1.2.3-noble@{DIGEST}"
MANIFEST = {"devDependencies": {PACKAGE: "1.2.3"}}
LOCK = {"packages": {f"node_modules/{name}": {"version": "1.2.3"} for name in LOCKED}}


def code(name):
    """A workflow without its comment lines, so prose about a command is not the command."""
    text = (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


class Rule(unittest.TestCase):
    def test_one_version_everywhere_passes(self):
        self.assertEqual((IMAGE, []), judge(f"# why\nFROM {IMAGE}\n", MANIFEST, LOCK))

    def test_an_image_not_pinned_whole_is_refused(self):
        for image in (
            "mcr.microsoft.com/playwright:v1.2.3-noble",
            f"mcr.microsoft.com/playwright@{DIGEST}",
            f"mcr.microsoft.com/playwright:latest@{DIGEST}",
            f"example.com/playwright:v1.2.3-noble@{DIGEST}",
            IMAGE[:-1],
            f"{IMAGE} AS browsers",
        ):
            with self.subTest(image=image):
                found, problems = judge(f"FROM {image}\n", MANIFEST, LOCK)
                self.assertIsNone(found)
                self.assertEqual(1, len(problems))

    def test_no_from_line_or_two_is_refused(self):
        for text in ("", f"FROM {IMAGE}\nFROM {IMAGE}\n"):
            with self.subTest(text=text):
                self.assertIsNone(judge(text, MANIFEST, LOCK)[0])

    def test_each_version_that_differs_or_is_missing_is_named(self):
        for pin in ("1.2.4", "^1.2.3", None):
            with self.subTest(manifest=pin):
                _, problems = judge(f"FROM {IMAGE}\n", {"devDependencies": {PACKAGE: pin}}, LOCK)
                self.assertEqual(1, len(problems))
                self.assertIn("package.json's", problems[0])
        for name in LOCKED:
            with self.subTest(locked=name):
                lock = copy.deepcopy(LOCK)
                lock["packages"][f"node_modules/{name}"]["version"] = "1.2.4"
                _, problems = judge(f"FROM {IMAGE}\n", MANIFEST, lock)
                self.assertEqual([f"the image is Playwright 1.2.3, and package-lock.json's {name} is 1.2.4"], problems)
                del lock["packages"][f"node_modules/{name}"]
                self.assertEqual(1, len(judge(f"FROM {IMAGE}\n", MANIFEST, lock)[1]))


class Checkout(unittest.TestCase):
    def test_the_committed_pin_is_the_playwright_npm_installs(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(0, main(), err.getvalue())
        self.assertRegex(out.getvalue(), playwright_image.IMAGE)

    def test_a_mismatch_exits_one_and_prints_no_image(self):
        with contextlib.ExitStack() as stack:
            root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            (root / "tools/playwright-image").mkdir(parents=True)
            (root / "tools/playwright-image/Dockerfile").write_text(f"FROM {IMAGE}\n", encoding="utf-8")
            (root / "package.json").write_text(json.dumps(MANIFEST), encoding="utf-8")
            (root / "package-lock.json").write_text("{}", encoding="utf-8")
            out = stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            err = stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
            self.assertEqual(1, main(root))
        self.assertEqual("", out.getvalue())
        self.assertEqual(len(LOCKED), err.getvalue().count("::error::"))

    def test_every_job_that_drives_a_browser_starts_the_image(self):
        for name, job, drives in (
            ("ci.yml", "e2e-shard", "npm run e2e"),
            ("ci.yml", "e2e-screenshots", "run.sh --reporter"),
            ("game-day.yml", "run", 'game-day.mts "$SCENARIO"')
        ):
            with self.subTest(workflow=name):
                steps = re.split(r"\n  (?=[\w-]+:\n)", code(name).split(f"\n  {job}:\n", 1)[1])[0]
                start = steps.index("run: bash tools/playwright-image/start.sh")
                self.assertLess(steps.index("run: npm ci"), start)
                self.assertLess(start, steps.index(drives))

    def test_no_workflow_installs_a_browser_or_its_packages(self):
        for path in (ROOT / ".github" / "workflows").glob("*.yml"):
            with self.subTest(workflow=path.name):
                self.assertNotRegex(code(path.name), r"playwright\S*\s+install")

    def test_dependabot_moves_the_image_and_the_package_in_one_pull_request(self):
        text = (ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8")
        entries = text.split("  - package-ecosystem: ")[1:]
        grouped = {entry.split("\n", 1)[0]: entry for entry in entries if "multi-ecosystem-group: playwright\n" in entry}
        self.assertEqual({"npm", "docker"}, set(grouped))
        self.assertIn("directory: /tools/playwright-image\n", grouped["docker"])
        self.assertIn(f"patterns: ['{PACKAGE}']\n", grouped["npm"])
        ordinary = [entry for entry in entries if entry.startswith("npm\n") and entry != grouped["npm"]]
        self.assertEqual(1, len(ordinary))
        self.assertIn(f"- dependency-name: '{PACKAGE}'\n", ordinary[0])


if __name__ == "__main__":
    unittest.main()

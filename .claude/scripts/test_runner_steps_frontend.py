"""That `.harness/config.json`'s `runner_steps` still name steps the workflows have, and which they leave out.

`docs/commands/ship.md`, *Step 6: the runner*, owns what may be named; `gh-checks-rerun.sh` matches an entry.
Run: py -3.12 -m unittest discover -s .claude/scripts -p 'test_runner_steps_frontend.py'
"""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CONFIG = ROOT / ".harness" / "config.json"
# The workflows whose jobs are a pull request's checks.
WORKFLOWS = {path.name: text for path in sorted((ROOT / ".github" / "workflows").glob("*.y*ml"))
             if re.search(r"^  pull_request:", text := path.read_text(encoding="utf-8"), re.MULTILINE)}
STEP = re.compile(r"^      - (.*(?:\n(?:        .*)?(?=\n|$))*)", re.MULTILINE)


def steps(text):
    """Each step's name as the job's page shows it: its own, or `Run ` and its action or its script's first line."""
    for step in STEP.findall(text):
        keys = dict(re.findall(r"^(?: {8})?(name|uses|run): *(.*)$", step, re.MULTILINE))
        if "name" in keys:
            yield keys["name"].strip("'\"")
        elif "uses" in keys:
            yield "Run " + keys["uses"].split(" #")[0]
        elif keys.get("run", "").startswith(("|", ">")):
            yield "Run " + re.search(r"^ {8}run:.*\n\s*(.*)$", step, re.MULTILINE)[1]
        elif "run" in keys:
            yield "Run " + keys["run"]


def matches(entry, name):
    return name.startswith(entry[:-1]) if entry.endswith("*") else name == entry


class TheRunnersSteps(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.named = json.loads(CONFIG.read_text(encoding="utf-8"))["runner_steps"]
        cls.steps = {name for text in WORKFLOWS.values() for name in steps(text)}

    def runners(self, name):
        return any(matches(entry, name) for entry in self.named)

    def test_the_reader_sees_every_step(self):
        self.assertIn("ci.yml", WORKFLOWS)
        for file, text in WORKFLOWS.items():
            with self.subTest(file):
                begun = re.findall(r"^      - (?:name|uses|run|if|id):", text, re.MULTILINE)
                self.assertEqual(len(list(steps(text))), len(begun))

    def test_each_entry_names_a_step(self):
        for entry in self.named:
            # GitHub adds an action's closing step itself, so no workflow spells one.
            if entry != "Post Run *":
                with self.subTest(entry):
                    self.assertTrue(any(matches(entry, name) for name in self.steps))

    def test_each_action_but_the_analysis_is_the_runners(self):
        for name in self.steps:
            if re.match(r"Run [\w.-]+/[\w./-]+@", name) and not name.startswith("Run github/codeql-action/analyze@"):
                with self.subTest(name):
                    self.assertTrue(self.runners(name))

    def test_a_step_that_judges_the_change_is_its_own(self):
        for name in (
            "Run npm ci",
            "Run npm run lint",
            "Run npm run build",
            "Start the browsers",
            "The npm package.json declares",
            "Fetch the Gradle distribution",
            "The suite, whole or one slice",
            "Install, refusing a deprecated package",
            "Install the pinned jscpd and measure each slice"
        ):
            with self.subTest(name):
                self.assertIn(name, self.steps)
                self.assertFalse(self.runners(name))

    def test_the_step_that_judges_the_manifests_commit_is_its_own(self):
        # A harness sync renames the step, and this suite runs on the tree before it and on the tree after.
        names = self.steps & {
            "Fetch the payload the manifest names",
            "The manifest names a commit of the harness's main"}
        self.assertTrue(names)
        for name in names:
            with self.subTest(name):
                self.assertFalse(self.runners(name))


if __name__ == "__main__":
    unittest.main()

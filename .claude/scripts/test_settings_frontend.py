"""That `.harness/config.json` adds no `Edit` deny, and what the rendered settings leave editable.

`docs/harness-local.md` *Residuals* argues it.
Run: py -3.12 -m unittest discover -s .claude/scripts -p 'test_settings_frontend.py'
"""

import fnmatch
import json
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
SETTINGS = SCRIPTS.parent / "settings.json"
CONFIG = SCRIPTS.parent.parent / ".harness" / "config.json"


def deny():
    return json.loads(SETTINGS.read_text(encoding="utf-8"))["permissions"]["deny"]


def rule_matches(rule, path):
    """Whether an `Edit(...)` rule covers `path`, given from the root. Read
    wide, since the tests ask what a rule must not cover: a leading `/` or
    `./` is the root, `**/` matches at the root too, a pattern with no slash
    matches any one name at any depth, `*` crosses directories, and a rule
    naming a directory covers everything below it, as in gitignore."""
    pattern = rule[len("Edit("):-1]
    if pattern.startswith("./"):
        pattern = pattern[2:]
    elif pattern.startswith("/") and not pattern.startswith("//"):
        pattern = pattern[1:]
    pattern = pattern.rstrip("/")
    patterns = [pattern] + ([pattern[3:]] if pattern.startswith("**/") else [])
    parts = path.split("/")
    names = ["/".join(parts[:end]) for end in range(1, len(parts) + 1)]
    if "/" not in pattern:
        names += parts
    return any(fnmatch.fnmatchcase(name, each) for name in names for each in patterns)


def edit_rules():
    return [rule for rule in deny() if rule.startswith("Edit(")]


class TheToolchainsFilesStayEditable(unittest.TestCase):
    # The trees and files the config denied until blueprint-harness#868, the
    # linter's two, which `/style-pass` edits, and the composition roots.
    EDITABLE = (
        ".github/workflows/ci.yml", ".vscode/tasks.json", "AGENTS.md", ".npmrc",
        "angular.json", "tsconfig.json", "tsconfig.app.json", "tsconfig.spec.json",
        "vitest.config.ts", "vite.config.mts", "playwright.config.ts", "capacitor.config.ts",
        "node_modules/.bin/ng", "eslint.config.js", ".prettierrc",
        "src/app/app.config.ts", "src/app/app.routes.ts",
    )

    def test_this_repositorys_config_adds_no_edit_deny(self):
        config = json.loads(CONFIG.read_text(encoding="utf-8"))["settings"]["deny"]
        self.assertEqual([], [rule for rule in config if rule.strip().startswith("Edit")])

    def test_no_rendered_rule_covers_them(self):
        # The base's denies too, in whichever spelling each is written.
        rules = edit_rules()
        self.assertTrue(rules, "the base denies an Edit of .git, so an empty list is a misread")
        for path in self.EDITABLE:
            for rule in rules:
                with self.subTest(path=path, rule=rule):
                    self.assertFalse(rule_matches(rule, path))

    def test_package_json_is_guarded_by_its_content_not_denied(self):
        # guard-edit-target.py admits a dependency change to a manifest the
        # config names under `manifests` and refuses `scripts` and the rest,
        # so the outright deny, which sent every version bump to the owner,
        # is gone (docs/harness-boundaries.md, *Dependency manifests*).
        raw = json.loads(CONFIG.read_text(encoding="utf-8"))
        self.assertEqual(["package.json"], raw["manifests"])
        for rule in edit_rules():
            for path in ("package.json", "web/package.json"):
                with self.subTest(rule=rule, path=path):
                    self.assertFalse(rule_matches(rule, path))

    def test_the_matcher_reads_every_spelling_of_a_rule(self):
        # The subject of the cases above: a matcher that missed one of these
        # would pass them with that rule in the settings.
        for rule, path in (("Edit(/src/app/**)", "src/app/app.config.ts"),
                           ("Edit(./src/**)", "src/app/app.routes.ts"),
                           ("Edit(**/*.config.ts)", "src/app/app.config.ts"),
                           ("Edit(*.config.ts)", "src/app/app.config.ts"),
                           ("Edit(app.config.ts)", "src/app/app.config.ts"),
                           ("Edit(**/eslint.config.js)", "eslint.config.js"),
                           ("Edit(*.js)", "eslint.config.js"),
                           ("Edit(/.prettierrc)", ".prettierrc"),
                           ("Edit(./.prettierrc)", ".prettierrc"),
                           ("Edit(.prettier*)", ".prettierrc"),
                           # A directory covers what is below it.
                           ("Edit(src)", "src/app/app.config.ts"),
                           ("Edit(app)", "src/app/app.config.ts"),
                           ("Edit(src/app)", "src/app/app.config.ts"),
                           ("Edit(src/app/)", "src/app/app.config.ts"),
                           ("Edit(/src/)", "src/app/app.routes.ts")):
            with self.subTest(rule=rule, path=path):
                self.assertTrue(rule_matches(rule, path))
        for rule, path in (("Edit(**/vite.config.ts)", "src/app/app.config.ts"),
                           ("Edit(**/*.config.mts)", "src/app/app.config.ts"),
                           ("Edit(**/*.config.cjs)", "eslint.config.js"),
                           ("Edit(.github/**)", ".prettierrc"),
                           ("Edit(src/ap)", "src/app/app.config.ts"),
                           ("Edit(app/app.config.ts)", "src/app/app.config.ts")):
            with self.subTest(rule=rule, path=path):
                self.assertFalse(rule_matches(rule, path))

    def test_the_rules_are_edit_and_never_write(self):
        # A `Write(path)` rule matches nothing and stops Claude Code starting.
        for rule in deny():
            with self.subTest(rule=rule):
                self.assertFalse(rule.startswith("Write("))


if __name__ == "__main__":
    unittest.main()

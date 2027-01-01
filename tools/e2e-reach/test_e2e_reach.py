"""The e2e decision's suite: the rule over paths, a real merge read by git, and the skip list held
to the files the `e2e` job reads.

    cd tools/e2e-reach && python -m unittest
"""

import contextlib
import io
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import e2e_reach
from e2e_reach import FILES, KEPT, TREES, main, should_test, unread

ROOT = Path(__file__).resolve().parents[2]

# Every path the skip list names, and a path in none of them, one per test.
LISTED = [f"{tree}x.md" for tree in TREES] + list(FILES)
OUTSIDE = [
    "src/main.ts",
    "e2e/smoke.spec.ts",
    "public/favicon.png",
    "package.json",
    "package-lock.json",
    "angular.json",
    "tsconfig.json",
    "playwright.config.ts",
    ".nvmrc",
    ".npmrc",
    ".gitattributes",
    "capacitor.config.ts",
    "tools/e2e-reach/e2e_reach.py",
    "tools/new-tool/x.py",
    *KEPT,
]


class Rule(unittest.TestCase):
    def test_each_listed_path_alone_skips(self):
        for path in LISTED:
            with self.subTest(path=path):
                self.assertTrue(unread(path))
                self.assertFalse(should_test("pull_request", [path]))

    def test_each_path_outside_the_list_tests(self):
        for path in OUTSIDE:
            with self.subTest(path=path):
                self.assertFalse(unread(path))
                self.assertTrue(should_test("pull_request", [path]))

    def test_one_path_outside_among_listed_ones_tests(self):
        for path in OUTSIDE:
            with self.subTest(path=path):
                self.assertTrue(should_test("pull_request", [*LISTED, path]))

    def test_the_jobs_own_workflow_tests_though_its_tree_is_listed(self):
        for path in KEPT:
            with self.subTest(path=path):
                self.assertTrue(path.startswith(TREES))
                self.assertTrue(should_test("pull_request", [path]))

    def test_case_is_exact_since_a_near_miss_only_costs_a_run(self):
        for path in ("Docs/x.md", "DOCS/x.md", "readme.md", ".GitHub/x.yml"):
            with self.subTest(path=path):
                self.assertTrue(should_test("pull_request", [path]))

    def test_a_prefix_without_its_slash_is_not_the_tree(self):
        for path in ("docsx/a.md", "android.txt", "tools/lockfile-checker/x.py"):
            with self.subTest(path=path):
                self.assertTrue(should_test("pull_request", [path]))

    def test_every_event_but_a_pull_request_tests(self):
        for event in ("push", "workflow_dispatch", "schedule", None, ""):
            with self.subTest(event=event):
                self.assertTrue(should_test(event, ["docs/x.md"]))

    def test_no_paths_or_an_unread_diff_tests(self):
        self.assertTrue(should_test("pull_request", []))
        self.assertTrue(should_test("pull_request", None))


def git(cwd, *args):
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


class Merge(unittest.TestCase):
    """The decision as CI runs it: in a checkout whose HEAD is the pull request's merge commit."""

    def setUp(self):
        held = tempfile.TemporaryDirectory(prefix="e2e-reach-", ignore_cleanup_errors=True)
        self.addCleanup(held.cleanup)
        self.repo = Path(held.name)
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "config", "user.email", "t@example.invalid")
        git(self.repo, "config", "user.name", "t")
        git(self.repo, "config", "commit.gpgsign", "false")
        self.commit("src/main.ts", "base")

    def commit(self, rel, text):
        path = self.repo / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", rel)

    def merge(self, *rels):
        git(self.repo, "switch", "-q", "-c", "topic")
        for rel in rels:
            self.commit(rel, "changed")
        git(self.repo, "switch", "-q", "main")
        self.commit("other/main-moved.txt", "main moved on")
        git(self.repo, "merge", "-q", "--no-ff", "-m", "merge", "topic")

    def decide(self, event="pull_request"):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"GITHUB_EVENT_NAME": event}), \
                contextlib.redirect_stdout(out), contextlib.chdir(self.repo):
            self.assertEqual(main(["e2e_reach.py"]), 0)
        return out.getvalue().strip()

    def test_a_merge_reaching_only_listed_paths_skips(self):
        self.merge("docs/a.md", ".claude/b.py", "README.md")
        self.assertEqual(self.decide(), "test=false")

    def test_the_first_parent_is_the_base_so_mains_own_change_is_not_counted(self):
        self.merge("docs/a.md")
        self.assertEqual(self.decide(), "test=false")

    def test_a_merge_reaching_src_tests(self):
        self.merge("docs/a.md", "src/main.ts")
        self.assertEqual(self.decide(), "test=true")

    def test_a_move_out_of_src_counts_its_old_side(self):
        git(self.repo, "switch", "-q", "-c", "topic")
        (self.repo / "docs").mkdir()
        git(self.repo, "mv", "src/main.ts", "docs/main.ts")
        git(self.repo, "commit", "-q", "-m", "move")
        git(self.repo, "switch", "-q", "main")
        git(self.repo, "merge", "-q", "--no-ff", "-m", "merge", "topic")
        self.assertEqual(self.decide(), "test=true")

    def test_a_head_that_is_no_merge_tests(self):
        self.commit("docs/a.md", "x")
        self.assertEqual(self.decide(), "test=true")

    def test_a_push_tests_whatever_it_changed(self):
        self.merge("docs/a.md")
        self.assertEqual(self.decide("push"), "test=true")

    def test_git_failing_to_answer_tests(self):
        self.merge("docs/a.md")
        with mock.patch.object(e2e_reach, "_git", return_value=None):
            self.assertEqual(self.decide(), "test=true")

    def test_an_argument_is_refused(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(main(["e2e_reach.py", "docs/a.md"]), 2)


# A quoted string in a file the job reads, and an import specifier in one of its specs.
QUOTED = re.compile(r"""["']([^"'\s]+)["']""")
IMPORT = re.compile(r"""(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']""")


def tracked(*patterns):
    out = subprocess.run(
        ["git", "ls-files", "-z", "--", *patterns],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8").stdout
    return [ROOT / rel for rel in out.split("\0") if rel]


class RequiredCheck(unittest.TestCase):
    def test_e2e_reads_the_result_of_every_job_the_decision_starts(self):
        text = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        jobs = dict(re.findall(r"^  ([\w-]+):\n((?:(?:    .*|  #.*)?\n)+)", text.split("\njobs:\n", 1)[1], re.M))
        gated = {name for name, body in jobs.items() if "    if: needs.e2e-reach.outputs.test == 'true'\n" in body}
        self.assertLessEqual({"e2e-shard", "e2e-screenshots"}, gated)
        for name in gated:
            with self.subTest(job=name):
                self.assertRegex(jobs["e2e"], rf"\n?    needs: \[.*\b{name}\b.*\]\n")
                variable = re.search(rf"^ +(\w+): \${{{{ needs\.{name}\.result }}}}$", jobs["e2e"], re.M)
                self.assertIsNotNone(variable, f"{name}'s result is not read")
                self.assertIn(f'if [ "${variable[1]}" != success ]; then', jobs["e2e"])


class Reads(unittest.TestCase):
    """The skip list against what the job reads: a listed tree named by a file the job's install,
    build, server or specs read would be a change the job runs on and the decision skips."""

    def test_no_configuration_the_job_reads_names_a_listed_path(self):
        files = tracked(
            "package.json",
            "angular.json",
            "tsconfig*.json",
            "e2e/tsconfig*.json",
            "playwright.config.*",
            "e2e/screenshots/playwright.config.*",
            ".npmrc")
        names = {f.relative_to(ROOT).as_posix() for f in files}
        self.assertLessEqual({"angular.json", "e2e/tsconfig.json"}, names)
        for file in files:
            # A value is read from its own file's directory, so `../docs/x` in e2e/ is docs/x.
            here = file.parent.relative_to(ROOT).as_posix()
            for value in QUOTED.findall(file.read_text(encoding="utf-8")):
                path = os.path.normpath(os.path.join(here, value)).replace(os.sep, "/")
                with self.subTest(file=file.relative_to(ROOT).as_posix(), value=value):
                    self.assertFalse(unread(path) or unread(path + "/"))

    def test_no_spec_imports_from_a_listed_path(self):
        specs = tracked("e2e/*.ts", "e2e/*.mts", "e2e/**/*.ts", "e2e/**/*.mts")
        self.assertTrue(specs)
        for spec in specs:
            for name in IMPORT.findall(spec.read_text(encoding="utf-8")):
                if not name.startswith("."):
                    continue
                target = (spec.parent / name).resolve()
                with self.subTest(spec=spec.name, name=name):
                    self.assertTrue(target.is_relative_to(ROOT), target)
                    self.assertFalse(unread(target.relative_to(ROOT).as_posix()))


if __name__ == "__main__":
    unittest.main()

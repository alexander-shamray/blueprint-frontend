"""The main-red guard's suite: the decision over a real merge read by git, the causes file's shape,
and the two workflows held to the inputs the decision hands between them.

    cd tools/main-red-guard && python -m unittest
"""

import contextlib
import io
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

from guard import CAUSES, CI, GuardError, decide, load_causes, main, outputs, parse_causes

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"


def _code(name: str) -> str:
    """A workflow without its comment lines, so a commented-out step is no step."""
    lines = (WORKFLOWS / name).read_text(encoding="utf-8").splitlines()
    return "\n".join(line for line in lines if not line.lstrip().startswith("#")) + "\n"


class Repo:
    """A throwaway repository whose HEAD is a pull request's merge: `main` at its first parent."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "guard@example.invalid")
        self.git("config", "user.name", "guard")
        self.git("config", "commit.gpgsign", "false")
        self.write("README.md", "base\n")
        self.commit("base")

    def git(self, *args: str) -> str:
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True,
                              text=True).stdout.strip()

    def write(self, rel: str, text: str) -> None:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def causes(self, causes: list) -> None:
        self.write(CAUSES, json.dumps({"causes": causes}))

    def merge(self, *changes: dict[str, str]) -> list[str]:
        """A branch of one commit per change, merged into `main`; returns each commit's oid."""
        self.git("checkout", "-q", "-b", "topic")
        heads = []
        for change in changes:
            for rel, text in change.items():
                self.write(rel, text)
            heads.append(self.commit("change"))
        self.git("checkout", "-q", "main")
        self.git("merge", "-q", "--no-ff", "-m", "merge", "topic")
        return heads

    def main_moves(self, change: dict[str, str]) -> str:
        """A commit `main` gained after the merge at HEAD was built, which stays checked out."""
        self.git("checkout", "-q", "--detach", "HEAD^1")
        for rel, text in change.items():
            self.write(rel, text)
        oid = self.commit("main moves")
        self.git("checkout", "-q", "main")
        return oid


class Decision(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Repo(Path(tmp.name))
        self.repo.causes([])
        self.repo.commit("causes")

    def test_a_leg_the_pull_requests_run_skipped_runs(self) -> None:
        self.repo.merge({"docs/x.md": "x\n"})
        got = decide(self.repo.root, e2e_tested=False, harness_tested=False)
        self.assertEqual({"e2e": True, "harness": True, "causes": []}, got)

    def test_a_leg_the_pull_requests_run_tested_does_not_run_again(self) -> None:
        self.repo.merge({"src/x.ts": "x\n"})
        got = decide(self.repo.root, e2e_tested=True, harness_tested=False)
        self.assertEqual({"e2e": False, "harness": True, "causes": []}, got)
        got = decide(self.repo.root, e2e_tested=False, harness_tested=True)
        self.assertEqual({"e2e": True, "harness": False, "causes": []}, got)

    def test_a_merge_changing_nothing_runs_nothing(self) -> None:
        self.repo.merge({})
        got = decide(self.repo.root, e2e_tested=False, harness_tested=False)
        self.assertEqual({"e2e": False, "harness": False, "causes": []}, got)

    def test_a_head_that_is_no_merge_is_refused(self) -> None:
        with self.assertRaisesRegex(GuardError, "not a merge commit"):
            decide(self.repo.root, e2e_tested=False, harness_tested=False)

    def test_since_narrows_to_what_changed_after_it(self) -> None:
        first, _ = self.repo.merge({"docs/x.md": "x\n"}, {})
        got = decide(self.repo.root, e2e_tested=False, harness_tested=False, since=first)
        self.assertEqual({"e2e": False, "harness": False, "causes": []}, got)

    def test_since_with_a_later_change_runs_what_was_skipped(self) -> None:
        first, _ = self.repo.merge({"docs/x.md": "x\n"}, {"docs/y.md": "y\n"})
        got = decide(self.repo.root, e2e_tested=False, harness_tested=False, since=first)
        self.assertEqual({"e2e": True, "harness": True, "causes": []}, got)

    def test_a_since_that_is_not_here_reads_the_whole_merge(self) -> None:
        self.repo.merge({"docs/x.md": "x\n"})
        got = decide(self.repo.root, e2e_tested=False, harness_tested=True, since="f" * 40)
        self.assertEqual({"e2e": True, "harness": False, "causes": []}, got)

    def test_a_since_the_head_does_not_hold_reads_the_whole_merge(self) -> None:
        self.repo.git("checkout", "-q", "-b", "sibling")
        self.repo.write("docs/x.md", "x\n")
        sibling = self.repo.commit("the same change elsewhere")
        self.repo.git("checkout", "-q", "main")
        self.repo.merge({"docs/x.md": "x\n"})
        got = decide(self.repo.root, e2e_tested=False, harness_tested=False, since=sibling)
        self.assertEqual({"e2e": True, "harness": True, "causes": []}, got)

    def test_a_cause_runs_where_the_merge_touches_one_of_its_paths(self) -> None:
        cause = {"issue": 7, "paths": ["src/app/core/"], "os": "ubuntu-latest", "run": "true"}
        other = {"issue": 8, "paths": ["android/"], "os": "ubuntu-latest", "run": "true"}
        self.repo.causes([cause, other])
        self.repo.commit("causes")
        self.repo.merge({"src/app/core/x.ts": "x\n"})
        got = decide(self.repo.root, e2e_tested=True, harness_tested=True)
        self.assertEqual({"e2e": False, "harness": False, "causes": [cause]}, got)

    def test_a_cause_listed_after_since_passed_is_asked_of_the_whole_merge(self) -> None:
        cause = {"issue": 7, "paths": ["src/"], "os": "ubuntu-latest", "run": "true"}
        listed = json.dumps({"causes": [cause]})
        # The second branch lists the cause itself first, which no pass of the guard read.
        for n, first in enumerate(({}, {CAUSES: listed})):
            with self.subTest(first=first):
                self.repo.git("checkout", "-q", "-B", "main", "main" if n == 0 else "start")
                self.repo.git("branch", "-f", "start")
                self.repo.git("checkout", "-q", "-B", "topic")
                for rel, text in {"src/x.ts": "x\n", **first}.items():
                    self.repo.write(rel, text)
                since = self.repo.commit("change")
                self.repo.write("docs/x.md", "x\n")
                self.repo.commit("later change")
                self.repo.git("checkout", "-q", "main")
                self.repo.write(CAUSES, listed)
                self.repo.commit("a cause")
                self.repo.git("merge", "-q", "--no-ff", "-m", "merge", "topic")
                got = decide(self.repo.root, e2e_tested=True, harness_tested=True, since=since)
                self.assertEqual([cause], got["causes"])

    def test_a_since_that_lacks_a_commit_of_main_reads_the_whole_merge(self) -> None:
        cause = {"issue": 7, "paths": ["src/"], "os": "ubuntu-latest", "run": "true"}
        self.repo.causes([cause])
        self.repo.commit("a cause")
        for later in ({}, {"docs/x.md": "x\n"}):
            with self.subTest(later=later):
                self.repo.git("checkout", "-q", "-B", "start", "main")
                since, _ = self.repo.merge({"src/x.ts": "x\n"}, later)
                self.repo.git("reset", "-q", "--hard", "start")
                self.repo.write("ios/y.txt", "y\n")
                self.repo.commit("main moves")
                self.repo.git("merge", "-q", "--no-ff", "-m", "merge", "topic")
                got = decide(self.repo.root, e2e_tested=False, harness_tested=False, since=since)
                self.assertEqual({"e2e": True, "harness": True, "causes": [cause]}, got)
                self.repo.git("reset", "-q", "--hard", "start")
                self.repo.git("branch", "-D", "topic")

    def test_since_narrows_the_causes_where_main_listed_none_after_it(self) -> None:
        cause = {"issue": 7, "paths": ["src/"], "os": "ubuntu-latest", "run": "true"}
        self.repo.causes([cause])
        self.repo.commit("a cause")
        since, _ = self.repo.merge({"src/x.ts": "x\n"}, {"docs/x.md": "x\n"})
        got = decide(self.repo.root, e2e_tested=True, harness_tested=True, since=since)
        self.assertEqual([], got["causes"])

    def test_a_cause_the_pull_request_adds_waits_until_it_lands(self) -> None:
        cause = {"issue": 7, "paths": ["src/"], "os": "ubuntu-latest", "run": "true"}
        self.repo.merge({CAUSES: json.dumps({"causes": [cause]}), "src/x.ts": "x\n"})
        got = decide(self.repo.root, e2e_tested=True, harness_tested=True)
        self.assertEqual([], got["causes"])

    def test_a_base_holding_no_causes_file_holds_no_cause(self) -> None:
        self.repo.git("rm", "-q", CAUSES)
        self.repo.commit("no causes")
        self.repo.merge({"src/x.ts": "x\n"})
        self.assertEqual([], load_causes(self.repo.root))


class OlderMerge(unittest.TestCase):
    """A merge GitHub built before `main` gained a commit, which it does not build again."""

    # The words `.claude/scripts/main-red-guard.sh` turns into a rebase rather than a stop.
    REBASE = "rebase the branch onto main"
    CAUSE = {"issue": 7, "paths": ["docs/"], "os": "ubuntu-latest", "run": "true"}

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Repo(Path(tmp.name))
        self.repo.causes([])
        self.repo.write(CI, "old\n")
        self.repo.commit("ci")
        self.repo.merge({"docs/x.md": "x\n"})

    def decide(self, newest: str, tested: bool = False) -> dict:
        return decide(self.repo.root, e2e_tested=tested, harness_tested=tested, newest=newest)

    def test_a_ci_main_has_since_changed_asks_for_a_rebase(self) -> None:
        newest = self.repo.main_moves({CI: "new\n", "tools/new.py": "new\n"})
        with self.assertRaisesRegex(GuardError, f"{re.escape(CI)}.*{self.REBASE}"):
            self.decide(newest)

    def test_a_changed_ci_no_leg_is_to_run_from_asks_for_nothing(self) -> None:
        newest = self.repo.main_moves({CI: "new\n"})
        self.assertEqual({"e2e": False, "harness": False, "causes": []},
                         self.decide(newest, tested=True))

    def test_a_cause_main_has_since_listed_asks_for_a_rebase_where_the_merge_touches_it(self) -> None:
        newest = self.repo.main_moves({CAUSES: json.dumps({"causes": [self.CAUSE]})})
        with self.assertRaisesRegex(GuardError, f"{re.escape(CAUSES)}.*{self.REBASE}"):
            self.decide(newest, tested=True)

    def test_a_cause_main_has_since_listed_elsewhere_asks_for_nothing(self) -> None:
        cause = dict(self.CAUSE, paths=["android/"])
        newest = self.repo.main_moves({CAUSES: json.dumps({"causes": [cause]})})
        self.assertEqual([], self.decide(newest)["causes"])

    def test_a_head_that_no_longer_merges_asks_for_a_rebase_whatever_is_to_run(self) -> None:
        newest = self.repo.main_moves({"docs/x.md": "another\n"})
        with self.assertRaisesRegex(GuardError, f"does not merge.*{self.REBASE}"):
            self.decide(newest, tested=True)

    def test_a_main_that_changed_neither_is_tested_as_built(self) -> None:
        newest = self.repo.main_moves({"src/y.ts": "y\n"})
        self.assertEqual({"e2e": True, "harness": True, "causes": []}, self.decide(newest))

    def test_a_merge_built_on_a_later_main_than_the_runs_is_not_older(self) -> None:
        older = self.repo.git("rev-parse", "HEAD^1~1")
        self.assertEqual({"e2e": True, "harness": True, "causes": []}, self.decide(older))

    def test_a_main_this_clone_lacks_is_refused_and_asks_for_no_rebase(self) -> None:
        with self.assertRaises(GuardError) as caught:
            self.decide("f" * 40)
        self.assertNotIn(self.REBASE, str(caught.exception))


class Causes(unittest.TestCase):
    def load(self, data: object) -> list:
        return parse_causes(json.dumps(data))

    def test_the_committed_file_loads(self) -> None:
        self.assertIsInstance(parse_causes((ROOT / CAUSES).read_text(encoding="utf-8")), list)

    def test_a_well_formed_cause_loads(self) -> None:
        cause = {"issue": 1, "paths": ["src/"], "os": "windows-latest", "run": "npm test"}
        self.assertEqual([cause], self.load({"causes": [cause]}))

    def test_each_malformed_file_is_refused_whole(self) -> None:
        good = {"issue": 1, "paths": ["src/"], "os": "ubuntu-latest", "run": "true"}
        bad = [
            [],
            {},
            {"causes": {}},
            {"causes": [dict(good, extra=1)]},
            {"causes": [{k: v for k, v in good.items() if k != "run"}]},
            {"causes": [dict(good, issue=0)]},
            {"causes": [dict(good, issue=True)]},
            {"causes": [dict(good, issue="1")]},
            {"causes": [dict(good, paths=[])]},
            {"causes": [dict(good, paths="src/")]},
            {"causes": [dict(good, paths=[""])]},
            {"causes": [dict(good, os="ubuntu-22.04")]},
            {"causes": [dict(good, run=" ")]},
            {"causes": [good, dict(good, os="")]},
        ]
        for data in bad:
            with self.subTest(data=data), self.assertRaises(GuardError):
                self.load(data)

    def test_a_file_that_is_no_json_is_refused(self) -> None:
        with self.assertRaises(GuardError):
            parse_causes("{")


class Command(unittest.TestCase):
    def run_main(self, *argv: str, newest: str = "f" * 40) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main(["guard.py", "--main", newest, *argv])
            except SystemExit as exc:
                code = int(exc.code or 0)
        return code, out.getvalue(), err.getvalue()

    def run_in(self, root: str, newest: str) -> tuple[int, str, str]:
        cwd = os.getcwd()
        os.chdir(root)
        try:
            return self.run_main("--e2e-tested", "false", "--harness-tested", "false",
                                 newest=newest)
        finally:
            os.chdir(cwd)

    def test_the_outputs_are_one_line_each(self) -> None:
        cause = {"issue": 3, "paths": ["e2e/"], "os": "ubuntu-latest", "run": "true"}
        text = outputs({"e2e": True, "harness": False, "causes": [cause]})
        self.assertEqual(["e2e=true", "harness=false", "causes=" + json.dumps(
            [cause], separators=(",", ":"))], text.splitlines())

    def test_a_since_that_is_no_commit_oid_is_a_usage_error(self) -> None:
        self.assertEqual(2, self.run_main("--e2e-tested", "true", "--harness-tested", "true",
                                          "--since", "HEAD")[0])

    def test_a_verdict_other_than_true_or_false_is_a_usage_error(self) -> None:
        self.assertEqual(2, self.run_main("--e2e-tested", "yes", "--harness-tested", "true")[0])

    def test_a_main_that_is_no_commit_oid_is_a_usage_error(self) -> None:
        self.assertEqual(2, self.run_main("--e2e-tested", "true", "--harness-tested", "true",
                                          newest="main")[0])

    def test_a_refusal_exits_one(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            newest = Repo(Path(tmp)).git("rev-parse", "HEAD")
            code, out, _ = self.run_in(tmp, newest)
        self.assertEqual((1, ""), (code, out))

    def test_an_older_merge_is_one_error_line_the_helper_reads_as_a_rebase(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Repo(Path(tmp))
            repo.merge({"docs/x.md": "x\n"})
            code, out, err = self.run_in(tmp, repo.main_moves({CI: "new\n"}))
        self.assertEqual((1, ""), (code, out))
        self.assertRegex(err, r"\A::error::[^\n]*rebase the branch onto main[^\n]*\n\Z")


class Wiring(unittest.TestCase):
    """The guard workflow hands ci.yml the inputs it declares, and asks the decision this file
    tests, as `main` holds it."""

    def test_ci_declares_the_inputs_the_guard_passes(self) -> None:
        ci = _code("ci.yml")
        # The call alone: the `decide` job's outputs carry the same names at the same indent.
        call = _code("main-red-guard.yml").split("\n  ci:\n", 1)[1].split("\n  cause:\n", 1)[0]
        self.assertIn("  workflow_call:\n    inputs:\n", ci)
        for name, value in (("ref", "needs.decide.outputs.sha"),
                            ("e2e", "needs.decide.outputs.e2e == 'true'"),
                            ("harness", "needs.decide.outputs.harness == 'true'")):
            with self.subTest(input=name):
                self.assertIn(f"\n      {name}:\n", ci.split("  workflow_call:", 1)[1])
                self.assertIn(f"\n      {name}: ${{{{ {value} }}}}\n", call)
        self.assertIn("uses: ./.github/workflows/ci.yml\n", call)

    def test_a_called_e2e_shard_saves_no_cache(self) -> None:
        e2e = _code("ci.yml").split("\n  e2e-shard:\n", 1)[1].split("\n  e2e:\n", 1)[0]
        node = e2e.split("uses: actions/setup-node@", 1)[1].split("\n      - ", 1)[0]
        # An empty `cache` alone leaves setup-node to cache npm by package.json's packageManager.
        self.assertIn("\n          cache: ${{ !inputs.ref && 'npm' || '' }}\n", node + "\n")
        self.assertIn("\n          package-manager-cache: ${{ !inputs.ref }}\n", node + "\n")
        self.assertNotIn("uses: actions/cache", e2e)

    def test_the_guard_runs_this_decision(self) -> None:
        guard = _code("main-red-guard.yml")
        # `main`'s copy, since one an older merge holds could not say that the merge is older.
        self.assertIn('git show "$GITHUB_SHA:tools/main-red-guard/guard.py" > "$RUNNER_TEMP/guard.py"',
                      guard)
        self.assertIn('python "$RUNNER_TEMP/guard.py" --main "$GITHUB_SHA" --e2e-tested', guard)
        self.assertIn("--harness-tested", guard)

    def test_the_refusal_is_raised_where_the_helper_looks_for_it(self) -> None:
        jobs = _code("main-red-guard.yml").split("\njobs:\n", 1)[1]
        needs = dict(re.findall(r"^  (\S+):\n(?:    .*\n)*?    needs: (.+)$", jobs, re.M))
        self.assertIn("/guard.py", jobs.split("\n  decide:\n", 1)[1].split("\n  ci:\n", 1)[0])
        self.assertEqual({"ci": "decide", "cause": "decide"},
                         {job: needs.get(job) for job in ("ci", "cause")})

    def test_a_fork_is_refused_before_anything_is_checked_out(self) -> None:
        guard = _code("main-red-guard.yml")
        legs = guard.split("\n  legs:\n", 1)[1].split("\n  decide:\n", 1)[0]
        refusal = legs.find("- name: The pull request's head is a branch of this repository\n")
        self.assertNotEqual(-1, refusal, "the legs job reads no pull request's head repository")
        self.assertLess(refusal, legs.index("uses: actions/checkout@"))
        step = legs[refusal:].split("\n      - ", 1)[0]
        self.assertIn(".head.repo.full_name", step)
        self.assertIn('[ "$head" = "$GITHUB_REPOSITORY" ] ||', step)
        self.assertIn("      pull-requests: read\n", legs)

    def test_a_red_main_already_open_is_told_of_jobs_no_runner_took(self) -> None:
        for name, job in (("ci.yml", "main-red"), ("main-red-rerun.yml", "file")):
            with self.subTest(workflow=name):
                steps = _code(name).split(f"\n  {job}:\n", 1)[1].split("\n    steps:\n", 1)[1]
                filing, checkout, beside, record = re.split(r"^      - ", steps, flags=re.M)[1:]
                commented = filing.split('if [ -n "$open" ]; then\n', 1)[1]
                commented = commented.split("\n          else\n", 1)[0]
                self.assertRegex(commented, r'^ +gh issue comment "\$open" ')
                self.assertTrue(commented.endswith(
                    '\n            echo "commented=$open" >> "$GITHUB_OUTPUT"'))
                self.assertIn("uses: actions/checkout@", checkout)
                self.assertTrue(checkout.startswith(
                    "if: steps.file.outputs.issue != '' || steps.file.outputs.commented != ''\n"))
                self.assertIn("\n        if: steps.file.outputs.commented != ''\n", beside)
                self.assertIn("\n          ISSUE: ${{ steps.file.outputs.commented }}\n", beside)
                self.assertIn(
                    '\n        run: bash .github/main-red/record.sh --beside "$ISSUE"\n', beside)
                self.assertIn("\n        if: steps.file.outputs.issue != ''\n", record)
                self.assertIn('\n        run: bash .github/main-red/record.sh "$ISSUE"\n', record)
                # What the recorder reads of the run is the same run in both steps.
                for key in ("GH_TOKEN", "GH_REPO", "RUN_ID", "RUN_URL", "HEAD_SHA"):
                    line = re.search(rf"^ +{key}: .+$", record, re.M)
                    self.assertIsNotNone(line, key)
                    self.assertIn(line[0], beside)

    def test_each_tools_suite_no_code_job_runs_is_filed_as_code_by_a_name_of_its_own(self) -> None:
        # record.sh reads a failed test's id alone, whose module name is all that says whose it is.
        job = _code("ci.yml").split("\n  gate-suites-all:\n", 1)[1]
        job = job.split("\n  workflow-lint:\n", 1)[0]
        trees = re.findall(r"^ +working-directory: (tools/\S+)$", job, re.MULTILINE)
        ran = {path.stem for tree in trees for path in (ROOT / tree).glob("test*.py")}
        self.assertIn(Path(__file__).stem, ran)
        for name in ("ci.yml", "main-red-rerun.yml"):
            with self.subTest(workflow=name):
                found = re.findall(r"^ +CODE_TESTS: '@\((.+)\)\.\*'$", _code(name), re.MULTILINE)
                self.assertEqual([ran], [set(names.split("|")) for names in found])
        for suite in ran:
            for tree in (".claude/scripts", ".github/*"):
                self.assertEqual([], list(ROOT.glob(f"{tree}/{suite}.py")), suite)


if __name__ == "__main__":
    unittest.main()

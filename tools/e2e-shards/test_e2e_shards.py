"""The shards' division: every unit once, by time, and the workflow's use of it.

    cd tools/e2e-shards && python -m unittest
"""

import contextlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import e2e_shards
from e2e_shards import differences, divide, measured, merge, units

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = Path(__file__).with_name("e2e_shards.py")


def test(project, *durations):
    return {"projectName": project, "results": [{"duration": took} for took in durations]}


def report(**files):
    """A report of one spec per file, at the top and nested in a `describe`, in each project given."""
    return {"suites": [
        {
            "file": f"{name}.spec.ts",
            "specs": [{"tests": [test(project, took) for project, took in took_in.items()]}],
            "suites": [{"specs": [{"tests": [test(project, took) for project, took in took_in.items()]}]}]}
        for name, took_in in files.items()]}


class Units(unittest.TestCase):
    def test_a_file_in_a_project_is_one_unit_with_its_nested_tests(self):
        found = units(report(a={"phone": 1500, "webkit": 250}))
        self.assertEqual({"[phone] › a.spec.ts": (2, 3.0), "[webkit] › a.spec.ts": (2, 0.5)}, found)


class Division(unittest.TestCase):
    TIMES = {"a": 90.0, "b": 60.0, "c": 50.0, "d": 40.0, "e": 0.0}

    def test_every_unit_is_in_one_shard(self):
        for total in (1, 2, 3, 7):
            for times in (self.TIMES, {}, {"a": 5.0, "gone": 9.0}):
                with self.subTest(total=total, times=times):
                    shards, _ = divide(list(self.TIMES), times, total)
                    self.assertEqual(total, len(shards))
                    self.assertEqual(sorted(self.TIMES), sorted(name for part in shards for name in part))

    def test_the_time_is_even_and_not_the_count(self):
        shards, loads = divide(["a", "b", "c", "d"], {"a": 100.0, "b": 30.0, "c": 30.0, "d": 30.0}, 2)
        self.assertEqual([["a"], ["b", "c", "d"]], shards)
        self.assertEqual([100.0, 90.0], loads)

    def test_a_unit_with_no_time_counts_as_the_median(self):
        _, loads = divide(["a", "b", "c", "new"], {"a": 1.0, "b": 7.0, "c": 100.0, "gone": 900.0}, 1)
        self.assertEqual([115.0], loads)

    def test_with_no_times_the_count_is_even(self):
        shards, _ = divide(list("abcdef"), {}, 2)
        self.assertEqual([3, 3], [len(part) for part in shards])

    def test_the_order_of_the_listing_changes_nothing(self):
        self.assertEqual(divide(list("abcde"), self.TIMES, 2), divide(list("edcba"), self.TIMES, 2))


class Ran(unittest.TestCase):
    LISTED = {"a": (2, 0.0), "b": (1, 0.0)}

    def test_what_was_planned_is_clean(self):
        self.assertEqual([], differences(["a"], self.LISTED, {"a": (2, 4.0)}))

    def test_a_unit_missing_extra_or_short_is_named(self):
        for ran in ({}, {"a": (1, 4.0)}, {"a": (2, 4.0), "b": (1, 1.0)}):
            with self.subTest(ran=ran):
                self.assertEqual(1, len(differences(["a"], self.LISTED, ran)))


class Measured(unittest.TestCase):
    def setUp(self):
        self.runs = {}
        self.listed = []

    def add(self, run, *parts, branch="main", head=1, expired=False, total=2, created=None):
        """A run whose shards left the times given, the first listed as `e2e-times-1`."""
        self.runs[run] = [{"shard": number, "total": total, "times": part} for number, part in enumerate(parts, 1)]
        self.listed.append({
            "expired": expired,
            "created_at": created or f"2026-01-{run:02}",
            "workflow_run": {"id": run, "head_branch": branch, "head_repository_id": head, "repository_id": 1}})

    def api(self, path):
        if "/zip" in path:
            run, index = divmod(int(path.split("/")[-2]), 100)
            held = io.BytesIO()
            with zipfile.ZipFile(held, "w") as archive:
                archive.writestr("times.json", json.dumps(self.runs[run][index]))
            return held.getvalue()
        if "/runs/" in path:
            run = int(path.split("/")[-2])
            return json.dumps({"artifacts": [{"name": "failure-diagnostics-1", "expired": False, "id": 1}] + [
                {"name": f"e2e-times-{index + 1}", "expired": False, "id": run * 100 + index}
                for index in range(len(self.runs[run]))]}).encode()
        return json.dumps({"artifacts": self.listed}).encode()

    def read(self):
        with mock.patch.object(e2e_shards, "_api", self.api):
            return measured("o/r")

    def test_a_run_is_its_shards_together(self):
        self.add(1, {"a": 4.0}, {"b": 6.0})
        self.assertEqual({"a": 4.0, "b": 6.0}, self.read())

    def test_a_run_a_shard_left_nothing_in_is_passed_over(self):
        self.add(1, {"a": 4.0}, {"b": 6.0})
        self.add(2, {"a": 90.0})
        self.assertEqual({"a": 4.0, "b": 6.0}, self.read())

    def test_incomplete_runs_do_not_use_up_the_newest(self):
        self.add(1, {"a": 4.0}, {"b": 6.0})
        for run in range(2, 3 + e2e_shards.RUNS):
            self.add(run, {"a": 90.0})
        self.assertEqual({"a": 4.0, "b": 6.0}, self.read())

    def test_another_branch_a_fork_and_an_expired_run_are_not_read(self):
        self.add(1, {"a": 1.0}, {}, branch="fix/x")
        self.add(2, {"a": 2.0}, {}, head=7)
        self.add(3, {"a": 3.0}, {}, expired=True)
        self.assertEqual({}, self.read())

    def test_only_the_newest_runs_count_and_by_their_median(self):
        for run, took in enumerate((900.0, 1.0, 2.0, 3.0, 4.0, 50.0), 1):
            self.add(run, {"a": took}, {})
        self.listed.reverse()
        self.assertEqual({"a": 3.0}, self.read())

    def test_the_median_is_over_the_runs_that_timed_the_unit(self):
        self.assertEqual({"a": 2.0, "b": 9.0}, merge([{"a": 1.0}, {"a": 3.0, "b": 9.0}]))


class Commands(unittest.TestCase):
    def run_script(self, *args, times=None):
        env = {**os.environ, "E2E_TIMES": json.dumps(times or {})}
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            check=False)

    def test_the_shards_plans_hold_every_unit_once_and_their_runs_are_recorded(self):
        whole = report(a={"phone": 9000, "webkit": 8000}, b={"phone": 100, "webkit": 100}, c={"phone": 50})
        times = {name: took for name, (_, took) in units(whole).items()}
        with tempfile.TemporaryDirectory() as root:
            listing = Path(root, "listing.json")
            listing.write_text(json.dumps(whole), encoding="utf-8")
            planned = []
            for shard in ("1", "2"):
                done = self.run_script("plan", shard, "2", str(listing), times=times)
                self.assertEqual(0, done.returncode, done.stderr)
                part = done.stdout.splitlines()
                planned += part
                ran = {"suites": [
                    {
                        **suite,
                        "specs": [{"tests": [t for t in spec["tests"]
                                             if f"[{t['projectName']}] › {suite['file']}" in part]}
                                  for spec in suite["specs"]],
                        "suites": [{"specs": [{"tests": [t for t in suite["suites"][0]["specs"][0]["tests"]
                                                         if f"[{t['projectName']}] › {suite['file']}" in part]}]}]}
                    for suite in whole["suites"]]}
                result = Path(root, "report.json")
                result.write_text(json.dumps(ran), encoding="utf-8")
                done = self.run_script("record", shard, "2", str(listing), str(result), times=times)
                self.assertEqual(0, done.returncode, done.stderr)
                self.assertEqual(
                    {"shard": int(shard), "total": 2, "times": {name: times[name] for name in part}},
                    json.loads(done.stdout))
                self.assertEqual(
                    1,
                    self.run_script("record", shard, "2", str(listing), str(listing), times=times).returncode)
        self.assertEqual(sorted(times), sorted(planned))

    def test_a_shard_outside_the_total_and_an_empty_listing_are_refused(self):
        with tempfile.TemporaryDirectory() as root:
            listing = Path(root, "listing.json")
            listing.write_text('{"suites": []}', encoding="utf-8")
            self.assertEqual(1, self.run_script("plan", "1", "2", str(listing)).returncode)
            for args in ((), ("plan", "0", "2", str(listing)), ("plan", "3", "2", str(listing)), ("times", "x")):
                with self.subTest(args=args):
                    self.assertEqual(2, self.run_script(*args).returncode)

    def test_times_that_cannot_be_read_are_none_and_no_failure(self):
        for error in (OSError("no gh"), subprocess.CalledProcessError(1, "gh"), ValueError("no json")):
            with self.subTest(error=error), contextlib.redirect_stdout(io.StringIO()) as out, \
                    contextlib.redirect_stderr(io.StringIO()) as err, \
                    mock.patch.dict(os.environ, {"GITHUB_REPOSITORY": "o/r"}), \
                    mock.patch.object(e2e_shards, "_api", side_effect=error):
                self.assertEqual(0, e2e_shards.print_times())
                self.assertEqual("{}\n", out.getvalue())
                self.assertIn("::warning::", err.getvalue())


class Workflow(unittest.TestCase):
    """ci.yml's side: both shards divide by the same times, and only `main`'s push leaves any."""

    def setUp(self):
        text = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        code = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#")) + "\n"
        self.jobs = dict(re.findall(r"^  ([\w-]+):\n((?:(?:    .*)?\n)+)", code.split("\njobs:\n", 1)[1], re.M))

    def test_the_times_are_read_once_and_handed_to_every_shard(self):
        self.assertIn("times: ${{ steps.times.outputs.times }}", self.jobs["e2e-reach"])
        self.assertIn("e2e_shards.py times", self.jobs["e2e-reach"])
        shard = self.jobs["e2e-shard"]
        self.assertIn("E2E_TIMES: ${{ needs.e2e-reach.outputs.times }}", shard)
        self.assertNotIn("e2e_shards.py times", shard)

    def test_a_shard_plans_runs_its_plan_and_records_it(self):
        shard = self.jobs["e2e-shard"]
        steps = [shard.index(part) for part in (
            'e2e_shards.py plan "$SHARD" "$TOTAL"',
            "--test-list=",
            'e2e_shards.py record "$SHARD" "$TOTAL"',
            "name: e2e-times-")]
        self.assertEqual(sorted(steps), steps)
        self.assertNotIn("--shard", shard)

    def test_only_a_push_leaves_times(self):
        upload = next(step for step in self.jobs["e2e-shard"].split("\n      - ") if "name: e2e-times-" in step)
        self.assertIn("if: github.event_name == 'push'", upload)

    def test_the_suite_runs_in_ci(self):
        self.assertIn(
            "working-directory: tools/e2e-shards\n        run: python -m unittest",
            self.jobs["gate-suites-all"])


if __name__ == "__main__":
    unittest.main()

"""The `harness` job's legs, as ci.yml writes them: Windows alone runs in slices, and the slices
are the whole suite only where they are 1 to one count, each once. README.md owns the claim."""

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".github" / "workflows" / "ci.yml"


def _code() -> str:
    """ci.yml without its comment lines, so a commented-out leg is no leg."""
    lines = CI.read_text(encoding="utf-8").splitlines()
    return "\n".join(line for line in lines if not line.lstrip().startswith("#")) + "\n"


def _job(job_id: str) -> str:
    """The text of one top-level job, from the line after its id to the next job's id."""
    head = f"\n  {job_id}:\n"
    code = _code()
    if head not in code:
        raise AssertionError(f"ci.yml has no job `{job_id}`")
    body = code.split(head, 1)[1]
    following = re.search(r"^  [\w-]+:$", body, re.MULTILINE)
    return body[: following.start()] if following else body


def _matrix_keys(job: str) -> list[str]:
    """The keys the `matrix:` block of `job`'s text sets, in order."""
    if "\n      matrix:\n" not in job:
        raise AssertionError("the job sets no `matrix`")
    block = job.split("\n      matrix:\n", 1)[1].split("\n    runs-on:", 1)[0]
    return re.findall(r"^        (\w[\w-]*):", block, re.MULTILINE)


def _legs() -> list[dict[str, str]]:
    """Each `harness` leg as the matrix's `include` lists it, keys and values as written."""
    job = _job("harness")
    if "        include:\n" not in job:
        raise AssertionError("the `harness` matrix lists no `include` legs")
    block = job.split("        include:\n", 1)[1].split("\n    runs-on:", 1)[0]
    legs: list[dict[str, str]] = []
    for line in block.splitlines():
        entry = re.fullmatch(r"          (?:(- )|  )(\w+): (\S+)", line)
        if entry is None:
            continue
        if entry.group(1):
            legs.append({})
        legs[-1][entry.group(2)] = entry.group(3)
    return legs


def _step(job: str, name: str) -> str:
    """One step of `job`'s text, from its name to the next step."""
    marker = f"- name: {name}\n"
    if marker not in job:
        raise AssertionError(f"no step `{name}`")
    return job.split(marker, 1)[1].split("\n      - ", 1)[0]


def _bash(step: str, before: str, env: dict[str, str]) -> tuple[int, dict[str, str]]:
    """One step's `run: |` block under bash as the runner starts it, after `before`: its exit, and
    what it wrote to each file the runner hands a step."""
    lines = step.split("        run: |\n", 1)[1].splitlines(True)
    script = "".join(line[10:] for line in lines if line.startswith("          "))
    bash = shutil.which("bash")
    if bash is None:
        raise AssertionError("no bash on PATH, so the steps are not judged")
    with tempfile.TemporaryDirectory() as folder:
        done = subprocess.run(
            [bash, "--noprofile", "--norc", "-eo", "pipefail", "-c", before + script],
            cwd=folder,
            env={
                "PATH": os.environ["PATH"],
                "RUNNER_TEMP": ".",
                "GITHUB_OUTPUT": "output",
                "GITHUB_STEP_SUMMARY": "summary",
                **env,
            },
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        wrote = {
            path.relative_to(folder).as_posix(): path.read_text(encoding="utf-8")
            for path in Path(folder).rglob("*")
            if path.is_file()
        }
    return done.returncode, wrote


class TheLegs(unittest.TestCase):
    """The three hosts each run the suite, and Windows alone runs it in parts."""

    def test_the_legs_are_the_three_hosts_and_windows_alone_is_sliced(self) -> None:
        legs = _legs()
        whole = sorted(leg["os"] for leg in legs if "slice" not in leg)
        self.assertEqual(["macos-latest", "ubuntu-latest"], whole)
        self.assertEqual({"windows-latest"}, {leg["os"] for leg in legs if "slice" in leg})

    def test_the_matrix_is_its_include_list_alone(self) -> None:
        # Beside a base axis such as `os: [...]`, GitHub merges each Windows entry into the one
        # Windows combination and the last `slice` wins, so one leg runs one slice and the others
        # run nowhere.
        self.assertEqual(["include"], _matrix_keys(_job("harness")))

    def test_a_base_axis_beside_include_is_caught(self) -> None:
        job = (
            "    strategy:\n      fail-fast: false\n      matrix:\n"
            "        os: [ubuntu-latest, windows-latest, macos-latest]\n"
            "        include:\n          - os: windows-latest\n            slice: 1\n"
            "    runs-on: ${{ matrix.os }}\n"
        )
        self.assertNotEqual(["include"], _matrix_keys(job))

    def test_the_windows_slices_are_one_to_their_count_each_once(self) -> None:
        # A slice dropped from the list, or two counts in it, passes every leg over tests no leg
        # ran, since each slice checks only that the slices of its own count cover the suite.
        sliced = [leg for leg in _legs() if leg["os"] == "windows-latest"]
        counts = {leg.get("slices") for leg in sliced}
        self.assertEqual(1, len(counts), counts)
        count = int(counts.pop() or "0")
        self.assertGreater(count, 1)
        self.assertEqual(list(range(1, count + 1)), sorted(int(leg["slice"]) for leg in sliced))

    def test_a_leg_with_no_slice_reports_the_name_a_whole_leg_always_had(self) -> None:
        # The ruleset matches a check by its name, so a leg its matrix renamed would leave
        # `harness (ubuntu-latest)` and `harness (macos-latest)` waiting forever.
        found = re.search(r"^    name: >-\n((?:      .+\n)+)", _job("harness"), re.MULTILINE)
        self.assertIsNotNone(found, "the `harness` job names its legs by no expression")
        assert found is not None
        self.assertEqual(
            "harness (${{ matrix.os }}${{ matrix.slice && format(', slice {0} of {1}', "
            "matrix.slice, matrix.slices) || '' }})",
            " ".join(found.group(1).split()),
        )

    def test_each_leg_runs_its_own_slice_or_the_whole_suite(self) -> None:
        step = _step(_job("harness"), "The suite, whole or one slice")
        self.assertIn(
            "SLICE: ${{ matrix.slice && format('{0}/{1}', matrix.slice, matrix.slices) || '' }}",
            step,
        )
        runner = 'python .claude/scripts/shard-harness-suite.py ${SLICE:+--slice "$SLICE"}'
        self.assertIn(runner, step)

    def test_every_slice_asks_the_decision_before_it_skips(self) -> None:
        # The slices are Windows legs, so each one runs the decision and skips only on its answer,
        # which under main-red-guard.yml's call is the guard's verdict, or on main's proof.
        job = _job("harness")
        decision = _step(job, "Decide whether this leg tests")
        self.assertIn("if: runner.os != 'Linux'", decision)
        suite = _step(job, "The suite, whole or one slice")
        # Linux runs no decision, so its clause alone keeps its suite running on a push and a pull
        # request.
        self.assertIn(
            "if: >-\n"
            "          runner.os == 'Linux' && !inputs.ref ||\n"
            "          runner.os != 'Linux' && steps.leg.outputs.test != 'false'\n",
            suite)


class TheProof(unittest.TestCase):
    """A leg `main` has passed over the same inputs skips, and nothing else skips on a record."""

    KEY = "harness-leg-x"
    RUN = "https://github.com/o/r/actions/runs/7"

    def test_each_leg_is_keyed_by_its_host_and_slice(self) -> None:
        # Two slices under one key would let one slice's pass skip the other's tests.
        decision = _step(_job("harness"), "Decide whether this leg tests")
        self.assertIn(
            "LEG: >- ${{ matrix.os }}${{ matrix.slice && format('-slice-{0}-of-{1}', "
            "matrix.slice, matrix.slices) || '' }}",
            " ".join(decision.split()),
        )

    def test_the_guards_verdict_replaces_the_scripts_and_keeps_its_key(self) -> None:
        decision = _step(_job("harness"), "Decide whether this leg tests")
        fake = 'python() { [ "$2" = the-leg ] && printf "test=false\\nkey=k\\n"; }\n'
        for guard, test in (("", "false"), ("true", "true")):
            with self.subTest(guard=guard):
                code, wrote = _bash(decision, fake, {"LEG": "the-leg", "GUARD": guard})
                self.assertEqual((0, f"test={test}\nkey=k\n"), (code, wrote["output"]))
        self.assertNotEqual(0, _bash(decision, "python() { return 2; }\n", {"LEG": "x", "GUARD": "true"})[0])

    def skip(self, record: str | None, key: str = KEY, reached: str = "true") -> tuple[str, str]:
        before = "mkdir harness-proof\n"
        if record is not None:
            before += f"echo '{record}' > harness-proof/{self.KEY}\n"
        step = _step(_job("harness"), "Skip a leg main has proved")
        code, wrote = _bash(step, before, {"KEY": key, "REACHED": reached})
        self.assertEqual(0, code)
        return wrote["output"], wrote.get("summary", "")

    def test_a_proved_leg_skips_and_names_the_run(self) -> None:
        output, summary = self.skip(self.RUN)
        self.assertEqual("test=false\n", output)
        self.assertIn(self.RUN, summary)

    def test_a_leg_with_no_whole_record_keeps_the_decisions_answer(self) -> None:
        for record, key in ((None, self.KEY), ("", self.KEY), ("not a run", self.KEY), (self.RUN, "")):
            with self.subTest(record=record, key=key):
                self.assertEqual(("test=true\n", ""), self.skip(record, key))
        self.assertEqual(("test=false\n", ""), self.skip(None, "", "false"))

    def test_only_a_push_to_main_records_and_it_does_so_last(self) -> None:
        job = _job("harness")
        record = _step(job, "Record that main passed this leg")
        self.assertIn(
            "if: >-\n"
            "          github.event_name == 'push' && github.ref == 'refs/heads/main' &&\n"
            "          steps.reach.outputs.key != '' && steps.leg.outputs.test != 'false'\n",
            record)
        self.assertIn("if: steps.record.outcome == 'success'\n", _step(job, "Keep the record"))
        self.assertEqual(
            ["The suite, whole or one slice", "Record that main passed this leg", "Keep the record"],
            re.findall(r"^      - name: (.+)$", job, re.MULTILINE)[-3:],
        )

    def test_what_a_push_records_is_what_the_next_leg_reads(self) -> None:
        env = {"KEY": self.KEY, "GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "o/r"}
        step = _step(_job("harness"), "Record that main passed this leg")
        code, wrote = _bash(step, "", {**env, "GITHUB_RUN_ID": "7"})
        self.assertEqual((0, {f"harness-proof/{self.KEY}": f"{self.RUN}\n"}), (code, wrote))
        self.assertEqual("test=false\n", self.skip(wrote[f"harness-proof/{self.KEY}"].strip())[0])

    def test_a_failed_step_of_the_proof_leaves_the_leg_to_test(self) -> None:
        job = _job("harness")
        for name in (
            "Look for main's proof of this leg",
            "Skip a leg main has proved",
            "Record that main passed this leg",
            "Keep the record"
        ):
            with self.subTest(step=name):
                self.assertIn("        continue-on-error: true\n", _step(job, name))


class TheWindowsCheck(unittest.TestCase):
    """`harness (windows-latest)` is required, and no slice reports it, so one job does."""

    def test_the_windows_check_is_green_only_on_every_leg_green(self) -> None:
        job = _job("harness-windows")
        self.assertIn("    name: harness (windows-latest)\n", job)
        self.assertIn("    needs: harness\n", job)
        # Skipped by its own condition, a job passes a required check, so it runs on every outcome
        # but main-red-guard.yml's call, which reports no check.
        self.assertIn("    if: ${{ always() && !inputs.ref }}\n", job)
        self.assertIn("RESULT: ${{ needs.harness.result }}", job)
        self.assertIn('[ "$RESULT" = success ]', job)

    def test_main_red_reads_the_windows_check(self) -> None:
        needs = re.search(r"^    needs:\s*\[([^\]]*)\]", _job("main-red"), re.MULTILINE)
        self.assertIsNotNone(needs, "main-red lists no `needs`")
        assert needs is not None
        self.assertIn("harness-windows", [n.strip() for n in needs.group(1).split(",")])


if __name__ == "__main__":
    unittest.main()

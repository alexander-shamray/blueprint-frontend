"""The `harness` job's legs, as ci.yml writes them: Windows alone runs in slices, and the slices
are the whole suite only where they are 1 to one count, each once. README.md owns the claim."""

import re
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
        # which under main-red-guard.yml's call is the guard's verdict.
        job = _job("harness")
        decision = _step(job, "Decide whether this leg tests")
        self.assertIn("if: runner.os != 'Linux'", decision)
        suite = _step(job, "The suite, whole or one slice")
        # Linux runs no decision, so its clause alone keeps its suite running on a push and a pull
        # request.
        self.assertIn(
            "if: >-\n"
            "          runner.os == 'Linux' && !inputs.ref ||\n"
            "          runner.os != 'Linux' && steps.reach.outputs.test != 'false'\n",
            suite)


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

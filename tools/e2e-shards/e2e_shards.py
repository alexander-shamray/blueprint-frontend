#!/usr/bin/env python3
"""Divides the Playwright suite between CI's `e2e` shards by measured time.

README.md beside this file owns the rule. A unit is one spec file in one project, spelled as a
line of Playwright's `--test-list`."""

import io
import itertools
import json
import os
import statistics
import subprocess
import sys
import zipfile

ARTIFACT = "e2e-times-"
BRANCH = "main"
# Runs whose times are read: a runner's speed varies, so one run's times mislead.
RUNS = 5
# Runs looked at to find that many, since one with a red shard holds no whole set of times.
TRIED = 20


def units(report):
    """Each unit of a Playwright JSON report: how many tests it has, and the seconds they took."""
    found = {}

    def walk(suite, file):
        for spec in suite.get("specs", []):
            for test in spec["tests"]:
                unit = f"[{test['projectName']}] › {file}"
                count, seconds = found.get(unit, (0, 0.0))
                took = sum(result["duration"] for result in test["results"]) / 1000
                found[unit] = (count + 1, seconds + took)
        for inner in suite.get("suites", []):
            walk(inner, file)

    for suite in report["suites"]:
        walk(suite, suite["file"])
    return found


def divide(names, times, total):
    """The units of each shard: the longest first, each to the shard with the least so far."""
    known = [times[name] for name in names if name in times]
    median = statistics.median(known) if known else 1.0
    cost = {name: times.get(name, median) for name in names}
    shards = [[] for _ in range(total)]
    loads = [0.0] * total
    for name in sorted(cost, key=lambda name: (-cost[name], name)):
        # The count breaks a tie, so units that all cost nothing still spread.
        least = min(range(total), key=lambda shard: (loads[shard], len(shards[shard]), shard))
        shards[least].append(name)
        loads[least] += cost[name]
    return shards, loads


def differences(planned, listed, ran):
    """What a shard ran against what it was given: a unit missing, extra or short of its tests."""
    want = {name: listed[name][0] for name in planned}
    got = {name: count for name, (count, _) in ran.items()}
    return [f"{name}: {want.get(name, 0)} tests planned, {got.get(name, 0)} ran"
            for name in sorted(want.keys() | got.keys()) if want.get(name) != got.get(name)]


def merge(runs):
    """Each unit's median over the runs that timed it."""
    seen = {}
    for run in runs:
        for name, seconds in run.items():
            seen.setdefault(name, []).append(seconds)
    return {name: round(statistics.median(took), 1) for name, took in sorted(seen.items())}


def _api(path):
    done = subprocess.run(["gh", "api", path], capture_output=True, check=True, timeout=60)
    return done.stdout


def _times_of(repository, run):
    """One run's times, or None unless every shard of it left them."""
    listing = json.loads(_api(f"repos/{repository}/actions/runs/{run}/artifacts?per_page=100"))
    found, totals = {}, set()
    for artifact in listing["artifacts"]:
        if artifact["name"].startswith(ARTIFACT) and not artifact["expired"]:
            archive = zipfile.ZipFile(io.BytesIO(
                _api(f"repos/{repository}/actions/artifacts/{artifact['id']}/zip")))
            part = json.loads(archive.read(archive.namelist()[0]))
            found[part["shard"]] = {name: float(took) for name, took in part["times"].items()}
            totals.add(part["total"])
    if len(totals) != 1 or set(found) != set(range(1, totals.pop() + 1)):
        return None
    return {name: took for part in found.values() for name, took in part.items()}


def measured(repository):
    """The times of the newest green runs on `main`, one run's shards read together."""
    listing = json.loads(_api(f"repos/{repository}/actions/artifacts?name={ARTIFACT}1&per_page=100"))
    own = [artifact for artifact in listing["artifacts"]
           if not artifact["expired"] and artifact["workflow_run"]["head_branch"] == BRANCH
           and artifact["workflow_run"]["head_repository_id"] == artifact["workflow_run"]["repository_id"]]
    own.sort(key=lambda artifact: artifact["created_at"], reverse=True)
    newest = list(dict.fromkeys(artifact["workflow_run"]["id"] for artifact in own))[:TRIED]
    whole = (times for times in (_times_of(repository, run) for run in newest) if times)
    return merge(itertools.islice(whole, RUNS))


def _read(path):
    with open(path, encoding="utf-8") as file:
        return json.load(file)


def _times():
    """What `times` printed, handed on in the environment; none at all divides by count."""
    return json.loads(os.environ.get("E2E_TIMES") or "{}")


def print_times():
    try:
        times = measured(os.environ["GITHUB_REPOSITORY"])
    except (
        OSError,
        KeyError,
        ValueError,
        TypeError,
        AttributeError,
        IndexError,
        zipfile.BadZipFile,
        subprocess.SubprocessError
    ) as error:
        print(f"::warning::no e2e times were read, so the shards divide by count: {error}", file=sys.stderr)
        times = {}
    print(json.dumps(times, ensure_ascii=False, separators=(",", ":")))
    return 0


def print_plan(shard, total, listing):
    names = list(units(_read(listing)))
    if not names:
        print("::error::the listing names no test", file=sys.stderr)
        return 1
    shards, loads = divide(names, _times(), total)
    for number, (part, load) in enumerate(zip(shards, loads), 1):
        print(f"shard {number}/{total}: {len(part)} units, {load:.0f} expected", file=sys.stderr)
    print("\n".join(sorted(shards[shard - 1])))
    return 0


def print_record(shard, total, listing, report):
    ran = units(_read(report))
    planned = divide(list(units(_read(listing))), _times(), total)[0][shard - 1]
    wrong = differences(planned, units(_read(listing)), ran)
    for line in wrong:
        print(f"::error::{line}", file=sys.stderr)
    if wrong:
        return 1
    times = {name: round(seconds, 1) for name, (_, seconds) in sorted(ran.items())}
    for name, seconds in sorted(times.items(), key=lambda item: -item[1]):
        print(f"{seconds:7.1f} s  {name}", file=sys.stderr)
    print(f"{sum(times.values()):7.1f} s  in all", file=sys.stderr)
    print(json.dumps({"shard": shard, "total": total, "times": times}, ensure_ascii=False))
    return 0


def main(argv):
    # The runner's locale need not be UTF-8, and a unit's name holds Playwright's own delimiter.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    command, rest = (argv[1], argv[2:]) if len(argv) > 1 else (None, [])
    if command == "times" and not rest:
        return print_times()
    wants = {"plan": 3, "record": 4}.get(command)
    if wants == len(rest) and all(part.isdigit() for part in rest[:2]) and 1 <= int(rest[0]) <= int(rest[1]):
        run = print_plan if command == "plan" else print_record
        return run(int(rest[0]), int(rest[1]), *rest[2:])
    print(
        "usage: e2e_shards.py times | plan <shard> <total> <listing> | "
        "record <shard> <total> <listing> <report>",
        file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))

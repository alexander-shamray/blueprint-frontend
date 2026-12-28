"""Frontend's npm cases: the check runner and the grants it replaced.

`docs/harness-local.md` *Ship checks* names it. Needs bash and git on PATH.
Run: py -3.14 -m unittest discover -s .claude/scripts -p 'test_npm_checks.py'
"""

import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
COMMANDS = SCRIPTS.parent / "commands"
BASH = shutil.which("bash")
GIT = shutil.which("git")

# The programs a command may be granted, and no other; a forbidden list passes
# every one it does not name. `git` and `gh` run a program through an alias,
# so each needs a subcommand word from its list below, and `py` and `bash`
# are granted only pinned. None of the rest is a package runner, an
# interpreter, a shell or a wrapper that runs whatever follows it.
ALLOWED_PROGRAMS = frozenset({"git", "gh", "ls", "wc", "rm"})
# The git and gh subcommands a grant may name, and no other, for the same
# reason: an unlisted one may run a program, as `git archive --exec`, `git
# clone -c core.fsmonitor=` and a gh extension or alias do.
GIT_SUBCOMMANDS = frozenset({
    "add",
    "branch",
    "commit",
    "diff",
    "log",
    "merge-base",
    "rev-parse",
    "show",
    "status",
    "worktree"})
GH_SUBCOMMANDS = frozenset({"pr"})
# These take `--upload-pack` or `--receive-pack`, which runs a program when
# the remote is a path, so a grant of one names `origin` after valueless flags
# from a fixed set, or ends without a wildcard: a flag that takes a value takes
# `origin` as it, and git reads `--upload` as `--upload-pack`.
GIT_REMOTE_SUBCOMMANDS = frozenset({"fetch", "pull", "push"})
TO_ORIGIN = re.compile(
    r"\S+ [a-z]+(?: -u| --(?:set-upstream|ff-only|prune|tags))*"
    r"(?: origin(?:[\s:].*)?)?",
    re.DOTALL)
# `git remote` only lists: `set-url`, `add` or `rename` moves the URL the
# origin rule above trusts, which otherwise only a refused `git config` moves.
READ_REMOTE = re.compile(r"\S+ remote(?: -v)?")
# What test_pick_python.py reads a launcher with; it leaves out every `local`
# path, this suite's runner among them, and hands that one to this suite.
_spec = importlib.util.spec_from_file_location("pick_python_cases", SCRIPTS / "test_pick_python.py")
PICK = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(PICK)
# The suffixes Windows runs a program by: npm installs `npx.cmd` beside `npx`.
SHIM_SUFFIXES = (".exe", ".cmd", ".bat", ".ps1")
# `py` is the launcher `.harness/agent-rules.md` requires, so it is granted,
# but only pinned to a script under `.claude/scripts/`, followed by nothing
# or by fixed lower-case subcommand words and then long flags: never a
# short flag, a flag's value, a path or a script.
PINNED_PY = re.compile(
    r"py -3\.\d+ \.claude/scripts/[\w.-]+\.py(?: [a-z][a-z-]*)*(?: --[a-z][a-z-]*)*(?::\*)?")
# `bash` runs only a file under `.claude/`, whose arguments are its own to
# check: never a flag of bash's, a path that climbs out with `..`, or an
# env prefix, since BASH_ENV names a file bash runs first.
PINNED_BASH = re.compile(r"bash \.claude/(?:[\w-]+/)+\w[\w.-]*(?:[ :].*)?", re.DOTALL)


def program_word(grant):
    """The program a `Bash(...)` grant runs: `npx` for `npx:*`, `NPX.exe:*`,
    `npx.cmd:*`, `/usr/bin/npx:*`, `CI=1 npx:*` and `FOO="a b" npx:*`;
    `python` for `python3.12:*`; `env` for `env npx:*` and `timeout` for
    `timeout 600 npx:*`, since a wrapper is refused as itself. A colon before
    a slash is a drive letter."""
    rest = re.sub(r"""^(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+)*""", "", grant.strip())
    word = re.split(r"\s|:(?![\\/])|\*", rest, maxsplit=1)[0]
    word = word.replace("\\", "/").rsplit("/", 1)[-1].lower()
    for suffix in SHIM_SUFFIXES:
        if word.endswith(suffix):
            word = word[:-len(suffix)]
            break
    return re.sub(r"(?<=[a-z])\d+(?:\.\d+)*$", "", word)


def refused_grant(grant):
    """Whether a `Bash(...)` grant runs anything but an allowed program, a
    pinned `py` or a pinned `bash`. An env prefix is refused whatever follows:
    `PATH` or `GIT_EXTERNAL_DIFF` picks the program an allowed one runs, as a
    path does for the program itself."""
    if re.match(r"\s*\w+=", grant) or re.match(r"\s*(?:[A-Za-z]:)?[^\s:*]*[\\/]", grant):
        return True
    word = program_word(grant)
    if word in ("git", "gh"):
        # A `*` right after the word ends no word: `git d*` admits `difftool`.
        subcommand = re.match(r"\S+ ([a-z][a-z-]*)(?=\s|:\*|$)", grant.strip())
        if subcommand is None:
            return True
        if word == "git" and subcommand.group(1) in GIT_REMOTE_SUBCOMMANDS:
            return not TO_ORIGIN.fullmatch(grant.strip())
        if word == "git" and subcommand.group(1) == "remote":
            return not READ_REMOTE.fullmatch(grant.strip())
        return subcommand.group(1) not in (GH_SUBCOMMANDS if word == "gh" else GIT_SUBCOMMANDS)
    if word == "py":
        return not PINNED_PY.fullmatch(grant.strip())
    if word == "bash":
        return not PINNED_BASH.fullmatch(grant.strip())
    return word not in ALLOWED_PROGRAMS


def code(path):
    """A shell script's text without its whole-line comments, each
    double-quoted string emptied, so a word in a message or a comment is not
    read as a command."""
    lines = path.read_text(encoding="utf-8").splitlines()
    return "\n".join(re.sub(r'"[^"\n]*"', '""', line) for line in lines
                     if not line.lstrip().startswith("#"))


def pick_python_breaches(source):
    """What holds a launcher off the pick-python rule, read with
    test_pick_python.py's own patterns: a code line naming an interpreter
    itself, no `$python` run, or one with no `pick-python.sh` sourced."""
    lines = [line for line in source.splitlines() if not line.lstrip().startswith("#")]
    found = [line.strip() for line in lines if PICK.NAMED.search(PICK.MESSAGE.sub("", line))]
    text = "\n".join(lines)
    if not re.search(r"(?<![\w{])\$python\b", text):
        found.append("no $python run")
    elif not re.search(r"(?:^|[\s;&|{(])(?:\.|source)\s+\S*pick-python\.sh", text, re.MULTILINE):
        found.append("a $python run with no pick-python.sh sourced")
    return found


def setUpModule():
    # Not a skip: a skip on a missing tool reports a pass, which is the
    # fail-open this suite exists to refuse (docs/testing.md).
    missing = [name for name, path in (("bash", BASH), ("git", GIT)) if not path]
    if missing:
        raise RuntimeError(f"the npm cases need {', '.join(missing)} on PATH")


class TheCheckRunnerIsTheOnlyExecutor(unittest.TestCase):
    def test_no_command_grants_a_free_form_package_runner(self):
        # A package runner or an interpreter executes whatever it is pointed
        # at, so the executor is `npm-checks.sh`, one closed-set word
        # (docs/harness-local.md, *Residuals*). Every command is read, the
        # payload's included, and each grant is judged by its program word
        # against the allowed ones.
        seen = grants = 0
        for path in sorted(COMMANDS.glob("*.md")):
            seen += 1
            text = path.read_text(encoding="utf-8")
            for line in re.findall(r"^allowed-tools:\s*(.+)$", text, re.MULTILINE):
                for grant in re.findall(r"Bash\(([^)]*)\)", line):
                    grants += 1
                    with self.subTest(command=path.name, grant=grant):
                        self.assertFalse(
                            refused_grant(grant),
                            f"{path.name} grants `Bash({grant})`, which runs a program "
                            "outside ALLOWED_PROGRAMS, an unpinned py or bash, an env "
                            "prefix, a path, or git or gh without a safe subcommand")
        # The positive controls: an empty glob, or a parser that found no
        # grant, would satisfy every case above.
        self.assertGreater(seen, 3, "found almost no commands")
        self.assertGreater(grants, 20, "found almost no grants")

    def test_a_package_runner_grant_is_refused_in_every_spelling(self):
        # All but `npx *` and `npm run:*` passed the spaced-prefix check this
        # replaced; those two it caught, and the word match must still.
        for grant in (
            "npx:*",
            "npx",
            "npx *",
            "node:*",
            "npm:*",
            "npm run:*",
            "ng:*",
            "yarn:*",
            "pnpm:*",
            "NODE.EXE:*",
            "CI=1 npx:*",
            "/usr/bin/node:*",
            "C:\\Python\\python.exe:*",
            "python:*",
            "python3 -c:*",
            "pip install:*",
            "py:*",
            "py",
            "py -3.14:*",
            "py -3.14 -c:*",
            "py -3.14 /tmp/x.py:*",
            "py -3.14 -m unittest discover:*",
            "py -3.14 .claude/scripts/sync_pr.py -c:*",
            "py -3.14 .claude/scripts/sync_pr.py tasks -x:*",
            "py -3.14 .claude/scripts/sync_pr.py /tmp/x.py:*",
            "py -3.14 .claude/scripts/sync_pr.py tasks x.py:*",
            "py -3.14 .claude/scripts/a.py .claude/scripts/b.py:*",
            "py -3.14 .claude/scripts/sync_pr.py *",
            "py -3.14 .claude/scripts/shard-harness-suite.py --x=1",
            "py -3.14 .claude/scripts/shard-harness-suite.py --",
            "py -3.14 .claude/scripts/shard-harness-suite.py ---x",
            "py -3.14 .claude/scripts/shard-harness-suite.py --x /tmp/x.py",
            "py -3.14 .claude/scripts/shard-harness-suite.py --ids ids",
            "py -3.14 .claude/scripts/shard-harness-suite.py --x y",
            "npx.cmd:*",
            "npm.cmd run:*",
            "ng.bat:*",
            "node.ps1:*",
            "python3.12:*",
            "pip3.12 install:*",
            "env npx:*",
            "env -i node:*",
            "env FOO=1 npx:*",
            "command npx:*",
            "exec python:*",
            "env:*",
            "env -i:*",
            "env -u VAR npx:*",
            "exec -a x npx:*",
            # Shells, the other runners and wrappers, and a quoted
            # env value, each of which the forbidden list missed.
            "bash:*",
            "bash -c:*",
            "bash",
            "sh -c:*",
            "zsh:*",
            "bash .claude/../x.sh:*",
            "bash /tmp/x.sh:*",
            "bunx:*",
            "pnpx:*",
            "tsx:*",
            "timeout 600 npx:*",
            "xargs npx:*",
            "nohup node:*",
            "nice -n 5 npx:*",
            "sudo npm:*",
            'FOO="a b" npx:*',
            "FOO='a b' npx:*",
            "jq:*",
            "env git:*",
            # BASH_ENV names a file bash runs before the script.
            "BASH_ENV=/tmp/x bash .claude/scripts/npm-checks.sh:*",
            # An env prefix picks what an allowed program runs.
            "PATH=/tmp/x git diff:*",
            "GIT_EXTERNAL_DIFF=x git diff:*",
            "CI=1 git diff:*",
            # `git` and `gh` without a subcommand, or with one that
            # defines a program, run whatever they are told to.
            "git:*",
            "git",
            "git -c x=y diff:*",
            "gh:*",
            "gh",
            "gh alias set:*",
            "gh extension install:*",
            "gh ext:*",
            "gh extensions:*",
            "git config:*",
            "git submodule foreach:*",
            "git bisect run:*",
            "git difftool:*",
            "git rebase:*",
            "git grep:*",
            "gh config set:*",
            # A `*` straight after the word ends no word, so each
            # admits a runner: `difftool`, `rebase`, `extension`.
            "git diff*",
            "git d*",
            "git re*",
            "gh ex*",
            "gh pr*",
            # A subcommand off the list runs a program by a flag,
            # and a gh word may be an extension or an alias.
            "git ls-remote:*",
            "git archive:*",
            "git clone:*",
            "git fetch:*",
            "git pull:*",
            "git push:*",
            "gh co:*",
            "gh my-extension:*",
            "gh api:*",
            # A remote that is a path runs the pack program named.
            "git fetch /tmp/x:*",
            "git fetch originx:*",
            "git fetch origin*",
            "git push -u origin*",
            "git fetch --upload-pack=x origin:*",
            "git fetch --upload-pack origin:*",
            "git push --receive-pack=x origin:*",
            # A flag that takes a value takes `origin` as it, an
            # abbreviation is the flag, and a remote write moves origin.
            "git push -o origin:*",
            "git push --repo origin:*",
            "git fetch --upload origin:*",
            "git remote:*",
            "git remote set-url:*",
            "git remote add:*",
            "git remote rename:*",
            "git remote -v:*",
            # A path picks the program outright.
            "/tmp/x/git diff:*",
            "/tmp/x/ls:*",
            "C:\\x\\git.exe diff:*"
        ):
            with self.subTest(grant=grant):
                self.assertTrue(refused_grant(grant))
        # And the grants the commands hold, with spellings of them a word
        # match must spare.
        for grant in (
            "bash .claude/scripts/npm-checks.sh:*",
            "bash .claude/scripts/pr-state.sh",
            "bash .claude/skills/codebase-index/scripts/cbx diff-impact:*",
            "GIT.exe diff:*",
            "wc:*",
            "rm suggestions.md",
            "py -3.14 .claude/scripts/sync_pr.py:*",
            "py -3.14 .claude/scripts/dispatch_board.py tasks start:*",
            "py -3.14 .claude/scripts/dispatch_board.py tasks back:*",
            "py -3.14 .claude/scripts/shard-harness-suite.py --selective",
            "git diff:*",
            "git diff",
            "git branch",
            "git remote -v",
            "git merge-base --is-ancestor:*",
            "git worktree list:*",
            "git fetch origin:*",
            "git push -u origin:*",
            "git push origin:*",
            "git pull --ff-only",
            "gh pr checks:*",
            "ls:*"
        ):
            with self.subTest(grant=grant):
                self.assertFalse(refused_grant(grant))

    def test_the_settings_git_and_gh_grants_hold_to_the_same_lists(self):
        # The subcommand lists were read from the commands and these grants;
        # a sync that adds one off them fails here, not at its first run.
        settings = json.loads((SCRIPTS.parent / "settings.json").read_text(encoding="utf-8"))
        grants = [inner.group(1) for rule in settings["permissions"]["allow"]
                  if (inner := re.fullmatch(r"Bash\((.*)\)", rule, re.DOTALL))
                  and program_word(inner.group(1)) in ("git", "gh")]
        for grant in grants:
            with self.subTest(grant=grant):
                self.assertFalse(refused_grant(grant))
        self.assertGreater(len(grants), 5, "found almost no git grants in settings")

    def test_the_check_runner_helper_takes_no_free_parameter(self):
        # The script names and the flags are literals, and the one argument is
        # matched against a fixed case rather than passed on. Read per command,
        # since a literal on another line must not stand in for an expansion
        # on the line that runs npm; TheCheckRunnerRunsOnlyItsFixedCommands
        # drives every mode.
        source = code(SCRIPTS / "npm-checks.sh")
        runs = {run.strip() for run in re.findall(r"(?<![\w./-])np[mx](?![\w.-])[^;&|}\n]*", source)}
        self.assertEqual({"npm run lint", "npm test", "npm run build"}, runs)
        labels = re.findall(r"^\s*([^\s()#]+)\)\s*$", source, re.MULTILINE)
        self.assertEqual(["all", "fast", "lint", "test", "build", "*"], labels)

    def test_the_command_reader_sees_an_expansion_in_any_spelling(self):
        # The subject of the case above: each line passes the caller's word
        # to npm in another spelling, and each must change what it reads.
        source = (SCRIPTS / "npm-checks.sh").read_text(encoding="utf-8")
        self.assertIn("    npm run lint || status=$?\n", source)
        holder = tempfile.TemporaryDirectory(prefix="npm-checks-")
        self.addCleanup(holder.cleanup)
        for line in (
            'npm run $mode || status=$?',
            'npm run "${mode}" || status=$?',
            'npm run "$1" || status=$?',
            'npm run lint "$@" || status=$?',
            'cmd=npm; $cmd run "$1" || status=$?'
        ):
            with self.subTest(line=line):
                copy = Path(holder.name) / "npm-checks.sh"
                copy.write_text(source.replace("npm run lint || status=$?", line, 1), encoding="utf-8")
                runs = {run.strip() for run in re.findall(r"(?<![\w./-])np[mx](?![\w.-])[^;&|}\n]*", code(copy))}
                self.assertNotEqual({"npm run lint", "npm test", "npm run build"}, runs)
        copy.write_text(
            source.replace(
                "  *)\n",
                "  smoke)\n    npx playwright test\n"
                "    ;;\n  *)\n",
                1),
            encoding="utf-8")
        self.assertIn("smoke", re.findall(r"^\s*([^\s()#]+)\)\s*$", code(copy), re.MULTILINE))

    def test_the_check_runner_refuses_an_absent_install(self):
        # Driven, not grepped. A worktree under .claude/worktrees/ resolves
        # packages from the main checkout's node_modules when it has none of
        # its own, so without this refusal every mode would pass against main.
        # The refusal stops before the mode is read, so npm never runs.
        holder = tempfile.TemporaryDirectory(prefix="npm-checks-")
        self.addCleanup(holder.cleanup)
        base = Path(holder.name)
        subprocess.run([GIT, "init", "-q", str(base)], check=True)
        (base / "package-lock.json").write_text("{}\n", encoding="utf-8")
        out = subprocess.run(
            [BASH, str(SCRIPTS / "npm-checks.sh"), "lint"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=str(base))
        self.assertEqual(3, out.returncode, out.stderr)
        self.assertIn("no node_modules", out.stderr)
        # No staleness test: a lockfile rewritten with identical content by a
        # checkout that passed through another one is newer than a correct
        # install, so an mtime comparison refused it.
        source = (SCRIPTS / "npm-checks.sh").read_text(encoding="utf-8")
        self.assertNotIn("-nt package-lock.json", source)

    def test_the_check_runner_offers_no_e2e_mode(self):
        # Playwright needs a browser download and the backend's Compose stack.
        # A mode that ran it where neither exists would pass because nothing
        # was listening, which is the fail-open shape every gate here is
        # written against. CI owns that suite, and the modes that would run
        # it are driven in TheCheckRunnerRunsOnlyItsFixedCommands.
        source = code(SCRIPTS / "npm-checks.sh").lower()
        for word in ("e2e", "playwright"):
            with self.subTest(word=word):
                self.assertNotIn(word, source)


class TheCheckRunnerTakesTheRulesPython(unittest.TestCase):
    """docs/harness-boundaries.md, *The guard launcher*, hands this check to
    the target's suite for a `local` launcher, which test_pick_python.py no
    longer reads; the recorder case below only sees that a record ran."""

    def test_the_recorder_runs_the_chosen_python_and_names_none(self):
        source = (SCRIPTS / "npm-checks.sh").read_text(encoding="utf-8")
        self.assertEqual([], pick_python_breaches(source))

    def test_the_reader_sees_each_way_off_the_rule(self):
        # The subject of the case above: each copy breaks the rule once.
        source = (SCRIPTS / "npm-checks.sh").read_text(encoding="utf-8")
        run, sourced = '$python "$timings" record', '. "$here/pick-python.sh" && '
        self.assertIn(run, source)
        self.assertIn(sourced, source)
        for copy in (
            source.replace(run, 'python3 "$timings" record'),
            source.replace(run, 'py -3.14 "$timings" record'),
            source.replace(run, '$python "$timings" record || python "$timings" record'),
            source.replace(sourced, ""),
            source.replace(sourced, "").replace("\ntimings=", '\n# . "$here/pick-python.sh"\ntimings=', 1),
            source + 'printf "%s" x | python3 -c pass\n'
        ):
            with self.subTest(copy=copy[-120:]):
                self.assertNotEqual([], pick_python_breaches(copy))


class TheCheckRunnerRunsOnlyItsFixedCommands(unittest.TestCase):
    """Each mode driven against stubs that log argv: the exact npm calls it
    makes, and no call at all for a mode outside the case."""

    def calls(self, *args):
        """The exit, stderr and npm and npx calls of `npm-checks.sh *args`."""
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        # The same scratch repository, borrowed: it reads nothing of the
        # class but addCleanup.
        base, env = TheCheckRunnerRecordsItsTime.scratch(self, 0, Path(holder.name) / "timings.jsonl")
        out = subprocess.run(
            [BASH, str(SCRIPTS / "npm-checks.sh"), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=str(base),
            env=env)
        log = base / "argv.log"
        lines = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
        return out, [line for line in lines if line.split(" ", 1)[0] in ("npm", "npx")]

    def test_each_mode_runs_exactly_its_fixed_commands(self):
        every = ["npm run lint", "npm test", "npm run build"]
        for args, want in (
            ((), every),
            (("all",), every),
            (("fast",), ["npm run lint", "npm test"]),
            (("lint",), ["npm run lint"]),
            (("test",), ["npm test"]),
            (("build",), ["npm run build"]),
            (("lint", "--config=x"), ["npm run lint"])
        ):
            with self.subTest(args=args):
                out, calls = self.calls(*args)
                self.assertEqual(0, out.returncode, out.stderr)
                self.assertEqual(want, calls)

    def test_every_other_mode_is_refused_before_npm_runs(self):
        # `e2e` and `smoke` would run Playwright; the rest are a mode's near
        # misses, which a loosened case label would take.
        for mode in ("e2e", "smoke", "LINT", "lint ", "lint;x", "lint x", "--version", "run", "-c", "build:prod"):
            with self.subTest(mode=mode):
                out, calls = self.calls(mode)
                self.assertEqual(2, out.returncode, out.stderr)
                self.assertIn("usage:", out.stderr)
                self.assertEqual([], calls)


class TheCheckRunnerRecordsItsTime(unittest.TestCase):
    """Driven against a stub `npm` in a scratch repository, so no real check runs."""

    def scratch(self, npm_exit, timings, stubs=None):
        """A scratch repository and the environment of a run in it. `stubs` maps
        more program names to the exit each stands for, first on PATH; `npx`
        is stubbed too, and every stub appends its name and argv to
        `argv.log` in the repository."""
        holder = tempfile.TemporaryDirectory(prefix="npm-checks-")
        self.addCleanup(holder.cleanup)
        base = Path(holder.name)
        subprocess.run([GIT, "init", "-q", str(base)], check=True)
        (base / "node_modules").mkdir()
        stub = base / "bin"
        stub.mkdir()
        for name, status in {"npm": npm_exit, "npx": 0, **(stubs or {})}.items():
            program = stub / name
            program.write_text(
                "#!/usr/bin/env bash\n"
                '{ printf "%s" "${0##*/}"; printf " %s" "$@"; printf "\\n"; } >> "$STUB_LOG"\n'
                f"exit {status}\n",
                encoding="utf-8",
                newline="\n")
            program.chmod(0o755)
        env = {
            **os.environ,
            "PATH": f"{stub}{os.pathsep}{os.environ['PATH']}",
            "HARNESS_TIMINGS": str(timings),
            "STUB_LOG": str(base / "argv.log")}
        return base, env

    def run_mode(self, mode, npm_exit, timings, stubs=None):
        base, env = self.scratch(npm_exit, timings, stubs)
        return subprocess.run(
            [BASH, str(SCRIPTS / "npm-checks.sh"), mode],
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=str(base),
            env=env)

    def test_a_passing_run_records_its_script_mode_and_exit(self):
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        timings = Path(holder.name) / "timings.jsonl"
        out = self.run_mode("fast", 0, timings)
        self.assertEqual(0, out.returncode, out.stderr)
        lines = [json.loads(line) for line in timings.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(1, len(lines))
        self.assertEqual(("npm-checks.sh", "fast", 0), (lines[0]["script"], lines[0]["mode"], lines[0]["exit"]))

    def test_a_failing_run_keeps_its_exit_and_records_it(self):
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        timings = Path(holder.name) / "timings.jsonl"
        out = self.run_mode("lint", 7, timings)
        self.assertEqual(7, out.returncode, out.stderr)
        line = json.loads(timings.read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual(7, line["exit"])

    def test_a_failed_record_changes_no_exit(self):
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        blocker = Path(holder.name) / "file"
        blocker.write_text("x", encoding="utf-8")
        # A path beneath a regular file cannot be created, so the record fails.
        unwritable = blocker / "timings.jsonl"
        for npm_exit in (0, 7):
            with self.subTest(npm_exit=npm_exit):
                out = self.run_mode("test", npm_exit, unwritable)
                self.assertEqual(npm_exit, out.returncode, out.stderr)
                # The premise: the record did fail, and said so.
                self.assertIn("was not recorded", out.stderr)

    def test_a_recorder_that_cannot_run_changes_no_exit(self):
        # pick_python takes `python3`, whose probe passes and whose record
        # exits 1, so the exit is npm's only while `|| true` swallows the
        # recorder's: delete it and this fails. The log shows the record ran.
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        timings = Path(holder.name) / "timings.jsonl"
        probe_only = '$([ "$1" = -I ] && echo 0 || echo 1)'
        for npm_exit in (0, 7):
            with self.subTest(npm_exit=npm_exit):
                base, env = self.scratch(npm_exit, timings, {"py": 1, "python3": probe_only, "python": 1})
                out = subprocess.run(
                    [BASH, str(SCRIPTS / "npm-checks.sh"), "test"],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    cwd=str(base),
                    env=env)
                self.assertEqual(npm_exit, out.returncode, out.stderr)
                log = (base / "argv.log").read_text(encoding="utf-8")
                self.assertIn("harness_timings.py record", log)

    def test_a_relative_call_from_a_subdirectory_still_records(self):
        # The recorder is found beside the script, not beside the path the
        # caller typed, which the script's own cd to the root would invalidate.
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        timings = Path(holder.name) / "timings.jsonl"
        base, env = self.scratch(0, timings)
        copy = base / ".claude" / "scripts"
        copy.mkdir(parents=True)
        for name in ("npm-checks.sh", "harness_timings.py", "pick-python.sh"):
            shutil.copy(SCRIPTS / name, copy / name)
        sub = base / "sub"
        sub.mkdir()
        out = subprocess.run(
            [BASH, "../.claude/scripts/npm-checks.sh", "lint"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=str(sub),
            env=env)
        self.assertEqual(0, out.returncode, out.stderr)
        self.assertTrue(timings.exists(), out.stderr)

    def test_a_usage_error_records_nothing(self):
        holder = tempfile.TemporaryDirectory(prefix="npm-timings-")
        self.addCleanup(holder.cleanup)
        timings = Path(holder.name) / "timings.jsonl"
        out = self.run_mode("e2e", 0, timings)
        self.assertEqual(2, out.returncode, out.stderr)
        self.assertFalse(timings.exists())


if __name__ == "__main__":
    unittest.main()

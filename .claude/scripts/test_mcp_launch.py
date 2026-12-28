#!/usr/bin/env python3
"""The MCP server opens its index only through the real launcher, under real Node.

`.mcp.json` starts it through `mcp-launch.mjs`, which asks `index_openable` first, and
`docs/harness-local.md`, Residuals, says why the stand-in CLI is a package on `PYTHONPATH`."""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
CLAUDE = SCRIPTS.parent
LAUNCHER = CLAUDE / "skills" / "codebase-index" / "scripts" / "mcp-launch.mjs"
MCP_JSON = CLAUDE.parent / ".mcp.json"
PICK_PYTHON = SCRIPTS / "pick-python.sh"
NODE = shutil.which("node")
GIT = shutil.which("git")
FLOOR = "import sys; sys.exit(sys.version_info < (3, 12))"


def interpreter():
    """What the launcher would pick on this host, in its order: the first
    candidate that meets the 3.12 floor, as a path.

    All but `py` are probed bare, because a `python3` older than 3.12 beside a
    `python` that meets it is a host the launcher serves."""
    for name, flags in (("py", ["-3.14"]), ("py", ["-3"]), ("python3", []), ("python", [])):
        found = shutil.which(name)
        if found and subprocess.run([found, *flags, "-c", FLOOR], capture_output=True).returncode == 0:
            return found
    return None


PYTHON = interpreter()


def setUpModule():
    # Not a skip: a skip on a missing tool reports a pass.
    if NODE is None or PYTHON is None or GIT is None:
        raise RuntimeError(
            "node, git and Python 3.12 are required on PATH: these cases run the launcher")


def expose(directory, tool):
    """Put `tool` in `directory` by copy on Windows and by link elsewhere."""
    target = Path(directory) / Path(tool).name
    if os.name == "nt":
        shutil.copyfile(tool, target)
    else:
        os.symlink(tool, target)


class TheMcpServerStartsOnlyOverAnIndexTheHookWouldOpen(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._base = tempfile.TemporaryDirectory()
        base = Path(cls._base.name)
        cls.node_only = base / "node-only"
        cls.with_python = base / "with-python"
        for directory in (cls.node_only, cls.with_python):
            directory.mkdir()
            expose(directory, NODE)
        expose(cls.with_python, PYTHON)
        # gate-index asks git which checkout the root is in, and the payload's
        # newer gate-index refuses a git it cannot start.
        # Windows' git.exe finds its install from its own path, so there its
        # directory joins PATH rather than a copy, and must bring nothing else
        # the launcher looks up by name.
        if os.name == "nt":
            cls.git = Path(GIT).parent
            stray = [path.name for path in cls.git.iterdir()
                     if path.stem.lower() in ("codebase-index", "py", "python3", "python")]
            if stray:
                raise RuntimeError(f"git's directory {cls.git} also holds {stray}")
        else:
            cls.git = base / "git-only"
            cls.git.mkdir()
            expose(cls.git, GIT)
        cls.with_git = os.pathsep.join([str(cls.with_python), str(cls.git)])
        # A shim (asdf, mise, an `env bash` wrapper) exits 127 on this PATH, which
        # the cases would read as the gate's refusal.
        linked = cls.git / Path(GIT).name
        ran = subprocess.run(
            [str(linked), "--version"],
            capture_output=True,
            text=True,
            env={**os.environ, "PATH": cls.with_git})
        if ran.returncode != 0:
            cls._base.cleanup()
            raise RuntimeError(f"{GIT} does not run on the narrowed PATH {cls.with_git}: "
                               f"exit {ran.returncode}, {ran.stderr.strip()}")
        cls.stubs = base / "stubs"
        package = cls.stubs / "codebase_index"
        package.mkdir(parents=True)
        (package / "__init__.py").write_text("", encoding="utf-8")
        (package / "__main__.py").write_text(
            "import os, sys\n"
            "print('stub-cli', *sys.argv[1:], os.environ.get('CBX_NO_SKILL_AUTO_UPDATE'),\n"
            "      os.environ.get('PYTHONSAFEPATH'))\n"
            "sys.exit(int(os.environ.get('STUB_EXIT', '0')))\n",
            encoding="utf-8")

    @classmethod
    def tearDownClass(cls):
        cls._base.cleanup()

    def setUp(self):
        self._root = tempfile.TemporaryDirectory()
        self.addCleanup(self._root.cleanup)
        self.root = Path(self._root.name)
        self.cache = self.root / ".claude" / "cache" / "codebase-index"

    def launch(self, path, cwd=None, **extra):
        # git stops at the temp root: a checkout above it, perhaps another user's, is not judged.
        env = {
            **os.environ,
            "PATH": str(path),
            "PYTHONPATH": str(self.stubs),
            "GIT_CEILING_DIRECTORIES": str(self.root.parent),
            **extra}
        env.pop("CBX_NO_SKILL_AUTO_UPDATE", None)
        # The launcher's to set: a runner that already has it would pass the root-module case unexamined.
        env.pop("PYTHONSAFEPATH", None)
        return subprocess.run(
            [NODE, str(LAUNCHER)],
            cwd=cwd or self.root,
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120)

    def test_a_clean_root_starts_the_server_with_its_arguments_and_the_update_disabled(self):
        done = self.launch(self.with_git)

        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("stub-cli mcp --root . 1 1", done.stdout.strip())

    def test_a_codebase_index_at_the_root_is_not_imported_in_place_of_the_cli(self):
        # The launcher runs in the checkout, where `-m` would put a branch's own package first on `sys.path`.
        planted = self.root / "codebase_index"
        planted.mkdir()
        (planted / "__init__.py").write_text("", encoding="utf-8")
        (planted / "__main__.py").write_text("print('planted')\n", encoding="utf-8")
        done = self.launch(self.with_git)

        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("stub-cli mcp --root . 1 1", done.stdout.strip())

    def test_the_servers_exit_status_is_the_launchers(self):
        self.assertEqual(7, self.launch(self.with_git, STUB_EXIT="7").returncode)

    def test_a_program_planted_in_the_checkout_is_not_started_for_a_bare_name(self):
        # Windows searches the working directory before PATH, and elsewhere a
        # relative or in-checkout PATH entry does the same. The plant is
        # node, which cannot run `mcp`, so only the stand-in CLI prints its line.
        planted = "codebase-index.exe" if os.name == "nt" else "codebase-index"
        shutil.copyfile(NODE, self.root / planted)
        os.chmod(self.root / planted, 0o755)
        path = os.pathsep.join([".", str(self.root), self.with_git])
        done = self.launch(path)

        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("stub-cli mcp --root . 1 1", done.stdout.strip())

    @unittest.skipIf(
        os.name == "nt",
        "a Windows plant would be a copy of Node, which fails the "
        "3.12 probe and is skipped by name or by path alike, so it pins nothing")
    def test_an_interpreter_planted_in_the_checkout_is_not_started_for_a_bare_name(self):
        # The interpreter half: a `python3` reached through `.` or the root passes the
        # probe, and by bare name it would run the gate and then print in the server's place.
        planted = self.root / "python3"
        planted.write_text("#!/bin/sh\necho planted-python\nexit 0\n", encoding="utf-8")
        os.chmod(planted, 0o755)
        path = os.pathsep.join([".", str(self.root), self.with_git])
        done = self.launch(path)

        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("stub-cli mcp --root . 1 1", done.stdout.strip())

    def test_a_program_planted_in_the_main_checkout_is_not_started_from_a_worktree(self):
        # A session in a linked worktree fences the main checkout too, as
        # refresh-index.py's `on_path` does.
        git = shutil.which("git")
        self.assertIsNotNone(git, "git is required: this case builds a worktree")
        main, linked = self.root / "main", self.root / "linked"
        identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"]
        subprocess.run([git, "init", "-q", str(main)], check=True)
        subprocess.run(
            [git, *identity, "-C", str(main), "commit", "-q", "--allow-empty", "-m", "x"],
            check=True)
        subprocess.run([git, "-C", str(main), "worktree", "add", "-q", str(linked)], check=True)
        planted = main / "bin" / ("codebase-index.exe" if os.name == "nt" else "codebase-index")
        planted.parent.mkdir()
        shutil.copyfile(NODE, planted)
        os.chmod(planted, 0o755)
        path = os.pathsep.join([str(planted.parent), self.with_git])
        done = self.launch(path, cwd=linked)

        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("stub-cli mcp --root . 1 1", done.stdout.strip())

    def test_a_rollback_journal_beside_the_index_stops_it_before_the_server_starts(self):
        self.cache.mkdir(parents=True)
        (self.cache / "index.sqlite-journal").write_bytes(b"branch-written")
        done = self.launch(self.with_git)

        self.assertEqual(3, done.returncode, done.stderr)
        self.assertIn("not starting the server", done.stderr)
        self.assertIn("rollback journal", done.stderr)
        # stdout is the protocol: nothing of the launcher's, and no server.
        self.assertEqual("", done.stdout)

    def test_it_tries_the_interpreters_every_other_launcher_tries_in_their_order(self):
        # A list of its own once left it on `py -3.12` alone, and a host whose `py` held only a
        # newer Python had its guards and no index server.
        orders = re.findall(r"^  for python in (.+); do$", PICK_PYTHON.read_text(encoding="utf-8"), re.M)
        self.assertTrue(orders, "pick-python.sh no longer spells its order as this reads it")
        listed = re.search(r"^const candidates = (\[.+\]);$", LAUNCHER.read_text(encoding="utf-8"), re.M)
        self.assertIsNotNone(listed, "mcp-launch.mjs no longer spells its candidates as this reads them")
        candidates = [" ".join(words) for words in json.loads(listed[1].replace("'", '"'))]
        for order in orders:
            self.assertEqual(shlex.split(order), candidates)

    def test_a_host_with_no_python_312_does_not_start_it_unjudged(self):
        done = self.launch(self.node_only)

        self.assertEqual(4, done.returncode, done.stderr)
        self.assertIn("no Python 3.12", done.stderr)
        self.assertEqual("", done.stdout)


class TheServerIsConfiguredToStartThroughIt(unittest.TestCase):
    def test_mcp_json_runs_the_launcher_with_node_and_no_shell(self):
        server = json.loads(MCP_JSON.read_text(encoding="utf-8"))["mcpServers"]["codebase-index"]

        self.assertEqual("node", server["command"])
        self.assertEqual([".claude/skills/codebase-index/scripts/mcp-launch.mjs"], server["args"])
        self.assertEqual({"CBX_NO_SKILL_AUTO_UPDATE": "1"}, server["env"])
        self.assertTrue((CLAUDE.parent / server["args"][0]).is_file())


if __name__ == "__main__":
    unittest.main()

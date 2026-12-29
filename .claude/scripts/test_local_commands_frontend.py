"""That `local_commands.py`'s `PROGRAMS` names each program this repository's own suites need and WSL setup lacks.

`docs/harness-boundaries.md`, *The suites in a WSL distribution*, owns the rule; the suites are read, not run.
Run: py -3.14 -m unittest discover -s .claude/scripts -p 'test_local_commands_frontend.py'
"""

import ast
import json
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent.parent
sys.path.insert(0, str(SCRIPTS))

import local_commands  # noqa: E402
import suite_side  # noqa: E402

LOCAL = json.loads((ROOT / ".harness" / "config.json").read_text(encoding="utf-8"))["local"]
SUITES = sorted({path for entry in LOCAL if entry.startswith(".claude/scripts/test_") for path in ROOT.glob(entry)})


def programs(source):
    """The programs a suite names outright: to `which`, or first in the list it hands `subprocess`."""
    found = set()
    for node in ast.walk(ast.parse(source)):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.args):
            continue
        first = node.args[0]
        if isinstance(node.func.value, ast.Name) and node.func.value.id == "subprocess":
            first = first.elts[0] if isinstance(first, ast.List) and first.elts else None
        elif node.func.attr != "which":
            continue
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            found.add(first.value)
    return found


class TheProgramsTheLocalSuitesNeed(unittest.TestCase):
    def test_the_reader_sees_both_spellings(self):
        source = 'A = shutil.which("node")\nsubprocess.run(["jq", "."])\nsubprocess.run([A, "git"])\nsay("gh")\n'
        self.assertEqual({"node", "jq"}, programs(source))

    def test_each_one_the_setup_does_not_install_is_named(self):
        needed = {}
        for path in SUITES:
            lacking = programs(path.read_text(encoding="utf-8")) - set(suite_side.PACKAGES)
            if lacking:
                needed[path.stem] = lacking
        self.assertIn("test_mcp_launch", needed)
        self.assertEqual(needed, {suite: set(names) for suite, names in local_commands.PROGRAMS.items()})


if __name__ == "__main__":
    unittest.main()

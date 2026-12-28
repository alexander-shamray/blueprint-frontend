"""The cache-scope gate's suite: the rule over workflows written here, then over the repository's own.

    cd tools/cache-scope && python -m unittest
"""

import contextlib
import io
import re
import tempfile
import unittest
from pathlib import Path

from cache_scope import ROOT, WORKFLOWS, judge, main

GUARD = "main-red-guard.yml"


def workflow(on, *steps, top=""):
    return f"name: x\non:\n  {on}:\n{top}jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n" + "".join(
        f"      {line}\n" for step in steps for line in step.splitlines())


def checkout(ref):
    return f"- uses: actions/checkout@v7\n  with:\n    ref: {ref}"


HEAD = checkout("${{ github.event.pull_request.head.sha }}")
CALLEE = workflow("workflow_call", checkout("${{ inputs.ref }}"))
CALLER = "on: workflow_dispatch\n{top}jobs:\n  a:\n    uses: ./.github/workflows/callee.yml\n"


class Rule(unittest.TestCase):
    def refuses(self, workflows, *evidence):
        problems = "\n".join(judge(workflows))
        for text in evidence:
            self.assertIn(text, problems)

    def test_a_pull_requests_code_in_mains_scope_is_refused_uncapped(self):
        for on in ("push", "workflow_dispatch", "schedule", "workflow_run", "pull_request_target", "issue_comment"):
            with self.subTest(on=on):
                self.refuses({"w.yml": workflow(on, HEAD)}, "w.yml: runs a commit", f"on {on}")

    def test_each_way_to_reach_the_code_is_seen(self):
        for step in (
            checkout("${{ steps.ref.outputs.ref }}"),
            checkout("refs/pull/7/merge"),
            checkout('"${{ github.head_ref }}" # the head'),
            checkout("${{ inputs.ref || github.sha }}"),
            checkout("${{ inputs.ref }}"),
            "- uses: actions/checkout@v7\n  with: { fetch-depth: 1, ref: '${{ inputs.ref }}' }",
            "- uses: actions/checkout@v7\n  with:\n    repository: ${{ inputs.fork }}",
            "- { env: { ref: main }, uses: actions/checkout@v7, with: { ref: '${{ inputs.ref }}' } }",
            checkout(">-\n      ${{ inputs.ref }}"),
            checkout("\n      ${{ steps.ref.outputs.ref }}"),
            "- run: gh pr checkout 7",
            "- run: echo 'pull request #7' && gh pr checkout 7",
            '- run: |\n    echo "pull request #7" && \\\n      gh pr checkout 7',
            "- { name: 'pull request #7', with: { ref: '${{ inputs.ref }}' } }",
            '- run: |\n    git fetch origin \\\n      "refs/pull/$PR/head"',
            '- run: git -C x fetch origin "pull/$PR/merge"',
        ):
            with self.subTest(step=step):
                self.refuses({"w.yml": workflow("workflow_dispatch", step)}, "w.yml: runs a commit")

    def test_the_cap_passes(self):
        for mode in ("read", "none", '"read"', "read # saves none"):
            with self.subTest(mode=mode):
                text = workflow("workflow_dispatch", HEAD, top=f"cache-mode: {mode}\n")
                self.assertEqual([], judge({"w.yml": text}))

    def test_a_cap_that_is_not_the_whole_workflows_is_refused(self):
        capped = "cache-mode: read\n"
        for text in (
            workflow("push", HEAD, top="# cache-mode: read\n"),
            workflow("push", HEAD, top="cache-mode: write\n"),
            workflow("push", HEAD, top="cache-mode: write-only\n"),
            workflow("push", HEAD).replace("    runs-on", "    cache-mode: read\n    runs-on"),
            workflow("push", HEAD, top=capped).replace("    runs-on", "    cache-mode: write\n    runs-on"),
            workflow("push", HEAD, top=capped).replace(
                "    runs-on",
                "    cache-mode: ${{ inputs.mode }}\n    runs-on"),
            workflow("push", HEAD, top=capped).replace("    runs-on", "    cache-mode:\n      write\n    runs-on"),
        ):
            with self.subTest(text=text):
                self.refuses({"w.yml": text}, "cache-mode")

    def test_a_caller_answers_for_what_it_calls(self):
        middle = "on: workflow_call\njobs:\n  a:\n    uses: ./.github/workflows/last.yml\n"
        self.refuses({"w.yml": CALLER.format(top=""), "callee.yml": CALLEE}, "w.yml: runs a commit")
        self.refuses({"w.yml": CALLER.format(top=""), "callee.yml": middle, "last.yml": CALLEE}, "w.yml: runs a commit")
        capped = CALLER.format(top="cache-mode: read\n")
        self.assertEqual([], judge({"w.yml": capped, "callee.yml": CALLEE}))
        writes = CALLEE.replace("jobs:", "cache-mode: write\njobs:")
        self.refuses({"w.yml": capped, "callee.yml": writes}, "callee.yml sets `cache-mode: write`")

    def test_a_run_of_its_own_events_code_passes(self):
        own = "- uses: actions/checkout@v7"
        sibling = own + "\n  with:\n    repository: someone/else"
        for text in (
            workflow("pull_request", HEAD),
            workflow("push", own, sibling, checkout("${{ github.sha }}"), checkout("main")),
            workflow("push", checkout('"${{ github.sha }}"'), checkout("'${{ github.ref }}' # its own")),
            CALLEE,
            CALLEE.replace("${{ inputs.ref }}", '"${{ inputs.ref }}"').replace("on:\n", "on:\n  push:\n"),
            CALLEE.replace("  workflow_call:\n", "  push:\n  workflow_call:\n"),
        ):
            with self.subTest(text=text):
                self.assertEqual([], judge({"w.yml": text}))

    def test_the_forms_of_on_are_each_read(self):
        body = workflow("push", HEAD).split("  push:\n", 1)[1]
        for on in (
            "on: push",
            "on: [pull_request, push]",
            '"on":\n  push:\n    branches: [main]',
            "on:\n  - pull_request\n  - push",
            "on:\n- push"
        ):
            with self.subTest(on=on):
                self.refuses({"w.yml": f"{on}\n{body}"}, "on push")
        self.assertEqual([], judge({"w.yml": f"on: [pull_request]\n{body}"}))

    def test_what_cannot_be_placed_is_refused(self):
        self.refuses({"w.yml": "jobs: {}\n"}, "no `on` key")
        self.refuses({"w.yml": "on: { push: { branches: [main] } }\n"}, "does not read")
        self.assertEqual(["no workflow was read"], judge({}))


class Repository(unittest.TestCase):
    """The committed workflows, and the guard's cap seen to be what passes them."""

    def setUp(self):
        self.texts = {path.name: path.read_text(encoding="utf-8")
                      for path in (ROOT / WORKFLOWS).glob("*.yml")}

    def test_the_committed_workflows_pass(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            self.assertEqual(0, main(), out.getvalue())

    def test_the_guard_without_its_cap_is_refused(self):
        text, dropped = re.subn(r"(?m)^cache-mode: read\n", "", self.texts[GUARD])
        self.assertEqual(1, dropped)
        problems = judge({**self.texts, GUARD: text})
        self.assertEqual(1, len(problems), problems)
        self.assertIn(f"{GUARD}: runs a commit its event does not name", problems[0])

    def test_a_refusal_exits_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / WORKFLOWS
            folder.mkdir(parents=True)
            (folder / "w.yaml").write_text(workflow("push", HEAD), encoding="utf-8")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(1, main(Path(tmp)))
            self.assertIn("::error::w.yaml: runs a commit", err.getvalue())


class Filter(unittest.TestCase):
    """The query this gate stands in for is the only one codeql.yml leaves out."""

    def test_codeql_leaves_out_the_one_query(self):
        text = (ROOT / WORKFLOWS / "codeql.yml").read_text(encoding="utf-8")
        block = text.split("          config: |\n", 1)[1].split("\n      - ", 1)[0]
        self.assertEqual(
            ["query-filters:", "- exclude:", "id: actions/cache-poisoning/poisonable-step"],
            [line.strip() for line in block.splitlines()])


if __name__ == "__main__":
    unittest.main()

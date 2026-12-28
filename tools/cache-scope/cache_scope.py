#!/usr/bin/env python3
"""Refuse a workflow that runs a pull request's code in main's cache scope with a cache it can write.

README.md beside this file owns the claim and what it cannot see.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = Path(".github/workflows")

# A pull request's own run saves only to its merge ref, and a called workflow answers for its caller.
OWN_SCOPE = {"pull_request", "workflow_call"}
CAPPED = {"read", "none"}

# The commit the event itself names, so a checkout of it is no foreign code.
OWN_COMMIT = re.compile(r"\$\{\{\s*github\.(sha|ref|ref_name|event\.repository\.default_branch)\s*\}\}")
INPUT = re.compile(r"\$\{\{\s*inputs\.[\w-]+\s*\}\}")
FETCH = re.compile(r"\bgh\s+pr\s+checkout\b|\bgit\b[^\n]*\b(?:fetch|pull|clone)\b[^\n]*\bpull/")


class ScopeError(Exception):
    """A workflow this reader cannot place, which it refuses rather than passes."""


def code(text):
    """The text without comment lines, with a shell line's continuation and a key's next-line expression joined.

    A trailing comment stays, since a ` #` inside a quoted word starts none and code may follow it.
    """
    lines = [line for line in text.splitlines() if not line.lstrip().startswith("#")]
    joined = re.sub(r"\\\n\s*", " ", "\n".join(lines))
    joined = re.sub(r":[ \t]*\n\s+(?=[\"']?\$\{\{)", ": ", joined)
    return joined + "\n"


def bare(text):
    """The text cut at each ` #`, for a line whose value holds no quoted word."""
    return re.sub(r"[ \t]+#.*$", "", text, flags=re.MULTILINE)


def values(text, key):
    """Each value `key` is given at any depth, in block or flow style, unquoted."""
    found = re.findall(
        rf"(?:^|[\s{{,])[\"']?{re.escape(key)}[\"']?[ \t]*:(?=\s)[ \t]*([\"']?)(\$\{{\{{.*?\}}\}}|[^\n,}}]*)\1(?=(.*))",
        text)
    return [bare(head + ("" if bare(tail).lstrip()[:1] in ("", ",", "}") else tail)).strip().strip("\"'")
            for _, head, tail in found]


def triggers(text):
    """The events of the `on` key, written as one word, a list or a mapping."""
    match = re.search(r"^[\"']?on[\"']?:[ \t]*(.*)\n((?:[ \t]+.*\n|-.*\n|[ \t]*\n)*)", bare(text), re.MULTILINE)
    if match is None:
        raise ScopeError("it has no `on` key this reads")
    inline, block = match.group(1).strip(), match.group(2)
    if inline:
        found = re.findall(r"\w+", inline) if re.fullmatch(r"\w+|\[[\w\s,]+\]", inline) else []
    else:
        lines = [line for line in block.splitlines() if line.strip()]
        depth = min((len(line) - len(line.lstrip()) for line in lines), default=0)
        keys = [re.fullmatch(r"(?:-\s+)?[\"']?(\w+)[\"']?:?(?:\s.*)?", line[depth:])
                for line in lines if len(line) - len(line.lstrip()) == depth]
        found = [key.group(1) for key in keys if key] if all(keys) else []
    if not found:
        raise ScopeError("its `on` key is in a form this does not read")
    return set(found)


def foreign(text):
    """How the workflow reaches a commit its event does not name: 'direct', by an 'input', or None."""
    refs = [value for key in ("ref", "repository") for value in values(text, key)
            if "${{" in value or "pull/" in value or value[:1] in tuple(">|*&")]
    refs = [value for value in refs if not OWN_COMMIT.fullmatch(value)]
    if FETCH.search(text) or any(not INPUT.fullmatch(value) for value in refs):
        return "direct"
    return "input" if refs else None


def called(text):
    """The names of the local workflows it calls."""
    return {match.group(1) for value in values(text, "uses")
            if (match := re.fullmatch(r"\./\.github/workflows/([\w.-]+)", value))}


def judge(workflows):
    """What is wrong in `workflows`, a mapping of file name to text."""
    if not workflows:
        return ["no workflow was read"]
    texts = {name: code(text) for name, text in workflows.items()}
    problems = []
    for name, text in sorted(texts.items()):
        reach, queue = set(), called(text)
        while queue:
            callee = queue.pop()
            if callee in texts and callee not in reach:
                reach.add(callee)
                queue |= called(texts[callee])
        try:
            events = triggers(text) - OWN_SCOPE
        except ScopeError as error:
            problems.append(f"{name}: {error}")
            continue
        own = foreign(text)
        runs = own == "direct" or own == "input" and "workflow_dispatch" in events
        if not events or not runs and not any(foreign(texts[callee]) for callee in reach):
            continue
        if not re.search(r"^[\"']?cache-mode[\"']?:[ \t]+[\"']?(?:read|none)[\"']?[ \t]*$", bare(text), re.MULTILINE):
            problems.append(f"{name}: runs a commit its event does not name, on {', '.join(sorted(events))}, "
                            "and sets no workflow-level `cache-mode: read`")
        for source in sorted({name} | reach):
            problems += [f"{name}: {source} sets `cache-mode: {mode}`, which can save a cache"
                         for mode in values(texts[source], "cache-mode") if mode not in CAPPED]
    return problems


def main(root=ROOT):
    paths = [path for path in sorted((root / WORKFLOWS).glob("*")) if path.suffix in (".yml", ".yaml")]
    problems = judge({path.name: path.read_text(encoding="utf-8") for path in paths})
    for problem in problems:
        print(f"::error::{problem}", file=sys.stderr)
    if not problems:
        print(f"{len(paths)} workflows read: none runs a pull request's code with a cache of main's it can write")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())

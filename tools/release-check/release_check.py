"""What a build meant for release must be before it leaves CI: `environment` writes the
release's hosts, `hosts` refuses a tree naming a placeholder, and `csp` refuses a shell whose
inline scripts are not the ones its policy admits. README.md beside this file owns the usage,
what each refuses and why, and the exit codes.
"""

import base64
import hashlib
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent.parent
CONFIG = ROOT / "src" / "app" / "core" / "config"
COMMITTED = CONFIG / "environment.ts"
RELEASE = CONFIG / "environment.release.ts"

PLACEHOLDER = "example.invalid"

# The committed placeholder each variable replaces, as the literal environment.ts holds.
HOSTS = (
    ("BLUEPRINT_GATEWAY_URL", "https://gateway.example.invalid"),
    ("BLUEPRINT_ISSUER", "https://keycloak.example.invalid/realms/commerce"),
    ("BLUEPRINT_REDIRECT_URI", "https://app.example.invalid/"),
)

# An https origin and an optional plain path: nothing a TypeScript string literal would
# have to escape, no credentials, no query and no fragment.
URL = re.compile(
    r"https://[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?(?:/[A-Za-z0-9._~%/-]*)?"
)

HEADER = (
    "// Written by tools/release-check/release_check.py from the release's hosts, and never\n"
    "// committed: .gitignore holds it out, and docs/client-architecture.md §12 says why.\n"
)


class Unreadable(Exception):
    """An input the check cannot judge: exit 2, never a pass."""


def url_problem(name, value):
    """Why `value` cannot stand in for `name`'s placeholder, or None."""
    if not value:
        return f"{name} is not set"
    if not URL.fullmatch(value):
        return f"{name} is not an https URL with a plain path: {value!r}"
    host = value[len("https://"):].split("/", 1)[0].split(":", 1)[0].lower()
    if host == "invalid" or host.endswith(".invalid"):
        return f"{name} names a host under .invalid, which never resolves: {value!r}"
    if name == "BLUEPRINT_REDIRECT_URI":
        if not value.endswith("/"):
            return f"{name} does not end in '/', and the silent renewal's page is joined to it"
    elif value.endswith("/"):
        return f"{name} ends in '/', which the realm's issuer and the gateway's base never do"
    return None


def cross_site(values):
    """Why the browser may withhold the realm's cookie from a silent renewal, or None.

    It compares the last two labels, not the public suffix list, so two sites under one
    two-label suffix, such as co.uk, pass unseen: a warning, never a refusal.
    """
    names = ("BLUEPRINT_ISSUER", "BLUEPRINT_REDIRECT_URI")
    issuer, app = (urlsplit(values[name]).hostname for name in names)
    if issuer.split(".")[-2:] == app.split(".")[-2:]:
        return None
    return (f"{names[0]} ({issuer}) and {names[1]} ({app}) share no parent domain: a browser that "
            "blocks third-party cookies ends every web session at its first renewal")


def release_environment(committed, values):
    """The committed environment with each placeholder replaced, or the problems found."""
    problems = [p for name, _ in HOSTS if (p := url_problem(name, values.get(name, "")))]
    text = committed
    for name, placeholder in HOSTS:
        literal = f"'{placeholder}'"
        count = text.count(literal)
        if count != 1:
            problems.append(f"environment.ts holds {literal} {count} times, not once")
        elif name in values and not url_problem(name, values[name]):
            text = text.replace(literal, f"'{values[name]}'")
    if not problems and PLACEHOLDER in text:
        problems.append(f"environment.ts names {PLACEHOLDER} beyond the three hosts replaced")
    return (None, problems) if problems else (HEADER + text, [])


def placeholder_files(roots):
    """Every file under `roots` whose bytes name the placeholder domain, as posix paths."""
    found = []
    for root in roots:
        root = Path(root)
        if not root.is_dir():
            raise Unreadable(f"{root} is not a directory")
        files = sorted(p for p in root.rglob("*") if p.is_file())
        # Each root on its own: a full build beside an empty sync has still read nothing there.
        if not files:
            raise Unreadable(f"no file to read under {root}")
        for path in files:
            if PLACEHOLDER.encode("ascii") in path.read_bytes():
                found.append(path.as_posix())
    return found


# Each closes where a browser closes it, so no live script hides past an end it would take.
COMMENT = re.compile(r"<!--(?:-?>|.*?--!?>)", re.S)
META = re.compile(r"<meta\b[^>]*\bhttp-equiv\s*=\s*[\"']Content-Security-Policy[\"'][^>]*>", re.I)
CONTENT = re.compile(r"\bcontent\s*=\s*(\"([^\"]*)\"|'([^']*)')", re.I)
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script(?=[\s/>])[^>]*>", re.I | re.S)
# One attribute, its name captured and its value consumed with it, so neither `data-src` nor a value
# that spells `src=` is taken for a `src`.
ATTRIBUTE = re.compile(r"([^\s\"'>/=]+)(?:\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s\"'>]+))?")


def sha256(text):
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    return "'sha256-" + base64.b64encode(digest).decode("ascii") + "'"


def external(attributes):
    return any(name.lower() == "src" for name in ATTRIBUTE.findall(attributes))


def csp_mismatch(html):
    """(scripts the policy does not admit, hashes the policy admits that no script has)."""
    live = COMMENT.sub("", html)
    metas = META.findall(live)
    if len(metas) != 1:
        raise Unreadable(f"{len(metas)} Content-Security-Policy meta tags, not one")
    content = CONTENT.search(metas[0])
    if not content:
        raise Unreadable("the Content-Security-Policy meta tag has no content")
    policy = content.group(2) if content.group(2) is not None else content.group(3)
    directives = [part.split() for part in policy.split(";") if part.split()]
    script_src = [d[1:] for d in directives if d[0].lower() == "script-src"]
    if len(script_src) != 1:
        raise Unreadable(f"{len(script_src)} script-src directives, not one")
    admitted = {s for s in script_src[0] if s.startswith("'sha256-")}
    inline = [body for attrs, body in SCRIPT.findall(live) if not external(attrs)]
    hashes = {sha256(body): body for body in inline}
    refused = sorted(body for digest, body in hashes.items() if digest not in admitted)
    stale = sorted(admitted - set(hashes))
    return refused, stale


def main(argv=None, environ=None):
    argv = sys.argv[1:] if argv is None else argv
    environ = os.environ if environ is None else environ
    try:
        return run(argv, environ)
    except Unreadable as error:
        print(f"::error::{error}", file=sys.stderr)
        return 2


def run(argv, environ):
    if argv[:1] == ["environment"] and len(argv) in (1, 2):
        out = Path(argv[1]) if len(argv) == 2 else RELEASE
        try:
            committed = COMMITTED.read_text(encoding="utf-8")
        except OSError as error:
            raise Unreadable(f"cannot read {COMMITTED}: {error}") from error
        text, problems = release_environment(committed, environ)
        for problem in problems:
            print(f"::error::{problem}", file=sys.stderr)
        if problems:
            return 1
        if warning := cross_site(environ):
            print(f"::warning::{warning}", file=sys.stderr)
        out.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {out}")
        return 0
    if argv[:1] == ["hosts"] and len(argv) > 1:
        found = placeholder_files(argv[1:])
        for path in found:
            print(f"::error::{path} names {PLACEHOLDER}: a placeholder host", file=sys.stderr)
        if not found:
            print(f"no file under {', '.join(argv[1:])} names {PLACEHOLDER}")
        return 1 if found else 0
    if argv[:1] == ["csp"] and len(argv) == 2:
        try:
            html = Path(argv[1]).read_text(encoding="utf-8")
        except OSError as error:
            raise Unreadable(f"cannot read {argv[1]}: {error}") from error
        refused, stale = csp_mismatch(html)
        for body in refused:
            print(
                f"::error::an inline script the policy does not admit, {sha256(body)}: "
                f"{body[:80]!r}",
                file=sys.stderr)
        for digest in stale:
            print(f"::error::the policy admits {digest}, which no inline script has", file=sys.stderr)
        if not refused and not stale:
            print(f"every inline script in {argv[1]} is one its policy admits, and no other")
        return 1 if refused or stale else 0
    raise Unreadable("usage: release_check.py environment [<out>] | hosts <dir>... | csp <html>")


if __name__ == "__main__":
    sys.exit(main())

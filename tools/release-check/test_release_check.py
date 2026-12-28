"""The release check's suite, over trees and files written to a temporary directory.

    cd tools/release-check && python -m unittest
"""

import contextlib
import io
import tempfile
import unittest
from pathlib import Path

import release_check
from release_check import COMMITTED, HOSTS, csp_mismatch, main, release_environment, sha256

GOOD = {
    "BLUEPRINT_GATEWAY_URL": "https://gateway.shop.test",
    "BLUEPRINT_ISSUER": "https://id.shop.test/realms/commerce",
    "BLUEPRINT_REDIRECT_URI": "https://shop.test/",
}


def quiet(*args, **kwargs):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(*args, **kwargs)
    return code, out.getvalue(), err.getvalue()


class TheReleaseEnvironment(unittest.TestCase):
    committed = COMMITTED.read_text(encoding="utf-8")

    def test_the_committed_file_holds_each_placeholder_once(self):
        # The positive control: the replacement below says nothing about a file that has
        # stopped holding the literals it replaces.
        for _, placeholder in HOSTS:
            self.assertEqual(1, self.committed.count(f"'{placeholder}'"), placeholder)

    def test_every_host_is_replaced_and_nothing_else_moves(self):
        text, problems = release_environment(self.committed, GOOD)
        self.assertEqual([], problems)
        self.assertNotIn("example.invalid", text)
        for value in GOOD.values():
            self.assertIn(f"'{value}'", text)
        self.assertIn("webClientId: 'web-app'", text)
        self.assertIn("nativeRedirectUri: 'blueprint://auth/callback'", text)
        body = text.split("\n", 2)[2]
        for (name, placeholder) in HOSTS:
            body = body.replace(f"'{GOOD[name]}'", f"'{placeholder}'")
        self.assertEqual(self.committed, body)

    def test_a_missing_variable_writes_nothing(self):
        for name in GOOD:
            with self.subTest(name=name):
                values = {k: v for k, v in GOOD.items() if k != name}
                text, problems = release_environment(self.committed, values)
                self.assertIsNone(text)
                self.assertEqual([f"{name} is not set"], problems)

    def test_a_value_that_is_not_a_plain_https_url_is_refused(self):
        for bad in (
            "http://gateway.shop.test",
            "https://gateway.shop.test?x=1",
            "https://user@gateway.shop.test",
            "https://gateway.shop.test/'+x+'",
            "https://gateway.shop.test#top",
            "gateway.shop.test",
            " https://a.test",
            "https://gateway.shop.test\n"
        ):
            with self.subTest(bad=bad):
                text, problems = release_environment(self.committed, {**GOOD, "BLUEPRINT_GATEWAY_URL": bad})
                self.assertIsNone(text)
                self.assertEqual(1, len(problems), problems)

    def test_a_host_under_invalid_is_refused(self):
        for bad in ("https://gateway.example.invalid", "https://shop.INVALID/", "https://invalid:8443/"):
            with self.subTest(bad=bad):
                _, problems = release_environment(self.committed, {**GOOD, "BLUEPRINT_REDIRECT_URI": bad})
                self.assertIn(".invalid", problems[0])

    def test_a_trailing_slash_is_refused_on_the_issuer_and_the_gateway(self):
        for name in ("BLUEPRINT_GATEWAY_URL", "BLUEPRINT_ISSUER"):
            with self.subTest(name=name):
                _, problems = release_environment(self.committed, {**GOOD, name: GOOD[name] + "/"})
                self.assertEqual(1, len(problems))

    def test_a_redirect_uri_with_no_trailing_slash_is_refused(self):
        for bad in ("https://shop.test", "https://shop.test/app"):
            with self.subTest(bad=bad):
                text, problems = release_environment(self.committed, {**GOOD, "BLUEPRINT_REDIRECT_URI": bad})
                self.assertIsNone(text)
                self.assertEqual(1, len(problems), problems)
                self.assertIn("does not end in '/'", problems[0])

    def test_an_issuer_on_another_site_is_warned_of_and_still_written(self):
        for issuer, warned in (
            ("https://id.shop.test/realms/commerce", False),
            ("https://shop.test:8443/realms/commerce", False),
            ("https://login.idp.test/realms/commerce", True)
        ):
            with self.subTest(issuer=issuer), tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp, "environment.release.ts")
                code, _, err = quiet(["environment", str(out)], {**GOOD, "BLUEPRINT_ISSUER": issuer})
                self.assertEqual((0, True), (code, out.exists()))
                self.assertEqual(warned, "::warning::BLUEPRINT_ISSUER" in err, err)

    def test_a_placeholder_held_twice_or_not_at_all_is_refused(self):
        literal = f"'{HOSTS[0][1]}'"
        for committed in (
            self.committed.replace(literal, "'https://elsewhere.test'"),
            self.committed.replace(literal, f"{literal}, b: {literal}")
        ):
            with self.subTest(committed=committed[:0]):
                text, problems = release_environment(committed, GOOD)
                self.assertIsNone(text)
                self.assertIn(literal, problems[0])

    def test_a_fourth_placeholder_host_is_refused(self):
        committed = self.committed.replace("scope:", "cdn: 'https://cdn.example.invalid',\n    scope:")
        text, problems = release_environment(committed, GOOD)
        self.assertIsNone(text)
        self.assertIn("beyond the three", problems[0])

    def test_the_command_writes_the_file_and_refuses_without_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp, "environment.release.ts")
            code, _, err = quiet(["environment", str(out)], {})
            self.assertEqual((1, False), (code, out.exists()))
            self.assertIn("::error::BLUEPRINT_GATEWAY_URL is not set", err)
            code, _, _ = quiet(["environment", str(out)], GOOD)
            self.assertEqual(0, code)
            self.assertNotIn("example.invalid", out.read_text(encoding="utf-8"))


class TheHostsCheck(unittest.TestCase):
    def tree(self, files):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for name, data in files.items():
            path = Path(tmp.name, name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        return tmp.name

    def test_a_clean_tree_passes(self):
        root = self.tree({"main-ABC.js": b"fetch('https://gateway.shop.test')", "assets/logo.png": b"\x89PNG"})
        self.assertEqual(0, quiet(["hosts", root])[0])

    def test_a_placeholder_anywhere_below_is_named(self):
        root = self.tree({"index.html": b"<html>", "deep/chunk-XYZ.js": b"a='https://gateway.example.invalid'"})
        code, _, err = quiet(["hosts", root])
        self.assertEqual(1, code)
        self.assertIn("deep/chunk-XYZ.js names example.invalid", err)
        self.assertNotIn("index.html", err)

    def test_every_tree_is_read(self):
        clean = self.tree({"a.js": b"ok"})
        dirty = self.tree({"b.js": b"example.invalid"})
        for roots in ([clean, dirty], [dirty, clean]):
            code, _, err = quiet(["hosts", *roots])
            self.assertEqual(1, code, roots)
            self.assertIn("b.js names example.invalid", err)

    def test_a_tree_that_is_missing_or_empty_is_unreadable_not_clean(self):
        empty = self.tree({})
        self.assertEqual(2, quiet(["hosts", empty])[0])
        self.assertEqual(2, quiet(["hosts", str(Path(empty, "absent"))])[0])

    def test_an_empty_tree_beside_a_clean_one_is_unreadable(self):
        # The signed Android path, once built, reads the build and the synced assets; a sync not
        # run is no pass.
        clean = self.tree({"a.js": b"ok"})
        empty = self.tree({})
        code, _, err = quiet(["hosts", clean, empty])
        self.assertEqual(2, code)
        self.assertIn(f"no file to read under {empty}", err)
        self.assertNotIn(clean, err)


APPEARANCE = "document.documentElement.classList.add('x')"
CRITICAL = "document.querySelectorAll('link').forEach(function(l){l.media='all'})"


def shell(*scripts, policy=None, extra=""):
    admitted = policy if policy is not None else " ".join(sha256(s) for s in scripts)
    body = "".join(f"<script>{s}</script>" for s in scripts)
    return (
        "<!doctype html><html><head><meta charset=\"utf-8\">"
        "<!-- <meta http-equiv=\"Content-Security-Policy\" content=\"script-src *\"> -->"
        f"<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'self' {admitted};"
        " object-src 'none'\">"
        f"{body}<script src=\"main-ABC.js\" type=\"module\"></script>{extra}</head></html>"
    )


class TheCspCheck(unittest.TestCase):
    def test_a_policy_that_admits_exactly_the_inline_scripts_passes(self):
        self.assertEqual(([], []), csp_mismatch(shell(APPEARANCE, CRITICAL)))

    def test_a_script_changed_by_one_character_is_refused(self):
        html = shell(APPEARANCE, CRITICAL).replace("l.media='all'", "l.media=\"all\"")
        refused, stale = csp_mismatch(html)
        self.assertEqual(["document.querySelectorAll('link').forEach(function(l){l.media=\"all\"})"], refused)
        self.assertEqual([sha256(CRITICAL)], stale)

    def test_a_hash_no_script_has_is_refused(self):
        html = shell(APPEARANCE, policy=f"{sha256(APPEARANCE)} {sha256(CRITICAL)}")
        self.assertEqual(([], [sha256(CRITICAL)]), csp_mismatch(html))

    def test_an_inline_script_with_attributes_is_still_hashed(self):
        html = shell(APPEARANCE, extra=f"<script type=\"module\">{CRITICAL}</script>")
        self.assertEqual(([CRITICAL], []), csp_mismatch(html))

    def test_only_an_attribute_named_src_makes_a_script_external(self):
        for attrs in ('data-src="x.js"', 'title="a src=b"', "title=' src=b'", "data-src=x", "title=a/src=b"):
            with self.subTest(attrs=attrs):
                html = shell(APPEARANCE, extra=f"<script {attrs}>{CRITICAL}</script>")
                self.assertEqual(([CRITICAL], []), csp_mismatch(html))
        # The positive control: each of these a browser fetches, so it has no body to hash.
        for attrs in ('src="x.js"', "SRC = x.js", 'data-src="y"src="x.js"', "async/src=x.js"):
            with self.subTest(attrs=attrs):
                html = shell(APPEARANCE, extra=f"<script {attrs}></script>")
                self.assertEqual(([], []), csp_mismatch(html))

    def test_a_script_is_read_to_every_end_tag_a_browser_takes(self):
        for end in ("</script >", "</SCRIPT>", "</script\t\n x>", "</script/>"):
            with self.subTest(end=end):
                html = shell(APPEARANCE, extra=f"<script>{CRITICAL}{end}")
                self.assertEqual(([CRITICAL], []), csp_mismatch(html))

    def test_a_longer_tag_name_does_not_end_a_script(self):
        body = f"{APPEARANCE}</script-x>{CRITICAL}"
        html = shell(APPEARANCE, extra=f"<script>{body}</script>")
        self.assertEqual(([body], []), csp_mismatch(html))

    def test_a_script_after_every_comment_end_a_browser_takes_is_read(self):
        for comment in ("<!-- x --!>", "<!-->", "<!--->"):
            with self.subTest(comment=comment):
                extra = f"{comment}<script>{CRITICAL}</script><!-- y -->"
                self.assertEqual(([CRITICAL], []), csp_mismatch(shell(APPEARANCE, extra=extra)))

    def test_a_policy_in_a_comment_is_not_the_policy(self):
        # `shell` writes a commented `script-src *` before the real one: counted, it would
        # make two policies, and read, it would admit everything.
        self.assertEqual(([], []), csp_mismatch(shell(APPEARANCE)))
        commented_only = shell(APPEARANCE).partition("-->")[0] + "--></head></html>"
        with self.assertRaises(release_check.Unreadable):
            csp_mismatch(commented_only)

    def test_no_policy_two_policies_or_no_script_src_is_unreadable(self):
        for html in (
            "<html><script>x</script></html>",
            shell(APPEARANCE) + shell(APPEARANCE),
            shell(APPEARANCE).replace("script-src", "style-src")
        ):
            with self.subTest(html=html[:0]):
                with self.assertRaises(release_check.Unreadable):
                    csp_mismatch(html)

    def test_the_command_exits_by_verdict(self):
        with tempfile.TemporaryDirectory() as tmp:
            good, bad = Path(tmp, "good.html"), Path(tmp, "bad.html")
            good.write_text(shell(APPEARANCE, CRITICAL), encoding="utf-8")
            bad.write_text(shell(APPEARANCE, policy=""), encoding="utf-8")
            self.assertEqual(0, quiet(["csp", str(good)])[0])
            code, _, err = quiet(["csp", str(bad)])
            self.assertEqual(1, code)
            self.assertIn("does not admit", err)
            self.assertEqual(2, quiet(["csp", str(Path(tmp, "absent.html"))])[0])


class TheSourceShell(unittest.TestCase):
    """The source `index.html`'s own inline script is one its policy admits.

    The source holds one script fewer than a production build, so its policy carries one
    hash no script in it has: the build's critical-CSS script, which CI reads after the
    `web` job's build. Exactly one, so a second stale hash still fails here."""

    def test_the_source_shell_is_short_only_of_the_builds_script(self):
        html = (release_check.ROOT / "src" / "index.html").read_text(encoding="utf-8")
        refused, stale = csp_mismatch(html)
        self.assertEqual([], refused)
        self.assertEqual(1, len(stale))


class Usage(unittest.TestCase):
    def test_an_unknown_command_is_unreadable(self):
        for argv in ([], ["hosts"], ["csp"], ["csp", "a", "b"], ["deploy"]):
            with self.subTest(argv=argv):
                self.assertEqual(2, quiet(argv, {})[0])


if __name__ == "__main__":
    unittest.main()

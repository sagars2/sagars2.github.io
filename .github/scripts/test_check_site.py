#!/usr/bin/env python3
"""Proves each check fails on a page that is broken in that one way."""
import contextlib
import io
import tempfile
import unittest
from pathlib import Path

import check_site

GOOD = """<!DOCTYPE html><html><head><title>Home</title>
<meta name="description" content="d"><link rel="canonical" href="https://sagars2.github.io/">
</head><body id="top"><a href="/#top">ok</a><img src="/a.jpg" alt="a"><script>var a = 1;</script></body></html>"""
GPS = b"\xff\xd8Exif\0\0II*\0\x08\0\0\0\x01\0\x25\x88\x04\0\x01\0\0\0\0\0\0\0"


class CheckSiteTest(unittest.TestCase):
    def run_check(self, html=GOOD, image=b"\xff\xd8", extra=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "index.html").write_text(html, encoding="utf-8")
            (root / "a.jpg").write_bytes(image)
            for name, data in (extra or {}).items():
                (root / name).write_bytes(data)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = check_site.main([tmp])
            return code, out.getvalue()

    def assert_fails(self, message, **kwargs):
        code, out = self.run_check(**kwargs)
        self.assertEqual(code, 1, out)
        self.assertIn(message, out)
        self.assertIn(": 1 problem(s)", out)

    def test_good_page_passes(self):
        code, out = self.run_check()
        self.assertEqual(code, 0, out)

    def test_empty_site_fails(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(check_site.main([tmp]), 1)

    def test_broken_link(self):
        self.assert_fails("broken link /nope.html", html=GOOD.replace("/#top", "/nope.html"))

    def test_broken_image(self):
        self.assert_fails("broken link /b.jpg", html=GOOD.replace("/a.jpg", "/b.jpg"))

    def test_broken_anchor(self):
        self.assert_fails("no such anchor", html=GOOD.replace("/#top", "/#nope"))

    def test_missing_alt(self):
        self.assert_fails("no alt attribute", html=GOOD.replace(' alt="a"', ""))

    def test_duplicate_canonical(self):
        tag = '<link rel="canonical" href="https://sagars2.github.io/">'
        self.assert_fails("found 2", html=GOOD.replace(tag, tag * 2))

    def test_shared_title(self):
        self.assert_fails("is shared by", extra={"b.html": GOOD.encode()})

    def test_script_syntax_error(self):
        self.assert_fails("does not parse", html=GOOD.replace("var a = 1;", "var = ;"))

    def test_untrusted_cdn(self):
        self.assert_fails("untrusted CDN bootcss.com", html=GOOD.replace("var a = 1;", "var a = 'https://cdn.bootcss.com/x.js';"))

    def test_large_image(self):
        self.assert_fails("MB image", image=b"\0" * 2_000_001)

    def test_gps(self):
        self.assert_fails("GPS", image=GPS)

    def test_heic(self):
        self.assert_fails("HEIC", extra={"b.heic": b""})


if __name__ == "__main__":
    unittest.main()

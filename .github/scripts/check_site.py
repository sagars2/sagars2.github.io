#!/usr/bin/env python3
"""Checks on the built site. Usage: check_site.py [--external] _site

- every internal link, #anchor, image, script and stylesheet exists
- every image has an alt attribute
- no resources from CDNs tied to the 2024 polyfill.io attack
- one title, description and canonical URL per page, and no shared titles
- inline JavaScript parses (needs node)
- images are web formats, not oversized, and carry no GPS location

With --external it instead requests every external link and reports dead ones.
"""
import re
import struct
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

BANNED = re.compile(
    r"\b(?:bootcss\.com|bootcdn\.net|polyfill\.io|polyfill\.com|staticfile\.(?:org|net))\b"
)
MAX_IMAGE_BYTES = 2_000_000
# Oversized before this check existed. Shrink these, then remove them from here.
LARGE_IMAGES_ALLOWED = {"assets/images/research/punch_station.png"}
SITE = "https://sagars2.github.io"
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}


class Page(HTMLParser):
    """Collects the ids, links and images of one page."""

    def __init__(self, html):
        super().__init__()
        self.ids, self.urls, self.no_alt = set(), set(), []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.ids.update(v for v in (attrs.get("id"), attrs.get("name")) if v)
        # preconnect hints name a host, not a page
        if attrs.get("rel") != "preconnect":
            urls = [attrs.get("href"), attrs.get("src"), attrs.get("data") if tag == "object" else None]
            urls += [part.split()[0] for part in (attrs.get("srcset") or "").split(",") if part.strip()]
            self.urls.update(u.strip() for u in urls if u and u.strip())
        # An empty alt is right for decorative images; a missing one never is.
        # The lightbox template has an <img> without src that scripts fill in.
        if tag == "img" and attrs.get("src") and "alt" not in attrs:
            self.no_alt.append(attrs["src"])


def load_pages(root):
    return {
        path.relative_to(root).as_posix(): Page(path.read_text(encoding="utf-8"))
        for path in sorted(root.rglob("*.html"))
    }


def check_links(root, errors):
    pages = load_pages(root)
    checked = 0
    for name, page in pages.items():
        for src in page.no_alt:
            errors.append(f"{name}: image {src} has no alt attribute")
        for url in sorted(page.urls):
            full = urlsplit(urljoin(f"{SITE}/{name}", url))
            if f"{full.scheme}://{full.netloc}" != SITE:
                continue
            checked += 1
            target = unquote(full.path).lstrip("/")
            if not target or target.endswith("/"):
                target += "index.html"
            if not (root / target).is_file():
                errors.append(f"{name}: broken link {url}")
            elif full.fragment and target in pages and unquote(full.fragment) not in pages[target].ids:
                errors.append(f"{name}: no such anchor {url}")
    return checked


def is_dead(url):
    """Only count links that are really gone; many sites refuse or stall bots."""
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (link check)"})
    try:
        urllib.request.urlopen(request, timeout=20).close()
    except urllib.error.HTTPError as error:
        return f"HTTP {error.code}" if error.code in (404, 410) else None
    except urllib.error.URLError as error:
        return "host not found" if "not known" in str(error.reason) else None
    except (OSError, ValueError):
        return None
    return None


def check_external(root, errors):
    found = defaultdict(set)
    for name, page in load_pages(root).items():
        for url in page.urls:
            full = urlsplit(urljoin(f"{SITE}/{name}", url))
            if full.scheme in ("http", "https") and f"{full.scheme}://{full.netloc}" != SITE:
                found[full._replace(fragment="").geturl()].add(name)
    with ThreadPoolExecutor(8) as pool:
        for url, reason in zip(found, pool.map(is_dead, found)):
            if reason:
                errors.append(f"{', '.join(sorted(found[url]))}: dead link {url} ({reason})")
    return len(found)


def has_gps(data):
    """True if the image's EXIF block has a GPS directory."""
    start = data.find(b"Exif\0\0")
    if start >= 0:
        tiff = data[start + 6:]
    else:  # PNG and WebP store the TIFF block without the Exif prefix
        found = re.search(rb"(?:eXIf|EXIF....)(II\*\0|MM\0\*)", data, re.S)
        if not found:
            return False
        tiff = data[found.start(1):]
    order = "<" if tiff[:2] == b"II" else ">"
    try:
        ifd = struct.unpack_from(order + "I", tiff, 4)[0]
        count = struct.unpack_from(order + "H", tiff, ifd)[0]
        tags = [struct.unpack_from(order + "H", tiff, ifd + 2 + 12 * i)[0] for i in range(count)]
    except struct.error:
        return False
    return 0x8825 in tags


def check_pages(root, errors):
    titles = defaultdict(list)
    for page in sorted(root.rglob("*.html")):
        name = page.relative_to(root).as_posix()
        html = page.read_text(encoding="utf-8")
        for label, pattern in (
            ("<title>", r"<title>"),
            ("meta description", r'<meta name="description"'),
            ("canonical link", r'<link rel="canonical"'),
        ):
            count = len(re.findall(pattern, html))
            if count != 1:
                errors.append(f"{name}: expected 1 {label}, found {count}")
        title = re.search(r"<title>(.*?)</title>", html, re.S)
        titles[title.group(1).strip() if title else ""].append(name)

        for attrs, code in re.findall(r"<script\b([^>]*)>(.*?)</script>", html, re.S):
            is_js = "type=" not in attrs or "javascript" in attrs
            if "src=" in attrs or not is_js or not code.strip():
                continue
            with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8") as script:
                script.write(code)
                script.flush()
                result = subprocess.run(
                    ["node", "--check", script.name], capture_output=True, text=True
                )
            if result.returncode:
                detail = " ".join(result.stderr.split("\n")[1:5])
                errors.append(f"{name}: inline script does not parse: {detail}")
    for title, names in titles.items():
        if len(names) > 1:
            errors.append(f"title {title!r} is shared by {', '.join(names)}")
    return sum(map(len, titles.values()))


def check_files(root, errors):
    images = 0
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        name = path.relative_to(root).as_posix()
        suffix = path.suffix.lower()
        if suffix in {".html", ".js", ".css"}:
            for domain in sorted(set(BANNED.findall(path.read_text(encoding="utf-8")))):
                errors.append(f"{name}: loads from untrusted CDN {domain}")
        elif suffix in {".heic", ".heif"}:
            errors.append(f"{name}: browsers cannot show HEIC; convert it to JPEG")
        elif suffix in IMAGE_SUFFIXES:
            images += 1
            size = path.stat().st_size
            if size > MAX_IMAGE_BYTES and name not in LARGE_IMAGES_ALLOWED:
                errors.append(f"{name}: {size / 1e6:.1f} MB image (limit {MAX_IMAGE_BYTES / 1e6:.0f} MB)")
            if has_gps(path.read_bytes()):
                errors.append(f"{name}: contains GPS location metadata; strip it before publishing")
    return images


def main(argv):
    external = "--external" in argv
    paths = [arg for arg in argv if arg != "--external"]
    root = Path(paths[0] if paths else "_site")
    errors = []
    if external:
        links = check_external(root, errors)
        summary = f"{links} external links"
    else:
        links = check_links(root, errors)
        pages = check_pages(root, errors)
        images = check_files(root, errors)
        summary = f"{pages} pages, {links} internal links and {images} images"
    if not links:
        errors.append(f"found nothing to check in {root}")
    for error in errors:
        print(f"::error::{error}")
    print(f"Checked {summary}: {len(errors)} problem(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

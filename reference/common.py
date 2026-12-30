"""Conventions for this local demonstration, not requirements of CUE."""

from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import (
    HTTPRedirectHandler,
    ProxyHandler,
    Request,
    build_opener,
)
import json
import os
import sqlite3

HERE = Path(__file__).resolve().parent
PEERS = {"Alice": 8001, "Bob": 8002, "Carol": 8003}
DATA = HERE / ".data"
MAX_BYTES = 1024 * 1024


def peer_url(peer):
    return f"http://localhost:{PEERS[peer]}"


def database(peer):
    return sqlite3.connect(DATA / f"{peer.lower()}.sqlite3")


def context_url(url):
    """Validate the shape of a protocol URL, independently of demo access policy."""
    if not isinstance(url, str) or any(char.isspace() for char in url):
        raise ValueError("A context URL must be an HTTP(S) URL string.")
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("A context URL must be an HTTP(S) URL.")
    return url


def local_url(url):
    """Allow demo providers and an explicitly enabled Obsidian port only."""
    parsed = urlsplit(context_url(url))
    allowed = {f"localhost:{port}" for port in PEERS.values()}
    obsidian_port = os.environ.get("CUE_OBSIDIAN_PORT", "")
    if obsidian_port.isascii() and obsidian_port.isdecimal() and len(obsidian_port) <= 5:
        port = int(obsidian_port)
        if 1024 <= port <= 65535:
            allowed.add(f"localhost:{port}")
    if parsed.scheme != "http" or parsed.netloc not in allowed:
        raise ValueError(f"URL is outside the local demonstration: {url}")
    return url


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# Do not use system proxy settings or follow redirects outside the demo.
def request(url, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    headers = {} if data is None else {"Content-Type": "application/json"}
    opener = build_opener(ProxyHandler({}), NoRedirect())
    with opener.open(Request(local_url(url), data, headers), timeout=10) as response:
        content = response.read(MAX_BYTES + 1)
        if len(content) > MAX_BYTES:
            raise ValueError("Response exceeds the demo size limit.")
        return content.decode("utf-8")

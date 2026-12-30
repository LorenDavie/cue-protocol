"""Exercise the HTTP protocol handlers with real and in-memory transports."""

from contextlib import closing
from http.server import ThreadingHTTPServer
import io
import json
import os
from types import SimpleNamespace
from urllib.parse import urlsplit
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import common
import seed
import server as peer_server
from common import PEERS, database, peer_url, request
from server import Handler, card_references


class ReferenceContract:
    @classmethod
    def prepare(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        data = Path(directory.name)
        for module in (common, seed):
            mock = patch.object(module, "DATA", data)
            mock.start()
            cls.addClassCleanup(mock.stop)

    def send(self, example, sender="Alice", receiver="Bob"):
        return json.loads(
            self.exchange(
                peer_url(sender) + "/send",
                {
                    "to": receiver,
                    "example": example,
                },
            )
        )

    def direct(self, context, receiver="Bob"):
        return json.loads(
            self.exchange(
                peer_url(receiver) + "/cue",
                {
                    "intent": "Show the context.",
                    "context": context,
                },
            )
        )

    def insert(self, peer, path, markdown):
        with closing(database(peer)) as db, db:
            db.execute("INSERT INTO cards VALUES (?, ?)", (path, markdown))
        self.addCleanup(self.delete, peer, path)

    def delete(self, peer, path):
        with closing(database(peer)) as db, db:
            db.execute("DELETE FROM cards WHERE path = ?", (path,))

    def test_all_examples(self):
        expected = {
            "cooking": 1,
            "education": 1,
            "manufacturing": 2,
            "software-development": 3,
            "clinic-administration": 1,
            "professional-services": 2,
        }
        for example, count in expected.items():
            with self.subTest(example=example):
                result = self.send(example)
                self.assertEqual(result["receiver"], "Bob")
                self.assertEqual(len(result["cards"]), count)
                self.assertNotIn("warnings", result)
                self.assertTrue(result["intent"])
                for card in result["cards"]:
                    self.assertIn("http://localhost:", card["url"])
                    self.assertNotIn("https://", card["markdown"])

    def test_distributed_software_context(self):
        result = self.send("software-development")
        self.assertEqual(
            [card["url"] for card in result["cards"]],
            [
                peer_url("Carol") + "/tickets/issue-148.md",
                peer_url("Alice") + "/standards/code-conventions.md",
                peer_url("Bob") + "/guidelines/data-exports.md",
            ],
        )
        self.assertIn("# Issue 148", result["cards"][0]["markdown"])
        self.assertIn("# Coding Conventions", result["cards"][1]["markdown"])
        self.assertIn("# Data Export Guidelines", result["cards"][2]["markdown"])

    def test_any_peer_can_send_or_receive(self):
        self.assertEqual(self.send("cooking", "Carol", "Alice")["receiver"], "Alice")
        self.assertEqual(self.send("cooking", "Bob", "Carol")["receiver"], "Carol")

    def test_card_is_markdown_without_json_wrapper(self):
        url = peer_url("Carol") + "/cue/chickpea-salad.md"
        self.assertTrue(self.exchange(url).startswith("# Lemon Chickpea Salad"))

    def test_cycle_and_duplicate_references(self):
        one = peer_url("Alice") + "/cycle-a"
        two = peer_url("Carol") + "/cycle-b"
        self.insert(
            "Alice", "/cycle-a",
            f"---\ncontext:\n  - {two}\n  - url: {two}\n    label: Duplicate\n---\nCard A",
        )
        self.insert("Carol", "/cycle-b", f"---\ncontext:\n  url: {one}\n---\nCard B")
        self.assertEqual(
            [card["url"] for card in self.direct(one)["cards"]], [one, two]
        )

    def test_front_matter(self):
        url = peer_url("Alice") + "/example"
        self.assertEqual(card_references("# No front matter"), [])
        self.assertEqual(card_references("---\ngrade: 5\n---\nContent"), [])
        self.assertEqual(card_references(f'---\ncontext: "{url}"\n---\nContent'), [url])
        self.assertEqual(
            card_references(f"---\ncontext:\n  - {url}\n---\nContent"), [url]
        )
        self.assertEqual(
            card_references(f"---\ncontext:\n  url: {url}\n  label: Example card\n---\nContent"),
            [url],
        )
        self.assertEqual(
            card_references(f"---\ncontext:\n  url: {url}\n---\nContent"), [url]
        )
        self.assertEqual(
            card_references(
                f"---\ncontext:\n  - {url}\n  - url: https://example.com/other\n    label: Other card\n---\nContent"
            ),
            [url, "https://example.com/other"],
        )
        self.assertEqual(card_references("---\ncontext: []\n---\nContent"), [])
        with self.assertRaises(ValueError):
            card_references("---\ncontext: 123\n---\nContent")
        with self.assertRaises(ValueError):
            card_references("---\ncontext: null\n---\nContent")
        with self.assertRaises(ValueError):
            card_references("---\ncontext: []")
        for value in (
            "{ label: Missing URL }",
            "{ url: 123 }",
            "{ url: ftp://example.org/card }",
            f"{{ url: {url}, label: 123 }}",
            f"{{ url: {url}, label: null }}",
            f"[{url}, null]",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                card_references(f"---\ncontext: {value}\n---\nContent")

    def test_invalid_cue_and_nonlocal_url(self):
        for cue in (
            {"intent": "Missing context"},
            {"intent": 10, "context": peer_url("Carol")},
            {"intent": "Annotated primary", "context": {"url": peer_url("Carol")}},
            {"intent": "External context", "context": "https://example.com/card"},
        ):
            with self.subTest(cue=cue), self.assertRaises(HTTPError) as error:
                self.exchange(peer_url("Bob") + "/cue", cue)
            self.assertEqual(error.exception.code, 400)

    def test_missing_card(self):
        with self.assertRaises(HTTPError) as error:
            self.direct(peer_url("Carol") + "/nonexistent")
        self.assertEqual(error.exception.code, 502)

    def test_unavailable_additional_context_does_not_discard_retrieved_cards(self):
        primary = peer_url("Carol") + "/optional-references"
        missing = peer_url("Alice") + "/missing"
        available = peer_url("Bob") + "/available"
        external = "https://example.com/card"
        self.insert(
            "Carol",
            "/optional-references",
            f"---\ncontext:\n  - url: {missing}\n    label: Missing card\n  - {external}\n  - {available}\n---\nPrimary card",
        )
        self.insert("Bob", "/available", "Available card")
        result = self.direct(primary)
        self.assertEqual([card["url"] for card in result["cards"]], [primary, available])
        self.assertEqual(len(result["warnings"]), 2)
        self.assertIn(missing, result["warnings"][0])
        self.assertIn(external, result["warnings"][1])

    def test_malformed_reference_metadata_preserves_retrieved_card(self):
        url = peer_url("Carol") + "/bad-reference"
        self.insert("Carol", "/bad-reference", "---\ncontext: 123\n---\nCard")
        result = self.direct(url)
        self.assertEqual([card["url"] for card in result["cards"]], [url])
        self.assertEqual(len(result["warnings"]), 1)
        self.assertIn(url, result["warnings"][0])

    def test_traversal_limit_preserves_retrieved_cards(self):
        primary = peer_url("Carol") + "/limited"
        additional = peer_url("Bob") + "/available"
        self.insert("Carol", "/limited", f"---\ncontext: {additional}\n---\nCard")
        self.insert("Bob", "/available", "Additional card")
        with patch.object(peer_server, "MAX_CARDS", 1):
            result = self.direct(primary)
        self.assertEqual([card["url"] for card in result["cards"]], [primary])
        self.assertEqual(len(result["warnings"]), 1)
        self.assertIn("limit", result["warnings"][0])


class ReferenceSocketTests(ReferenceContract, unittest.TestCase):
    exchange = staticmethod(request)

    @classmethod
    def setUpClass(cls):
        cls.prepare()
        # Allocate ports dynamically to avoid interfering with a live demo.
        servers = {}
        for peer in PEERS:
            try:
                server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            except PermissionError as error:
                raise unittest.SkipTest(
                    f"Loopback binding unavailable: {error}"
                ) from error
            server.peer = peer
            servers[peer] = server
            cls.addClassCleanup(server.server_close)
        mock = patch.dict(
            PEERS, {peer: server.server_port for peer, server in servers.items()}
        )
        mock.start()
        cls.addClassCleanup(mock.stop)
        seed.seed()
        for server in servers.values():
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            cls.addClassCleanup(thread.join, 5)
            cls.addClassCleanup(server.shutdown)


class MemorySocket:
    """Minimal socket interface used by BaseHTTPRequestHandler."""

    def __init__(self, raw_request):
        self.raw_request = raw_request
        self.raw_response = io.BytesIO()

    def makefile(self, *args, **kwargs):
        return io.BytesIO(self.raw_request)

    def sendall(self, data):
        self.raw_response.write(data)


class ReferenceInProcessTests(ReferenceContract, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prepare()
        seed.seed()
        mock = patch.object(peer_server, "request", cls.exchange)
        mock.start()
        cls.addClassCleanup(mock.stop)

    @staticmethod
    def exchange(url, body=None):
        """Route raw HTTP bytes through the real handler, without using sockets."""
        parsed = urlsplit(common.local_url(url))
        peer = next(peer for peer, port in PEERS.items() if port == parsed.port)
        method = "GET" if body is None else "POST"
        payload = b"" if body is None else json.dumps(body).encode("utf-8")
        raw_request = (
            f"{method} {parsed.path} HTTP/1.0\r\n"
            f"Host: {parsed.netloc}\r\n"
            "Content-Type: application/json\r\n"
            f"Content-Length: {len(payload)}\r\n\r\n"
        ).encode("ascii") + payload
        socket = MemorySocket(raw_request)
        Handler(socket, ("127.0.0.1", 0), SimpleNamespace(peer=peer))
        headers, content = socket.raw_response.getvalue().split(b"\r\n\r\n", 1)
        status = int(headers.splitlines()[0].split()[1])
        if status >= 400:
            raise HTTPError(url, status, "HTTP error", None, io.BytesIO(content))
        return content.decode("utf-8")


class ObsidianPortTests(unittest.TestCase):
    def test_extra_local_origin_is_explicitly_enabled(self):
        url = "http://localhost:8765/context/example"
        with patch.dict(os.environ, {"CUE_OBSIDIAN_PORT": ""}):
            with self.assertRaises(ValueError):
                common.local_url(url)
        with patch.dict(os.environ, {"CUE_OBSIDIAN_PORT": "8765"}):
            self.assertEqual(common.local_url(url), url)
            for invalid in (
                "http://localhost:8766/context/example",
                "http://example.com:8765/context/example",
                "https://localhost:8765/context/example",
            ):
                with self.subTest(url=invalid), self.assertRaises(ValueError):
                    common.local_url(invalid)
        with patch.dict(os.environ, {"CUE_OBSIDIAN_PORT": "999999"}):
            with self.assertRaises(ValueError):
                common.local_url(url)


if __name__ == "__main__":
    unittest.main()

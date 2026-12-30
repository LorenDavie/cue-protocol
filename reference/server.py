"""An HTTP peer that provides Cue Cards and receives Cues."""

from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sys
from urllib.error import URLError
from urllib.parse import urlsplit

import yaml

from common import MAX_BYTES, PEERS, context_url, database, local_url, peer_url, request

MAX_CARDS = 32


def card_references(markdown):
    """Extract context URLs; this demo ignores advisory labels."""
    lines = markdown.splitlines()
    if not lines or lines[0] != "---":
        return []
    for end in range(1, len(lines)):
        if lines[end] == "---":
            break
    else:
        raise ValueError("Unclosed Cue Card front matter.")

    metadata = yaml.safe_load("\n".join(lines[1:end]))
    if metadata is None:
        return []
    if not isinstance(metadata, dict):
        raise ValueError("Cue Card metadata must be a mapping.")
    if "context" not in metadata:
        return []
    references = metadata["context"]
    if isinstance(references, (str, dict)):
        references = [references]
    if not isinstance(references, list):
        raise ValueError("Cue Card context must be a reference or a list of references.")
    urls = []
    for reference in references:
        if isinstance(reference, dict):
            if "label" in reference and not isinstance(reference["label"], str):
                raise ValueError("A context reference label must be a string.")
            reference = reference.get("url")
        urls.append(context_url(reference))
    return urls


def resolve(url):
    """Attempt primary context, then best-effort traversal of additional context."""
    cards = []
    warnings = []
    visited = set()
    limit_reached = False

    def visit(url, primary=False):
        nonlocal limit_reached
        if url in visited:
            return
        if len(visited) >= MAX_CARDS:
            if not limit_reached:
                warnings.append(
                    "Too many referenced Cue Cards; traversal stopped at the demo limit."
                )
                limit_reached = True
            return
        visited.add(url)
        try:
            markdown = request(local_url(url))
        except (URLError, OSError, ValueError) as error:
            detail = f"Could not retrieve {url}: {error}"
            if primary:
                raise ValueError(detail) from error
            warnings.append(detail)
            return
        cards.append({"url": url, "markdown": markdown})
        try:
            references = card_references(markdown)
        except (ValueError, yaml.YAMLError) as error:
            warnings.append(
                f"Could not read additional context references in {url}: {error}"
            )
            return
        for reference in references:
            visit(reference)

    visit(url, primary=True)
    return cards, warnings


def validate_cue(cue):
    if not isinstance(cue, dict) or not isinstance(cue.get("intent"), str):
        raise ValueError("A Cue must contain a string intent.")
    local_url(cue.get("context"))


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, data, content_type):
        if isinstance(data, str):
            data = data.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def json_response(self, status, body):
        self.respond(status, json.dumps(body, ensure_ascii=False), "application/json")

    @property
    def peer(self):
        return self.server.peer

    def log_message(self, format, *args):
        super().log_message(f"[{self.peer}] {format}", *args)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/health":
            self.json_response(200, {"peer": self.peer})
            return

        # A Cue Card is served as an ordinary Markdown HTTP resource.
        with closing(database(self.peer)) as db:
            row = db.execute(
                "SELECT markdown FROM cards WHERE path = ?", (path,)
            ).fetchone()
        if row is None:
            self.json_response(404, {"error": "Cue Card not found."})
        else:
            self.respond(200, row[0], "text/markdown")

    def do_POST(self):
        path = urlsplit(self.path).path
        if path not in ("/cue", "/send"):
            self.json_response(404, {"error": "Unknown endpoint."})
            return
        if self.headers.get_content_type() != "application/json":
            self.json_response(415, {"error": "Expected application/json."})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BYTES:
                raise ValueError("Invalid or oversized request body.")
            body = json.loads(self.rfile.read(size))
            if path == "/cue":
                validate_cue(body)
            elif (
                not isinstance(body, dict)
                or body.get("to") not in PEERS
                or not isinstance(body.get("example"), str)
            ):
                raise ValueError("Provide a demo peer and an example name.")
        except (ValueError, TypeError) as error:
            self.json_response(400, {"error": str(error)})
            return

        try:
            if path == "/send":
                # Demo-only convenience: this peer initiates the actual Cue POST.
                with closing(database(self.peer)) as db:
                    row = db.execute(
                        "SELECT body FROM cues WHERE example = ?", (body["example"],)
                    ).fetchone()
                if row is None:
                    self.json_response(404, {"error": "Unknown example."})
                    return
                self.log_message("Sending %s Cue to %s", body["example"], body["to"])
                result = json.loads(
                    request(peer_url(body["to"]) + "/cue", json.loads(row[0]))
                )
            else:
                # CUE leaves interpretation and execution entirely to the receiver.
                cards, warnings = resolve(body["context"])
                result = {
                    "receiver": self.peer,
                    "intent": body["intent"],
                    "cards": cards,
                }
                if warnings:
                    result["warnings"] = warnings
            self.json_response(200, result)
        except (URLError, OSError, ValueError, yaml.YAMLError) as error:
            self.json_response(502, {"error": f"Context exchange failed: {error}"})


def serve(peer):
    # Threaded so a peer can simultaneously send a Cue and provide a Card.
    with ThreadingHTTPServer(("127.0.0.1", PEERS[peer]), Handler) as server:
        server.peer = peer
        # Write the entire line at once: all three processes share stdout.
        sys.stdout.write(f"{peer} listening on {peer_url(peer)}\n")
        sys.stdout.flush()
        server.serve_forever()


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in PEERS:
        sys.exit("Usage: python server.py Alice|Bob|Carol")
    serve(sys.argv[1])

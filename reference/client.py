"""Ask a local peer to send one of the seeded Cues to another peer."""

import argparse
import json
import sys
from urllib.error import HTTPError, URLError

from common import PEERS, peer_url, request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sender", choices=PEERS)
    parser.add_argument("receiver", choices=PEERS)
    parser.add_argument("example")
    args = parser.parse_args()
    try:
        response = request(
            peer_url(args.sender) + "/send",
            {
                "to": args.receiver,
                "example": args.example,
            },
        )
    except HTTPError as error:
        print(error.read().decode("utf-8"), file=sys.stderr)
        return 1
    except (OSError, URLError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1

    result = json.loads(response)
    print(f"{args.sender} → {result['receiver']}")
    print(f"Intent: {result['intent']}")
    for card in result["cards"]:
        print(f"\n--- Cue Card: {card['url']} ---\n")
        print(card["markdown"], end="" if card["markdown"].endswith("\n") else "\n")
    for warning in result.get("warnings", []):
        print(f"Warning: {warning}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())

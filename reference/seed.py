"""Load the existing example Cues and Cue Cards into three SQLite databases."""

from contextlib import closing
import json
from urllib.parse import urlsplit

from common import DATA, HERE, PEERS, database, peer_url

EXAMPLES = HERE.parent / "examples"

# The original examples remain unchanged. Only their provider URLs are
# substituted when seeding the demo databases.
CARDS = [
    (
        "cooking/chickpea-salad.md",
        "https://recipes.example.com/cue/chickpea-salad.md",
        "Carol",
    ),
    (
        "education/water-cycle.md",
        "https://classroom.example.com/lessons/water-cycle.md",
        "Carol",
    ),
    (
        "manufacturing/work-order.md",
        "https://production.example.com/work-orders/wo-1042.md",
        "Carol",
    ),
    (
        "manufacturing/carton-label.md",
        "https://quality.example.org/standards/carton-label.md",
        "Alice",
    ),
    (
        "software-development/issue-148.md",
        "https://issues.example.com/tickets/issue-148.md",
        "Carol",
    ),
    (
        "software-development/code-conventions.md",
        "https://engineering.example.org/standards/code-conventions.md",
        "Alice",
    ),
    (
        "software-development/data-exports.md",
        "https://product.example.net/guidelines/data-exports.md",
        "Bob",
    ),
    (
        "clinic-administration/appointment.md",
        "https://booking.example.com/appointments/appt-217.md",
        "Carol",
    ),
    (
        "professional-services/client-brief.md",
        "https://projects.example.com/briefs/website-refresh.md",
        "Carol",
    ),
    (
        "professional-services/proposal-guidelines.md",
        "https://clients.example.org/procurement/proposal-guidelines.md",
        "Bob",
    ),
]


def seed():
    DATA.mkdir(exist_ok=True)
    urls = {
        original: peer_url(peer) + urlsplit(original).path
        for _, original, peer in CARDS
    }

    def substitute(text):
        for original, local in urls.items():
            text = text.replace(original, local)
        return text

    cues = [
        (path.parent.name, substitute(path.read_text(encoding="utf-8")))
        for path in sorted(EXAMPLES.glob("*/cue.json"))
    ]
    for peer in PEERS:
        with closing(database(peer)) as db, db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS cards (
                    path TEXT PRIMARY KEY, markdown TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS cues (
                    example TEXT PRIMARY KEY, body TEXT NOT NULL
                );
            """
            )
            db.execute("DELETE FROM cards")
            db.execute("DELETE FROM cues")
            for file, original, provider in CARDS:
                if provider == peer:
                    markdown = substitute((EXAMPLES / file).read_text(encoding="utf-8"))
                    db.execute(
                        "INSERT INTO cards VALUES (?, ?)",
                        (urlsplit(original).path, markdown),
                    )
            for example, body in cues:
                json.loads(body)  # Validate the fixture JSON before storing it.
                db.execute("INSERT INTO cues VALUES (?, ?)", (example, body))
        print(f"Seeded {peer}")


if __name__ == "__main__":
    seed()

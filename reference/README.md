# CUE Reference Implementation

A small, executable demonstration of the [CUE protocol](../README.md).
Three identical Python HTTP servers (Alice, Bob and Carol) each have their
own SQLite database. Any of them can send a Cue, receive a Cue or provide
a Cue Card. There is no AI, central registry or shared database.

## Run it

Requires Python 3 (3.9 or newer) and Bash. From the repository root:

```sh
./reference/start.sh
```

On the first run the script creates an isolated virtual environment and
installs PyYAML, the only external dependency. Everything else uses the
Python standard library. It then seeds three local databases from the
[existing examples](../examples/README.md), translating the example URLs
to localhost URLs without editing the original files.

The databases in `reference/.data/` are disposable: starting the demo
replaces their seeded cards and Cues. Press Ctrl-C to shut down all three
servers. To use an existing Python environment containing PyYAML, set
`PYTHON` to the path of its interpreter before starting the script.

| Peer | Address |
| --- | --- |
| Alice | http://localhost:8001 |
| Bob | http://localhost:8002 |
| Carol | http://localhost:8003 |

## Send a Cue

In a second terminal, from the repository root:

```sh
python3 reference/client.py Alice Bob cooking
```

The CLI asks Alice to send the recipe Cue to Bob. Alice looks up the Cue
in her database and sends it to Bob. Bob retrieves the recipe from Carol,
then returns the original intent and the retrieved Cue Card.

Try the other examples:

```sh
python3 reference/client.py Alice Bob education
python3 reference/client.py Alice Bob manufacturing
python3 reference/client.py Alice Bob software-development
python3 reference/client.py Alice Bob clinic-administration
python3 reference/client.py Alice Bob professional-services
```

For the software-development example the exchange looks like this:

1. Alice sends Bob a Cue asking him to implement an export feature.
2. Bob retrieves the issue from Carol.
3. The issue's Cue Card references coding conventions on Alice (a plain
   URL) and data export guidelines on Bob (an annotated reference).
4. Bob retrieves both referenced cards and returns the three original
   Markdown documents, with their source URLs and the Cue's intent.

You can change the sender and receiver to any of the three peers. The
servers use threads so, for example, Alice can provide a Cue Card while
waiting for Bob's response.

## Using HTTP directly

Send a Cue to Bob without the demo CLI:

```sh
curl -s http://localhost:8002/cue \
  -H 'Content-Type: application/json' \
  -d '{"intent":"Show the recipe.","context":"http://localhost:8003/cue/chickpea-salad.md"}'
```

Retrieve a Cue Card directly from Carol:

```sh
curl -i http://localhost:8003/cue/chickpea-salad.md
```

The Card response is simply the stored Markdown document, served as
`text/markdown; charset=utf-8`.

## What's defined by CUE, and what is just the demo?

CUE defines the JSON Cue and the Markdown Cue Card format, including the
reserved YAML `context` metadata key. The `POST /cue` delivery endpoint,
`POST /send` CLI convenience endpoint, `GET /health` diagnostic endpoint,
SQLite schema and JSON response format are choices made by this demo.
Other implementations can use different transports for Cues, storage
mechanisms, and ways of reporting or executing the result.

The receiver attempts to retrieve the primary Cue Card. If retrieval
fails, the demo reports an HTTP error. For additional context, the demo
chooses to follow all references, ignoring advisory labels, deduplicating
URLs and handling circular references. Failed additional retrievals,
invalid reference metadata and the traversal limit produce warnings in
the JSON response (and CLI) without discarding successfully retrieved
cards. Other CUE receivers may follow any, all or none of the additional
references. The intent is displayed, never executed.

This is intentionally **not a production server**. It binds to loopback
only, restricts outgoing requests to the three demo origins and does not
follow redirects. It limits response sizes and the number of cards per
exchange. It does not implement authentication or authorization; an
application using CUE should use its existing access controls when
providing and retrieving Cue Cards.

## Source

- `server.py`: the peer HTTP server and context resolver
- `seed.py`: fixture-to-database initialization
- `client.py`: CLI for initiating an exchange
- `common.py`: peer addresses, SQLite and HTTP utilities
- `start.sh`: startup and shutdown of all three peers

## Tests

After installing the dependency (e.g. by running the startup script):

```sh
cd reference
.venv/bin/python -m unittest -v
```

The tests exercise the HTTP handlers in process and repeat the same tests
over real loopback HTTP servers on temporary ports. They use temporary
SQLite databases, so the running demonstration and its data are unaffected.
The loopback tests are skipped if the environment prohibits socket binding.

## Using the Obsidian plugin

To allow the demo to retrieve Cue Cards exposed by the desktop
[Obsidian plugin](../plugins/obsidian/README.md), start it with an explicit
additional local port:

```sh
CUE_OBSIDIAN_PORT=8765 ./reference/start.sh
```

Expose a note in Obsidian, then use **Send Cue** with
`http://localhost:8002/cue` as its destination. Bob will retrieve the note
and any referenced Cue Cards and return them as usual. The optional setting
allows only the specified `localhost` HTTP origin in addition to the three
demo peers; arbitrary external URLs remain blocked. If you configure a
different plugin port, specify that port instead.

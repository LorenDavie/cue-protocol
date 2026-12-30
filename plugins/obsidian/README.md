# CUE Protocol for Obsidian

Turn your existing Markdown notes into Cue Cards without copying them to
another application. This experimental desktop plugin implements the
[CUE Protocol](../../README.md) using Obsidian's Vault API and a small HTTP
server. It has no runtime dependencies other than Obsidian and its built-in
Node.js runtime. No AI, cloud service, or build step is required.

## Install locally

1. In your vault's configuration directory (normally `.obsidian`), create
   `plugins/cue-protocol/`.
2. Copy `manifest.json` and `main.js` from this directory into that folder.
3. In Obsidian, open **Settings → Community plugins**, allow community plugins
   for this vault if necessary, and enable **CUE Protocol**. Only enable
   plugins you trust. Restart Obsidian if the new plugin is not listed.
4. Under **Settings → CUE Protocol**, confirm that the local server is listening
   on `http://localhost:8765`. If that port is in use, save a different one
   and disable/re-enable the plugin.

It is not yet published in the community plugin directory. The desktop-only
manifest reflects the use of Node.js networking APIs; mobile is unsupported.

## Five operations

Right-click a Markdown note in Obsidian's file explorer or editor, or use the
Command Palette and search for `CUE Protocol`:

| Operation | What it does |
| --- | --- |
| **Expose as Cue Card** | Confirm that the whole note can be read by local processes with its private URL. The plugin assigns a random, persistent URL. |
| **Copy Cue Card URL** | Copy the URL of an exposed note to the clipboard. |
| **Send Cue…** | Enter an intent and a local HTTP destination. Send the JSON Cue with an HTTP POST, or copy the JSON for another delivery mechanism. The dialog shows the receiver's response. |
| **Revoke Cue Card access** | Immediately stop serving the note at its URL. Re-exposing creates a new URL. |
| **Add context reference…** | Select another exposed note or paste an HTTP(S) Cue Card URL, optionally with a descriptive label. The plugin appends it to the reserved YAML `context` list (without duplicate URLs or overwriting existing references or labels). |

Only applicable commands appear. The settings page also lists exposed notes
and allows copying their URLs or revoking access.

For example, exposing a note might produce
`http://localhost:8765/context/32-character-random-id` (the actual ID is an
opaque random value). A GET request to the actual URL returns the latest
saved Markdown as `text/markdown`, with its optional front matter intact.
Note edits require no republishing. The plugin follows file and folder
renames and revokes grants for deleted notes while enabled. Ordinary
Obsidian wikilinks are untouched.

The **Add context reference** operation creates or updates the note's YAML
front matter through Obsidian's API:

```markdown
---
context:
  - https://example.com/client-guidelines
  - url: https://example.com/project-plan
    label: Current project plan
---

# Project brief
```

Plain URLs, annotated references (including a single reference outside a
list), and mixed lists can all be exposed. The label is optional and
advisory: it describes the referenced resource to help a receiver decide
whether to retrieve it. Leaving the dialog's label blank adds a plain URL.

The context property is reserved by CUE. If an existing note uses it for
another purpose, the plugin reports an error instead of exposing an invalid
Cue Card or overwriting that property. Other metadata is left to Obsidian.

## Try it with the reference implementation

From the repository root, start the three demo peers with the plugin's port
explicitly allowed:

```sh
CUE_OBSIDIAN_PORT=8765 ./reference/start.sh
```

1. Create or open a note, then expose it as a Cue Card.
2. Optionally expose a second note and add a reference to it from the first.
3. Choose **Send Cue…** on the first note.
4. Enter an intent, for example `Show this note.`
5. Use `http://localhost:8002/cue` as the destination (the default) and send.

Bob retrieves the primary Markdown from Obsidian and attempts to resolve
all its additional context references (a demo choice, not a protocol
requirement). His JSON response appears in the Send Cue dialog. For the demo,
references must point to the allowed local providers, not external websites;
unavailable additional references are reported as warnings.

You can also copy the URL and use `curl '<copied URL>'` to verify that it
serves the current note. Revoke access and repeat: the response is now 404.

## Scope and access controls

- The server binds only to IPv4 loopback, runs only while the plugin is
  enabled in an open desktop vault, and checks the HTTP Host header. It
  does not enable CORS or accept browser-origin requests.
- Nothing in the vault is exposed by default. No public publishing, network
  tunnel, external relay, vault enumeration endpoint or background outbound
  requests are provided. Only explicitly exposed Markdown notes can be read.
- The opaque URL is a bearer capability, not user authentication. **Any
  local process with that URL can read the note**; treat these URLs and the
  plugin's private `data.json` as sensitive. Revocation cannot recall copies
  already retrieved. This is not a production authorization system.
- Persistent grants are tied to vault-relative note paths. Renames and
  deletions are tracked while enabled; revoke grants before repurposing or
  replacing an exposed path while Obsidian/the plugin is closed. A missing
  path is dropped at the next startup.
- The port is configurable for multiple vaults. Changing it changes already
  issued URLs, including references in other Cue Cards.
- Both serving and sending have a 1 MiB size cap. Send supports explicitly
  entered local HTTP POST destinations only, with no redirects. The plugin
  does not evaluate an intent, receive incoming Cues, retrieve arbitrary
  external links or upload notes. Remote access and receiving Cues are
  possible later extensions, not CUE protocol requirements.

## Development

`main.js` is the actual installable CommonJS plugin, intentionally written in
JavaScript so no npm install or compiler is needed. Node.js 18+ is required
for the automated tests (which use the built-in test runner and mocked
Obsidian APIs). Tests use real loopback sockets where permitted and fall
back to in-process HTTP handlers in restricted environments. The separate
Python Bob integration test requires sockets and an installed reference
Python environment:

```sh
node --test plugins/obsidian/test/*.test.js
```

For manual UI testing, use a scratch vault rather than enabling a development
plugin in your main vault. After modifying `main.js`, copy it into the vault's
plugin folder and disable/re-enable the plugin.

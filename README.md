# cue-protocol
Definition of the Context Ubiquity Exchange protocol

On Github:

[https://github.com/LorenDavie/cue-protocol](https://github.com/LorenDavie/cue-protocol)

## Problem
Modern technology is well on its way to achieving *expertise abundance*: a state in which systems (often AI-powered) have the capability to intelligently execute tasks to a high standard.  However, the new bottleneck is providing these systems with sufficient context (situational background and briefings) to execute those tasks.

Frequently there is a requirement for systems, autonomous and otherwise, to understand the context around a request.  Context answers follow-up questions around a request (the kinds of things that might show up in a web form, for example).  Armed with context, the receiving system can then take action.

Much of the context required to address a request already exists, but it is scattered across different systems.  Getting it from one system to another generally involves manual intervention, copying information or building a custom integration. There is a need for a standardized way to exchange that context, regardless of where it is maintained or where it is needed.

## Proposal: the CUE
CUE stands for Context Ubiquity Exchange:
* **Context**: the information surrounding a command, prompt, question or other inquiry that is required in order to address it.
* **Ubiquity**: the universal portability of that context in a lightweight, non-proprietary format.
* **Exchange**: a protocol for the exchange of context in a ubiquitous manner.

This document describes the CUE Protocol, an extremely lightweight protocol for context exchange between systems.

## Wait, Isn't This Just MCP?

There is some overlapping territory, but there are important differences:
1. CUE is context-centric, whereas MCP is capability-centric.  CUE is not for accessing or describing the capabilities of a system per se, but rather for providing contextual information related to a specific request.
2. CUE is not AI-specific.  Although many, many of the relevant use cases for CUE are AI-related, there is nothing AI-specific about CUE; it's just about portable context.  You could think of CUE as a machine-readable HTML form submission.
3. CUE can describe information in a cross-system manner, pointing receivers to other systems and domains to acquire additional contextual information.

## Wait, Isn't This Just the World Wide Web?

It's actually about 99% the web, but with a little more on top to address the problem of portable context.  Requests to retrieve Cue Cards are just regular HTTP GET requests.  Issues like network traversal, handshaking, wire encryption, authentication and authorization are all handled using the web's existing mechanisms.  We're not reinventing it; we're just adding a little more on top.

## What CUE Doesn't Do

CUE is a protocol, not a knowledge management system. It does not prescribe how context is stored, generated or maintained, or how the receiving system interprets or uses it. It simply provides a way for systems to exchange context.

There is no central CUE service, registry or infrastructure that a system has to use. Anyone can implement the protocol independently.

---

# Protocol
![](cue-protocol.png)

The CUE Protocol describes two objects: a **Cue** and a **Cue Card**.

## The Cue

A Cue is a request from one system to another. It contains two pieces of information:

* **Intent**: a description of what the sender would like the receiver to do.
* **Context**: a URL at which the receiver can obtain the primary contextual information relevant to the request.

A Cue must be represented as a JSON object. CUE specifies how a Cue is represented, but not how it is delivered. It may be passed as URL-encoded JSON in an HTTP GET request, in the body of an HTTP POST request, or by some other means entirely. Receiving a Cue does not necessarily mean executing its intent.

In the example above, Alice sends Bob a Cue asking him to show a recipe. Rather than including the recipe in the request, Alice tells Bob where he can get it. The recipe is maintained by Carol, who need not be the system that sent the Cue.

**Specification**

Both fields are required and must contain strings.

```json
{
  "intent": "<description of intent>",
  "context": "<HTTP(S) URL>"
}
```

**Example**

```json
{
  "intent": "Show the recipe.",
  "context": "https://www.example.com/my-recipe"
}
```

## The Cue Card

Bob makes an HTTP GET request to the context URL and Carol responds with a Cue Card. A Cue Card is a Markdown document containing contextual information, with optional YAML metadata in a section at the beginning of the document (commonly known as front matter).

A Cue Card may itself contain a `context` field in its metadata, pointing to other Cue Cards. Its value may be a single reference or a YAML list of references. A reference can be a plain HTTP(S) URL or an annotated reference containing a URL and an optional label. The `context` key is reserved for this purpose and must not be used for any other purpose. CUE imposes no restrictions on other metadata keys. For example, a recipe might refer to a separate document describing a particular cooking technique. That document might in turn refer to other contextual information, maintained on an entirely different system.

A receiver can follow these references as needed to assemble the context required to address the original request. There is no need for the sender to gather all this information into a single document, or to maintain copies of information that is already available elsewhere.

**Specification**

```text
---
context: <reference or list of references>  # optional
# Other application-specific metadata may be included.
---

<Markdown content>
```

The front matter can be omitted if there is no metadata.

A reference may be a plain URL:

```yaml
context: https://example.com/plan/123/
```

An annotated reference is a YAML mapping with a required `url` (an HTTP(S) URL) and an optional `label` (a free-form string):

```yaml
context:
  url: https://example.com/plan/123/
  label: Current project plan
```

A list may contain any combination of plain URLs and annotated references. Labels allow receivers to make an informed decision about whether to retrieve additional context without first retrieving it, reducing unnecessary network requests and processing. Labels are purely advisory: CUE does not prescribe a vocabulary, taxonomy or interpretation for them, and receivers are free to use or ignore them. As a recommended practice, labels should describe the contents of the referenced resource rather than prescribe the circumstances under which it should be retrieved.

**Example**

```markdown
---
context:
  - https://www.example.com/other-info
  - url: https://www.example.org/pasta-guide
    label: Pasta cooking techniques
---

# Garlic Butter Pasta

## Ingredients
* 200 g pasta
* 2 tbsp butter
* 2 cloves garlic, minced
* Salt and pepper to taste

## Instructions
1. Cook the pasta, reserving a little of the cooking water.
2. Gently cook the garlic in the butter.
3. Toss the pasta with the garlic butter and a splash of
   reserved pasta water to form a sauce.
4. Season and serve.
```

## Processing the Cue

There is a distinction between the primary context supplied with a Cue and the additional context referenced by Cue Cards:

* **Primary context:** The receiver must attempt to resolve the context URL supplied with the Cue.
* **Additional context:** The receiver may resolve any, all or none of the context references contained within a Cue Card, at its discretion.

The requirement to attempt to resolve primary context does not imply that resolution must succeed. Receivers should handle unavailable context gracefully. Senders should therefore ensure that the primary Cue Card provides a meaningful starting point, rather than assuming that receivers will recursively retrieve all referenced context.

Once Bob has gathered the context, it is up to Bob to decide how to act on the intent. CUE does not prescribe how a system interprets contextual information, performs a task, or presents the result.

Each context request is subject to the access controls of the system providing the Cue Card. Receiving a Cue or a reference to a Cue Card does not in itself grant access to the information at that address.

### Implementation considerations

Resolving a context URL does not necessarily require a new network transfer. Standard HTTP caching and conditional retrieval mechanisms, such as ETags and `304 Not Modified` responses, may be used.

CUE remains neutral as to how receivers store, process, represent or assimilate context. A receiver might incorporate Cue Card content into an LLM prompt, maintain it within a persistent model session, or use some other internal representation. These are implementation choices, not additional protocol requirements.

# Examples

See the [examples](examples/README.md) for Cues and Cue Cards demonstrating the protocol in different domains.

# Reference Implementation

See the [reference implementation](reference/README.md) for a runnable demonstration with three Python HTTP servers exchanging Cues and Cue Cards backed by SQLite.

# Plugins

- [Obsidian](plugins/obsidian/README.md): expose Markdown notes as Cue Cards, send Cues and add context references.

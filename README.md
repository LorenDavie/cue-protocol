# cue-protocol
Definition of the Context Ubiquity Exchange protocol

## Problem
Modern technology is well on their way to achieving *expertise abundance*: systems (often AI powered) that have the capability to intelligently execute tasks with high levels of quality.  However, the new bottleneck is passing these systems sufficient levels of context (situational background and briefings) to execute those tasks.

Frequently there is a requirement for systems, autonomous and otherwise, to understand the context around a request.  Context answers follow-up questions around a request (the kinds of things that might show up in a web form, for example).  Armed with context, the receiver system can then take action.

## Proposal: the CUE
CUE stands for Context Ubiquity Exchange:
* **Context**: the information that surrounds and is relevant to a command, prompt, question or other inquiry, that would be required in order to address the inquiry.
* **Ubiquity**: implies the universal portability of that context in a lightweight non-proprietary format.
* **Exchange**: descriptes a protocol for the exchange of context in a ubiquitous manner

This document describes the CUE Protocol, an extremely lightweight protocol for context exchange between systems.

## Wait, Isn't This Just MCP?

There is some overlapping territory, but there are important differences:
1. CUE is context centric, whereas MCP is capability centric.  CUE is not for accessing or describing the capabilities of a system per se, but rather providing contextual information related to a specific request.
2. CUE is not AI specific.  Although many, many of the relevant use cases for CUE are AI-related, there is nothing specific in CUE about AI, it's just about portable context.  You could think of CUE as a machine readable HTML form submission.
3. CUE can describe information in a cross-system manner, sending agents to other systems and domains to acquire additional contextual information.

## Wait, Isn't this Just the World Wide Web?

It's actually about 99% the web, but with a little more on top to make this tailored to the problem of portable context.  Requests to retrieve Cue Cards are just regular HTTP GET requests.  All issues like network traversal, hand shaking, wire encryption, authentication and authorization and so forth are just what has been implemented by the web.  We're not reinventing it, we're just adding a little more on top.

---

# Protocol
![](cue-protocol.png)

The CUE Protocol describes two objects: a **Cue** and a **Cue Card**.

## The Cue

A Cue is a request from one system to another. It contains two pieces of information:

* **Intent**: a description of what the sender would like the receiver to do.
* **Context**: a URL at which the receiver can obtain the information relevant to the request.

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

A Cue Card may itself contain a `context` field in its metadata, pointing to one or more other Cue Cards. Its value may be a single HTTP(S) URL or a YAML list of HTTP(S) URLs. The `context` key is reserved for this purpose and must not be used for any other purpose. CUE imposes no restrictions on other metadata keys. For example, a recipe might refer to a separate document describing a particular cooking technique. That document might in turn refer to other contextual information, maintained on an entirely different system.

A receiver can follow these references as needed to assemble the context required to address the original request. There is no need for the sender to gather all this information into a single document, or to maintain copies of information that is already available elsewhere.

**Specification**

```text
---
context: <HTTP(S) URL or list of HTTP(S) URLs>  # optional
# Other application-specific metadata may be included.
---

<Markdown content>
```

The front matter can be omitted if there is no metadata.

**Example**

```markdown
---
context:
  - https://www.example.com/other-info
  - https://www.example.org/pasta-guide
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

Once Bob has gathered the context, it is up to Bob to decide how to act on the intent. CUE does not prescribe how a system interprets contextual information, performs a task, or presents the result.

Each context request is subject to the access controls of the system providing the Cue Card. Receiving a Cue or a reference to a Cue Card does not in itself grant access to the information at that address.

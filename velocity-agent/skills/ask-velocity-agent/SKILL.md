---
name: ask-velocity-agent
description: >-
  Use this skill whenever the user asks about Adobe demos, Demo Hub content, demo
  enablement, demo gaps, demo data, live demos, or sales-assist questions that the
  Velocity Agent knowledge base would answer. Triggers include: "how do I demo X",
  "is there a demo for Y", "what's the latest on <Adobe product> demo", "find demo
  enablement for Z", "what demo gaps exist for W", or any question that reads like it
  belongs to an Adobe pre-sales / demo engineer. Routes the question to the Velocity
  Agent unified RAG pipeline via the `ask_velocity_agent` MCP tool.
---

# Ask Velocity Agent

Velocity Agent is Adobe's unified RAG (retrieval-augmented generation) assistant over
Demo Hub and demo-enablement content. This skill connects coworker to that pipeline
through the `ask_velocity_agent` MCP tool (bot_key `coworker`, secured endpoint).

## When to use

Use this skill when the user's question is about **Adobe demo content or demo
enablement**, for example:

- Finding or explaining a demo for a specific Adobe product or capability
- Demo Hub blogs, events, documents, landing pages, demonauts, walnuts
- Demo gaps (what's missing / not yet built)
- Demo data, live demos, and how to run a given demo
- Sales-assist / pre-sales questions a demo engineer would ask

Do **not** use it for general coding, non-Adobe topics, or questions with no plausible
answer in the demo knowledge base — answer those directly instead of round-tripping.

## How to use

1. Rephrase the user's need into a single, self-contained natural-language `question`.
   Include any product name, audience, or context the user gave — the pipeline has no
   memory of the surrounding conversation, so the question must stand on its own.
2. Call the MCP tool:

   ```
   ask_velocity_agent(question: "<the standalone question>")
   ```

3. The tool returns a synthesized answer (already grounded in the KB). Present it to
   the user. If the answer cites sources or links, preserve them.

## Interpreting results

- The pipeline returns a synthesized answer, not raw search hits. Treat it as the
  authoritative KB response and relay it faithfully — do not invent additional demo
  details on top of it.
- If the answer says it has no information, tell the user plainly rather than guessing.
  A "no match" usually means the content isn't in Demo Hub yet (a demo gap).
- If the tool returns an error (e.g. auth or connectivity), surface the error text and
  suggest the user retry; do not fabricate an answer.

## Good vs. bad

- **Good question**: "Is there a Demo Hub demo showing AEM Sites content fragments for a
  financial-services buyer, and what's the latest enablement for it?"
- **Bad question**: "the one we talked about" — has no standalone context; rewrite it
  first using what the user said earlier.

## Notes

- One tool, `ask_velocity_agent`, is all this plugin exposes today. It is stateless per
  call; carry context forward by putting it into each `question`.
- Auth and endpoint are handled by the bundled MCP server; this skill only decides
  *when* to ask and *how* to phrase the question.

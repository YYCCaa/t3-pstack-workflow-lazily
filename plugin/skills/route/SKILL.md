---
name: route
description: Show or switch T3 delegation providers by task type. Use for requests like "send coding to Gemini", "move design to GPT", or "which models run my tasks?"
---

In the main chat, with Poteto on or off, run `node "<absolute plugin root>/hooks/continuity.mjs" route` alone. The plugin root is two folders above this skill. For a status request, show the current roles and provider choices, then stop.

Map coding, fixes and implementation to `execute`, judgment and writing to `design`, and both to `all`. Map GPT or OpenAI to `codex`, Anthropic to `claude`, and Google or Antigravity to `gemini`. Keep panels mixed. Review needs two model families.

Before switching, call `orchestrator_capabilities`. For every affected role, verify the preview's provider instance can run child tasks across providers and lists the model, option ID and level. If any check fails or is unavailable, name the problem and stop.

Run `node "<absolute plugin root>/hooks/continuity.mjs" route TYPE PROVIDER` alone. Never edit the sheet by hand. Report the changed roles, targets and timing from the result. Use the updated entries for the next delegation.

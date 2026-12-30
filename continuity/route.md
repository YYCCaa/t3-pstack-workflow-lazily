---
name: route
description: Show or switch T3 delegation providers by task type. Use for requests like "send coding to Gemini", "move design to GPT", or "which models run my tasks?"
---

In the main chat, with Poteto on or off, run `node "<absolute plugin root>/hooks/continuity.mjs" route` alone. The plugin root is two folders above this skill. Explain each `pinned` difference in plain words. On status, say what this chat still uses and when it changes. After a switch, say what this chat used before, even when the sheet stayed the same. A null pin means the chat had no line for that role.

For a status request, show the current roles and provider choices, then stop.

With Poteto on or off, if Node is off PATH, use the bundled Node executable from the provider hook command for every call. Quote the executable and prefix it with `&` in PowerShell. If `T3CODE_THREAD_ID` is absent, insert `--thread "<current T3 thread ID>"` before `route` using this chat's `parentThreadId` from `orchestrator_capabilities`. Never guess the ID.

Map coding, fixes and implementation to `execute`, judgment and writing to `design`, and both to `all`. Map GPT or OpenAI to `codex`, Anthropic to `claude`, and Google or Antigravity to `gemini`. Keep panels mixed. Review needs two model families.

Before switching, call `orchestrator_capabilities`. For every affected role, verify the preview's provider instance can run child tasks across providers and lists the model, option ID and level. The catalog returns a short list. Before calling a model missing, repeat the call with `search` set to the model ID. If any check fails or is unavailable, name the problem and stop.

Run `node "<absolute plugin root>/hooks/continuity.mjs" route TYPE PROVIDER` alone. Never edit the sheet by hand. Report the changed roles, old and new entries and timing from the result. Use the updated entries for the next delegation.

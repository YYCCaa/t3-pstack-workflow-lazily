# T3 Code compatibility

Every implementation must work across all Gemini, GPT, and Claude models available through the user's existing subscriptions in the currently installed version of T3 Code.

## Git workflow

This project uses `main` as its source branch. Record the user’s pick with `source` before delegating implementation. If they did not name the branch, ask. Never choose. Land work with the Landing playbook in `continuity/landing.md`: the worker runs `landing ready`, a different agent reviews it with `landing verdict`, and `landing land` moves `main`. Never move `main` any other way, and don't open pull requests.

`landing land` also pushes `main` to its upstream or `origin/main` as a backup, never with force. Do not base work on `origin/main`.

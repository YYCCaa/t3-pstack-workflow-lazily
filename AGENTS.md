This project folder is not a checkout but a place to orchestrate the workers in worktrees.

# T3 Code compatibility

Every implementation must work across all Gemini, GPT, and Claude models available through the user's existing subscriptions in the currently installed version of T3 Code.

## Git workflow

This project uses `main` as its source branch. After `begin`, run `source` and ask the user to confirm the branch with the question tool. Wait for the answer, then run `source BRANCH`. Land work with the Landing playbook in `continuity/landing.md`: the worker runs `landing ready`, a different agent reviews it with `landing verdict`, and `landing land` moves `main`. Never move `main` any other way, and don't open pull requests.

Picks pull from a same-name upstream or the backup branch, and `landing land` backs up without force to `BRANCH@{push}` or the same branch on the push remote or `origin`. Do not base work on `origin/main`.

# T3 Code compatibility

Every implementation must work across all Gemini, GPT, and Claude models available through the user's existing subscriptions in the currently installed version of T3 Code.

## Git workflow

This project uses `main` as its source branch. After `begin`, run `source` and ask the user to confirm the branch with the question tool. Wait for the answer, then run `source BRANCH`. Land work with the Landing playbook in `continuity/landing.md`: the worker runs `landing ready`, a different agent reviews it with `landing verdict`, and `landing land` moves `main`. Never move `main` any other way, and don't open pull requests.

`landing land` backs up `main` without force on the upstream remote or origin. It uses another branch name only if Git is set to push there. Do not base work on `origin/main`.

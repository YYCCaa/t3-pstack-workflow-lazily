# T3 Code compatibility

Every implementation must work across all Gemini, GPT, and Claude models available through the user's existing subscriptions in the currently installed version of T3 Code.

## Git workflow

`main` exists only on the `origin` remote. Do not create a local `main` or `master` branch. Fetch `origin` and start independent work on a feature branch from `origin/main`. Push the feature branch and merge changes into `main` only through a pull request.


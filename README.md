<img src="assets/icon.svg" width="64" height="64" alt="">

# edit-pstack

This repository tracks the deployed t3-pstack 3.1.2 files. The existing
[`continuity/`](continuity/) installer builds its overlay from the manual
installation. It does not deploy this snapshot.

- `plugin/` contains the full Codex cache entry, including hidden files and binaries.
- Claude and Antigravity apply `profiles/shared/`, then their own directory under
  `profiles/`. Both omit `skills/poteto-mode/agents/openai.yaml`.
- `licenses/` contains the upstream licenses and notices.

## Check the deployment

Run `node scripts/check-deployment.mjs` with Node.js 22 or later. It reads
the following directories and exits nonzero for missing, extra, or changed files.

- Codex uses `~/.codex/plugins/cache/t3-pstack/t3-pstack/<version>/` from the tracked Codex manifest.
- Claude uses `~/.local/share/t3-pstack/plugin/`.
- Antigravity uses the single match for `~/.t3/userdata/providers/antigravity/*/config/plugins/t3-pstack/`.

## Record a new version

1. Inspect the new deployments for secrets, local state, and links. Replace
   `plugin/` with the new Codex tree and refresh `licenses/` from upstream.
2. Keep only differing files in the profiles. Update the checker if omissions
   change. Update the version above and rerun the check.
3. Stage the snapshot and documentation with `git add -- plugin profiles licenses README.md scripts/check-deployment.mjs`.
   Review `git diff --cached --stat` and `git diff --cached` before committing.
   Use `git diff <older-commit> HEAD -- plugin profiles` to compare versions.

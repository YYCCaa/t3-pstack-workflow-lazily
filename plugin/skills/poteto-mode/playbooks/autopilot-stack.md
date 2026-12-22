### Autopilot-stack

Run the Autopilot-full playbook, but do not merge.

1. **In place of step 5, stop at verified.** Stop when each PR is verified and green at its current head, then hand the PRs to the operator. After the handoff, nobody pushes without the operator's go. If the operator sets a schedule, ask them to include this playbook in its prompt.
2. **Stack a PR only when it builds on another PR.** This is the one exception to step 3. Base the PR on the other PR's branch in place of trunk, per `playbooks/opening-a-pr.md`. Merge trunk into the stack root and each parent branch into its child. Verify every changed head and base again.

**Reply:** list each PR with its verdict, in place of what merged.

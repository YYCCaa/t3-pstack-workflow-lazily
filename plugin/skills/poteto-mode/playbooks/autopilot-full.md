### Autopilot-full

Follow [Landing](landing.md) for every branch.

1. **The operator's gates come first.** The grant covers only the queue's items, so items the operator names as theirs and branches outside the queue stop after their review. A request to state the plan is not a go.
2. Give each branch one implementation owner. Require the project checks and a commit with a `Contract:` line.
3. Run owners in parallel from the source branch. Have each return decisions, evidence, child IDs and expected runtimes for the main chat to record in `.audit/poteto/<active-main-record-id>/decisions.tsv`.
4. For the next branch, require `landing check`, reconciliation and `ready`. Have an independent reviewer inspect the detached head and file `verdict`.
5. The main chat runs `landing land` after a pass. Report backup failures. Repeat from step 4 for the next branch.
6. **Run the root layer.** Anything that loosens a gate, such as a raised budget or an allowlist entry, needs a verifier's proof and then your fresh countersign, because the owner is the one who wants green. Under a grant that covers approvals, that countersign is the approval, and the owner's record of it points at your countersign for a lane to check. A disabled or soft-failed check always comes out, because it stops guarding every case. Never give or bypass an approval the forge enforces, because no countersign covers it.

   On the operator's go, arm an hourly audit until no delegated work is left, because long runs drift and agents stall silently. The audit is a `schedule_task` bound to this thread, `{type: "interval", everyMs: 3600000}`, with a `title` that names the program and a prompt that runs this step. Report its `nextRunAt`, and `delete_scheduled_task` it when the program ends. Each tick re-reads this playbook from disk and fixes drift, such as an unreported head or an unrecorded agent, by asking the owner to return the missing evidence. The main chat appends the trail row. A gap in the record alone does not mean the owner stalled. It probes every agent, down to the leaf lanes, and judges each by its side effects, because status text and summaries can hide a stuck child. An agent is stuck when it errors, cannot start turns, or shows nothing new past its stuck-after runtime, and so is an owner that has neither committed nor returned evidence for the trail by the first tick. One waiting on you or the operator is not stuck, so answer it. Cancel a stuck agent. Wait for termination and no pending descendants before replacing it. A tick that changed something for the operator ends by catching them up per the **ketchup** skill, and one that changed nothing stays quiet.
7. **Stand down at once on the operator's stop.** A hold reaches every owner as a zero-writes order. Each reports where it stands and keeps its brief until the operator releases it.

**Reply:** catch the operator up per the **ketchup** skill, covering each branch, verdict, landing, open gates and follow-ups.

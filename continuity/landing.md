### Landing

**Work lands on local `main` one branch at a time. Every handoff is a saved record, never a retelling in chat.**

`landing` below means `node "$(git rev-parse --path-format=absolute --git-common-dir)/pstack/landing.mjs"` in PowerShell or Git Bash. Workers and reviewers run it in their own checkout. The main chat runs `show`, `decide`, `land` and `layout` in the project folder. `layout` is only for an older project folder that is itself a checkout: it moves all its files into `main/`. `main` below means the protected branch. If `landing check` prints another name as `mainBranch`, use that name in every command.

| Record | Written by | Read by | Carries |
|---|---|---|---|
| Commit message | Worker | Every later worker and reviewer | Why, what changed, and a `Contract:` line |
| Branch history | Git hook, automatically | `check`, `ready`, reviewer | What the branch was before each rebase, merge or rewrite |
| Decision | Main chat, with `decide` | Worker, reviewer | How a clash between two intents was settled |
| Ready record | Worker, with `ready` | Reviewer, gate | Each conflict and its answer, plus test results |
| Verdict | Reviewer, with `verdict` | Gate, worker | PASS or FAIL, what was run, findings, notes |

Records live in `<shared git dir>/pstack/`. Only the `landing` commands write there. Never edit that folder or the hooks, and never bypass the gate.

## Worker

To continue someone else's branch, first run `git reset --keep OLD_BRANCH` in your fresh home. Your branch then holds their work and inherits its conflict history and decisions. If a reviewer failed it, `landing show OLD_BRANCH` prints the findings. Check each one against the code. Fix the real ones. If one is wrong, add a test that proves it, so the next reviewer sees it. Report a finding about security, user data or money to the main chat when you are not sure.

1. **Finish the change.** Install the project's packages in your home from its lockfile when they are missing. Run `/deslop` over your diff. Keep unrelated work out, and put mechanical edits in their own commit. Write the commit message to `.audit/message` in your checkout with your file tool, then run `git commit -F .audit/message`. Git ignores `.audit/`. Shells damage backticks typed on the command line. Say why, what changed, what is risky and how you checked it. Then add a `Contract:` line. Say there what existing callers must now do differently, with symbol names in backticks: a changed return value, default, option, error, file format or call order. Include rules that new code must follow, such as "state changed by `parse` must be added to `saveState`". Write `Contract: none` only when no caller could notice.
2. **Run `landing check`.** It lists what main and your branch did to each other. Its `decisions` are settled answers from the main chat. Follow them, even over the brief.

   | Item | Meaning |
   |---|---|
   | `text:` | Both sides changed the same lines |
   | `both:` | Git merged a file both sides changed, without looking at meaning |
   | `gone:` | One side removed a name the other side still uses |
   | `new:` | Both sides introduced the same name |
   | `meaning:` | A landed `Contract:` line. Your code must respect it even if it never mentions the names |

3. **Read before you rebase.** For each item, run the `read` commands that `check` prints. The first shows main's commits, the second shows yours. Write down in one line what each side was trying to do.
4. **Run `git rebase main` and resolve it yourself.** Conflict markers are normal work, not a reason to stop. Keep both intents. Build your change on main's new structure instead of bringing back the old one. Regenerate lockfiles and generated files with their tools. `git add` the files, run `git rebase --continue`, and never leave a rebase open.

   Stop only for a clash: what main wants and what your branch wants cannot both be true for a user, such as "extra arguments are an error" and "extra arguments only warn". It is not a clash when main added something your brief did not foresee and your design can hold it. Fit it in and say so in the answers. For a clash, run `git rebase --abort` and report both commits and the question to the main chat. Do not pick a side.
5. **Look for what Git cannot see.** Go through your own diff, `git diff main...HEAD`, against each `meaning:` item. Ask whether your new code and new state follow the rule, not only whether it compiles. Then check for changed defaults, duplicated helpers, and docs, types and tests that describe the old behaviour. Add a test for each place where the two changes meet.
6. **Run `landing ready .audit/ready`.** The file holds an answer for every item and the commands that check the whole project, such as tests, lint and types. The command runs them itself. When one fails, fix the first real error and run it again. Never skip or loosen a check to get past it.

   ```json
   {"answers": {"gone:wrap": "Moved 2 calls to boxWrap"}, "tests": ["npm test", "npm run lint"]}
   ```

## Reviewer

Never review work you wrote. Use a detached checkout of the branch, `git -C PROJECT worktree add --detach PATH BRANCH`. Change no tracked file.

1. Run `landing show BRANCH`. Read the items, the worker's answers and the main commits they name, next to the brief you were given.
2. Read the diff against main, then run the `compare` commands to see what the rebase changed. There are none when the branch never moved.
3. For each item, check the code yourself. Run a case where the two changes meet. The worker's answer is a claim, not evidence.
4. Look for conflicts missing from the list, above all new code that ignores a rule main now has.
5. Write `.audit/verdict` and run `landing verdict .audit/verdict`. The verdict is PASS or FAIL.

   `findings` must be fixed before landing, so one finding means FAIL. These are findings, however rare the case: a failed check, something the brief asks for that is missing, and a new crash, wrong result, lost data or changed behaviour that someone can reach through normal or documented use. Run the case before you file it.

   `notes` are everything else: style, naming, a missing extra test, an idea, or a problem main already has. PASS and FAIL can both carry notes. Never file a finding as a note to let a branch through.

   ```json
   {"verdict": "FAIL", "checks": [{"did": "parsed twice", "saw": "second run kept the first run's warnings"}],
    "findings": [{"where": "lib/command.js:120", "problem": "warnings are not reset"}],
    "notes": [{"where": "Readme.md:40", "problem": "the example has no output"}],
    "answers": {"gone:wrap": "No calls left. Rendered help at 40 columns"}}
   ```

   A PASS needs an answer for every item, or `"answers": {}` when there are none.

## Main chat

1. Compare the briefs with each other and with main before you start workers. When two of them cannot both be true for a user, ask the user at once. Start only the workers whose work does not depend on the answer, and put the answer in the other briefs.
2. Write the goal and acceptance checks into the task itself. Some models refuse a task that only says to follow a file. Give the reviewer the same brief and the branch name. Never summarise one to the other. They read the records.
3. When a worker finishes, run `landing show BRANCH`. If it finds no ready record, or calls it older, and the worker reported no clash, the work is not done, whatever the reply says. Give the branch to a new worker on a stronger model.
4. When a worker reports a clash, settle it, or ask the user when it changes what they get. Save the answer with `landing decide BRANCH "..."`.
5. After a PASS, read its notes in `landing show BRANCH`. If a note describes a crash, wrong result, lost data or changed behaviour, treat it as a finding: go to step 7 and copy the note into the new worker's brief. Otherwise run `landing land BRANCH`. It moves main, reads it back and pushes a backup to origin without force. Report a failed backup. It does not undo the landing. List the open notes in your report to the user.
6. Land one branch at a time. Every other branch then starts again at step 2 of Worker. Only the next one in line should rebase, so nobody reviews files that will change again.
7. After a FAIL, start a new worker on the branch. `landing show` gives it the findings. Any edit needs `ready` and a new verdict.
8. Keep every finished checkout. They hold notes and test logs. Remove one only when the user says so, with the [cleanup playbook](worktree-cleanup.md). Never remove `main/`.

A finished worker cannot be woken up, because its assignment ends with its reply. Give the new worker the old branch name. It continues the work under its own branch name, and that is the branch to review and land.

## The user

The gate also stops the user's own commits to main. To put a commit on main without a review, the user runs this in their own terminal:

`node "$(git rev-parse --path-format=absolute --git-common-dir)/pstack/landing.mjs" override COMMIT "reason"`

Agents never run it and never ask for it to get past a FAIL.

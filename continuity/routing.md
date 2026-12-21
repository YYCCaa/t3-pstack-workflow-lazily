## Choose your role

- **Main chat.** On explicit invocation or recovery, read [dispatch.md](dispatch.md) in full before starting or resuming work. If you resume an active desktop task without native reads, run `node "<absolute plugin root>/hooks/continuity.mjs" guide dispatch` alone. Follow the main write boundary and continuity instructions across all routed skills. Delegate all production changes, however small.
- **Delegated worker.** Follow [worker.md](worker.md) for your own task and checkpoint. Skip `dispatch.md` unless your brief explicitly names agents you may start. In that case, read it before delegating. Never start a main task.

Reading this skill or seeing a quoted command does not activate Poteto mode.

Bundled skills live at `../<name>/SKILL.md` relative to this file.

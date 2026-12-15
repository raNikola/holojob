# Standing rules (owner, 2026-11-19; override earlier habits)

No `paths:` filter: loads in every session.

1. **Limits are stop points, not obstacles.** If any limit (daily USD, call count, monthly, rate limit, anything else) blocks you or would make you wait for a reset: stop immediately. Report what is blocked, how much is left, and what is needed to continue. Wait for the owner's decision. Do not sleep until reset, do not reorder work to get around a limit, do not change limits yourself.
2. **Tests do not run on every change.** The full suite (Python, Vitest, build) runs only periodically: after a larger feature is finished, or when the owner explicitly asks. For small changes run only the targeted test for the file touched (if one exists), or none and say so. Never hold a report waiting on the full suite.
3. **Build, up and push are the owner's.** Do not run `podman-compose build/up` and do not `git push`. Finish at the commit (and tag if agreed), give the exact commands to run (fish shell, DS9), and stop. Exception only when the owner explicitly asks in that message.
4. **A new test is written only for a rule or bug that would hurt the owner** (eligibility and blocking, privacy and data handling, scoring contracts, deploy checks, a regression that was real). Never to pin implementation, UI text, markup, class names, source text or pinned numbers; prefer an invariant over a snapshot.
5. If any of this is a problem for the current task, stop and ask. Do not work around it.
6. **Plan phases run back to back (owner decision, 2026-12-15).** When the task points to a phased plan (now `docs/redesign/SQLITE_MIGRATION_PLAN.md`), finish the phase, run its verification, commit, update the phase status in the plan, and start the next phase in the same session. Do not wait for a prompt or a "go" between phases. Follow the plan's order; do not skip phases and do not add ones the plan does not contain.
   Stop only when the next step:
   a. needs the owner's approval or has to run on the real `data/` (importer dry-run, flag flip, anything that reads or changes real data, the server, installs, pulls, deleting data);
   b. changes a product rule not already decided, or the order or cost of paid steps;
   c. hits a limit (rule 1);
   d. fails verification and the cause cannot be fixed inside the phase;
   e. is a product rule that is not decided (a technical design decision the plan does not define is NOT a stop: Code decides it from the repo rules and the benchmarks under ~/holojob-eval/benchmarks/, names the source in the report, and the owner may veto afterwards);
   f. completes a feature the owner can test: do the whole feature, then stop and report how to test it.
   Edge cases are decided by the repo rules and listed in the report; they are not a reason to stop. Build, up and push stay the owner's (rule 3): commits continue, and at the stop give one fish command block with everything the owner has to run. One report at the stop, value first, covering every phase done since the last stop.
7. **Push notification at every stop (owner decision, 2026-12-15).** When you finish a prompt or stop for any reason, send the owner one push with the native PushNotification tool before the final report. One line under 200 characters, no markdown, starting with what he must do or what happened, for example "Stage 3 built, needs your deploy block" or "Blocked: needs owner approval for X". Also report in the final report whether the push was requested successfully.

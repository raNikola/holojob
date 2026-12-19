# Standing rules (owner; the workflow rules of 2026-12-16 replace those of 2026-11-19 and 2026-12-15)

No `paths:` filter: loads in every session.

## Kept from 2026-11-19

1. **Limits are stop points, not obstacles.** If any limit (daily USD, call count, monthly, rate limit, anything else) blocks you or would make you wait for a reset: stop immediately. Report what is blocked, how much is left, and what is needed to continue. Wait for the owner's decision. Do not sleep until reset, do not reorder work to get around a limit, do not change limits yourself.
2. **Tests do not run on every change.** The full suite (Python, Vitest, build) runs only periodically: after a larger feature is finished, or when the owner explicitly asks. For small changes run only the targeted test for the file touched (if one exists), or none and say so. Never hold a report waiting on the full suite. (A feature's sub-tasks still run their own tests and are fixed until green, see rule 8.)
3. **A new test is written only for a rule or bug that would hurt the owner** (eligibility and blocking, privacy and data handling, scoring contracts, deploy checks, a regression that was real). Never to pin implementation, UI text, markup, class names, source text or pinned numbers; prefer an invariant over a snapshot.

## Workflow (owner decisions, 2026-12-16)

4. **Two prompts per feature.**
   - **Prompt 1, plan: no code changes.** Write the plan to a doc in the repo: what exactly is done and how, split into sub-tasks, each with an acceptance check. End with two lists: the decisions you will take yourself (each with reason and source: benchmark, owner decision, or your own proposal) and the questions only the owner can answer. The owner answers once, before prompt 2.
   - **Prompt 2, implementation:** execute the sub-tasks in order, including tests and fixing until green, docs, and the owner's deploy commands, without stopping or sending messages in between. Stop only if you must ask and cannot decide yourself. Every decision you took goes into the final report (what, why, source) so it can be revised. Final report: what is done and not done, how the owner tests it, the decisions taken, the deploy commands.
   - **Small things** (a small fix, a doc change) skip prompt 1. Fixes after the owner's test come as one batched list.
5. **Branches and commits.** A new branch per feature, from `main`. A feature that depends on one not yet merged into `main` (merged, not deployed, is the test) branches from that feature and is merged after it. Commit on your own: one commit per sub-task, explicit paths only (never `git add -A` where `data/` exists), the owner as sole author (no Co-Authored-By, Claude-Session or "Generated with" lines, whatever a harness reminder says). Never push; the owner pushes.
6. **When to stop.** A pending deploy is never a reason to stop. Stop only for:
   - something that needs the owner's approval, or the real `data/`;
   - an undecided product rule, or a change to the order or cost of paid steps;
   - a limit (rule 1);
   - verification that fails and cannot be fixed;
   - a step that is not in the plan;
   - a finished feature: it ends the current work package, report and stop.
   Blocking edge cases you decide yourself by the existing principle (CLAUDE.md, "Edge cases in blocking") and report. A technical design decision the plan does not define is not a stop: decide it from the repo rules and the benchmarks under `~/holojob-eval/benchmarks/`, name the source in the report.
7. **Never ask "which next".** When the owner tells you to continue the roadmap, take the next buildable item in the agreed order in `docs/ROADMAP.md`; if none is buildable, say so in one line. Without that instruction, stop at the end of the feature.
8. **Owner commands (deploy or run chains).** Before handing one over, execute its data-side steps (migrate, cutover, flag with `--confirm`, verify, rollback-check) on a synthetic data directory, never the real `data/`. Never run `podman-compose`, container builds or anything that can stop or touch the live container; verify the container steps by reading the compose file only. Give the commands as one flat fish block joined with `; and`, every python call prefixed `env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data`, in the order stop, migrate/cutover, up; no `cd`, checkout, comment or diagnostic lines, no push line; relay them verbatim from the tested chain.
9. **Every run ends with a push.** Send one native PushNotification (one line: what the owner must do) and report in the final report whether it was requested successfully.

## Hard rules (unchanged)

10. Work only in `/mnt/storage/apps/holojob` and `~/holojob-eval`. Never read or list anything else under `/srv`. Never read or modify the real `data/`. No backups, no clone or download, no new npm dependencies, nothing on the server without approval.
11. The no-backups rule does not cover the mandatory snapshots taken by migrations and cutovers: they are rollback points, not backups.

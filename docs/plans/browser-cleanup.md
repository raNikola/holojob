# One cleanup deploy for the profile and AI Memory

> **DO NOT DEPLOY THIS BRANCH until the owner himself confirms that every browser he uses has imported BOTH the profile AND AI Memory.**
> After this deploy the import is gone and the old browser keys are removed at load once the server holds the documents. A browser that was never imported loses the edits that are newer than the server's copy.
> The Settings line "imported from at least one browser" is information only: the server cannot know how many browsers there are.

Branch `feature/browser-cleanup`, from `feature/ai-memory-server`. Tag `ai-memory-cleanup-ready`. Written after the merge and the AI Memory cleanup commits (they should have followed it); it describes all of the branch.

## Before the deploy (owner)

1. Deploy `ai-memory-server-ready`, run `migrate_sqlite.py`, `candidate_cutover.py --confirm` (if not already done) and `ai_memory_cutover.py --confirm`.
2. In **every** browser and device: Settings > Data & backups > Data migration, dry run and import both panels. Run it again even where you imported before: the server records imports only from this version on.
3. Only then deploy this branch.

## Sub-tasks and acceptance checks

| # | Sub-task | Accepted when |
|---|---|---|
| 1 | Plain merge (no fast-forward) of tag `profile-server-cleanup-ready`; conflicts resolved | full Vitest, pytest, lint, build |
| 2 | AI Memory cleanup: no browser store, marker or cache; old keys scrubbed once the server holds the memory; blocking "try again" screen when the server is unreachable or the store is off; browser import routes and panels removed | client and store tests |
| 3 | Settings > Data migration: a line, read from the server, saying whether the profile and AI Memory were imported at least once | build, lint |

## Decisions (mine)

| Decision | Reason | Source |
|---|---|---|
| The merge source is the tag, not the `list-cleanup` branch. | The branch holds one commit more than the tag asked for. | owner brief |
| The blocking screen also covers "the AI Memory store is not switched on". | Same rule as the profile: an empty memory in place of the real one would be written over it. | repo pattern (profile cleanup) |
| Old AI Memory keys are removed only when the server holds a memory document. | Same rule as the profile scrub. A browser whose AI Memory was never imported anywhere keeps its key. | repo pattern |
| Sign-out clears only the job cache now. | No other copy exists in the browser. | follows from the cleanup |

## Rollback

The previous image (the `rollback-<date>` tag). The browser keys removed by the scrub do not come back: the server's documents are the only copy, and the previous image reads them from the server.

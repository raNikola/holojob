# AI Memory to the server

Branch `feature/ai-memory-server` (from `main`). Written before the implementation (owner brief, 2026-12-18, item 1). The browser key `job-dashboard-ai-memory` is the last document that lives only in the browser.

## Branches and tags (so that no branch the owner merges before the imports holds a cleanup)

| Ref | Holds | May be deployed |
|---|---|---|
| `feature/ai-memory-server`, tag `ai-memory-server-ready` | server store, import, browser path still present | any time |
| `feature/browser-cleanup` (from this branch), tag `ai-memory-cleanup-ready` | the merge of `profile-server-cleanup-ready` and the AI Memory cleanup commits | **only after the owner confirms that every browser he uses has imported both** |
| `feature/sqlite-stage7` (from `ai-memory-server-ready`) | SQLite stage 7 | last |

## Sub-tasks and acceptance checks

| # | Sub-task | Accepted when |
|---|---|---|
| 1 | Migration `0010`: table `ai_memory` (one row, `rev`), table `server_imports` (which one-time browser imports the server has verified at least once). Flag `ai_memory` (`json` default = the browser holds it). Data classes. | schema tests pass; `ai_memory` is `private` |
| 2 | `scripts/ai-memory-store.js`: compare-and-set write, import preview (writes nothing) and import, routes `/api/ai-memory*` behind the default-deny gate. A verified profile import and a verified AI Memory import are recorded in `server_imports`. | store tests: flag off writes nothing; stale revision refused; preview writes nothing; a second browser's import loses nothing |
| 3 | Browser: read from the server before the first render, write server-first, re-read and re-apply on 409; the legacy key becomes a disposable read cache only after a verified import; sign-out never removes a copy that was not imported (AI Memory **and** profile). | client tests on the real store |
| 4 | Settings > Data & backups > Data migration: "AI memory" panel (dry run, then import), and "imported from at least one browser" wording (never "all browsers") on both panels. | build and lint |
| 5 | `scripts/ai_memory_cutover.py` (cutover, rollback-check, rollback), verified on a synthetic data directory. | Python tests |
| 6 | Docs: plan section, DECISIONS, ROADMAP, privacy inventory, browser storage policy, data shapes. | — |

## Decisions (mine; each can be revised)

| Decision | Reason | Source |
|---|---|---|
| The import is a **union** (server items stay, the browser's new items are appended, case-insensitive), with no "keep server's / use browser's" choice. | The lists are append-only and derived from AI answers; a union cannot lose an item, while a pick-one choice drops the other browser's lessons. | own proposal; **deviates** from the profile pattern |
| A 409 on a normal write is re-read and the append re-applied, up to 3 times; no conflict prompt. | The write happens in the background after an AI feature; re-applying a deduplicated append is safe. | own proposal; **deviates** from the profile pattern |
| A write that does not reach the server is a notice and is dropped; no queue, no retry button. | Derived data; "no queue" is the owner's rule; an AI feature cannot run without the server anyway. | owner brief 2026-12-16 + own proposal |
| The memory is read again before an AI feature builds its context; no new revision domain. | Smallest way to keep a second tab current. | own proposal |
| The flag is switched by `ai_memory_cutover.py`; there is no file to import (the browser holds it). | Same as `ad_owner_data`; CLI style of `candidate_cutover.py`. | repo pattern |
| Reset profile does not touch AI memory. | That is today's behaviour (`profileReset.test.js`). | existing |
| The zip backup does not gain AI memory. | It never held it; database snapshots cover the table. | existing |
| What the AI features send is unchanged. | Owner brief: no new data to providers. | owner brief |

## Rollback

Before the cleanup deploy: `ai_memory_cutover.py --rollback --confirm` writes the server's document to `data/ai/ai-memory.json.from-db`, verifies it and sets the flag back to `json`. Each imported browser still holds its read cache, refreshed after every server write it made; lessons added from another device since its last load are only in the exported file.

After the cleanup deploy: the previous image plus the flag set back. The browser caches are gone, so AI memory starts from what those browsers have (nothing). The data is rebuildable by running the AI features again; the exported file keeps it readable.

## Questions for the owner

None. The import record starts with this version: a profile import made before it is not recorded, and re-running that browser's dry run and import records it.

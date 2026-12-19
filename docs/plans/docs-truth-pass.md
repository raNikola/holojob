# Plan: documentation truth pass (2026-12-19)

| Step | What | Accepted when |
| --- | --- | --- |
| 1 | TD-16 glossary lines and TECH_DEBT note from `list-cleanup` (`388fece`), the one stale sentence about file masters corrected | In `docs/GLOSSARY.md`. |
| 2 | ROADMAP: header date, deployed / not deployed table, authentication, job list on the server, stale SQLite and TD-02 lines, dependency update, notifications, TD-17 result | No "not deployed" left for anything release 3 or the notifications branch holds. |
| 3 | TECH_DEBT: status for TD-01, 02, 10, 12, 17, 18 | Written; TD-18 names 25,351 jobs. |
| 4 | `git worktree prune`; no branch deleted | Stale worktree records gone. |

What counts as deployed: what `release/3-stage7` or `feature/notifications-telegram` holds (both stated live by the owner).

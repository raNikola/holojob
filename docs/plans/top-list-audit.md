# Plan: Recommended-list audit and dead LinkedIn ads (2026-12-19)

| Step | What | Accepted when |
| --- | --- | --- |
| 1 | `recommendedListRows()` in `scripts/job-list.js`: the list's own code, returning rows; `recommendedWindowMembers` uses it | Existing route tests pass. |
| 2 | `scripts/audit-top-list.js`: read only, counts and Settings values only | A test on a synthetic database: the groups add up to the window, protected ads are counted apart, no title, company or address is printed. |
| 3 | Proposal for dead LinkedIn ads ([top-list-dead-ads-proposal.md](top-list-dead-ads-proposal.md)) | Written from code and documented measurements; no behaviour changes. |

The script is run by the owner inside the deployed container; it never rebuilds the derived view (`ensureView` does nothing).

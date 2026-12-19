# Notifications, Telegram (package 2 of SCHEDULE_NOTIFICATIONS_PLAN; plan, 2026-12-19)

The owner decisions and accepted proposals of `docs/redesign/SCHEDULE_NOTIFICATIONS_PLAN.md` are binding. E-mail and Web Push are not built; a channel is one entry
in a list (`CHANNELS`), so they can be added.

## Sub-steps (each committed with its tests)

1. **504 open item.** A start that did not confirm keeps the run's own id as "started" instead of writing a second, `not_started` record. If the process then ends
   without ever writing a record, the skip is written under that id. Accept: a late record shows as the schedule's last run.
2. **Secrets and transport.** `data/secrets/telegram.json` (600) through `secret-store.js`, routes in `secrets-handler.js`, `scripts/notify-telegram.js`.
   Accept: no answer, error or log carries the token; all tests use a fake `fetch`.
3. **Model and stores.** `src/modules/notifications/model.js` (validation, message text), `scripts/notify-store.js`: configuration
   `data/config/notifications.json`, runtime `data/analytics/notification-state.json` (the scheduler addendum's split).
4. **Counts.** `listMatches` in `scripts/job-list.js` (the list route's own index and `listAnswer`). Accept: the ids equal the route's for the same filter.
5. **Engine and triggers.** `scripts/notify-engine.js`, `scripts/notify-service.js`: finished run records (`fs.watch`), the scheduler's clock
   (`createScheduleRunner`) for timed ones. Routes `scripts/notifications-handler.js`.
6. **UI.** Settings > Notifications, a Telegram block in Secrets, "Create notification" on the Jobs filters. Docs, privacy inventory.

## Decisions

| Decision | Why | Source |
|---|---|---|
| New matches = matching ids not in the set stored at the last successful send; a first send counts every match as new | the plan's definition, taken literally | owner plan |
| The set is stored only after Telegram accepted the message; a failed send counts those ads again next time | nothing is lost on a failure | ApplyPack `jobs/alert-delivery.ts` (held alerts) |
| 10 s timeout; a failure is told as a fixed reason (token, chat, Telegram, network, timeout), never the reply text | the reply and URL can carry the token | ApplyPack `notifier.ts`, `notify/telegram-check.ts` |
| Plain text, no `parse_mode` | counts only; nothing to escape | own; deviates from ApplyPack's MarkdownV2 |
| The message carries the notification's own name | several notifications must be tellable apart | own; open question |
| "Waiting for scoring" = the list's own "Not matched yet" figure over the filtered Active rows (fit view set aside); no line for History | an existing definition; ApplyPack states the unscored count the same way | `listFigures.js`, ApplyPack `digest.unscored`; open question |
| "When a run finishes" = any finished run record that is not `skipped`; several found at once send once per notification | a failed or cancelled run can still have added ads | own |
| Run events: status, duration, cost of every finished record, skipped included, at most the 3 newest per look | counts only; no flood after downtime | own |
| Follow-up due: the Board's "Due now" number (`dueNow(...).count`), on its own daily time (default 09:00), sent only when above 0 | the same number as the screen; the plan gives the type no time | `nudges.js`; the time is own |
| Records finished before the service first ran are never announced | no backlog burst at deploy | own |
| A failed send is not retried by itself | the plan asks only that it never touch the run | own |
| The stored filter is what the Jobs screen sends the list (effective filters, mode, "seen recently"); a new blank filter starts without the profile's salary defaults | the count must equal the screen's | `jobListClient.buildListBody` |
| Browser-only hand-entered jobs are not counted | the server holds no copy | own |
| Each change in the panel saves at once (no page-level Save) | one dialog, one save | own; deviates from Scheduled runs |

UI: a new Settings category "Notifications" with one section; the form reuses `JobFilters`. `docs/design-system` components only.

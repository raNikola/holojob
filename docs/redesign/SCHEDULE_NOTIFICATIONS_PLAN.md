# Scheduled runs and notifications: plan

Owner brief 2026-12-15. Three packages: (1) Scheduler, (2) Notifications, (3) Web Push. Only the Scheduler is built now.
Labels: **[Owner]** a decision of the owner; **[Claude]** a proposal of Claude, accepted by the owner without objection where it says so; **[Benchmark]** taken from a benchmark file.
Status of each package: `docs/ROADMAP.md`, "Scheduled runs and notifications".

## Definitions

- **Just found:** an ad first seen within the last 3 days (`firstSeen`). [Owner]
- **Total matches:** the number of ads that match a notification's filter now. [Owner]
- **New matches:** ads that match the notification's filter now and did not match it at the last send, counted per channel (each channel keeps its own comparison set). [Owner]
- **Occurrence:** one moment a schedule is due. **Evaluated:** the app looked at the occurrence while it was running and either started a run or recorded a skip with a reason. An occurrence that fell while the server was down is not evaluated.

## Package 1 - Scheduler (built now)

### Owner decisions

- Several schedules, stored persistently in the server-side settings. Each has: name (optional), enabled, start date, time (15-minute steps), IANA time zone (a choice, default Europe/Belgrade), recurrence, ends, actions, and a "free steps only when the paid budget is used up" option (default on).
- Recurrence: "Does not repeat" (one run at the start) or "Repeat every N [day | week | month]" (no year). Week needs at least one weekday. Month uses the day of the month of the start date; a month without that day is skipped (as Google Calendar does).
- Ends: Never / On date / After N occurrences.
- Actions (checkboxes): Run full pipeline, Process pending jobs, Check expired ads, Recalculate scores. Full implies the others (shown included and greyed). Pending plus Expiry runs both. At least one action is required.
- Execution: a timer inside the Holojob Node server process. It computes the next occurrence and sleeps until it, with a light guard against clock changes and resume. No polling of the network or the disk, no cron, no systemd. It starts a run through the same internal start function as the manual buttons, trigger "scheduled", with the same limits ($0.50 and 1,000 ads per run, $3 daily, $10 monthly) and the same order of paid steps (not changed).
- Never run an occurrence twice: the schedule id and the scheduled time are persisted before the run starts. After a restart an evaluated occurrence is never run again. If the app dies between recording and starting, the run is missed rather than doubled. Occurrences missed while the server is down are not made up. "After N occurrences" counts occurrences the app evaluated (ran or skipped with a reason); downtime ones do not count.
- Skip, never queue, never silently: a manual run is active, Process pending is active, the previous scheduled run is still running, another schedule is due at the same time (one starts, the other is recorded as skipped), and a scheduled run the owner cancelled is not retried. The reason shows in Activity, for example "Scheduled run skipped — another pipeline run is active."
- Budget: when budget remains, the existing budget guard decides, with no new minimum threshold. When the paid budget (daily or monthly) is used up and the free-steps option is on, only the free steps run (discovery, free filters, ledger merge, expiry check, local scoring); the paid steps are skipped and Activity records "paid budget used up: paid steps skipped". Process pending, being fully paid, is skipped with that reason. With the option off the whole run is skipped with the reason. If the pipeline cannot skip its paid steps cleanly, stop and report; the order of the paid steps is not changed.
- Time zone: the local time in the chosen zone is kept. A local time that does not exist (clock change) runs at the first valid moment after it; a time that occurs twice runs once, the first time.
- The recurrence logic is a neutral shared module with tests (Notifications reuses it). New server routes and the scheduler are new modules, not in `api-handler.js`.
- Settings UI: a "Scheduled runs" panel with the usual draft and one Save button; a table of schedules; the form copies Google Calendar's "Custom recurrence"; a "Next run" line; a non-blocking warning at save when two schedules fall at the same time. Cost line: estimated runs per month times the average cost of the last few runs of the same action type (Full and Pending separate); "estimate not available" when there is not enough history, never an invented number; labelled as an estimate; a warning when the sum of all schedules exceeds the monthly limit. Saving over budget is allowed.
- Recurrence wording and the 40-character limit: `docs/DECISIONS.md`, "Scheduled runs" (one shared `summarizeRecurrence`; N = 1 reads Daily, Weekly on, Monthly on).
- Last run and the in-app notice: the Last run cell has an (i) that opens a chip and, on click, Activity with that run. Scheduled runs that ended Failed, Partial or Skipped since the owner last opened Activity show a count badge (Jobs entry, Activity tab) and one line at the top with a link; the "seen" marker is runtime state on the server (`notice.seenAt`), never configuration, never the browser; content is status and count only. Details: `docs/DECISIONS.md`, "Scheduled runs", round 4.
- Activity: scheduled runs show trigger "Scheduled"; skipped occurrences are listed with their reason.

### Owner addendum 2026-12-15: configuration apart from runtime state

- **Configuration is stored apart from runtime state.** Configuration (what Settings edits: name, enabled, start, time, zone, recurrence, ends, actions, the free-steps option) is `data/config/schedules.json`. Runtime state (the last evaluated occurrence, the last run reference and its outcome, the count of evaluated occurrences) is `data/analytics/schedule-state.json`, written only by the scheduler. The two meet only by the schedule id. [Owner]
- Settings Save sends and writes configuration only; fields it does not know (a stale draft's `evaluated`, `last`, `next`) are dropped. The server never overwrites runtime fields with browser data, so a scheduler update made while the owner is editing is not lost or reverted by a Save. The browser draft reloads the runtime fields (last run, next run) from the server and never saves them back. [Owner]
- Editing a schedule recomputes its next occurrence from the new configuration but never runs an occurrence that was already evaluated: a change to the series (start date, time, zone, recurrence rule) restarts the count of "After N" but keeps the last evaluated time, which the next occurrence must follow. A name, an end or an action change keeps the count. Deleting a schedule removes its runtime state, and a run that was still starting at that moment does not write it back. [Owner; the details are Claude's]
- **The runtime state is minimal.** Per schedule only: the series it counts for, the last evaluated time (`lastAt`), the last run reference and its outcome (`last`: scheduled time, started or skipped, the skip reason, the run id), and the count of evaluated occurrences. No list of past occurrences; the history lives in the run records and on Activity, and a run's own status is read from its record. The entry has a fixed size however many occurrences were evaluated. [Owner]

### Benchmark check (design sources)

- **JobOps** (`orchestrator/src/server/utils/scheduler.ts`): one `setTimeout` per service, daily at a UTC hour, re-armed after the callback; no persistence of occurrences, no time zone, no recurrence rules, no overlap rule. Holojob takes the idea of an in-process timer that sleeps until the next occurrence [Benchmark]; everything else here is wider than the benchmark (calendar recurrence, zones, persisted identity, skip reasons): deviation, by the owner's brief.
- **CareerPulse** (`app/main.py`, `app/scheduler.py`): APScheduler interval jobs in the app process (`scrape_interval_hours`), a per-source "not yet due" check and a circuit breaker; no persistence of which occurrence ran, no time zone, no catch-up rule. Holojob takes the in-process scheduler [Benchmark] and deviates in the same way. No dependency is added: the timer is a plain `setTimeout`.

### Claude decisions (edge cases, reported again in the work report)

- A schedule's next occurrence is always strictly after both "now" and the last evaluated occurrence.
- One run per occurrence; the action set maps to one run mode: Full -> full; Pending (with or without Expiry or Recalculate) -> pending (it already runs the expiry check first and ends in scoring); Expiry (with or without Recalculate) -> expiry (it ends in the free scoring); Recalculate alone -> local scoring. Two runs are never chained (the second would meet the first one's lock).
- The AI gate trigger stays "manual" for a scheduled run (as the Re-scrape does); only the run record's trigger is "scheduled". `automation.enabled` stays false and is not read.
- A sleep is capped at one hour and the next occurrence is recomputed from the wall clock on waking; this is the guard for clock changes and resume, and keeps the delay below the `setTimeout` limit (about 24.8 days). A timer that fires more than 15 minutes late (suspend, resume) treats the occurrence as missed, not evaluated.
- Week starts on Monday for "every N weeks".
- "On date" end is inclusive, in the schedule's zone.
- A paused schedule is not evaluated and its occurrences do not count towards N.
- A gap-time occurrence (a clock change skips it) runs at the moment the clock jumps (for example 03:00 for a 02:30 that does not exist).
- A "Does not repeat" schedule whose start is in the past has no next run; the form says so.
- Editing a schedule keeps its id and its evaluated count; changing the start date, recurrence or time resets the count (a new series).
- "Paid budget used up": today's cost is at or above the daily limit, or this month's at or above the monthly limit (a limit of 0 counts as used up: no paid call could go). Decided in Python at the start of the run, from the same totals the gate uses.
- Free-only mode skips every paid pass with one reason code; local steps (fit line, expiry, scoring) still run. A protected ad (Applied, Saved, Keep) left unread by it is listed on Activity with the reason.
- Cost history: fewer than 3 finished runs of the same action type -> "estimate not available". Expiry and Recalculate cost 0 and always have an estimate.
- Scheduled Full runs use the profile and intelligence mirrors on the server (last synced by the browser); they never invent a country.

### Known limits (Scheduler)

- The scheduler lives in the server process: while the container is down nothing runs, and what fell in that time is not made up.
- Scheduled runs use the last-synced mirrors of the profile and intelligence (step 5, server master, is not built).
- A scheduled run needs the same free lock as a manual one; if it is busy the occurrence is skipped, never queued.
- The cost line is an estimate from recent runs, not a guarantee; the real limits are the per-run, daily and monthly limits in Settings.
- The clock-change guard is an hourly in-memory re-check; a clock set far back or forward between two checks is seen at the next one.
- Free-only mode still runs discovery and the free filters; it is not a "no network" mode.

## Package 2 - Notifications (Telegram built 2026-12-19, not deployed; e-mail not built)

### Owner decisions

- Settings > Notifications is a list of notifications ("Add notification"). Each has a name, the complete Jobs filter (Active / History, every tab including "not matched yet" and Blocked, search, locations, source, status, Remote only, provider, company, salary, hide visa, show ads not on the company's board, hide jobs no longer listed), a time ("When a run finishes" or "On a schedule" with the same recurrence form), and one or more channels: Telegram, e-mail (SMTP) and, in Package 3, browser / Windows (Web Push).
- The engine reuses the scheduler's recurrence module (no second implementation).
- Fixed extra types, off by default and selectable: Pipeline run events and Follow-up due.
- **Content is counts only:** New matches, Total matches, Waiting for scoring; for run-event notifications also the run status, duration and cost as numbers. Never titles, companies, applications, notes or contacts.
- Secrets (Telegram token and chat id, SMTP, VAPID private key) live in Secrets.

### Claude proposals (accepted without objection)

- "Create notification" from the current Jobs filters (Create-from-Jobs).
- "Only notify when there are new matches" (default on for filter notifications).
- Enable / disable per notification.
- A last-deliveries list per channel.
- "Matches now: N" preview.
- "Send test" per channel.
- A "Waiting for scoring: N" line.
- Counts come from the same server list mechanism as Jobs, not from `filterJobs` alone.
- The comparison set is reset when the filter changes.
- A delivery failure never changes the pipeline status.

### Dependencies (owner approval needed before each is added)

- E-mail needs `nodemailer`; Web Push needs `web-push`. Neither is added without the owner's explicit approval.
- Telegram (Bot API over HTTPS with the built-in `fetch`) and the scheduler need no dependency.

### Channels rejected, and why

- **WhatsApp:** per-message pricing and a service window for business-initiated messages.
- **Viber:** bot-initiated messages need about 100 EUR monthly deposit since 5 Feb 2024.
- **Signal:** only the unofficial `signal-cli`, fragile.
- **ntfy:** stays in the backlog.

### Why no cron

An app that creates a host cron job needs host access, and nothing happens on the server without the owner's approval; the in-process timer needs none. An external cron is only a documented optional alternative and is not built.

### Known open item

A "did not confirm start" (504) is recorded as `not_started` although the run may be running. Check whether a later real run record updates that status, and fix it if not.

## Package 3 - Web Push (planned, not built)

The browser / Windows channel of the notifications: a service worker, VAPID keys (the private key in Secrets) and per-browser subscriptions stored on the server. Needs the `web-push` dependency (owner approval, see above). Code cannot test it in a real browser: the owner tests it. Planned after Notifications; no design beyond this and the owner's channel list above.

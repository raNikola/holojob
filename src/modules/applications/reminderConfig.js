/**
 * The fixed reminder numbers of the application tracker (owner decision 2026-12-14). They are not settings: no screen edits them and a
 * key with one of these names in the settings file is ignored. The two numbers the owner can change (days Rejected/Ghosted stay on the
 * board, days of silence before the ghost suggestion) are `DAY_SETTINGS` in `stageRegistry.js`.
 */

/** Days after applying with no activity before "Send follow-up" (N1). */
export const NO_REPLY_DAYS = 7

/** Days before an assignment or offer deadline from which it is shown (N5). */
export const DEADLINE_WARNING_DAYS = 2

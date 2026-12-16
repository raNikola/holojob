# Profile and intelligence to the server: estimate (owner brief 2026-12-16); BUILT the same day, see `SQLITE_MIGRATION_PLAN.md` section 35

Goal: clearing all browser storage loses nothing of the profile or the intelligence. Source of the facts below: the code of this branch and `STEP5_SERVER_MASTER_PLAN.md` (sections 1, 2.1, 2.2, 3, 7); no real data was read.

## What is in the browser today

| Key | Holds | Server copy today |
|---|---|---|
| `job-dashboard-candidate-profile` | basic profile, raw CV text, the CV library (each CV with `rawText`, `parsedData`, `analysis`), questionnaire answers, repositories, edit marks | `data/profile/candidate-profile.json`, written by the browser's save (`/api/profile/save`) and read by Python, the AI redaction and the backups. The browser is the master; the file is a mirror. |
| `job-dashboard-candidate-intelligence` | the 14 sections of the candidate intelligence, including the owner-set `scoringWeights` | `data/intelligence/candidate-intelligence.json`, same relation |

Both are on the allowlist as "tolerated until step 5". The browser can lose them (clear storage) and the server file may then be older than the last edit.

## Size

- Size on disk: not read (private files). The owner can print it, sizes only: `stat -c '%s %n' /srv/holojob/data/profile/candidate-profile.json /srv/holojob/data/intelligence/candidate-intelligence.json`.
- From the shape: the profile is dominated by CV text (one raw text per CV in the library); the intelligence is structured lists. Expect the profile in the range of tens to a few hundred KB and the intelligence in the tens of KB: far below the 5 MB browser quota and well inside the 8 MB body cap of the existing JSON routes. Transfer is not the problem.
- Code touched: 13 source files use the profile key or `loadProfile` / `saveProfile`, 18 use the intelligence key or `loadIntelligence` / `saveIntelligence`, about 8 test files are named for the profile. Python already reads the server files and needs no change.

## Design (reuses what TD-02 built)

1. **Server:** envelope routes `GET /api/profile`, `PUT /api/profile` (`baseSha256`, 409 `stale` with the current document) and the same for intelligence, over the existing files; two new revision domains `profile` and `intelligence` in `/api/jobs/revisions` so a profile edit refetches only the profile. Same module shape as `ad-owner-store.js` and `ui-prefs-store.js`; private files stay 600.
2. **Client:** `ProfileProvider` holds the server document in memory and a disposable cache; `saveProfile` becomes server-first (one attempt, typed text kept in RAM on failure, manual Retry that reads the server first, read-only with the server away): the owner-data client's rules, unchanged. Load-time repairs (`migrateQuestionnaireAnswers`, `ensureCvLibrary`, ...) become a pure `normalizeProfile` with no write during a read.
3. **One-time import** from the browser: the verified-import pattern of the owner data (dry run, per-item choice, confirm, read-back verified, marker). The plan's backup step is dropped (owner decision 2026-12-16: no automatic backups).
4. **Removal** of the two keys per browser only after the verified marker, as phase 2 does for the owner data.

## Risks

1. **They drive scoring and paid steps.** A wrong overwrite changes scores, the profile digest and what is sent to the provider. The compare-and-set write and the dry run are the guard; the import must never replace a newer server document with an older browser one without a shown choice.
2. **Two browsers with different versions** (several profiles in use): needs the conflict rule of plan 3.4 (never silent). Undecided product rule: see below.
3. **Personal data** (name, e-mail, phone, links, raw CV text) must stay out of revision names, logs and every AI payload; `ai-redact.js` already reads the server profile, which gets simpler (one master), but the privacy inventory needs its line.
4. **Intelligence regeneration** reads the previous copy to keep `scoringWeights`: it must read the server copy.
5. **Concurrent writers:** the profile import (Wave 7), the backup restore and the demo / reset paths also write these files; each must go through the same compare-and-set or be shown to be exclusive (plan section 5).
6. **UX change:** profile forms edit synchronously today; with server-first writes a failed save needs the visible Retry notice the owner data has.

## Plan and size

Size L (CLAUDE.md workflow: Plan Mode, one approval, then autonomous). Steps, each shippable alone, riskiest last: (a) intelligence server routes, client and import (smaller document, fewer writers); (b) profile server routes, `normalizeProfile`, client and import; (c) remove the browser keys and the tolerated entries; (d) docs, inventory, tests (per plan section 6: byte-equal CV text, no write during read, two-browser import, clear-all-storage loses nothing). Rough weight: server about 2 new modules and 4 routes; client about 30 files touched with 2 rewritten (`utils/storage.js` profile part, the provider); tests about 6 new files.

## Decisions needed from the owner before building

1. Conflict rule when two browsers differ (plan 3.4 proposes: never silent, per-field choice with the server's value as the default).
2. Profile editing while the server is away: refused with a notice (consistent with server-only writes) or not at all.
3. Whether the import may run before the owner data's phase-2 removal, or after.

## Decisions (answered by the owner brief 2026-12-16; the source of each)

1. Conflict rule when two browsers differ: per item, default "Keep the server's", never silent (owner brief). Built as: one pair choice at the import (profile and intelligence together, the unit rule), and a conflict notice with "Use my text" / "Keep the server's" at a live write; a 409 is never resent by itself.
2. Editing while the server is away: refused with a notice, no queue (owner brief: "no local queue"). The view stays.
3. Import before or after the owner-data phase-2 removal: independent (owner brief).
4. Size L, steps (a) and (b) were built as one move because the pair is one unit (intelligence is derived from the profile version); (c) is the second tag; (d) docs, inventory and tests done. Weights: server 1 module, 1 Python repo, 1 command; client 1 module (`candidateClient`), 1 legacy module, 1 panel, about 14 files touched, 4 new test files.

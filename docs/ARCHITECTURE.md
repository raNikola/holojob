# Holojob — Architecture

How the system works today, and why it is built that way. Moved out of `CLAUDE.md`
(which now holds only rules and conventions) without dropping anything. For where it
is going see [ROADMAP.md](ROADMAP.md) and [redesign/DECISIONS.md](redesign/DECISIONS.md);
for terms see [GLOSSARY.md](GLOSSARY.md); for the data files see
[redesign/data-shapes.md](redesign/data-shapes.md).


## Pipeline

    run_discovery.py  ->  enrich_jobs.py  ->  run_scoring.py
    data/jobs/discovered_jobs.json  ->  data/jobs/scored_jobs.json

**Discovery** (`python/job_discovery/`). Six providers in the `serbia`
group: `greenhouse`, `lever` and `ashby` (company boards read from `companies/*.json`) and three
search or board sources: `jobspy` (LinkedIn only — Serbia is unsupported by Indeed and
Glassdoor, and falling back to the USA silently was a real bug), `infostud`
(the domestic board; its free-text search is useless, so whole categories
are pulled and filtered locally), `workable` (remote roles open to Serbia;
its public JSON carries the full description). The other groups (`all`, `ats`, `remote`, `startup`) are in
`source_definitions.py` (`PROVIDER_GROUPS`). HelloWorld and Startuj were
evaluated and rejected: HelloWorld shares Infostud's inventory and ID space,
Startuj is entry-level only.

`joberty` (Serbian and regional IT board, `python/job_discovery/providers/joberty_*.py`) is an **opt-in** source
(`source_definitions.py`, `opt_in=True`): in no group, off by default, and run only while the owner has switched it on
with consent in Sources > Performance (the switch of each source; it was Settings > Sources > Job boards). The switch, `consentAcceptedAt` (server time) and a history live in
`data/config/sources.json` (`source_settings.py`, the first slice of SOURCES_SPEC.md; the other boards still follow
the groups), and `run_discovery.py` applies them whatever the request names. It reads Joberty's undocumented public
JSON API (product-management domain) with capped, spaced anonymous GETs (3 listing pages, 25 details, 1.5 to 2 s
apart), skips ads the job-history ledger already holds, fails soft, and checks the requested country against the
board's own place facet. Joberty's terms (sections 7 and 8) restrict commercial and unauthorized use; see `python/job_discovery/README.md`.

The standard run is `--providers serbia` (all six providers); it is the
default everywhere: the CLI, `npm run discover:jobs`, the API and every UI
screen. `ats` and the other groups stay available by name.

Dedup is two-pass (`dedupe_jobs.py`): by URL, then by title+company across
every source, keeping the fuller description. The company in that key drops a trailing
country ("Fivetran Serbia" is "Fivetran"), except in "... of <country>". LinkedIn publishes one role as
several ads, one per city, and the same role reaches us from LinkedIn and from
the company's own board.

**Enrichment** (`python/job_scoring/enrich_jobs.py`). An LLM reads each ad
and reports facts: work mode, role track, seniority, years required,
must-haves, listing-quality flags, and the job's country, where a remote hire
may live, and what the ad says about visa sponsorship. It never scores and
never sees the
candidate. It does not read an ad the board already places outside the candidate's
`allowedLocations` (not remote, and a location naming only countries outside them,
`work_authorization.outside_allowed_before_enrichment`; an ad whose own words say remote or open to a region is still read): the location state is already
"outside" from the same fields (a Blocked verdict, 1.5), so a model call would add nothing the verdict reads. `--read-outside-allowed`
turns that off, and an empty `allowedLocations` skips nothing. Results cache on the job under `llmFacts`, keyed by a fingerprint
of the ad, so reruns are free. `llm_client.py` holds a provider table —
OpenAI, DeepSeek, OpenRouter, Groq, Ollama, a `custom` endpoint, and the
Claude Code CLI. Which one runs is the owner's selection in Settings > AI Provider (`data/config/ai-settings.json`,
`python/llm/ai_selection.py`), the same file the browser path reads; no environment key, no `HOLOJOB_LLM_PROVIDER`
and no CLI fallback chooses, and with nothing selected a call refuses (`llm_client.active_provider()`).

**Job history** (`job_scoring/job_history.py`, `data/jobs/job_history.json`).
Discovery rewrites `discovered_jobs.json` every run, so the ledger is what
survives: per `jobId`, `firstSeen`, `lastSeen`, `closedAt`, a snapshot of the
job, and the enrichment facts (`llmFacts`), the only thing enrichment adds to
a job. Facts are reused while the ad's content fingerprint (`job_fingerprint.py`,
the one definition, shared by enrichment and the ledger) is unchanged; a changed
ad is read again. The first run seeds the ledger from the file it replaces, and
the jobs in that file are treated as seen before (not New). A description under
200 characters, which is what LinkedIn returns when it rate-limits the detail
fetch, never replaces a fuller one the ledger holds, so a throttled run cannot
swap good facts for worse.
Records carry `firstSeen`, `lastSeen`, `closedAt`, `isNew` (first seen within 3
days) and `isClosed`; the job list shows New and Closed badges. Closed means
discovery no longer finds the job, and is decided only for Greenhouse, Lever
and Ashby (they list every open posting), only when that provider returned jobs
and the search was the same as when the job was last seen, and never while the
same title and company is still listed under another copy. LinkedIn returns a
rolling 72-hour window, so a LinkedIn job missing from a run is not closed.
Closed jobs stay in `discovered_jobs.json` for 14 days and are never judged;
the ledger drops them after 90. They stay in the main job list with their
badge, but are not candidates for "do something now": bulk tailoring, the
quality-audit sample, the P1 / P2 priority picks, the tier counts and the AI
Copilot's top jobs all skip them. A job picked by id is still tailored.

**Scoring** (`python/job_scoring/`). Six weighted dimensions, no AI:

    roleMatch 25, skillMatch 25, locationMatch 20,
    experienceMatch 15, industryMatch 10, cultureMatch 5

Industry points (`dimensions/industry_match.py`, `domain_transfer.py`): the preference match as before, plus a bonus that
keeps proven and assumed experience apart. Proven: a history entry of the candidate (`historyEntries`) is in the ad's
industry, +16. Transferable (assumed): an entry in an adjacent industry (`src/data/domainAdjacency.json`, every edge with
a `why`) states a capability the ad also asks for, +8 per bridge, at most +16. Never for an Unrelated title, never when
an avoided industry matched; every reason names the entry and says "assumed". Skill points use the keyword bank, which
holds keywords only (`keyword_shape.py`) and the skills of the whole history (`historySkills`).

These defaults live in one file, `src/data/scoringWeights.json`, read by the
intelligence generator, the Settings weights panel and `scorer.py`. Weights saved
in Settings are stored on the intelligence (`scoringWeights`) and win over the
defaults; every Regenerate Intelligence action goes through
`regenerateIntelligence()`, which carries the saved weights over, so only a
first-ever generation uses the defaults. A saved set with a missing or malformed
key gets that key from the defaults, in the UI and in the scorer.

**Verdict, ceilings and tiers** (`SCORING_VERSION` 1.7, `scorer.py`). Work authorization, language and place are states beside the score, not caps
(1.5). A confirmed blocker (sponsorship refused, a required language with a quote from the ad, a place outside `allowedLocations`, a required
security clearance or US status; `blocking.py`) sets the verdict to Blocked and never changes the number. `ceilings.py` lowers a score by role class
"other" (54) and, for ads with a current engine answer, by contradicted must requirements (69; NOT_EVIDENCED never counts); an ad without one says "Ceiling not evaluated". The Fit 3 role
class (target / adjacent / other / not available) is stamped before scoring, and a "target" class is on-track for the engine gate and the
off-track and unrelated-title caps (1.7). The Jobs list shows three coarse tiers from the score (Strong fit 70+, Possible fit 55-69, Weak fit
below 55 or a Skip verdict; `src/modules/jobs/fitTier.js`) and claims no order inside a tier. Rules: `.claude/rules/scoring.md`; history:
[DECISIONS.md](DECISIONS.md).

**Fit judgement** (`llm_enhancer.py`, opt-in: `run_scoring.py --judge`). After
local scoring, an LLM compares the ad with the candidate and returns a fit
category, the requirements it checked, what is missing and any dealbreakers.
It returns no number. The code decides what the answer costs:

    strong +5, good 0, partial -8, poor -15, any dealbreaker -15

Only jobs scoring 65 or more are sent: the largest raise is +5 and Apply
starts at 70 (labels.py `APPLY_MIN_SCORE`), so a job below 65 cannot change decision, and 65 is above both
hard caps (red flag 54, off-track 50, unrelated title 40), so capped jobs are never sent. A job a
hard rule applies to (`hardCapped` on the result) can be lowered by the judge
but never raised. At most 50 jobs are sent per run (`--judge-limit`, 0 for no
limit): the highest local scores at or above the threshold, equal scores in input
order, chosen after every job has been scored locally. A job beyond the cap
still gets a judgement already in the cache, which costs nothing. The run
summary and `meta.judge` in `scored_jobs.json` report jobs scored against jobs
judged, new calls, cache hits and jobs left beyond the cap. Label, recommendation
and priority are recomputed through
`labels.py`. The judge model comes from `llm_client.judge_model()` (sonnet on
the CLI, `gpt-6.1-sol` on OpenAI, `deepseek-v4-pro` on DeepSeek,
`<PROVIDER>_JUDGE_MODEL` overrides). Results
cache in `data/cache/llm_fit.json`; a failed call leaves the local score.
A local run (no `--judge`) re-applies judgements already in that cache and
makes no call: the model function is replaced with one that raises. A cached
judgement matches only while the ad, the digest, the prompt version and the
provider/model are unchanged; the drawer marks it "from cache".

The judged run has no browser entry point and no server route (the Fit judgement card was removed 2026-12-09, its routes
`POST /api/scoring/judge` and `GET /api/scoring/judge/preview` on 2026-12-14): it is owner-run only, `run_scoring.py --judge-preview` shows
the provider, model, count and the digest field list (`DIGEST_FIELDS`, `NEVER_SENT`), and `run_scoring.py --judge` runs it. `/api/scoring/run`,
Re-score and Re-scrape never judge; `tests/js/judgeBoundary.test.js` pins that.

**Apply by** (`job_scoring/deadline.py`). Display metadata like the salary flag: `applyDeadline` is the board's
`expiresAt`, else a date right after a phrase announcing a deadline, only when it cannot be misread; anything else is
unknown. It moves no score and does not close an ad. The Jobs table buckets it in `modules/jobs/jobDeadline.js`.

**Salary column.** The table shows the pay as the ad states it (`statedSalary`); `salaryMonthlyEur` appears only as a
second line marked approximate. Lever `salaryRange` and Ashby salary components are written as `N - N yearly EUR` by
`format_pay_range`, which leaves out a figure with no currency.

**Salary flag** (`job_scoring/salary.py`). Display metadata only: it never reaches
`matchScore`, `matchLabel`, `priority`, `applyRecommendation` or the red flags
(`tests/python/test_salary.py` pins that). The profile holds `minSalaryEur` and a
desired range `desiredSalaryMinEur`/`desiredSalaryMaxEur`, all EUR per month,
carried into `jobFitPreferences` by the intelligence generator and never sent to the
judge. Scoring parses the job's free-text `salary` into `salaryMonthlyEur`
(`{min, max, currency, converted}`) only when the text names one currency (EUR, USD
or GBP), a yearly or monthly interval and one amount or range; USD and GBP are
converted at the fixed rates in `salary.py` (`EUR_PER_UNIT`) and shown as "≈". JobSpy's
formatter drops the currency when it is USD, so exactly its own shape
(`92900 - 209500 yearly`) is read as USD; free text with no currency, any other
currency (PLN, CHF, CA$), an hourly rate or an open-ended "up to / from" is unknown. `belowMinSalary` is true
when the top of the range is under the minimum, false when it reaches it, null when
the pay or the minimum is unknown. The job list shows a "Below min salary" badge, and
the Filters panel has Min salary and Desired salary from/to, pre-filled from the
profile until touched; a job with unreadable pay always passes them. The minimum is
read from the intelligence file on every scoring run, so a re-score picks up a changed
minimum without discovery once the intelligence is regenerated and synced.

**My CVs** (`src/utils/cvLibrary.js`, `scripts/cv-store.js`). Every uploaded CV is kept:
the PDF as `data/profile/cvs/<id>.pdf` (server-made id, `%PDF-` and 10 MB checked;
`/api/cvs`), and an entry in `profile.cvLibrary` (`id, label, fileName, uploadedAt,
filePath, rawText, parsedData, importSource, analysis`). `profile.resume` keeps its shape
and is the active CV that the rest of the app reads; `profile.defaultCvId` says which
entry it is. Setting a default copies the entry into `profile.resume`, after writing the
outgoing default's form edits back into its entry (the live copy is `profile.resume`).
The default cannot be deleted. The first load migrates an existing `profile.resume` into
the library (its PDF was never stored, so `filePath` is null). Cancel in Edit Profile
deletes the PDFs of CVs added during that session (`cvFilesToDiscard`).

**CV analysis** (`python/cv_analysis/`, `POST /api/ai/cv-analyze`). On demand, from a My CVs
card. The model reads the CV and returns facts it copied from it: the CV's own competency
and tool groups, roles with bullets, skills, key projects, education, certifications, and a
draft career summary. `analysis.verify` then checks every item against the CV text and
drops (and reports) what is not there; the draft summary is kept only when each number and
proper noun in it is in the CV. The review (`CvAnalysisReview`) compares with the profile
(new / already there / differs) and writes only ticked items, into `parsedData` (skills,
workExperience, education, certifications, plus `experienceDetail`, `competencyGroups`,
`toolGroups`) and Questionnaire answers 4 and 17. Only the default CV can be applied.
Apply then regenerates the intelligence and syncs it to disk (`regenerateAfterApply.js`, the
same steps as the Regenerate Intelligence button, local and rule-based) so scoring sees the
change; the entry remembers which items were applied (`analysis.applied`, `analysis.lastApply`).
Results cache in `data/cache/cv_analysis.json` by a fingerprint of the redacted text,
provider, model and prompt version; the entry keeps its last analysis. The model is
`judge_model(provider)`.

### Fit judge: dealbreakers and languages

A dealbreaker needs the candidate text to *contradict* a hard condition (the ad
requires Russian, the digest lists Serbian and English). Silence is not
failure: a condition the digest cannot settle goes under `missing`. The
digest settles languages from `basicProfile.languages`, a list of
`{ language, proficiency }` entries edited in the profile form
(`src/utils/languages.js` holds the fixed proficiency set; the Python copy is
`python/resume_generator/profile_languages.py`, and a test keeps the two in
step). `generateCandidateIntelligence` derives the `languages` strings the
judge reads (`["Serbian (native)", "English (fluent)"]`), so regenerating the
intelligence file keeps them as long as the profile has them. The same field
prints a Languages section on the CV, not the cover letter. A profile with no
languages is not an error: the digest then says "(none stated)" and the CV has
no such section.

## List rows and list options (owner decision 2026-12-01)

A list row shows only the badges that change a decision; a badge carries `detailOnly: true` when it lives on Job Details only (`rowBadgesOf` filters rows, `AuthorizationBadge detail` shows all). The list options (minimum fit score, top N percent, closed/expired switch, four order adjustments) are edited on the Jobs page (`ListViewOptions.jsx`) and stay in `data/ai/settings.json`, the one file the server's list (`scripts/job-list.js`) and the browser's list read; the Jobs page saves only those keys, and the Settings form never sends them. Details: DECISIONS "List cleanup".

Settings > AI & costs: `AIBudgetPanel` (Spend and limits; Paid steps and service tiers) and `AISettingsPanel` (AI Provider with its health, `ModelsAndPricesCard`, Feature toggles). Service tiers: the selection's `serviceTier` is the default (first row of the steps table, own partial save), `featureServiceTiers` give reading, role classification and engine fill their own, `fitServiceTier` / `fitStandardReask` are the job-ops fit score's. Details: DECISIONS "Settings > AI & costs optimised".

## Re-scrape: the manual intake run

**Run types (2026-12-09):** `run_rescrape.py --mode full|pending` (`record.runType`). `pending` runs no discovery, needs no `--providers`, and goes straight to `intake()` (the same passes, budget, lock, cancel and run record), then scoring; Recalculate scores (`run_scoring.py --record-run`) writes a minimal record of its own. The Jobs counts have one definition, `src/modules/jobs/listFigures.js` (the Active list; the filtered number apart). The Pipeline tab starts the runs (`PipelineTab.jsx`, `pipelineView.js`); Analytics reads `analyticsView.js`.

**Scoring pass speed (2026-12-09).** `scorer.score_each` scores the rows in up to 8 forked processes (`HOLOJOB_SCORING_PROCESSES=1` for one); rows are independent, the answers come back in input order, and the output is bit-identical to the loop (tests/python/test_scoring_parallel.py; measure with `scripts/measure_scoring_pass.py`). `text_utils.normalize_text` is memoised and `fold_accents` has an ASCII fast path. Applied ads are not in the Active list (`composeJobList`, `withApplied` for the paid steps' own reading); the page box is `layout/ShellWidth.jsx`. Details: DECISIONS.md, "Applied leaves Active, page box, ...". Second package (2026-12-14): exact speed-ups of pure functions (`normalize`, `mask_ad_contacts`, `language_demands`, `location_text._restrictions`, `refuses_sponsorship`), the retired P3 stamp's ad keys in forked workers (`rowmap.py`) and the scored file written by `fast_json.dumps_scored` (byte-identical to `json.dumps(indent=2)`); proof and what was not built: DECISIONS "Scoring pass speed, second package".

`python/run_rescrape.py` (started by `scripts/run-rescrape.js`; one lock, one Activity record, cancellable) does the whole intake of new
ads in one manual run. It is a manual action: the gate trigger is `manual` on every step, so it does not depend on `automation.enabled`.

    discovery -> free scratch scoring (scoring-prepare: place, regional and closed blocks; once) -> THIS RUN'S NEW ADS through everything: job-ops fit
    score (jobops_fit.py --rescrape, only when Settings allowJobopsFit is on) -> fit line (jobops_fit.py --emit-fit-ids, free) -> reading
    (enrich_jobs.py) of the ads at or above Settings minFitScore (no classification step: retired 2026-12-10) -> reading of the existing Strong / Possible ads, behind the
    same line -> THE BACKLOG, the same three steps and its own fit line -> engine fill (engine_missing.py, only when Settings allow it; re-prepares
    first) -> the real scoring (run_scoring.py)

**Reading walks down the rank (owner spec 2026-12-08; replaces the reading ceiling and reading's per-group passes).** The free fit-line step writes the open Active ads at or above the line in job-ops order
(`jobops_fit.reading_rank_ids`, `enrich_jobs.py --rank-ids`). `reading_walk.walk` goes down it: read an unread ad, then (Settings `allowQualification`) match it against the profile (`qualification.py`), until
Settings `matchTarget` ads are at Settings `matchMainPercent` (default 65) or more. It runs twice, after this run's new ads are scored and again after the backlog is scored; stored answers cost nothing, and both walks share one safety cap of ads.
Applied, Saved and Keep ads go first in the `protected` pass, with no target and no cap. Every scoring path stamps the stored match after scoring (`qualification.stamp_quietly`, no call).
It does not apply to the full pipeline or a hand-run `enrich_jobs.py`.

**Paid answers survive a kill (owner decision 2026-12-08).** job-ops and reading (and a standalone classification run) append each answer to a journal right after the call
(`paid_journal.py`); readers of the stores lay it over them, and the next write of the store (or the start of the next reading) folds it in and removes it.
A new reader of `jobops-fit.json` or `fit3.json` must go through `paid_journal.overlay`.

**Hand-entered ads (owner decision 2026-12-08).** The Applied, Saved and Keep ones are all in the `protected` pass, scored or not; reading takes them there
only, and stores their facts on their rows in `manual_jobs.json` (they are in neither the job list nor the ledger).

**Protected ads (owner decisions 2026-12-08).** Reading takes every open Applied, Saved and Keep ad first (job-ops and engine fill only the
unscored and hand-entered ones). After the run, `protected_audit.py` lists on Activity each protected ad that lacks a score, class, reading or engine answer.

**Job-ops first (owner decision 2026-12-02; supersedes the order of 2026-11-23 for these steps).** `run_rescrape.STEP_PASSES` is the order: for the new ads
job-ops, reading; then the reading of the existing ads; then the same two for the backlog; then engine fill. **The backlog never starves the new ads** (owner
decision 2026-12-02, tested in `test_rescrape.py`): a backlog of thousands of unscored ads would otherwise take the whole run budget in job-ops alone. The job-ops score reads only title, company,
location and ad text plus the CV summary (`bench_fit.inputs.ad_of`), never the class or the facts, so it can come first; its selection needs the place,
regional and closed blocks of one scratch scoring (`scoring-prepare`), which therefore runs once before the first job-ops pass and is not repeated for
job-ops (reading changes nothing its selection reads; engine fill re-prepares when something changed). The scorer builds term rarity
over the whole corpus, so the scratch scoring is never run on a subset. The **fit line** is a free step (`jobops_fit.emit_fit_ids`, once per group, after that group's job-ops pass): it stamps the stored
answers on the scratch view (the list's own current-or-stale rule) and writes the ids of the open, not Blocked ads whose score is at or above
`ai_gate.min_fit_score` (Settings, never a number in code) to a mode-600 file; `--only-ids` limits reading of the `new` and `backlog`
passes to it (`run_budget.read_only_ids`: an empty or unreadable list limits to nothing, never to everything; an id that matches no ad is ignored; tested for both steps in `test_only_ids.py`). An ad under the line is counted as `belowLine` in the
step's summary (shown "N ads below the fit line, not sent") and is never "waiting". With job-ops off or no limit set, or when the step wrote no list (no
profile, model or stored answers), no line applies and the steps run as before; the record says so (`paid.fitLine.<group>.applied`). The role class is retired: no label, filter or badge shows it. Reading checks still pending (`aiEnrichment: 'missing'`) show the existing "Ad not read:
sponsorship and language not checked" mark; the ad is not held out of Recommended (open, DECISIONS).

**The job-ops fit score is a Re-scrape step (owner decision 2026-12-01: job-ops is the single scoring path).** It runs in the `new` pass (this
run's new ads) and in the `backlog` pass (the Active list's older ads), FIRST (2026-12-02), so Blocked is the one of the scratch scoring before reading, and before the engine fill and the real
scoring. It asks only ads with NO stored answer at all; an ad whose text changed keeps its old score, shows "Stale" and is never re-paid by a run (the
owner re-asks those with `jobops_fit.py`). It reads the scratch scoring (this run's new ads are not in `scored_jobs.json` yet); the backlog pass also reads
the Active list the orchestrator built once (`--active-json`), and without that list the backlog pass is skipped with the stop code `not_sent`, never
guessed. It is the same engine as the owner-run step (vendored prompt, frozen-hash check on every call run, leak scan, flex with one standard re-ask,
store with backup); the prompt, its hash and the CV text are untouched. Its spend counts in the one run budget (`jobops-fit` is in `run_budget.FEATURES`),
a limit is a stop point shown as "Stopped: ..., N ads waiting (job-ops fit score, ...)", `jobops_not_allowed` is the stop code of the switch, and the step
and its spend are in the run record (`paid.groups.<group>.jobops`) and in Activity. A SIGTERM (cancel) lets the calls in flight finish, stores them and
starts no new one. The step writes no Activity record of its own.

**A changed CV text does not make a Re-scrape re-pay anything.** The CV hash is part of every answer key (`jobops_fit.answer_key`, `prompt_hash`). After a profile change `stamp()` finds no current answer for any ad, so it stamps the newest stored answer of the same jobId as stale (score kept, `jobopsCurrent` false, "Stale" on screen), and `plan(rescrape=True)` skips every ad that has any stored answer under its jobId (`staleKept`). Only the owner's own run of `jobops_fit.py` asks them again.

The scoring pass before engine fill exists because the engine plans from a scored list; it keeps the three `-pre-rescore` backups of
`scored_jobs.json` unused until the real scoring. The paid steps run as passes over three priority groups: this run's new ads, then
existing Strong / Possible ads (old Fit Score), then the older backlog (`run_rescrape.intake`, `run_budget.in_group`).

**Limits live in Settings > AI budget (`data/ai/settings.json`), none in code:** `runLimitUsd` and `runLimitAds` (distinct ads; one ad
classified, read and engine-filled counts once), the daily and monthly limits, the call caps, and `allowEngineFill` (default off; turning it on
is a loosening and needs the confirm). With no run limit set (null or 0) the paid steps send nothing and count what waits ("run limit not set
in Settings"); engine fill and the job-ops step are skipped. The orchestrator reads what the run really spent from the AI ledger (features `fit3-classify`,
`enrichment`, `evidence-matcher`, `jobops-fit`) and passes each step the remainder; the AI gate still decides every call
(`python/job_scoring/run_budget.py`, `resolve_limits`; an omitted CLI flag is read from Settings).

**A limit is a stop point, never a silent wait.** A paid step that stops exits 0 and prints one JSON summary line with a fixed stop code
(`run_usd`, `run_ads`, `daily`, `monthly`, `call_cap`, `failures`, `unset`, `gate`, `engine_not_allowed`, `jobops_not_allowed`, `not_sent`, `no_report`); the next steps still
run and scoring always runs. The run status is `waiting`, shown as "Completed, N ads waiting"; `partial` is a failed source or a failed paid
step. Activity shows "Stopped: <limit>, N ads waiting (<step>)" and the `paid` block of the record. Results are cached, so the next run continues
without repeating a paid call.

**Run Full Pipeline** (`python/run_pipeline.py`) runs no classification (retired 2026-12-10): discovery, enrichment, scoring. It
is an automatic AI task for the gate, so with `automation.enabled` false the gate refuses it (counted, ads stay "not available"). **Re-score**
(`POST /api/scoring/run`) is free and calls no model. Privacy: reading sends ad text only; engine fill sends a redacted
evidence index ([`.claude/rules/privacy-inventory.md`](../.claude/rules/privacy-inventory.md)). Decisions and measured numbers:
[DECISIONS.md](DECISIONS.md), packages 12-15.

## Discovery searches: windows, states, splitting, harvested boards (2026-12-01)

Decision record: DECISIONS.md, "Discovery reliability". The flow inside `python/job_discovery/providers/jobspy_provider.py`:

- **Settings:** `discovery_config.py` merges `discovery_defaults.json` with the owner's `data/config/discovery.json`; a bad value falls back and is a run warning.
- **Active membership** is decided in one place, `composeJobList` (`src/modules/jobs/allAds.js`; Python mirror for owner-run counts: `scripts/measure_active_drop.py`, both held to `tests/fixtures/active-deadline.json`). An ad the latest searches did not see leaves after `activeWindowDays`, unless its known deadline has not passed (DECISIONS, "Active: a deadline outweighs the Active period").
- **Window:** per base search (`term|location`), `search_state.window_hours` = hours since it last completed + `windowOverlapHours`, at most `maxWindowHours`; `defaultWindowHours` (78) with no earlier complete run. `run_discovery` records the covered searches in `data/jobs/search_state.json` only after a committed, non-cancelled import.
- **Per search:** one JobSpy request (`jobspy_adapter.fetch_jobs`, which also reports a swallowed HTTP 429 as `df.attrs["rateLimited"]` through a log handler), repeated once after `rateLimitRetryPauseSec` on a 429; `search_split.classify` gives `complete` / `capped` / `rate_limited` / `failed` (+ the `roundCount` note). Each search is staged as its own part, so the importer and the title filter are unchanged.
- **Capped search:** cut by location (region to countries, from config or the geography table), then by term (qualifiers), chosen across all capped searches together (`search_yield.py`: first one first-level piece per capped base search, then slots for places never tried or low yield and slots by expected new ads, from the run records; base searches run first). An ad that fails the importer's validation is rejected alone and never makes its source "not run". Stapply ads are never Stale and leave Active by age from `firstSeen`, at most `maxExtraSearchesPerRun` extra searches per run, `pauseBetweenSearchesSec` before each request after the first. Covered = complete, or capped with every piece complete. A location in `noSplitLocations` (default: United States) is never cut, by place or by term: its capped search stays one search, is named "kept whole on purpose" in the run's warnings (a different text from "the extra-search budget ran out"), and takes no share of the budget, which therefore goes to the capped Europe searches. `locationSplits` is empty by default (the US state list was removed). The LinkedIn remote filter (`is_remote`, `f_WT=2`) is **not** used for any search except the one whose location is "Remote": the guest search endpoint ignores it (measured 2026-12-02, DECISIONS "Discovery follow-up after the 3 h 10 min Re-scrape"), and `jobspy_adapter._resolve_location` would empty the place if it were set.
- **Outcome:** `ProviderOutcome.searches` (a row per search) and `.harvested`; `run_log.add_source` stores them as `sources[].searches`, `.searchStates`, `.harvested`; `scripts/run-history.js` projects them through an allow-list; `RunDetails.jsx` shows them. A source with an unresolved search is `partial`/incomplete.
- **Harvested boards:** `board_harvest.py` (slug from a board URL, public-API verify, merge after the curated list), `scripts/harvest_ats_boards.py`; `data/jobs/harvested_boards.json` (verified boards) and `data/jobs/board_candidates.json` (slugs from a search's direct URLs; JobSpy's LinkedIn scraper gives none). Greenhouse, Lever and Ashby read curated + harvested boards under the same source switch.
- **Coverage:** `scripts/coverage_check.py` (read-only, `data/reports/`, git-ignored).

## LinkedIn engine, deferred descriptions, the Stapply source (2026-12-02)

Decision record: DECISIONS.md, "LinkedIn engine JobDrop, deferred descriptions, the Stapply source".

- **Engine choice:** `JobSpyProvider._choose_engine` reads `linkedinEngine` (`jobdrop` default, `jobspy`). JobDrop runs in `.venv-jobdrop` (own `requirements-jobdrop.txt`, installed by the Dockerfile and `scripts/setup-job-discovery.sh`; `HOLOJOB_JOBDROP_PYTHON` points elsewhere) as a subprocess: `jobdrop_adapter.py` (same contract as `jobspy_adapter.fetch_jobs`: a frame whose `attrs` hold `rateLimited`, `sitesFailed`, `httpStats`) and `jobdrop_worker.py` (imports nothing from Holojob). The 429 retry, windows, states and splitting of the provider are the engine's own business only through those attrs.
- **Deferred fetch:** `deferred_fetch.py` (`StoredText` reads the ledger once per run, `DetailFetcher` holds the cap, the 429 stop and the per-run memory) and `JobSpyProvider._deferred_filter`. The provider returns only ads that were read; `_Record.not_read` makes a search unresolved, so `completed_searches` and the window skip it.
- **Stapply:** `providers/stapply_provider.py`: one DuckDB query (`run_query`), the moment rule (`ad_moment`), `LedgerKeys` (the importer's dedupe keys), the location and role filters, `_fill_descriptions`. State key `stapply|all` in `search_state.json`.
- **Run record:** `ProviderOutcome.engine` -> `run_log._engine_block` -> `sources[].engine` (numbers and fixed words only) -> `runView.engineLines` -> `RunDetails.jsx`.
- **Image:** `Dockerfile` builds `/app/.venv-jobdrop` in its own build stage (`jobdrop`, cached on `requirements-jobdrop.txt` alone) and copies it into the runtime image; `scripts/setup-job-discovery.sh` skips it inside the build (`HOLOJOB_SKIP_JOBDROP=1`) and still creates it for a non-container setup, so it is made once. `.venv-jobdrop` is in `.gitignore` and `.dockerignore`. A change to `requirements.txt` does not reinstall it, and the reverse. Checked in the built image: `.venv-jobdrop` imports `jobdrop` (curl-cffi 0.7.4, no `jobspy` by design), the main python imports `duckdb` and `jobspy` (curl-cffi 0.17).

## Regional rules, watchlist, user signals (2026-12-02)

Decision record: DECISIONS.md, "Regional rules, source switches, ad-text option, watchlist, user signals".

- **Regional rules:** `regional_rules.classify(job, prefs, rules, text=, remote_fn=, mode_fn=)` is pure and loadable by path (it loads `geography.py` and `sponsorship_text.py` itself), so discovery and scoring share it. Discovery: `regional_gate.configure(intelligence)` in `run_discovery.discover`, `excluded_before_fetch` in `JobSpyProvider._deferred_filter` and `StapplyProvider._fill_descriptions`. Scoring: `scorer.score_job` calls `regional_scoring.assess` (the scorer's own `is_remote_job` / `job_work_mode`, the B2B exception), stamps `regional` on the row and passes the blocker to `blocking.blockers`. Paid steps: `classify_new` (`--intelligence`), `enrich_jobs` and `run_pipeline.enriched_share` call `excluded_before_paid_step`.
- **Fetch mode and sites:** `source_settings.py` (`sites`, `descriptionFetch` in `sources.json`, `/api/sources` PUT) -> `JobSpyProvider.fetch_jobs` (`allowed_sites` to `jobdrop_adapter.fetch_jobs` or `sites=` to JobSpy; `_deferred_filter(mode=)`). `descriptionNotFetched` on a job tells `job_history.found_ad` not to count a retry.
- **Watchlist:** store and resolvers in `watchlist.py` (CLI `get|add|remove|resolve`), carried by `scripts/watchlist-handler.js`; browser side `src/modules/watchlist/` (`companyKey.js`, `watchlistStore.js`), `WatchStar.jsx`, `WatchlistPanel.jsx`. Re-scrape: `JobSpyProvider` queues one `_Search(term, "watchlist", company_ids=ids)` per term (`company_ids` goes to `jobdrop_worker` as `companyIds` and to JobSpy's `linkedin_company_ids`); the three ATS providers merge `watchlist.board_slugs(platform)` after the harvested boards.
- **Signals:** `job-state-store.handleJobStateRequest` and the create-application route call `signal-log.emitSignals` after a successful write; `signal_log.record` fills the line. Activity: `runView.engineLines` (fetch mode, regional no-fetch count, watchlist ids) and `watchedText`.

## Tailoring spec: HOLOJOB_GENERATION_CONTEXT.md

`HOLOJOB_GENERATION_CONTEXT.md` (repo root) is the layout and content spec for the
tailored CV and cover letter. Its visual identity (Parts 1-3) is fixed and measured
from a master PDF: styling is fixed, only the words change. Parts 4-5 are the content
recipes for the cover letter and the CV, Part 6 the implementation notes (HTML
templates rendered by headless Chromium, the validation step, the spec file names
`<Name>_<Company>_<Role>_Resume.pdf` and `..._CoverLetter.pdf`), Part 7 known gotchas.
The code refers to it by name in `llm_tailor.py`, `pdf_renderer.py`, `run_tailor.py`
and the two HTML templates, so keep the file name. The content rules in it sit under
the CV content rule in `CLAUDE.md`: it may not introduce a claim the profile and CV
do not state.

## Why the dimensions look the way they do

- **location_match** reads the board's `workMode` first, then
  `llmFacts.workMode`. JobSpy exposes only `isRemote` and LinkedIn leaves it
  unset, so seven genuinely remote ads were scoring as "not remote". Onsite
  outside Niš scores 15: for this candidate that is not a weaker match, it
  is an unusable job. `preferredLocations` means commute cities only. A
  country there would match every office in it by substring (one did: 12 of
  27 jobs, Belgrade onsite included, scored 90), so countries are now ignored
  as commute places. Onsite or hybrid somewhere the candidate would relocate
  to (`relocation`: none, abroad, anywhere) scores 60; the owner's is
  `abroad`, so Belgrade stays 15 and Berlin is 60.
- **role_match** matches contiguous substrings, not token subsets. Token
  subsets scored "Product Compliance Manager" as a perfect Product Manager
  match, and a single shared word like "lead" passed a 50% overlap test.
- **experience_match** takes seniority from the ad via `llmFacts`. The old
  title ladder mapped "manager" to a lead level, so every "Product Manager"
  came out one step above a senior candidate and the dimension returned 72
  for almost every job.
- **skill_match** weights each keyword by how rare its tokens are across the
  current run's corpus (`corpus.py`, run-local IDF). "Product Management" is
  in every ad and earns nothing; a rare term separates jobs. `TARGET_COVERAGE`
  is the one number to calibrate.
- **scorer.py** caps a job at 50 when `llmFacts.roleTrack` is not one its role family
  accepts (for product: `product_management`, `product_ownership`, `program_management`)
  — delivery work wearing a product title.
- **role_tier.py** sorts a title into target, near or unrelated from the family's
  `titleRules` in `src/data/roleFamilies.json`; only an unrelated title is capped, at 40,
  in `scorer.py` (`hardCapped`, a reason line). Most ads have no `llmFacts`, so this is
  what holds without enrichment. A project or delivery title is near only with
  evidenced product responsibility. No family or no vocabulary means no cap. The vocabulary
  holds Serbian wording too (Latin with and without diacritics, Cyrillic); Serbian project and
  delivery manager titles use the same fact rule as the English ones.
- **eligibility.py** (scoringVersion 1.5) is the work-authorization state beside the score, never inside it: `authorized` (the profile lists
  the ad's country), `sponsorship_offered`, `sponsorship_refused` and `unknown` ("Unconfirmed"). An ad statement counts only with a quote that
  is found in the ad's own text; a refusing quote refuses, a quote that only requires a right to work blocks only when the ad's country is
  outside the authorized countries, silence and unread ads are unknown, and B2B / employer-of-record / contractor wording in the ad (found by
  code) keeps an ad from being blocked when the profile says B2B is available. No authorized country in the profile means the check is
  dormant (`eligibility: null`). The 25 / 40 / 45 visa caps and the language cap (25) were removed from `matchScore` in 1.5.
- **work_authorization.py** still resolves where the work is done (`resolve_places`) and the location status the shadow engine's gates read
  (`needs_visa_*` statuses there are display and gate input only; nothing caps on them).
  When `allowedLocations` is set, `location_text.py` also reads the board's remote flag and
  the stored description (no model): no remote signal and a place outside the list is
  `outside_allowed` as before; a remote signal with a geography the ad states and the
  candidate does not allow ("UK only", "must be based in the UK") is `outside_allowed` too;
  a remote, worldwide or EU / Europe signal with no confirmed restriction is `unknown`
  location, not capped, flagged "Verify location" (`workAuthorization.location`), and lowers
  confidence only; "Serbia", "Balkans" or "worldwide" stated is `pass`. "Remote" alone never
  means available from Serbia. Benefit lines ("fully remote workers") and a hybrid mention
  are not a remote signal. An unknown location gets no ranking boost.
  `outside_allowed` is shown as "Outside your places" and is not capped (1.5); nothing is ever
  hidden. The candidate's side is `jobFitPreferences.workAuthorization`
  (where they may work without sponsorship, and whether they are open to a
  sponsored role) and `allowedLocations`, all edited in the profile form.
  None has a default: no work rights means the visa is not checked, and an
  empty `allowedLocations` gates nothing, which is the owner's setting: the
  US and the EU are live options, and authorization affects the score only.
  An ad that lists several offices is judged on all of them: one in a country
  the candidate may work in makes it `authorized`. `geography.py` resolves places through `src/data/geography.json`, shared
  with the UI; a place it does not know is unknown, and unknown never caps.
- **text_utils.py** folds diacritics, so "Niš" and "Nis" compare equal.
  Serbian boards spell both ways and a failed match is silent.

## Open problems

1. ~~`skill_match` saturates~~ — no longer: on the 2026-10-24 run (430 jobs) it is
   the one dimension that discriminates (mean 47, 44 distinct values; `TARGET_COVERAGE`
   was recalibrated). The flat ones are `roleMatch` (95 for 273 of 288 uncapped jobs,
   since every ad was found by a target-role search), `cultureMatch` (58 for 266) and
   `locationMatch` (60 for 226). They give every job about 70 points before skills
   count, so scores bunch between 68 and 78 and the median uncapped job is 70. The
   real remaining work is giving those three dimensions something to separate on.
2. **Seven ads still have `workMode: unclear`.** The model is right — those
   ads do not say. But "Serbia" alone and "Belgrade, Serbia" are treated the
   same, and a country without a city is weaker evidence of an office.
3. ~~`priority()` dead branch~~ — P1 is now a separate line, `P1_MIN_SCORE = 76` in
   labels.py (Apply stays at 70). At 70 it held 175 of 430 jobs (41%); at 76 it holds
   37 (9%), and Apply-level jobs below it are P2. It is one number calibrated by hand
   against a run: recheck it after any weights or dimension change.
4. **No regression tests.** The Infostud and Workable clients parse other
   people's page structures and will break silently when those change. A
   test asserting a non-empty result would catch it.
5. **The résumé parser cannot split a flat skills row from its neighbour.** PDF
   text arrives as one line, so in "Languages: Python, Scala Data Tools: Airflow"
   "Scala Data Tools" reads as one label. A period, a bracket, a dotted name
   or any line break between rows settles it. A CV whose competencies are
   "Label Item, Item, Item." groups with no colon gets no rows from them; the
   profile's skills list covers them in one "Skills" row.

Carried over from the former "Next, in order" list (nothing else from it is still open):

6. **Recalibrate `TARGET_COVERAGE`** against a real run once problem 1 is fixed.
7. **Judge a real run** and check the adjustments against the owner's own sense of
   the jobs (the fit judgement itself is built).
8. **Companies not covered by Greenhouse / Lever / Ashby:** `companies/` holds only
   companies from the owner's application history whose board slug resolved against
   the live API. Not covered: Revolut (Workable,
   already reached by the `workable` search), Nutanix (Jobvite), Openprovider
   (Recruitee), Proxify, Cleverbridge, DataWalk (no supported ATS found). Lever's EU
   instance (`api.eu.lever.co`, Everseen) is tried as a fallback; Fundraise Up's board
   is `fundraiseup-serbia`, not `fundraiseup`. These providers match search terms
   against the whole ad, not the title, so engineering ads that mention "product
   manager" come through (scoring caps them at off-track); `role_filter.py` would
   tighten that.
9. **Nightly run** of `--providers serbia`, then enrich, then score: listed under
   "Later" in [ROADMAP.md](ROADMAP.md).


## Automatic backups and the save guard (2026-11-23)

**Backups.** Before any write that changes one of `data/intelligence/candidate-intelligence.json`, `data/profile/candidate-profile.json` or
`data/profile-enrichment.json` (and, since 2026-12-02, `data/config/sources.json`, `watchlist.json` and `regional-rules.json`), the file as it is now is copied to `data/backups/auto/<file name>/<YYYYMMDD-HHMMSS>.json` (UTC, files 600, folders 700,
read back and hash-checked). The last 10 versions per file are kept; the same code removes the older ones. Identical new content makes no backup (the
profile is compared without its `meta.updatedAt`, which every save refreshes). If the backup cannot be written the write is refused with an error and
nothing changes. Writers: `scripts/save-profile.js`, `scripts/save-intelligence.js` (so the two save routes, the pipeline run and the re-scrape push),
the zip restore in `scripts/backup-handler.js`, `python/job_scoring/profile_enrichment.py`.
**`data/jobs/scored_jobs.json` is different (owner decision 2026-11-23): it is backed up only immediately before a re-score** (`run_scoring.py`, the one
writer that rebuilds it), as `data/backups/auto/scored_jobs.json/<YYYYMMDD-HHMMSS>-pre-rescore.json`, the last 3 of those. The other writers of that file (a
manual job add, edit or delete in `import_job_url.py`, and the zip restore) make no backup and never use up the 3. That loses nothing: a manual job is
saved in `manual_jobs.json` first and every re-score rebuilds the scored file from the discovered jobs plus that file. A re-score whose backup cannot
be written is refused (the old file stays). Code: `scripts/auto-backup.js`, `python/job_scoring/auto_backup.py` (`event="rescore"`).
A file outside the data folder (a scratch or test file) is never backed up.

**Restore is manual, one copy.** List the versions, pick one, copy it over the file (the next write backs the current one up in turn):

    ls /mnt/storage/apps/holojob/data/backups/auto/candidate-intelligence.json/
    cp -p /mnt/storage/apps/holojob/data/backups/auto/candidate-intelligence.json/<YYYYMMDD-HHMMSS>.json /mnt/storage/apps/holojob/data/intelligence/candidate-intelligence.json

(profile: `.../auto/candidate-profile.json/` to `data/profile/candidate-profile.json`; enrichment: `.../auto/profile-enrichment.json/` to `data/profile-enrichment.json`;
scores: `.../auto/scored_jobs.json/` to `data/jobs/scored_jobs.json`.) The browser is still the master of the profile and the intelligence until Step 5:
the next push from a browser overwrites a restored file, so restore the browser's copy as well, or do not save from a browser that holds an older one.

**Save guard** (`scripts/save-guard.js`, inside `writeProfileFile` / `writeIntelligenceFile`): a save is refused (409, `would_lose_data`, nothing written)
when it would empty, or cut by more than half (lists of 3 or more), at least 3 of the owner-set preference fields listed in that file (target roles,
locations, languages, remote preference, role family, salary fields, work-authorization holds, role and search lists, preferred industries, questionnaire
answers, GitHub links, CV library) that are filled in on the server. A first save, a server file with nothing filled in, and a normal edit (one or two fields) pass.
The refusal is logged with field names only and shown in the app (`SaveRefusedNotice`). Limits: it stops emptying, not replacing with an older but filled copy;
there is no override (save in smaller steps); scripts that write the files directly (restore, import, re-score) do not go through it.


## Role class before scoring (scoring 1.7, 2026-11-23)

**Retired 2026-12-10 (owner decision, DECISIONS "Classification retired"):** nothing stamps, reads, filters or shows `roleClass` any more. `role_class.label` / `.ceiling` are no longer called, `scorer.role_on_track` is the track test alone (no target-class shortcut), the `role_class_is_target` exception of the unrelated-title cap and the 1.6 role ceiling (`other` at 54) are gone, the engine gate and `run_budget.prior_view` do not read the class, P3's second opinion is always none. The code (`classify_new.py`, `fit3.py`, `role_class.py`) stays unplugged and unreferenced by any pipeline step; `data/cache/fit3.json` and its answers stay as history. Before it: `role_class.label(rows)` stamps `roleClass` / `roleName` from `data/cache/fit3.json` before `score_jobs`; `role_class.ceiling(scored)` applies the 1.6 role ceiling after it. The scorer reads the class through `scorer.role_on_track` (engine gate `role_family`, off-track cap 50) and `scorer.role_class_is_target` (unrelated-title cap 40 is skipped for a target class). The class exists only for an ad that has a stored Fit 3 classification; an ad without one is "not available" and takes the old track test. `python/job_scoring/classify_new.py` gives new ads their class: ads with text and no `fit3.json` entry at all (an entry whose role did not anchor is counted, never called again), one gated call each, limits from Settings, never from code; unset means nothing is sent. A limit, the AI gate or 3 failed calls in a row stops it; the rest stay "not available" and the stop is counted in the run record shown in Activity. Who runs it and under which budget: [Re-scrape](#re-scrape-the-manual-intake-run). Plain Re-score never calls a model. `tests/python/test_entry_scripts_clean_interpreter.py` loads every script Node or an orchestrator starts by path in `python -I`.

## Container gotchas (detail)

- **Bare `python` in the container is the venv.** `scripts/setup-job-discovery.sh`
  installs the pinned requirements into `/app/.venv`, not the system Python.
  Until the Dockerfile set `ENV PATH="/app/.venv/bin:${PATH}"`, a plain
  `podman exec holojob python ...` hit `/usr/local/bin/python`, which has no
  pandas, and `import pandas` failed although the image was built from the
  current `requirements.txt`. The app itself was never affected: it spawns
  `.venv/bin/python` directly. Images built before that ENV line need a rebuild.
- **The image carries no tests.** The Dockerfile does not copy `tests/`, and a
  bare `pytest` is not on the runtime PATH. Run the checks outside it, as in Tests (full text).
- **Build layers and the build context.** Dependencies come before code: `npm ci`, the global Claude Code
  install and `scripts/setup-job-discovery.sh` (pip plus the Playwright browsers, about 75 s and a 1.5 GB layer)
  rerun only when `package*.json`, `requirements.txt` or that script changes. A change to `python/`, `scripts/` or
  `src/` rebuilds only the `COPY` layers and, for `src/` or `scripts/`, the frontend stage (measured 2026-10-29:
  about 10 s, against about 90 s before). The frontend stage copies only what `vite build` reads (`index.html`,
  `vite.config.js`, `public`, `scripts`, `data/examples`, `src`). `.dockerignore` is an allow-list for `data/`
  (`data/*` except `data/examples`) and also drops `.env*`, `.claude`, `claude-config`, `docs`, `tests`, `fixtures`,
  so no private path enters any layer. Old intermediate frontend layers from earlier builds still hold
  `data/applications`, `data/ai` and so on; `podman image prune` removes them.
- **Deploy = image rebuild from a tagged, pushed commit. No hot patches** (owner decision 2026-11-18). Never `podman cp` / `tar | podman cp`
  into the running container, never edit files inside it: such a change is not in any image, is lost on the next recreate and leaves the running code
  different from the commit the source link points at. Every deploy is:

      # 1. the commit is pushed to origin and the tree it is built from is clean (a `git archive <commit>` export is the safest context:
      #    the build context otherwise includes untracked files)
      # 2. keep the running image as rollback
      podman tag localhost/holojob:latest localhost/holojob:rollback-<date>
      # 3. normal compose build, commit baked in (never an exported or copied filesystem)
      env HOLOJOB_COMMIT=<full commit sha> podman-compose build
      # 4. tag the new image like the git tag, back up the data file the release rewrites, recreate from /mnt/storage/apps/holojob
      podman tag localhost/holojob:latest localhost/holojob:<release-tag>
      podman-compose -f /mnt/storage/apps/holojob/docker-compose.yml up -d --force-recreate --no-build
      # 5. checks: health 200 (use an allowed Host header: -H "Host: localhost:3073" http://127.0.0.1:3073/api/pipeline/health),
      #    row and Blocked counts, band counts equal to the release report, no new AI ledger row.
      #    Roll back on any failure: podman tag localhost/holojob:rollback-<date> localhost/holojob:latest, then the same recreate.

  A re-score after a deploy runs inside the container (`podman exec holojob ...`) or through the app's own route, never by copying code in.
  The image holds no tests and no private data (`.dockerignore`); the data stays in the `./data` bind mount, so a rebuild changes no data.
  A frontend or Python change is a rebuild too (about 10 s with a warm layer cache, see above), so there is no reason to skip it.

### Tests (full text)

`node` and `npm` are not on the host's PATH, so lint, vitest and build run in a
throwaway node container (always `--security-opt label=disable`, never `:Z`,
which would relabel the repo). pytest runs directly against the host `.venv`
(Python 3.12, from `uv venv -p 3.12 .venv` and
`uv pip install -r requirements.txt`), never inside the image. In fish or bash:

    podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work -w /work docker.io/library/node:26-bookworm npm run lint
    podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work -w /work docker.io/library/node:26-bookworm npm run test:js
    podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work -w /work docker.io/library/node:26-bookworm npm run build
    .venv/bin/python -m pytest tests/python -q

`npm test` and `npm run test:python` work on neither side: the host has no npm,
and `.venv/bin/python` does not resolve in the container (it links to a Python
outside the repo).

`pytest.ini` limits collection to `tests/python`, so a bare `pytest` from the
repo root does not walk `node_modules` or other third-party trees. The suite includes two `network` tests
that hit the live Infostud and Workable sites; they skip, rather than fail,
when a site is unreachable. Use `-m "not network"` to run offline.

Build `.venv` with Python 3.12, the image's line: the pinned numpy needs 3.12 or
later, and newer lines are not tested (3.15 had no wheels for the pins of 2026-12).

## Rule details moved from CLAUDE.md

### The architectural rule

The model marks facts; the code scores and applies caps. This is deliberate,
and borrowed from mature tools in this space (ApplyPack's ADR 0012, which
they arrived at after three attempts): a rule the candidate can lose a good
job to belongs in code, where it is deterministic and testable, and the
prompt keeps it only as an explanation.

So: do not move scoring decisions into prompts. If a judgement needs the

### Résumé content rule

A CV states only what the profile and the CV text state. There is no default for
anything: a part that cannot be read stays empty, `run_tailor.py` warns, and it
records the warning under the job's `tailoredAssets.warnings`.

- **Education** comes from `resume.parsedData.education`, the list the profile
  form edits, written as `Degree — School | Year`; the first readable entry is
  used. With none, the section is left out. An earlier hard-coded fallback put a
  stranger's degree on every CV; `tests/python/test_resume_education.py` pins
  its absence.
- **Summary and tagline** are the candidate's own: the CV's summary section,
  else the questionnaire narrative, and the CV header's headline, else the
  profile's current role. Rule-based tailoring writes no sentence of its own.
- **The parser reads structure, not one person's CV** (`resume_parser.py`):
  headings by the words they contain, entries by their date ranges, the header
  by the patterns contact details follow, the name through the profile's name.
  Titles and companies come from the profile's work-experience list when the
  start dates match. Nothing in it names an employer, a title, a city or a
  heading from any one CV, and `tests/python/test_resume_parser.py` keeps it so
  with invented CVs in several layouts.

### No hard-coded markets, no borrowed data

The country to search comes from `--country`, else the candidate intelligence;
with neither, discovery stops. No provider, script or UI has a default country.
Target roles drive search terms only. Seniority and candidate type are read
from the current role (`candidateNarrativeBuilder.js`), so listing "Head of
Product" as a target does not relabel the candidate. Europe and the United
States are added as search locations only when the profile's relocation is
`abroad` or `anywhere`; a role there that needs a visa the candidate lacks is
marked Blocked when the ad's own quote settles it (a verdict beside the score), not removed from the search.
The same holds after the search: the board providers' country filter lets a job
through when it lies in a searched place (`in_searched_place`, using
`geography.py`), so an onsite Berlin or Austin ad reaches scoring, gets its location state there and is never hidden. A candidate who would not relocate has only their home places in the
search locations, so nothing changes for them.
A missing profile, intelligence or scored-jobs file is an empty state: the app
never fills it from `data/examples/` outside an explicit demo mode. Keep it
that way: a default is a decision made for the candidate without asking.

The server as master is decided (DECISIONS.md principle 15) but not built.
Until step 5 ([redesign/STEP5_SERVER_MASTER_PLAN.md](redesign/STEP5_SERVER_MASTER_PLAN.md))
ships, the profile, intelligence and job list live in the browser's
`localStorage`. The profile is mirrored to
`data/profile/candidate-profile.json` on sync, so a correction made only in
the disk file is overwritten at the next sync. Fix profile data in the
profile form. Applications (tracker) are already on the server:
`data/applications/` is the master and the browser keeps a read cache.


## Tests and pre-push hook (moved from CLAUDE.md)

The commands stay in CLAUDE.md. Detail, moved verbatim:

- pytest runs directly against the host `.venv` (Python 3.12: `uv venv -p 3.12 .venv`, `uv pip install -r requirements.txt`), never inside the image. The container's `python` is its own venv; `.venv/bin/python` does not resolve in the container (it links to a Python outside the repo).

`npm test` and `npm run test:python` work on neither side: the host has no npm, and `.venv/bin/python` does not resolve
in the container (it links to a Python outside the repo).

`pytest.ini` limits collection to `tests/python`. Two `network` tests hit live
Infostud and Workable and skip when unreachable; `-m "not network"` runs offline.
Build `.venv` with Python 3.12 (the pinned numpy needs 3.12 or later).

**Tests never touch the real `data/` (2026-12-15).** Every test gets its own temporary data folder with synthetic fixtures only (never a copy of real data): `HOLOJOB_DATA_DIR` and `HOLOJOB_CONFIG_DIR` point at it, set by the autouse fixture `holojob_data_dir` (`tests/python/conftest.py`) and by `beforeEach` in `tests/js/setup/realDataGuard.js`. Production code resolves its data folder through `scripts/data-dir.js` (Node: `dataDir()`, `dataPath()`, `dataUnder(root)`) and the `DATA_DIR` constants / `data_dir()` of the Python modules, never a literal `ROOT / "data"`. The guard prevents instead of detecting: Python installs an audit hook (`tests/python/real_data_guard.py`, also in child processes through `tests/python/guard_site/sitecustomize.py` when `HOLOJOB_TEST_GUARD=1`), JS wraps the `fs` and `fs/promises` calls (`realDataGuard.js`); any read or write under the real data folders (the repo's `data/`, `/mnt/storage/apps/holojob/data`, `HOLOJOB_REAL_DATA_DIRS`) fails hard, except a read of `data/examples/`. A refusal that production code swallows is still recorded and fails the test in its teardown. `tests/python/test_real_data_guard.py` and `tests/js/realDataGuard.test.js` prove the guard fires. **Do not call `monkeypatch.undo()` in a test:** it also undoes the isolation (the Python fixture raises); use `with monkeypatch.context() as m:`. A test that waits for a screen or a background step waits for the state it needs (`until` in `tests/js/setup/jobsScreenHarness.js`, `whenIdle()` of `scripts/run-rescrape.js`), never a fixed pause.

Commit attribution: `scripts/git-hooks/commit-msg` refuses a message with an attribution line (`Co-Authored-By:`, `Claude-Session:`, `Generated with Claude Code`), and `pre-push` refuses a push of any commit with one that the remote does not have yet. History already pushed is not rewritten and does not block a push.

Pre-push hook: `sh scripts/install-git-hooks.sh` (once; sets `core.hooksPath`) enables `scripts/git-hooks/pre-push`. After the remote and attribution guards it runs a test tier from `scripts/test-tier.sh`, stopping at the first failure. It checks an export of the pushed commit, not the working tree, using the repo's
`node_modules` and `.venv` (`HOLOJOB_NODE_MODULES` / `HOLOJOB_PYTHON` override them).

- **Fast tier (default, every push):** lint of the changed `src/` and `scripts/` files (the whole tree if `eslint.config.js` / `package.json` changed or the base is unknown; every rule is per-file), `vitest related` over the changed files, pytest over the tests that import a changed module or name a changed file (`scripts/select-tests.py`: import graph of `python/`, transitive; file-name mentions for fixtures, runners and configs), and always the meta tests (source-scanning guards, lists in `select-tests.py`: Vitest `browserStorageAllowlist`, `dataPermissions`, `requestGuard`, `composePorts`, `gitHooks`, `realDataGuard`, `importWizardSource`; pytest `test_real_data_guard`, `test_application_store_isolation`, `test_import_privacy`). No build, no `slow` tests. A change it cannot map (a file no test refers to, shared test setup such as `conftest.py` or `vitest.config.js`, an unknown base) runs the meta tests only and prints a `NOTE` line saying so.
- **Full tier (on demand):** `sh scripts/test-tier.sh full [SHA]`, or `HOLOJOB_PUSH_TIER=full git push ...`: all lint, all Vitest, all pytest including `slow`, the build.
- **Parallelism:** Vitest `maxWorkers: 4` (`vitest.config.js`), pytest `-n 4` (pytest-xdist, `pytest.ini`; `-n 0` for one process). Tests keep all state in `tmp_path` / temp dirs (the autouse fixtures in `tests/python/conftest.py`), use port 0, and the parametrized ids of generated zips are fixed (a time-dependent id makes xdist workers disagree on collection). `@pytest.mark.slow` marks tests of about a second or more (real kills, parallel processes). It skips branch deletions and tag-only pushes. It first refuses every remote except `origin` at its pinned URL, deletions and tags included (`core.hooksPath` turns off `.git/hooks/pre-push`, which is no longer used).
`git push --no-verify` bypasses all of it, the remote refusal included (only upstream's `no-push` push URL still holds then).


**Stapply window and the Serbia search (2026-12-02, second round).** `stapply_provider.ad_moment` is the UUIDv7 entry moment (not in the future); the posting date
only stands in for an ad whose uuid is no v7, and stays the ad's own `datePosted`. The same rule is in the query's SQL (filter and `ORDER BY`). The window is
still "since the last complete run + overlap" (`search_state.window_hours`). `discovery_config.linkedinExtraLocations` (default `["Serbia"]`) adds search-only
places to the LinkedIn searches (`JobSpyProvider.fetch_jobs`) beside the profile's own; they are not preferences, scoring never reads them, and an ad found
by both "Niš, Serbia" and "Serbia" has one jobId (URL, title, company, location) and one dedupe key.


**Stapply age cap, US terms, engine block in Activity (2026-12-02, third round).** `stapplyMaxAgeDays` (default 14): an ad that passed the place and role filters and whose
reliable posting date (it parses and is not in the future) is older than the cap is staged as a discard with the reason `too_old`, so it is recorded with the filtered ads (`filtered_ads.json`, not
the ledger: the ledger holds full ads only) and never reaches the list or a paid step; an ad with no or an unreliable posting date is kept. `engine.datasetNewest` is the newest
UUIDv7 moment of the whole dataset (`stapply_provider.newest_entry`; unreadable means null, never a failed source); Activity prints it with its age at the run. `locationTerms`
(default: the United States keeps "Product Manager", "Technical Product Manager", "Senior Product Manager") limits the profile's terms for a place (`search_split.terms_for`; the terms are
never changed or added, and a list that keeps none of them keeps all); the US search stays whole. `scripts/run-history.js` now projects the source's `engine` block through an allow-list
(`projectEngine`): before, it was never passed on, so the engine and Stapply lines of `runView.engineLines` never reached the screen.

## Authentication (2026-12-16, not deployed)

`handleApiRoutes` runs `guardApiRequest`, then `authGate` (`scripts/auth/gate.js`), then the settings handlers and the ordered route table. Every route and settings handler has an `access` mark; the four public routes are listed in `scripts/auth/access.js`. Code: `scripts/auth/` (`request-info.js` trusted proxy, HTTPS and client address; `password.js` scrypt; `throttle.js`; `store.js` the only module touching `accounts`, `sessions`, `auth_events`; `service.js`; `gate.js`; `sweep.js`), `scripts/api/routes/auth.js`, owner script `scripts/auth-admin.js`, static server `scripts/static-files.js`, SPA `src/components/auth/` and `src/modules/auth/`. Migration 0009 is applied by `scripts/migrate_sqlite.py`. Details and decisions: `docs/plans/auth.md`.

## `/api` route layout (TD-03, 2026-12-15)

`scripts/api-handler.js` (about 50 lines) is only the dispatcher, plus the names other files import from it (`handleApiRoutes`, `handleApiRequest`, `getAppConfig`, `getDemoBootstrap`, `getPipelineHealth`, `sendSaveFailure`). The routes are in `scripts/api/`:

- **Order of a request:** `handleApiRoutes`: request guard (`request-guard.js`, 415 / 403) -> the settings and budget handlers in `SETTINGS_HANDLERS` (ai-settings, schedules, secrets, notifications, telegram, sources, watchlist, mutes, source-analytics, update-check; the first that answers ends it) -> `handleApiRequest`: the first entry of `API_ROUTES` that matches the method and the URL **and answers** wins; nothing matches: `404 {"error":"API route not found"}`. Body reading (`read-body.js`, 1 MB, 25 MB for the large routes, 413) happens inside each handler, after the match, as before.
- **`api/table.js`** is the one ordered list (`API_ROUTES`), composed from the domain segments in the order of the old if-chain. Order is precedence: an entry may be moved past another only if their patterns cannot overlap. A domain can appear twice (the cv-analysis and cv-file routes, the Claude login and the health route are not next to the others), and the nine store handlers (`routes/stores.js`) sit in the middle: a route before them never reaches them, every route after them and every miss runs all nine first.
- **`api/router.js`** has the rules: an entry is `{ id, methods?, path | prefix | regex?, handle(req, res, url, match) }`; `methods` compares exactly (none: any method); `path` is a URL or a list of URLs; `prefix` and `regex` match the URL without the query string (the regex result is passed as `match`); an entry with none of the three sees every URL (the store handlers). `handle` returns true when it answered and **false to decline**, which falls through to the next entry (the CV file route for a method it does not serve, `/api/resumes/` with other than two parts, `/api/interviews/` for another file name).
- **`api/routes/<domain>.js`:** `system` (config, demo bundle, Claude login, pipeline health), `discovery` (discovery status and jobs, Re-scrape, runs), `scoring`, `tailor`, `jobs` (Fill from ad, manual jobs, pasted description, employer refresh, kept ads, import by address), `projects` (project scan, the two intelligence reads), `cv` (CV analysis, CV files, resume downloads), `profile` (import, save, backup, reset, intelligence save), `backup` (export, restore), `ai`, `outreach`, `quality`, `interviews`, and `stores` (the nine store handlers). Each file's header says which storage it touches.
- **Helpers:** `api/http.js` (`sendJson`, which masks credentials in `error`, and `sendSaveFailure`), `api/paths.js` (`ROOT`, and the data paths the inline reads use), `api/app-config.js` (`getAppConfig`, `getDemoBootstrap`).
- **The storage boundary.** Most routes call a run module or a store module (`run-*.js`, `*-store.js`, `job-*-read.js`, `cv-store.js`, `save-*.js`); that is the layer the SQLite migration changes. A few routes read a file themselves, with `fs`, from `<ROOT>/data` (not `HOLOJOB_DATA_DIR`): `discovery.jobs`, `scoring.jobs`, `projects.intelligence`, `projects.candidate-intelligence`, `system.demo-bootstrap` and `system.pipeline-health`, `cv.resume-download`, `interviews.prep` (`cv.file` also streams a file itself, but the path comes from `cv-store.js`). They are the first things to move behind the data layer; the module headers mark them as "inline fs".
- **Guards:** `tests/js/apiRouteInventory.test.js` (what each route calls and answers, the order of the eight and the nine, the guard and the body caps, with every module behind a route stubbed) and `tests/js/apiRouteTable.test.js` (the ordered list of routes and methods, including the four that read real data). A route added on purpose needs an entry in the table, a line in the second test and a row in the first, in the position it has in the table.

## Settings map and the Updates check (2026-12-09)

Settings has eight categories (`src/modules/settings/settingsRegistry.js`): Job search, Sources, Applications, AI & costs, Privacy & security, Data & backups, System, Danger zone; the sections and the removals are in DECISIONS, "Settings reorganised and System > Updates". Sources settings apply to Run full pipeline only (Process pending jobs searches nothing).

**Updates check.** `scripts/update-check.js` compares the pinned version of each direct dependency (Python imports + pytest, `jobdrop`, npm `dependencies` at the lock-file version) with PyPI / the npm registry. Routes: `GET /api/updates`, `POST /api/updates/tick` (app load; starts a due automatic check in the background), `POST /api/updates/check` (manual), `PUT /api/updates/settings`, `POST /api/updates/seen`. State: `data/config/update-check.json`. Needs `requirements.txt`, `requirements-jobdrop.txt`, `package.json`, `package-lock.json` next to `scripts/` (the Dockerfile copies all four). Tests inject a temp root, a fake fetch and a clock.

## Storage after SQLite stage 7

These stores live only in `data/db/holojob.db`: job state, AI ledger, application tracker and its settings, the three paid-answer stores, manual jobs, scored jobs, filtered ads, job history, the owner's per-ad data and the profile with the intelligence (its two files stay as a projection written by the store). Their old files are read by the cutover and written by a rollback, nowhere else; readers that are handed a file path get the database's document (`storage.master.read_json`, `scripts/master-store.js`). A store is retired by listing it in `RETIRED` (`python/storage/storage_config.py`, `scripts/db/storage.js`). `ad_owner_data` and `candidate_data` need no flag and are off only in `DEMO_MODE` (`serverStoreOn`, `candidate_on`); `discovered_jobs` and `runs` stay files with a database shadow. `scripts/verify_sqlite.py --database-only` checks the database without the files. Procedure and rollback: `docs/plans/sqlite-stage7.md`.

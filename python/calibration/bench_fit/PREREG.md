# Benchmark fit comparison: pre-registration (owner brief 2026-12-01)

Question: which existing benchmark solution's job-vs-candidate prompt best recognises the ads the owner found relevant, and is it good enough to adopt?
Committed with `freeze.json` **before any model call**. Nothing below is tuned on a result. Evaluation only: no score, list, setting or prompt in
production changes; a winner would change nothing without a new owner decision.

## Candidates (max 4; each prompt and scoring rule verbatim, read at run time from the read-only clone, sha256 in freeze.json)

| Candidate | Prompt (file:lines under `~/holojob-eval/benchmarks`) | Output schema | Score the solution stores |
|---|---|---|---|
| job-ops | `shared/src/prompt-template-definitions.ts:108-123` (default scoring template) + `orchestrator/src/server/services/scorer.ts:159-184` (output instructions), assembled as `scorer.ts:484-511` | `scorer.ts:57-157` `job_suitability_score`, strict (`llm/providers/openai.ts:28-33`): score int 0-100, reason, jobBrief, jobPatches, jobWarnings | `parseJsonContent` (`llm/utils/json.ts:10-31`), `clamp(round(score))` (`scorer.ts:331-341`); salary penalty off (its default, `settings-registry.ts:862-870`) |
| CareerPulse | `app/matcher.py:32-93` `SCORING_PROMPT` + `:9-30` `ROLE_TAXONOMY`, one call per ad (`score_job`, `:185-195`) | JSON in the prompt: score 0-100, role_match, reasons, concerns, keywords | `parse_json_response` (`app/ai_client.py:271-335`), `score` as returned (`routers/jobs.py:95-103`): no clamp, no cap in code |
| jobsync | system `src/lib/ai/prompts/automation-match/system.ts:9-35`, user `user.ts:11-26` (the scan-time prompt of automation runs, `scraper/automation-run/match.ts:33-126`) | text: first line `SCORES: match=<0-100> recommendation=<strong/good/partial/weak>` + a Summary | `parseJobMatch` (`ai/jobMatch/parse.ts:14-45`): `matchScore = clamp(0, 100, match)` |
| jobapply | `jobapply/agents/fit_scorer.py:12-34` (system + user) | `FitScore` (`jobapply/models.py:134-140`): score float 0-1, rationale, missing_keywords, must_haves_present | `score` validated to [0, 1] |

Excluded, with the reason:
- **applypack.** Its posting classifier (`src/classifier.ts:211-260, 396-483`) rates an ad against a *search* (required tech stack, role types,
  auto-reject signals, location codes), not against a CV. The fit number comes from code (`fit-score.ts`, ADR 0064). Filling a tech-stack
  search for a product manager would be our own design. Its resume match makes a second paid call (`briefForPosting`, `src/resume/match.ts:98`)
  before the match call (`:151`), and its number (`scoreMatch`, `:207`) depends on alias tables, keyword anchoring and evidence modules.
- **career-ops.** Its one-call rating is `modes/triage.md`. It reads only `modes/_brief.md`, which the user writes (`modes/_brief.template.md`:
  target archetypes, proof points, a pay floor, location scoring, hard disqualifiers, soft red flags, priority companies). The CV alone cannot fill it.
  The full evaluation (`batch/batch-prompt.md`) is a multi-step report with web search, not one call per ad.

## Inputs (the same for every candidate)

- **Model:** the Settings selection, frozen as `openai/gpt-6-luna`, with Settings' reasoning effort and `max_completion_tokens` (8000) for every
  candidate. Deviation, the same for all: jobsync's `temperature 0.3` and CareerPulse's `max_tokens 1024` are not sent, because the reasoning
  model takes no temperature and 1024 tokens would starve its reasoning. No retries: one call per ad per candidate (job-ops `maxRetries 2` and
  jobapply's repair retries are not made). A reply cut off at the token limit counts as failed.
- **CV text (one canonical text, sha256 `cvSha256`):** the redacted `public_cv` summary of Experiment B (`fit_b.summary_sections`: current role,
  seniority, years, CV summary, experience titles, periods and bullets without employer names, skills, certifications) plus the target-role lines P3
  sends (primary, also open to, stretch). It is redacted with `redact.py` and the profile's identity, and `find_leaks` fails closed. Never sent: name,
  e-mail, phone, links, salary, any location field, work authorization, languages, notes, labels, applications.
- **Solution slots, filled from the same text:**
  - job-ops `profileJson`: the `sanitizeProfileForPrompt` shape, with the CV text in `basics.summary` and every other section empty.
  - CareerPulse declared focus (`_format_candidate_focus`): the target roles, the seniority, the CV summary and the skills.
  - jobapply "Primary skills": the skills.
  - jobsync and jobapply get the CV text as resume / profile text.
- **Ad:** title, company, location and the HTML-stripped description (cut at 16000 characters), redacted like Experiment B. Each solution receives
  what its own code sends:
  - CareerPulse: the description alone.
  - jobsync: `Title / Company / Location / Description`, no salary line.
  - job-ops: a Job object of exactly `title, employer, location, jobDescription`, never a Holojob row; `salary`, `degreeRequired` and
    `disciplines` are "Not specified".
  - jobapply: title, company, location, and the description cut at 12000.

  Never sent: notes, extra links, source URL, any score or flag. Every rendered request passes `owner_leaks` at estimate time and again at call
  time, and fails closed.
- **Fixed:** jobsync's `buildDateNote` is pinned to 2026-12-01, and job-ops' scoring instructions use the default (empty).
- **Candidate-location slot (owner 2026-12-01, adapter version 2, re-frozen before any call):** where an original prompt has a slot for the
  candidate's location, it gets one string built from the profile settings: `basicProfile.location · relocation: <relocation> · work mode: <remotePreference>`.
  The slots are job-ops `basics.location` (`sanitizeBasics`, `scorer.ts:599-602`) and jobapply's profile-text header `Location` line
  (`profile.py:180-194`; the header's Name / Email / Phone / Links lines are never sent). CareerPulse and jobsync have no such slot:
  CareerPulse's declared focus is titles, seniority, summary and skills only (`matcher.py:150-176`, location is only in its rubric, `:79`), and
  jobsync's resume converter has only per-job experience locations (`resumeText.ts:46`). **Owner 2026-12-01 (adapter version 3):** the same
  string is also a section of the shared CV text ("Location and work preferences"), so every candidate sees it, CareerPulse and jobsync included;
  the two slots stay filled. No prompt is edited. The leak scan is unchanged.

## Ads (frozen in freeze.json: ids and labels only)

**Owner 2026-12-01: every valid label** (`measure_bench_fit.label_sources`, re-frozen before any call). An id is a positive when any source gives it an
APPLY label or it was applied, and a negative when any source gives it a rejected or skip label. Sources: applications and job-state statuses,
holdout-v2 csv, holdout-v1 ratings, fit-compare-labelled, dev44 / dev45 graded labels (3 = apply level, 0-1 = negative, 2 excluded, the
fit-compare mapping), w5-labels apply / fitSkip, exp-b-vs-p3 frozen labels. An id with both labels is dropped. Maybe, saved, kept, voided, graded 2
and expectation lists never label an ad alone. **Frozen N = 64: 17 positive, 47 negative** (1 id labelled both ways dropped, 1 ad without text
dropped, 0 duplicates, 0 scan hits). P3 coverage on these 64: AUC 0.700. The rule below is the earlier one, kept for the record:


`eval_list_ranking.labels()`:
- Positives: applied ads (an application, or status applied_manually), holdout-v2 "apply" verdicts, and fit-compare labels at APPLY level.
- Negatives: rejected status, holdout-v2 "skip" verdicts (with or without an eligibility barrier), and fit-compare negatives.
- Excluded: maybe, saved, kept, voided applications, and fit-compare "pos" below apply.

An id labelled both ways is dropped. Ads are then deduplicated by a hash of the normalised title + description, keeping the smallest id; if the
same text carries both labels, every copy is dropped. Ads without text are dropped, and so is any ad whose request hits the privacy scan.
(earlier freeze: N = 60, 16 positive, 44 negative; replaced by the N = 64 freeze above.)

## Measures (`metrics.py`), on the same 64 ads for every candidate and for P3

- **AUC** of positives over negatives, ties 0.5. Its **95% interval** is a stratified bootstrap (each class resampled with replacement, 2000
  resamples, seed 20261201, 2.5th / 97.5th percentiles).
- **Rank percentile of each ad** among the other labelled ads (63): the share ranked below it, ties 0.5, 1 = top. Median and mean over the positives.
- **Precision at the top 20%:** k = ceil(0.2 × 64) = 13 top-scored ads. An ad tied at the cut counts at its expected value under a random tie order.
- **Score distribution:** a diagnostic only, never part of the rule.
- **Missing or invalid reply:** takes the candidate's lowest answered score, and the count is reported. More than 10% missing (over 6 of 64) marks
  the candidate *insufficient*: it cannot win.
- **P3 coverage baseline:** the stored P3 core coverage (`fit_p3.coverage`, the production mapping). An ad without coverage ranks below every ad
  with coverage. The AUC on the covered ads alone is reported as a diagnostic.

## Pass rule (the owner's rule, nothing added)

A candidate passes when ALL hold:
1. AUC ≥ 0.75;
2. the lower bound of its 95% interval is > 0.5;
3. the median percentile of the positives is ≥ 0.60 (in the top 40%);
4. its AUC is strictly higher than P3 coverage's AUC on the same 64 ads.

If several pass, the higher AUC wins. If none passes, the report says so and names the next candidate or approach.

## Reply store and cost

- Every reply is stored raw under `data/analytics/experiments/bench-fit/replies-<candidate>.json` (700 / 600), keyed by
  sha256(candidate | ad hash | prompt hash | model), where prompt hash = sha256(candidate | frozen source hash | adapter version | CV hash). A stored
  key is never asked again.
- The cap holds each call at its worst case (8000 output tokens) while it is in flight and settles it to the measured tokens after.
- The AI gate (feature `bench-fit-experiment`, real ledger) applies the daily and monthly limits.
- Cost per ad = the measured USD of the stored replies divided by the replies.

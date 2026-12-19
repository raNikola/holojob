# TD-11: dead-code candidates (2026-12-19)

**Nothing is deleted. Deleting each file is the owner's decision.** `numpy` stays (pandas needs it).

## How the evidence was made

Every tracked `.py` file under `python/`, every `.js`/`.mjs`/`.py`/`.sh` directly in `scripts/` (478 files) was searched for by file name and, for Python, by import of its module name, in every tracked code, test, config and Markdown file. "Referenced" means found; a mention in a comment counts, so the list errs towards keeping. "Last change" is the last commit that touched the file. "~/holojob-eval" is a search of the top-level scripts there.

**What a search cannot see:** commands typed by hand, shell history, and a module name built from strings. A script with no reference may still be a tool you run.

## A. No reference from code, tests or config: 39 files, 5006 lines

One-off measurements and checks, for the most part. These are the first candidates.

| File | Lines | Last change | Named in docs | Used by ~/holojob-eval scripts | Note |
|---|---|---|---|---|---|
| `scripts/analyze_eligibility.py` | 157 | 2026-11-30 | 0 | no |  |
| `scripts/analyze_partial_strong_losses.py` | 153 | 2026-12-18 | 0 | no |  |
| `scripts/ats_pilot_jobops.py` | 398 | 2026-12-18 | 2 | no |  |
| `scripts/audit_blocked_rows.py` | 147 | 2026-11-18 | 1 | no |  |
| `scripts/audit_sponsorship_recall.py` | 103 | 2026-11-18 | 1 | no |  |
| `scripts/check_ceiling_against_labels.py` | 324 | 2026-12-18 | 1 | no |  |
| `scripts/compare_fit_b_p3.py` | 266 | 2026-11-30 | 1 | no |  |
| `scripts/count-owner-states.js` | 57 | 2026-12-18 | 1 | no |  |
| `scripts/eval_fit3_orders.py` | 171 | 2026-11-18 | 0 | no |  |
| `scripts/list_text_check_ads.py` | 95 | 2026-12-18 | 2 | no |  |
| `scripts/measure-applied-effect.js` | 42 | 2026-12-18 | 2 | no |  |
| `scripts/measure-applied-in-active.js` | 56 | 2026-12-18 | 1 | no |  |
| `scripts/measure-browser-cache.js` | 41 | 2026-12-16 | 2 | no |  |
| `scripts/measure-list-cleanup-states.js` | 69 | 2026-12-18 | 1 | no |  |
| `scripts/measure-list-figures.js` | 50 | 2026-12-18 | 1 | no |  |
| `scripts/measure-list-route.js` | 50 | 2026-12-10 | 2 | no |  |
| `scripts/measure-match-key-real.js` | 43 | 2026-12-16 | 1 | no |  |
| `scripts/measure-match-key.js` | 46 | 2026-12-16 | 1 | no |  |
| `scripts/measure-protected-closed.js` | 46 | 2026-12-18 | 1 | no |  |
| `scripts/measure-recommended-extras.js` | 62 | 2026-12-11 | 1 | no |  |
| `scripts/measure-sources-rows.js` | 42 | 2026-12-18 | 0 | no |  |
| `scripts/measure_candidate_selection.py` | 293 | 2026-12-18 | 2 | no |  |
| `scripts/measure_date_fields.py` | 107 | 2026-12-14 | 2 | no |  |
| `scripts/measure_list_cleanup.py` | 212 | 2026-12-18 | 2 | no |  |
| `scripts/measure_package14.py` | 86 | 2026-11-27 | 1 | no |  |
| `scripts/measure_package4.py` | 108 | 2026-11-27 | 1 | no |  |
| `scripts/measure_package7.py` | 40 | 2026-12-18 | 1 | no |  |
| `scripts/measure_qualification.py` | 352 | 2026-12-18 | 2 | no |  |
| `scripts/measure_ranking_layer.js` | 193 | 2026-12-18 | 1 | no |  |
| `scripts/measure_reading_pass.py` | 82 | 2026-12-14 | 0 | no |  |
| `scripts/measure_requisition_saving.py` | 54 | 2026-12-18 | 1 | no |  |
| `scripts/measure_snapshot_time.py` | 136 | 2026-12-15 | 1 | no |  |
| `scripts/measure_sources_diagnosis.py` | 218 | 2026-12-18 | 0 | no |  |
| `scripts/replay-extra-search-ranking.py` | 140 | 2026-12-03 | 1 | no |  |
| `scripts/replay_unmet_ceiling_corrections.py` | 262 | 2026-12-18 | 1 | no |  |
| `scripts/restamp-fit-keys.py` | 79 | 2026-11-30 | 2 | no |  |
| `scripts/role-tier-dryrun.py` | 67 | 2026-12-15 | 2 | no |  |
| `scripts/verify_scoring_downstream.py` | 70 | 2026-12-18 | 1 | no |  |
| `scripts/verify_scoring_speedups.py` | 89 | 2026-12-14 | 1 | no |  |

### Kept out of A on purpose

| File | Lines | Last change | Named in docs | Used by ~/holojob-eval scripts | Note |
|---|---|---|---|---|---|
| `python/job_discovery/providers/playwright_provider_base.py` | 60 | 2026-06-10 | 2 | no | base class no provider uses; a comment in wellfound_provider.py names it for future use |
| `scripts/backup-check.js` | 22 | 2026-11-08 | 2 | no | owner restore check (DECISIONS, backups): keep |
| `scripts/restore_snapshot.py` | 47 | 2026-12-15 | 3 | no | database snapshot restore, documented recovery tool: keep |

## B. Referenced only by other research scripts: 30 files, 4941 lines

A file here can go only together with the files that reference it (some references are comments).

| File | Lines | Last change | Named in docs | Used by ~/holojob-eval scripts | Note / referenced by |
|---|---|---|---|---|---|
| `python/calibration/bench_fit/metrics.py` | 75 | 2026-12-01 | 1 | no | `measure-browser-cache.js`, `measure_bench_fit.py` |
| `scripts/analyze_fit_b_vs_p3.py` | 248 | 2026-11-30 | 1 | no | `analyze_eligibility.py`, `compare_fit_b_p3.py` |
| `scripts/analyze_fit_mapping.py` | 389 | 2026-12-18 | 0 | no | `fit_mapping_variants.py`, `analyze_eligibility.py`, `analyze_fit_b_vs_p3.py`, `compare_fit_b_p3.py` ... |
| `scripts/eval_list_ranking.py` | 244 | 2026-12-01 | 2 | no | `measure_bench_fit.py` |
| `scripts/experiment_partial_strong.py` | 258 | 2026-12-18 | 1 | no | `experiment_partial_strong_run.py` |
| `scripts/experiment_partial_strong_run.py` | 341 | 2026-11-28 | 1 | no | `experiment_partial_strong.py` |
| `scripts/list-owner-states.js` | 34 | 2026-11-27 | 0 | no | `measure_strong_reliability.py` |
| `scripts/list_unmet_musts_of_capped.py` | 139 | 2026-12-18 | 0 | no | `replay_unmet_ceiling_corrections.py` |
| `scripts/measure-eligibility-lists.js` | 71 | 2026-12-18 | 1 | no | `measure_eligibility.py` |
| `scripts/measure-list-cleanup-order.js` | 93 | 2026-12-18 | 1 | no | `measure_list_cleanup.py` |
| `scripts/measure-list-click.mjs` | 63 | 2026-12-16 | 1 | no | `measure-list-click.sh` |
| `scripts/measure-list-click.sh` | 29 | 2026-12-16 | 1 | no | `measure-list-click.mjs` |
| `scripts/measure-list-order-cases.js` | 91 | 2026-12-18 | 1 | no | `measure-list-cleanup-states.js` |
| `scripts/measure-node-busy.mjs` | 86 | 2026-12-15 | 2 | no | `measure_node_busy.py` |
| `scripts/measure-recommended-list.js` | 37 | 2026-12-11 | 1 | no | `measure_recommended_vs_walk.py` |
| `scripts/measure-slim-index.mjs` | 31 | 2026-12-18 | 1 | no | `measure_recalc_commit.py` |
| `scripts/measure-sources-active.js` | 57 | 2026-12-11 | 0 | no | `measure_board_inventory.py`, `measure_sources_diagnosis.py`, `pilot_ats_boards.py` |
| `scripts/measure-storage-baseline.js` | 259 | 2026-12-18 | 4 | no | `measure_storage_baseline.py` |
| `scripts/measure_board_inventory.py` | 211 | 2026-12-18 | 1 | no | `pilot_ats_boards.py` |
| `scripts/measure_list_tiers.py` | 166 | 2026-12-18 | 2 | no | `list-active-groups.js`, `measure_candidate_selection.py` |
| `scripts/measure_package2.py` | 273 | 2026-12-18 | 3 | no | `measure_package9.py`, `measure_scoring_pass.py` |
| `scripts/measure_package3.py` | 233 | 2026-12-18 | 3 | no | `list-owner-states.js`, `measure_list_cleanup.py`, `measure_package14.py`, `measure_package4.py` |
| `scripts/measure_package9.py` | 136 | 2026-12-14 | 1 | no | `measure_scoring_pass.py` |
| `scripts/measure_package_b.py` | 98 | 2026-11-16 | 0 | no | `measure_common.py` |
| `scripts/measure_recommended_ids.js` | 42 | 2026-12-18 | 1 | no | `measure_regional_rules.py` |
| `scripts/measure_regional_rules.py` | 192 | 2026-12-18 | 1 | no | `measure_recommended_ids.js` |
| `scripts/measure_scoring_pass.py` | 227 | 2026-12-14 | 3 | no | `measure_reading_pass.py` |
| `scripts/measure_storage_baseline.py` | 419 | 2026-12-18 | 3 | no | `measure-storage-baseline.js` |
| `scripts/measure_strong_reliability.py` | 176 | 2026-12-18 | 0 | no | `list-owner-states.js` |
| `scripts/simulate_backlog_rule_a.py` | 223 | 2026-12-18 | 1 | no | `experiment_partial_strong_run.py` |

## C. `python/calibration` (26 files, 6054 lines): partly production code

**Do not delete the folder.** These are imported by the running pipeline:

| File | Lines | Last change | Named in docs | Used by ~/holojob-eval scripts | Note / referenced by |
|---|---|---|---|---|---|
| `python/calibration/bench_fit/adapters.py` | 377 | 2026-12-01 | 2 | no | `jobops_fit.py` |
| `python/calibration/bench_fit/inputs.py` | 64 | 2026-12-01 | 3 | no | `jobops_fit.py` |
| `python/calibration/engine_sample.py` | 316 | 2026-11-19 | 2 | 1 | `engine_missing.py` |
| `python/calibration/fit_b.py` | 200 | 2026-11-19 | 3 | no | `jobops_fit.py` |
| `python/calibration/fit_p3.py` | 331 | 2026-11-30 | 4 | no | `fit_assess.py`, `qualification.py` |
| `python/calibration/prelabel.py` | 400 | 2026-11-22 | 0 | no | `classify_new.py`, `engine_missing.py`, `enrich_jobs.py`, `fit_assess.py`, `jobops_fit.py`, `qualification.py` |
| `python/calibration/report.py` | 256 | 2026-11-14 | 2 | 2 | `importer.py` |

The rest of the folder has no production import; each is frozen evidence or a candidate (frozen-calibration rule: your decision):

| File | Lines | Last change | Named in docs | Used by ~/holojob-eval scripts | Note / referenced by |
|---|---|---|---|---|---|
| `python/calibration/aggregation_preview.py` | 146 | 2026-11-11 | 1 | no | `eval_report.py`, `v3_offline.py`, `v3_run.py` |
| `python/calibration/bench_fit/metrics.py` | 75 | 2026-12-01 | 1 | no | `measure-browser-cache.js`, `measure_bench_fit.py` |
| `python/calibration/engine_report.py` | 125 | 2026-11-10 | 0 | no |  |
| `python/calibration/enrich_sample.py` | 213 | 2026-11-10 | 1 | 2 | `engine_sample.py`, `matcher_ids.py`, `measure_holdout_matcher.py` |
| `python/calibration/eval_report.py` | 202 | 2026-11-10 | 1 | no | `v3_offline.py` |
| `python/calibration/eval_set.py` | 133 | 2026-11-10 | 1 | no | `eval_report.py`, `index_diagnostic.py`, `matcher_cause_test.py`, `v3_offline.py` ... |
| `python/calibration/fit_b_metrics.py` | 171 | 2026-11-19 | 2 | no | `measure_fit_b.py` |
| `python/calibration/fit_mapping_variants.py` | 111 | 2026-11-30 | 0 | no | `analyze_fit_b_vs_p3.py`, `analyze_fit_mapping.py`, `compare_fit_b_p3.py`, `eval_list_ranking.py` |
| `python/calibration/index_diagnostic.py` | 509 | 2026-11-11 | 1 | no |  |
| `python/calibration/matcher_cause_test.py` | 556 | 2026-11-11 | 0 | no | `v3_offline.py`, `v3_run.py` |
| `python/calibration/matcher_ids.py` | 93 | 2026-11-14 | 1 | no |  |
| `python/calibration/matcher_v3.py` | 308 | 2026-11-17 | 2 | no | `v3_offline.py`, `v3_run.py` |
| `python/calibration/must_report.py` | 173 | 2026-11-10 | 0 | no | `eval_report.py`, `matcher_cause_test.py`, `v3_run.py` |
| `python/calibration/must_sample.py` | 180 | 2026-11-10 | 0 | no | `calibration-musts.js` |
| `python/calibration/stage_a.py` | 373 | 2026-11-14 | 3 | no |  |
| `python/calibration/v3_offline.py` | 371 | 2026-11-17 | 2 | 1 | `v3_run.py` |
| `python/calibration/v3_run.py` | 370 | 2026-11-11 | 0 | no |  |

## D. The classification code retired 2026-12-10: still imported

TECH_DEBT calls it dead, but it is not removable by deleting files:

| Module | Still imported by | What is used |
|---|---|---|
| `job_scoring/classify_new.py` | `fit_assess.py` (function-local imports) | `read_store`, `run`, `merge_into_store`, `scoring_rows`, `JOBS_PATH`, `PROFILE_PATH`, `SCORED_PATH` |
| `job_scoring/role_class.py` | `fit_assess.py`, `classify_new.py` | `store_path` |
| `match_engine/fit3.py` | `run_scoring.py`, `fit_assess.py`, others | levels, `load_roles`, `closed_competencies`, `classification_key` |
| `match_engine/fit21.py` | `match_engine/shadow.py` | `fit21` |

Removing the classification path means first moving the shared helpers (paths, store readers, `scoring_rows`) out of `classify_new.py` and `role_class.py`, then deleting the paid classification step in `fit_assess.py` if you confirm it is never run again. That is a change to a paid step and needs its own plan.

## Recommendation

1. Decide A first: it is self-contained.
2. Then B, cluster by cluster.
3. Leave C's production imports; consider moving them out of `calibration/` in a later change so the folder name stops lying.
4. D only with its own plan.

Source for the method: `job-ops/knip.json` (dead code found from configured entry points; not installed here, no new dependency).

# B vs P3: pre-registration (Task C, 2026-11-30)

Written BEFORE any paid call of this comparison. After its hash is in `PREREG.sha256`, the file changes only by appended "Amendment N" sections, each
with a new hash line. Source tags: **[owner]** = the owner brief of 2026-11-30 (Task C); **[own]** = filled in here, listed in section 7 for the owner
to accept or change BEFORE the first paid call.

## 1. Question and the only possible outcomes [owner]
Is Experiment B (one model call per ad, a 0-100 professional-fit number) a strong enough selection signal, next to the production fit assessment
P3, to justify a larger study? The outcome is exactly one of:
- **justifies further study**
- **does not justify further study**
- **insufficient data**

The experiment never says B is better than P3 and never decides a replacement. "Justifies further study" means a larger pre-registered study is
worth paying for, nothing more. Production (mapping, thresholds, Active list, profile) is not changed by this comparison.

## 2. What is frozen
- **B** [owner: never run with a changed summary]: summary scope `public_cv_plus_confirmed_C`, summary sha256 `54f05cf3cd536947ade8e3547e255416bf605355506e0ffa372c810397187010`
  (today's profile rebuilds it exactly, 122 of 122 lines, checked 2026-11-30); model `openai/gpt-6-luna` (reasoning effort low, 8,000 max
  completion tokens, no temperature); rubric PROMPT sha256 `ef284c7e…`, SCHEMA `f024bfff…`, prompt version 1 (`~/holojob-eval/exp-b-plan.md`).
  The runner refuses any other summary or model: `measure_fit_b.py run --expect-summary 54f05cf3cd53 --expect-model openai/gpt-6-luna`.
- **P3**: the production mapping `fit_p3.categorize` (= `p3-mout-v1`), thresholds excellentCoverage 0.75, strongCoverage 0.5, weakCoverageCore
  0.3333, weakCoveragePartial 0.5, reliableResolvedShare 0.5; `fit_p3/freeze.json` sha256 `99c8ac90d1348c2d…`; production prompt version
  `8e24de421578205f`; profile block sha256 `e5023021286a…` (the P3 experiment runner and production `fit_assess` build the same block).
- **Sets**: `sets.json` and the `ids-*.json` beside this file (ids only; hashes in `PREREG.sha256`).
- **Labels**: `~/holojob-eval/exp-b-vs-p3/labels-frozen.json` (private, 600; sha256 `4ea006bab0838eb744640e463c32a67ab937e122490acaddfa33623467ffb5dc`,
  also in `sets.json`). The report refuses to run if it changed.

## 3. Sets and labels
- **dev44** (44): B's development set. In-sample, reported apart, never evidence of generalisation [owner].
- **Out of sample** (28) = holdout-v2 (20) + the 8 labelled ads outside dev44 that have a stored P3 answer and no B score (`labelledNoB`).
- **Polarity** [own, the rule already used in `scripts/analyze_fit_b_vs_p3.py`]:
  - Positive: applied, saved, kept, holdout-v2 apply, or the labelled-comparison positives (ran overall 2 / 3, v1 / v2 apply).
  - Negative: rejected, holdout-v2 skip, or the labelled-comparison negatives. An ad that is both counts as positive.
  - Unlabelled: maybe, and barrier-stated skips (eligibility, not fit).
- Frozen counts in the out-of-sample set: **9 positive, 10 negative, 9 unlabelled**.
  - holdout-v2: 3 positive (2 apply, 1 maybe that the owner saved), 8 negative.
  - labelledNoB: 6 positive, 2 negative.
- **Stability set**: the 46 ads of P3 test 1 (`fit-p3-test1/ids.json`) that still have a P3 answer (`test1WithP3`). Unlabelled; used only for
  stability and description.

## 4. Criteria
1. **Stability** [owner]: Spearman rank correlation of B's score between `test1-run1` and `test1-run2` on the same ads **≥ 0.90**. [own] It needs
   at least 40 of the 46 ads valid in both runs; fewer is "insufficient data".
2. **Discrimination** [owner]: AUC (Mann-Whitney, ties count one half) of each of the three signals for separating the frozen positives from the
   negatives.
   - The signals are B score, P3 coverage, and P3 category (Irrelevant 0, Weak 1, Possible 2, Strong 3, Excellent 4).
   - The range of scores is not a criterion, and the unmet-must-have count is not penalised in itself [owner].
   - [own] A P3 coverage of None (no resolved core unit) counts as 0.
   - [own] The primary set is the "common" one: out-of-sample labelled ads with all three signals. AUC on every ad that has a given signal is
     reported beside it as "available".
3. **Out of sample, direction** [owner]: on the common set, the median B score of the positives must be **strictly higher** than that of the
   negatives. AUC of all three signals reported. N stated plainly (about 9 vs 10); the result is marked **direction only**.
   - B score per out-of-sample ad: the existing holdout-v2 run (2026-11-21) and the new `labelled8` run, both from the frozen summary and model
     [own: two runs nine days apart].
   - P3 per ad: the stored production answer. For the 14 holdout-v2 ads without one, the P3 experiment runner's reply (`replies-p3-run1.json`),
     mapped by the same production code [own, see section 6].
4. **dev44** [owner]: B, P3 coverage and P3 category AUC on dev44 are reported in a separate section labelled in-sample. They play no part in the
   outcome.

## 5. Outcome rule (fixed here)
- **insufficient data** if the common set has fewer than 6 positives or fewer than 6 negatives, or fewer than 40 ads are valid in both
  stability runs [own thresholds].
- Otherwise, **justifies further study** only if ALL of:
  - (a) stability ≥ 0.90;
  - (b) the median direction holds;
  - (c) AUC(B) ≥ 0.70 [own];
  - (d) AUC(B) ≥ AUC(P3 category) [own: it is the signal production uses; P3 coverage is reported, not a gate].
- Otherwise **does not justify further study**.

Nothing is re-run, re-labelled or re-thresholded after any result. Computed by `scripts/compare_fit_b_p3.py report`.

## 6. Paid steps (owner-run; estimates of 2026-11-30, worst case at 8,000 output tokens; nothing was sent)
| step | ads | worst case | cap |
|---|---|---|---|
| B `labelled8` | 8 | $0.0375 | 0.04 |
| B `test1-run1` | 46 | $0.2157 | 0.22 |
| B `test1-run2` | 46 | $0.2157 | 0.22 |
| P3 on holdout-v2 without an answer (`fit-b-vs-p3-holdout-p3`, run1, standard tier) | 14 | $0.0745 | 0.08 |

- Worst case in total: **$0.544**. Expected at the measured medians (B $0.00052, P3 $0.00055 per call): about $0.06.
- P3 for the 14 holdout ads cannot go through production `fit_assess`: 13 are closed or not found (`row_state.no_paid_call`, no paid call by
  design) and 1 is not read.
- The P3 experiment runner (`measure_fit_p3.py`, feature `fit-p3-experiment`, same frozen prompt and profile block, freeze checked before any call)
  writes replies only under `data/analytics/experiments/fit-b-vs-p3-holdout-p3/`, never to the fit store, so the Active list is untouched.

## 7. Open items for the owner (accept or change BEFORE the first paid call)
1. Polarity rule of section 3, including a saved "maybe" counting as positive.
2. Stability minimum of 40 ads; minimum of 6 per class.
3. Outcome gates (c) AUC(B) ≥ 0.70 and (d) AUC(B) ≥ AUC(P3 category).
4. P3 coverage None counted as 0.
5. P3 for the closed holdout ads through the experiment runner (section 6), instead of no P3 for them (then out-of-sample common N drops to
   6 positive / 7 negative, which just meets the minimum of 6, and holdout-v2 would add no positive to the common set).
6. Total worst case $0.544, above the brief's "about $0.45" by the P3 step.

## Known limits (recorded, not fixed)
- Holdout-v2 labels are owner-confirmed with GPT's help, and B is a GPT-family model, so some agreement may be shared model bias.
- Out-of-sample N is about 9 vs 10: direction only.
- The labelledNoB P3 answers are earlier production answers on the same profile block; the holdout P3 answers come from a new run.

## Amendment protocol
Appended sections only ("Amendment N, date, reason, written before X"), then a new hash line in `PREREG.sha256`.

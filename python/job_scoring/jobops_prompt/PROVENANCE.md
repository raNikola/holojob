# job-ops scoring prompt: verbatim copy

**What:** the source lines of job-ops' suitability scoring that the job-ops fit score sends and parses (`python/job_scoring/jobops_fit.py`). They are copied byte for byte, one file per range, and nothing is edited.

| File | Source (job-ops repository) | Lines | What it holds |
|---|---|---|---|
| `prompt-template-definitions.ts.108-123.txt` | `shared/src/prompt-template-definitions.ts` | 108-123 | `scoringPromptTemplate.defaultTemplate` |
| `scorer.ts.57-184.txt` | `orchestrator/src/server/services/scorer.ts` | 57-184 | `SCORING_SCHEMA`, `SCORING_OUTPUT_INSTRUCTIONS` |
| `scorer.ts.329-341.txt` | same | 329-341 | score validation, `clamp(round(score))` |
| `scorer.ts.484-511.txt` | same | 484-511 | `buildScoringPrompt` |
| `scorer.ts.599-602.txt` | same | 599-602 | `sanitizeBasics` (the location slot) |
| `job-fact-patches.ts.5-25.txt` | `orchestrator/src/server/services/job-fact-patches.ts` | 5-25 | `PATCHABLE_JOB_FIELDS` |
| `json.ts.3-31.txt` | `orchestrator/src/server/services/llm/utils/json.ts` | 3-31 | `parseJsonContent` |

**Where from:** the read-only benchmark clone `~/holojob-eval/benchmarks/job-ops/`, copied on 2026-12-01. These are the exact ranges the pre-registered benchmark ran and froze: `python/calibration/bench_fit/adapters.py` `SOURCES["job-ops"]` and `python/calibration/bench_fit/freeze.json` `sourceHashes["job-ops"]`.

**Frozen hash:** `50d718803986dc1bc58e7379ffd74dcf6632119a2b5eba87f4cafe6e6ae5600a`, the benchmark's source hash. It is computed over these files, in manifest order, by the formula of `adapters.source_hashes`: `"{source}:{first}-{last}\n"` followed by the lines joined with `\n`, for each range. It equals `jobops_fit.SOURCE_HASH`. Every paid run recomputes it (`jobops_fit.prompt_problem`) and sends nothing when it differs. A copy whose hash matches the freeze builds the very prompt the 64 paid benchmark replies answered, so they keep their keys.

**Why a copy:** owner decision 2026-12-01. The step must not depend on `~/holojob-eval` and must run in the container, and the owner decided that benchmark prompts may be used directly. The job-ops repository carries no licence file.

**Do not edit:** any change, even whitespace, changes the hash, and the step then refuses to send. A new prompt version needs a new owner decision and a new pre-registered comparison.

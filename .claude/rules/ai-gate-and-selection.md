---
paths:
  - "python/llm/**"
  - "scripts/ai-*.js"
  - "scripts/run-ai.js"
  - "src/data/aiPricing.json"
  - "src/modules/ai/**"
  - "src/modules/settings/**"
  - "python/resume_generator/llm_tailor.py"
  - "python/project_intelligence/**"
  - "python/job_import/**"
---

# AI budget gate and AI provider selection

## AI budget gate

Every real model call goes through `python/llm/ai_gate.py` before it is made (Python:
`llm_client.complete_json`, `claude_code._run`; Node: `scripts/ai-gate.js` from
`run-ai.js`). A new call site uses one of those, never a provider directly. Budget,
limits and the automation switch are in `data/ai/settings.json` (missing = budget 0,
automation off); the append-only ledger is the `ai_ledger` table of `data/db/holojob.db`; prices and
free / local / paid classes are in `src/data/aiPricing.json` (unknown = paid). Usage:
`GET /api/ai/usage`.

Settings screen > AI budget edits these through `PUT /api/ai/settings` and
`PUT /api/ai/pricing` (`scripts/ai-settings-handler.js`; validation and the atomic write
are in `gate_settings.py` / `gate_pricing.py`, reached through `ai_gate.py`; the gate's modules since TD-10: `ai_gate.py` decides, `gate_base.py`, `gate_ledger.py`,
`gate_pricing.py`, `gate_settings.py`, `gate_cli.py`; callers and tests use `ai_gate.<name>` only). Raising what the gate allows (higher limit, removed call cap,
automation on, a looser price) needs `"confirm": true`, else 409 with the list. Price
edits are overrides in `data/ai/pricing-overrides.json`, merged over `aiPricing.json`;
free or priced needs a source note. No route writes or deletes ledger rows.

**Limits of the Re-scrape and pipeline paid steps (reading, job-ops, engine fill; classification is retired) live only in Settings > AI budget (owner, 2026-11-23); none is hard-coded for them.** Some owner-run calibration tools keep their own `--max-usd` default (for example `competency_grouping.py`, 0.10): they are not part of a run. Beside the daily, monthly and call limits the
settings hold `runLimitUsd` and `runLimitAds` (the one per-run limit of Re-scrape's reading, job-ops fit score and engine fill; `null` or 0 = not set, the
paid steps then send nothing and count what waits) and `allowEngineFill` (default off; a loosening that needs the confirm). A new paid step reads
its limit through `python/job_scoring/run_budget.py` (`resolve_limits`), never from a constant; an explicit CLI flag of an owner-run tool wins. A
limit is a stop point (`standing-rules.md` 1): the step exits 0 with a fixed stop code and counts what waits. Re-scrape is a manual gate trigger
and does not depend on the automation switch. Design: `docs/ARCHITECTURE.md`, "Re-scrape".

**Service tiers** (owner-selected `serviceTier`, `standard` or `flex`, in `data/config/ai-settings.json`): an `aiPricing.json` entry may carry `tiers` (price per tier of the same model) and `maxInputTokens`. A call is priced and recorded at the tier the response reports (`serviceTierActual`), not the one requested; an unpriced tier or input over `maxInputTokens` is refused before, or left unpriced after. Flex 429 / 503 is an error, never a retry or a fallback to standard. Details: `docs/DECISIONS.md`, "AI cost layer". **P3 retired (owner, 2026-12-01):** `allowFitAssessment` is still accepted but no code acts on it (`fit_assessment_allowed` is always False). **One exception (owner, 2026-11-30), now the job-ops step's:** the fit assessment (`fit_assess.py`) asked a flex-unavailable call once more at standard when Settings `fitStandardReask` is on (default off; on needs the confirm), counted, inside the run limit. Its tier is Settings `fitServiceTier` (flex / standard), requested per call (`complete_json(service_tier=...)`), whatever the selection's tier. **job-ops fit score (owner, 2026-12-01):** Settings `allowJobopsFit` (default off, on needs the confirm) lets `jobops_fit.py` send, also as a Re-scrape step (`jobops`, new ads and Active ads with no answer, stale answers never re-paid; stop code `jobops_not_allowed` when off); it uses `fitServiceTier` / `fitStandardReask` and the run limits. Settings `minFitScore` (whole number 0..100, default 70, no confirm) is the fit line of the list (not calibrated). **Matching (owner spec 2026-12-08):** `matchTarget` (whole number from 0, default 200; raising it needs the confirm) is how many matched ads Re-scrape's reading walks down the job-ops rank for, and the most the main list holds; `allowQualification` (default off; on needs the confirm, candidate data is sent) lets that walk match each read ad against the profile (feature `qualification`, stop code `safety_cap` at the per-run cap of `data/config/qualification.json` `maxAdsPerRun`, default 600). Both are edited in Settings > AI budget. They replace `readingTopAds` (a stored value is ignored). **Ranking layer (owner brief 2026-12-01, no confirm, no spend):** `rankWeightAdAge`, `rankWeightReposts`, `rankWeightAuthUnconfirmed`, `rankWeightModeNotStated` (0..100 points off, default 0), `rankExcludeClosed` (default ON since 2026-12-01: closed and expired ads leave Recommended, Saved / applied / Keep ads stay), `recommendedPercentile` (null or 1..100, default null); see `scoring.md`. These list options are edited outside Settings > AI budget (owner, 2026-12-01): `minFitScore`, `matchHighPercent`, `matchMainPercent`, `recommendedPercentile` and `rankExcludeClosed` in the settings-icon modal on the Jobs page, the four `rankWeight*` keys in Settings > Job search > List order adjustments (owner, 2026-12-10); they stay in this file and the Settings form never sends them. An older image drops both keys on its next Settings save (it writes known keys only), which turns the switch off again. **Per-feature tiers (owner, 2026-11-30):** Settings `featureServiceTiers` (`enrichment`, `fit3-classify`, `evidence-matcher`, `qualification` -> flex / standard; empty by default) give a feature its own tier; `complete_json` / `preflight` use the caller's tier, else the gate context feature's, else the selection's.

**OpenAI parameter policy** (both paths): a reasoning model (`gpt-5*`, `gpt-6*`, `o<n>*`) is sent `reasoning_effort` (selection `reasoningEffort`, default `low`) and `max_completion_tokens` (selection `maxTokens`, floor 8000) and never `temperature`, `seed` or `max_tokens`; never `tools`, `stop`, `logprobs`, `n`, penalties, `prediction`, `verbosity`, `stream`, `user`, `metadata`, `safety_identifier`, `store`. Other OpenAI models keep temperature 0 and the seed, with the retry-without-a-rejected-setting fallback. A non-2xx response stores its status and masked message in the result row (`httpStatuses`, `httpErrors`) and, when every request failed, spends nothing (`notBilled`). Details: `docs/DECISIONS.md`, "OpenAI request parameters".

**Claude Code on a flat subscription** (`claudeCodeSubscription` in `data/ai/settings.json`, default off, owner decision 2026-10-29): when
enabled, a call by provider `claude-code` for an allowlisted feature (default only `jobAnalysis`) gets class `subscription`: cost 0, not
counted against the budget, written to the ledger, and limited by `maxCallsDaily` (default 5, in the settings timezone). Every other
`claude-code` feature (tailoring, job import, project scan, ...) and every other provider keep their class and stay refused at budget 0.
Turning it on, raising the cap or adding a feature needs `confirm: true`. A findings hit never reaches the gate, so it does not count.
The prompts still leave the machine for Anthropic (redacted). Rule: `python/llm/ai_gate.py` (`_call_row`, `_decide`).

## AI provider selection

One file, `data/config/ai-settings.json` (git-ignored, not in backups), holds the provider, model, temperature, max tokens, the ollama
base URL and the nine feature toggles; never a key. `python/llm/ai_selection.py` validates (unknown keys rejected, bounded numbers, fixed
provider list) and writes it atomically. `GET` / `PUT /api/ai/selection` (`ai-settings-handler.js`) go through the gate CLI
(`ai_gate.py selection-get` / `selection-put`), so the Node server and `llm_client.active_provider()` read the same file. Selecting a paid or
unknown-class provider (a change of provider, model or base URL) needs `"confirm": true`, else 409.

- **There is no default.** Nothing selected, an unreadable file, or a provider that side cannot run (`claude`, `gemini`, `mock` in Python;
  `deepseek`, `groq` in Node) refuses the call, logs it and writes a ledger refusal. No env key, `HOLOJOB_LLM_PROVIDER` or CLI fallback picks one.
  `run-ai.js` does not read a provider, model or limit from the request.
- Not covered: the features hard-wired to the Claude Code CLI (`llm_tailor.py`, job import, project scan) still call it directly through the gate.
- The browser holds no AI setting; an older `job-dashboard-ai-settings` is moved once from Settings > AI Provider (read back from the server before it is removed).

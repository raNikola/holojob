# TD-10: split python/llm/ai_gate.py (plan, 2026-12-19)

Scope: `ai_gate.py` only (TECH_DEBT TD-10: "split only along already separate responsibilities"; the other oversized modules stay). No behaviour change.
Benchmark: `job-ops/orchestrator/src/server/repositories/` and `services/`, a small file per concern (as TECH_DEBT names it). No deviation.

## Sub-steps

1. Safety net, on the unsplit file: `tests/python/test_ai_gate_characterization.py` with `golden/ai_gate.json` (decisions, ledger rows, totals, settings and price
   editing, the CLI), plus a test that a name replaced on `ai_gate` still reaches the gate's own code. Acceptance: passes, stable over two runs; the existing
   gate-touching tests pass (1,276).
2. Split. Acceptance: `git diff <sub-step 1>.. -- tests/` is empty and the same tests pass.

## Modules

| Module | Holds |
|---|---|
| `ai_gate.py` | the public face and the gate: `DEFAULT_SETTINGS`, reading the settings, the decision (`check`, `reserve`, `Ticket`, `refuse`, cache hit), totals and usage |
| `gate_base.py` | constants, paths under `data/ai`, small predicates, the atomic write |
| `gate_ledger.py` | the ledger: lock, append, read, merging call and result rows |
| `gate_pricing.py` | the price table: load, classify, cost, editing overrides |
| `gate_settings.py` | editing the settings: validation, the public view, what needs the confirm, save |
| `gate_cli.py` | the commands `scripts/ai-gate.js` runs |

## Decisions (own proposal unless said)

- The names tests and callers replace (`load_settings`, `totals`, `read_ledger`, `classify`, `check`, `reserve`, `record_refused`, `fit_assessment_allowed`) stay
  defined or bound in `ai_gate`, and their callers either stay there or are handed the gate module, so replacing one still works.
- Moved functions that need the gate get it as an argument. A module-level or local `import ai_gate` would load a second copy when the file runs as a script.
- `DEFAULT_SETTINGS` stays a literal in `ai_gate.py`: `tests/js/jobsToolbar.test.js` reads it from that file.
- The golden file pins exact messages and rows on purpose (the brief asks for characterization tests; this overrides standing rule 3 on snapshots). A deliberate
  change of behaviour re-records it with `HOLOJOB_RECORD_GATE=1`.

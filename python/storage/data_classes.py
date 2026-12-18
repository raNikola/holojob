"""The data-class map of the database (owner brief 2026-12-16; SQLITE_MIGRATION_PLAN section 28). Every table and every column is one of:

  catalog      ad data: what a posting says, whoever reads it (no candidate, no owner action)
  analysis     candidate-independent reading of an ad (facts the model marked from the ad text alone)
  private      depends on the candidate or records an owner action (scores, eligibility, state, applications, notes, hand-entered jobs, answers that saw the profile)
  operational  keys, versions, timestamps of the store itself, costs, run records, migration bookkeeping

A table whose columns are not all of one class is `mixed` and lists its columns. `row_json`, `entry_json`, `answer_json` etc. hold documents that mix classes; they are
NOT split here (the plan names which fields belong to which class). This module changes no schema: tests/python/test_storage_data_classes.py fails when a table or column
is not classified, or when a catalog / analysis table holds a private column.
"""

TABLES = {
    "discovered_jobs": "catalog",
    "job_text": "catalog",
    "history_text": "catalog",
    "job_history": "catalog",  # first/last seen, closed: the board's lifecycle of the ad, not the owner's
    "job_facts": "analysis",  # llmFacts: read from the ad text alone, never the candidate (enrichment never sees the candidate)
    "job_text_derived": "analysis",  # the clear-remote phrase of an ad text: read from the text alone
    "filtered_ads": "private",  # why an ad was filtered out depends on the candidate's settings
    "jobs": "mixed",
    "paid_answers": "mixed",  # by feature: fit3 is analysis (ad and closed lists only); jobops_fit and qualification saw the profile: private
    "job_state": "private",
    "ad_owner_data": "private",  # notes, outreach, extra links, source URL, AI insights, tailored-file index: the owner's own, never in an AI payload
    "candidate_docs": "private",  # the profile and the intelligence: the candidate himself, never in an AI payload except through redact.py / ai-redact.js
    "ai_memory": "private",  # what the AI features learned from their own answers: leaves only inside the AI context the browser already builds
    "server_imports": "operational",  # which one-time browser imports the server verified
    "accounts": "private",  # the one account (username, password hash): never in an AI payload, never exported
    "sessions": "private",  # the logins of the account (token hashes, device labels)
    "auth_events": "private",  # logins, logouts, password changes: kind and time only
    "manual_jobs": "private",
    "applications": "private",
    "application_events": "private",
    "application_settings": "private",
    "ai_ledger": "operational",
    "runs": "operational",
    "history_meta": "operational",
    "store_docs": "mixed",  # by store: the parts of the stores above; `master/*` and `shadow/*` are operational
    "db_writers": "operational",
    "schema_migrations": "operational",
}

# Columns of the mixed `jobs` table (the scored row without ad text and facts).
JOBS_COLUMNS = {
    **dict.fromkeys(("job_id", "identity_url", "match_key", "title", "company", "location", "provider", "work_mode", "is_remote", "posted_at", "first_seen", "last_seen",
                     "closed_at", "salary_min_eur", "salary_max_eur", "apply_deadline", "ad_language_foreign"), "catalog"),
    "read_status": "analysis",
    **dict.fromkeys(("match_score", "match_label", "priority", "jobops_score", "jobops_current", "qualification", "match_percent", "apply_recommendation", "blocked",
                     "rank_excluded", "protected_ad", "is_manual"), "private"),
    **dict.fromkeys(("scoring_version", "row_version", "rev", "updated_at"), "operational"),
    "row_json": "mixed",
}

PAID_COLUMNS = {"feature": "operational", "answer_key": "operational", "fingerprint": "operational", "answer_json": "mixed", "cost_usd": "operational", "created_at": "operational", "row_version": "operational"}
STORE_DOCS_COLUMNS = {"store": "operational", "key": "operational", "value_json": "mixed"}
MIXED = {"jobs": JOBS_COLUMNS, "paid_answers": PAID_COLUMNS, "store_docs": STORE_DOCS_COLUMNS}

# Columns of the operational / keyed tables that look like data but are keys, counters or times of the store itself.
KEY_COLUMNS = {"job_id", "match_key", "row_version", "rev", "text_hash", "fingerprint", "posting_key", "application_id", "seq", "event_id", "key", "value_json", "id", "at", "created_at"}

# Document columns: one JSON document of mixed class (not split).
DOCUMENT_COLUMNS = {"row_json", "entry_json", "answer_json", "facts_json", "event_json", "record_json", "value_json"}


def column_class(table: str, column: str) -> str:
    """The class of one column: the table's, unless the table is mixed (then the column's own)."""
    kind = TABLES[table]
    return MIXED[table][column] if kind == "mixed" else kind

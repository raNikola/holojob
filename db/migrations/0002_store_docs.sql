-- Schema 2 (stage 1, importer): the parts of a JSON store file that are not rows (the `meta` of scored and discovered jobs, `version` and
-- `appliedRuns` of the filtered ads, `deleted` of the manual jobs, `version` and `updatedAt` of the job state), kept as JSON text so the file
-- can be rebuilt exactly. history_meta keeps the history's own keys, as section 3 of the plan says. Own decision, not in plan section 3.
CREATE TABLE store_docs (store TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, PRIMARY KEY (store, key)) STRICT;

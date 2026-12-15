# Package 2: free measurements (2026-11-26)

Four measurements, no product change, no model call, no network. Tool: `scripts/measure_package2.py {profile|steps|prompts|negative}` (reads `/srv/holojob/data` read-only; the scoring profile runs on a copy in a temp dir). Counts, code names and public rule terms only. These numbers feed package 3 (filters) and the packages that the plan split on 2026-11-27: 9 and 10 (scoring pass), 11 (prompt layout), 14 (deferred detail fetch). The text below was written under the old numbering (5 = cost and scoring time, 6 = missing descriptions); the table maps it.

## Numbers the later packages use (counts only; the sections below hold method and caveats)

| Package | Number | Value | Section |
|---|---|---|---|
| 9 scoring pass speed (baseline to compare against) | rows scored / pass time | 3,305-3,586 rows, 515-605 s per pass (42 s with 582 rows on 2026-11-18, 67-84 s on 2026-11-23) | 1 |
| 9 | share of the pass in `location_text._restrictions` and `resolve_places` | `read_location` chain 50% of the profile, `_restrictions` 44%, `fold_accents` 26%, `language_demands` 12%, `role_class.label` 8% | 1 |
| 9 | repeated work | `_restrictions` folds the ad 6 times per call (6 country frames), `resolve_places` runs 3 times per row (10,758 calls for 3,586 rows) | 1 |
| 9 | not isolated | the remaining ~2x per-row cost (72 ms to ~146 ms per row) is unexplained | 1 |
| 10 scoring-prepare limit | passes per Re-scrape | up to 3 `scoring-prepare` plus the final `scoring`; 2026-11-24: about 1,560 s in 3 passes plus 523 s final, discovery 911 s of about 4,100 s | 1 |
| 11 prompt layout | shared prefix across 200 real prompts | reading 27,854 chars (~6.9k tokens, already above 1,024); Fit 3 only 1,031 chars (~257 tokens); with the lists before the title and ad about 16,986 chars (~4.2k tokens); engine 226 chars | 2 |
| 11 | caching itself | not measured (no call was made); package 11 must show cached input tokens above zero | 2 |
| 14 deferred fetch | LinkedIn detail share | about 825-1,000 s of 1,465 s jobspy time (55-68%), about 12-15% of a whole Re-scrape; an estimate, no per-request timings exist | 3 |
| 14 | possible saving | 1,114 ads read, 1,009 kept, only 270 new to the ledger: up to about 75% of the detail requests | 3 |
| 3 and 4 filter rules | negative-filter audit | 7,691 titles: kept 5,112, `title_not_matched` 2,531, `title_excluded` 48; `junior` is the only sole reason (2 titles); 3 keywords never matched; 0 of 16 must-keep ads (first written as 19: three comment lines of the ids file were counted) hit an excluded keyword | 4 |

## 1. One scoring pass, profiled (cause of the ~12x slowdown)

**Timeline** (Re-scrape records in `data/analytics/runs`): the free scoring step took 42 s on 2026-11-18 (582 rows), 67-84 s on 2026-11-23, and 515-605 s on 2026-11-24 and 2026-11-26 (3305-3586 rows). Rows grew about 6x, time about 12x, so cost per row doubled as well (72 ms to about 146 ms). The change that added the rows is `eacec8b` (open ads of a search source that the latest search did not return stay scored). A Re-scrape runs the pass up to three times (`scoring-prepare`) plus the final `scoring`: the 2026-11-24 run spent about 1,560 s in three `scoring-prepare` passes and 523 s in the final `scoring`, together more than twice its discovery (911 s).

**Profile** (cProfile, `--workers 1`, because `score_jobs` runs rows on a thread pool that cProfile does not see; 3586 rows; profiled wall time 799 s, inflated by the profiler and by a live Re-scrape sharing the CPU, so it is not the real duration; the shares are what counts):

| Where | Cumulative | Share |
|---|---|---|
| `work_authorization.resolve_places` -> `location_text.read_location` -> `_from_text` | 398 s | 50% |
| of that, `location_text._restrictions` (self 227 s) | 353 s | 44% |
| `text_utils.fold_accents` (char-by-char NFKD, 1.47M calls, 990M `unicodedata.combining` calls) | 205 s | 26% |
| `gates.language_demands` | 92 s | 12% |
| `role_class.label` (Fit 3 anchoring) | 65 s | 8% |

**Cause.** `_restrictions` calls `_fold(text)` (accent folding of the whole ad) inside its loop over the 6 country frames, so each ad is folded 6 times per call, and `resolve_places` is called 3 times per row (`eligibility.assess`, `blocking.location_state`, `work_authorization.authorization_status`; 10,758 calls = 3 x 3586) without a cache. That is 18 folds of an ad of about 6,300 characters per row, in pure Python. All three callers date from 2026-11-17, so the rows (about 6x) explain half the slowdown; the other 2x per row is not isolated by this profile (longer ad text on the ledger-only rows is the likely part; not measured).

**For package 9 (not done here; the old text said 5).** Fold once per ad (move `_fold(text)` out of the frame loop) and compute the places once per row; expected to remove most of the 50% above. Neither touches a scoring rule, but the output must be compared row for row first.

## 2. Prompt sections and the shared prefix (1,024 tokens)

No tokenizer is available offline: tokens are estimated at 4 characters (the repo's input floor) and 3 characters (its upper bound). 200 real ledger ads (description over 400 characters; average 6,293 characters).

| Prompt | Template | Text before the first per-ad part | Identical prefix across 200 real prompts | Reaches 1,024 tokens |
|---|---|---|---|---|
| Reading (`enrich_jobs.PROMPT`) | 5,439 chars | 1,129 chars | 27,854 chars (~6,963 tokens at 4/token) | yes |
| Fit 3 classify (`fit3.PROMPT`) | 1,294 chars | 1,031 chars | 1,031 chars (~257 tokens) | **no** |
| Engine (`matcher.PROMPT`) | 3,937 chars | 226 chars | template head only | no |

- Reading: the competency block (20,908 chars, ~5,200 tokens) sits before `{previous}`, `{title}` and the ad, so it is already a shared prefix of about 7k tokens.
- Fit 3: `TITLE` comes first and the lists (roles 401 chars, competencies 15,514 chars, ~3,900 tokens) after it, so the shared prefix is the 1,031-character instruction only. With the lists placed before the title and the ad the shared prefix would be about 16,986 chars (~4,200 tokens). That is a layout change, so it needs the two versions and the Stage A check of the plan (package 11).
- Engine: the ad comes first and the candidate evidence last; evidence is identical across ads but cannot be a shared prefix behind a different ad.
- Whether a provider actually caches a prefix is not measured here (no call).

## 3. LinkedIn detail requests in scan time

Source: the installed jobspy 1.4.0 (`jobspy/linkedin/__init__.py`) and the run records. LinkedIn is read with `fetch_description=True`: one extra `GET /jobs/view/<id>` per search card, no sleep between them, and the 3-7 s sleep only between search pages (10 cards per page). Per-request timings are not recorded anywhere, so this is a model-based estimate, not a measurement.

Run 2026-11-26 (1,114 ads read, 44 searches: 22 returned 50, 12 returned 0, 8 returned 1): the jobspy source took 1,465 s of the 1,530 s discovery step (96%). Sleeps: about 22 searches x 4 gaps x 5 s = 440 s (264-616 s). One page request per search plus the 5 pages of a full search is about 130 requests, an estimated 100-200 s. That leaves **about 825-1,000 s for the 1,114 detail requests: roughly 55-68% of the jobspy source time, about 54-65% of discovery**; discovery is about a fifth of a whole Re-scrape (911 of about 4,100 s on 2026-11-24, the last finished run), so the detail requests are roughly 12-15% of it.

Gain of a deferred fetch (package 14, formerly 6): the detail GET is made for every card, also for the ~9% the title filter then drops (1,114 read, 1,009 kept) and for ads the ledger already holds with a full description. Only 270 of the 1,009 kept were new to the ledger, so fetching details for new and thin ads only would skip up to about 75% of the requests. This is the number package 14 needs; whether jobspy 1.4.0 allows a per-ad fetch (it takes one flag for the whole search) is open.

## 4. Audit of the negative filters per keyword

Source: `career-ops/filter-audit.mjs` (the `unique` metric: offers that one keyword alone catches). Deviations: it audits the negative list (`TITLE_EXCLUDE` of `role_filter.py`), not the positive list; it replays the ledger plus `filtered_ads.json` (7,691 titles: 4,840 ledger, 2,851 filtered only), not a scan history; its score column is replaced by "unique and the only reason" (the title would pass the include, near and search-term lists without this keyword), and the must-keep count. The search terms of the jobspy source are passed as the provider does.

Final decisions on the 7,691 titles: kept 5,112; dropped `title_not_matched` 2,531; dropped `title_excluded` 48. The exclude list is a minor part of the filter: the not-matched rule decides 98% of the drops.

| Keyword | hits | unique | unique and only reason | must-keep hit |
|---|---|---|---|---|
| junior | 22 | 21 | 2 | 0 |
| account manager | 10 | 9 | 0 | 0 |
| sales manager | 7 | 6 | 0 | 0 |
| brand manager | 6 | 5 | 0 | 0 |
| intern | 3 | 3 | 0 | 0 |
| category manager | 1 | 1 | 0 | 0 |
| praktikant | 1 | 1 | 0 | 0 |
| area sales, product technologist, pripravnik | 0 | 0 | 0 | 0 |

Findings: only `junior` is the sole reason for a drop (2 titles, public examples in the report). Six keywords catch titles that would be dropped as not matched anyway (redundant for the current include and search-term lists), three never matched. None of the 19 must-keep ads (Saved, Rejected and Applied ids, an ad with two counted once; Applied ids from the runner's export) has a title with an excluded keyword. Limits: the check is on titles only (the `position` of a board is not in the ledger rows), and a keyword that never matched here may still matter for a source or a day not in the data. Package 3 decides what to do with the list; nothing was changed.

## 5. Eligibility and Relevance: non-English ads, contract type, unknown location (2026-12-15)

Read only, counts only, no model call. Script: `scripts/measure_eligibility.py` (list groups from `scripts/measure-eligibility-lists.js`, the server's own `queryJobList`, run by the script through `scripts/node-sandbox`). Rerun: `.venv/bin/python scripts/measure_eligibility.py` (add `--markdown` for these tables; about 3 minutes).

Groups: **window** = the Recommended window (Settings matchTarget 200, minFitScore 70; 198 ads qualify, Saved and Keep excluded); **active** = the whole Active list; **saved / keep / applied** = the owner's own picks (one Saved ad has no stored scored row and is not counted). Bands are the screen's `matchBandOf` (Match 90+ = high, 65-89 = main; every other state is "Other bands", which includes not matched yet). "Unread" = no stored extraction (`llmFacts`).

Readers reused: `gates.language_text_readable` (cross-check only), `gates.must_language_quotes` with `eligibility.quote_in_text` ("has language quote"), stored `blockedBy` ("Blocked"), `eligibility.b2b_wording`, `blocking.location_state` (recomputed; it equals the stored state on every ad), `work_authorization.resolve_places` and `location_text.read_location` (cause), `dedupe_jobs.posting_key` (copies).
Free heuristics, with limits: language = stopword ratio over 8 languages (tokens two languages share are dropped; at least 25 tokens and a ratio of 0.10 or the ad is "Unclassified"; Serbian, Croatian and Bosnian cannot be told apart; bilingual ads go to the stronger side; up to about 60 of the 256 unclassified ads with 25 or more words carry Serbian-style diacritics, so Serbian is under-detected a little). Contract type = `b2b_wording` plus regexes for freelance, independent contractor, 1099 and similar (B2B side), and permanent, employment contract, Festanstellung, ugovor o radu and similar (employment side), on the ad text only; "full-time" alone is not read. Location cause = the readers' own results (country limit, region words, remote) and the board location field. Country restriction = a residence or work-right cue followed within 70 characters by a country name.
Note: the profile's `workAuthorization.b2bAvailable` is **False** in `candidate-profile.json` (the brief assumed True); it does not enter this measurement.

Settings read: {'matchTarget': 200, 'minFitScore': 70, 'activeWindowDays': 14}
Groups: window 198, active 16250, saved 3, keep 4, applied 11; ads without a stored row: 1
Profile workAuthorization.b2bAvailable: False; allowedLocations set: True; declared languages: 2

### 5.1 Detected ad language

**window (n=198)**

| Category | Ads | Share | Unread | Has language quote | Blocked (any) | Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| English | 182 | 91.9% | 0 | 56 | 0 | 0 | 85 | 97 | 0 |
| Serbian/Bosnian/Croatian | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| German | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Other (fr, es, it, nl, pl) | 13 | 6.6% | 0 | 1 | 0 | 0 | 5 | 8 | 0 |
| Unclassified (short, empty or no signal) | 3 | 1.5% | 0 | 0 | 0 | 0 | 2 | 1 | 0 |

**active (n=16250)**

| Category | Ads | Share | Unread | Has language quote | Blocked (any) | Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| English | 13210 | 81.3% | 12368 | 239 | 6964 | 231 | 86 | 103 | 13021 |
| Serbian/Bosnian/Croatian | 1 | 0.0% | 1 | 0 | 0 | 0 | 0 | 0 | 1 |
| German | 698 | 4.3% | 665 | 29 | 31 | 31 | 0 | 0 | 698 |
| Other (fr, es, it, nl, pl) | 1489 | 9.2% | 1406 | 31 | 16 | 7 | 5 | 8 | 1476 |
| Unclassified (short, empty or no signal) | 852 | 5.2% | 833 | 11 | 573 | 2 | 2 | 1 | 849 |

**saved (n=3)**

| Category | Ads | Share | Unread | Has language quote | Blocked (any) | Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| English | 3 | 100.0% | 0 | 2 | 0 | 0 | 0 | 2 | 1 |
| Serbian/Bosnian/Croatian | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| German | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Other (fr, es, it, nl, pl) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Unclassified (short, empty or no signal) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

**keep (n=4)**

| Category | Ads | Share | Unread | Has language quote | Blocked (any) | Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| English | 4 | 100.0% | 0 | 1 | 0 | 0 | 0 | 0 | 4 |
| Serbian/Bosnian/Croatian | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| German | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Other (fr, es, it, nl, pl) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Unclassified (short, empty or no signal) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

**applied (n=11)**

| Category | Ads | Share | Unread | Has language quote | Blocked (any) | Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| English | 9 | 81.8% | 0 | 5 | 0 | 0 | 3 | 5 | 1 |
| Serbian/Bosnian/Croatian | 1 | 9.1% | 0 | 1 | 0 | 0 | 0 | 1 | 0 |
| German | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Other (fr, es, it, nl, pl) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Unclassified (short, empty or no signal) | 1 | 9.1% | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

Cross-check against gates.language_text_readable (window / active): English but reader says unreadable 1 / 82; non-English but reader says readable 0 / 6

### 5.2 Contract type stated in the ad text

**window (n=198)**

| Category | Ads | Share | Unread | Blocked (any) | Board field says contract | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|
| B2B / contractor / freelance only | 63 | 31.8% | 0 | 0 | 1 | 20 | 43 | 0 |
| Employment only | 5 | 2.5% | 0 | 0 | 0 | 4 | 1 | 0 |
| Both | 4 | 2.0% | 0 | 0 | 0 | 1 | 3 | 0 |
| Nothing stated | 126 | 63.6% | 0 | 0 | 0 | 67 | 59 | 0 |
| No usable text (under 30 words) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |

**active (n=16250)**

| Category | Ads | Share | Unread | Blocked (any) | Board field says contract | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|
| B2B / contractor / freelance only | 1428 | 8.8% | 1213 | 478 | 70 | 20 | 44 | 1364 |
| Employment only | 680 | 4.2% | 652 | 348 | 3 | 4 | 1 | 675 |
| Both | 58 | 0.4% | 49 | 10 | 0 | 1 | 3 | 54 |
| Nothing stated | 13452 | 82.8% | 12727 | 6177 | 227 | 68 | 64 | 13320 |
| No usable text (under 30 words) | 632 | 3.9% | 632 | 571 | 1 | 0 | 0 | 632 |

**saved (n=3)**

| Category | Ads | Share | Unread | Blocked (any) | Board field says contract | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|
| B2B / contractor / freelance only | 1 | 33.3% | 0 | 0 | 1 | 0 | 1 | 0 |
| Employment only | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |
| Both | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |
| Nothing stated | 2 | 66.7% | 0 | 0 | 0 | 0 | 1 | 1 |
| No usable text (under 30 words) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |

**keep (n=4)**

| Category | Ads | Share | Unread | Blocked (any) | Board field says contract | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|
| B2B / contractor / freelance only | 2 | 50.0% | 0 | 0 | 0 | 0 | 0 | 2 |
| Employment only | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |
| Both | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |
| Nothing stated | 2 | 50.0% | 0 | 0 | 0 | 0 | 0 | 2 |
| No usable text (under 30 words) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |

**applied (n=11)**

| Category | Ads | Share | Unread | Blocked (any) | Board field says contract | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|
| B2B / contractor / freelance only | 0 | 0.0% | 0 | 0 | 0 | 0 | 0 | 0 |
| Employment only | 1 | 9.1% | 0 | 0 | 0 | 0 | 1 | 0 |
| Both | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |
| Nothing stated | 10 | 90.9% | 0 | 0 | 2 | 4 | 5 | 1 |
| No usable text (under 30 words) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 |

### 5.3a Location state (blocking.location_state, recomputed)

**window (n=198)**

| Category | Ads | Share | Differs from stored state | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Location state in | 170 | 85.9% | 0 | 80 | 90 | 0 |
| Location state outside | 0 | - | 0 | 0 | 0 | 0 |
| Location state unknown | 28 | 14.1% | 0 | 12 | 16 | 0 |
| No allowedLocations setting | 0 | - | 0 | 0 | 0 | 0 |

**active (n=16250)**

| Category | Ads | Share | Differs from stored state | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Location state in | 13579 | 83.6% | 0 | 81 | 94 | 13404 |
| Location state outside | 335 | 2.1% | 0 | 0 | 0 | 335 |
| Location state unknown | 2336 | 14.4% | 0 | 12 | 18 | 2306 |
| No allowedLocations setting | 0 | - | 0 | 0 | 0 | 0 |

**saved (n=3)**

| Category | Ads | Share | Differs from stored state | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Location state in | 3 | 100.0% | 0 | 0 | 2 | 1 |
| Location state outside | 0 | - | 0 | 0 | 0 | 0 |
| Location state unknown | 0 | - | 0 | 0 | 0 | 0 |
| No allowedLocations setting | 0 | - | 0 | 0 | 0 | 0 |

**keep (n=4)**

| Category | Ads | Share | Differs from stored state | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Location state in | 4 | 100.0% | 0 | 0 | 0 | 4 |
| Location state outside | 0 | - | 0 | 0 | 0 | 0 |
| Location state unknown | 0 | - | 0 | 0 | 0 | 0 |
| No allowedLocations setting | 0 | - | 0 | 0 | 0 | 0 |

**applied (n=11)**

| Category | Ads | Share | Differs from stored state | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Location state in | 10 | 90.9% | 0 | 4 | 5 | 1 |
| Location state outside | 0 | - | 0 | 0 | 0 | 0 |
| Location state unknown | 1 | 9.1% | 0 | 0 | 1 | 0 |
| No allowedLocations setting | 0 | - | 0 | 0 | 0 | 0 |

### 5.3b Unknown location by cause

**window (n=198)**

| Category | Ads | Share | Unread | Blocked (any) | Names a country restriction (cue + country) | ... none of them in allowedLocations | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| Bare "Remote" (no place stated) | 17 | 8.6% | 0 | 0 | 0 | 0 | 9 | 8 | 0 |
| Region only (EMEA, Europe, EU, Worldwide, ...) | 3 | 1.5% | 0 | 0 | 0 | 0 | 0 | 3 | 0 |
| Remote limited to a named country (does not say a hire may live in Serbia) | 4 | 2.0% | 0 | 0 | 0 | 0 | 1 | 3 | 0 |
| Unreadable or missing place (not remote, no country read) | 4 | 2.0% | 0 | 0 | 0 | 0 | 2 | 2 | 0 |

**active (n=16250)**

| Category | Ads | Share | Unread | Blocked (any) | Names a country restriction (cue + country) | ... none of them in allowedLocations | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| Bare "Remote" (no place stated) | 1000 | 6.2% | 960 | 73 | 0 | 0 | 9 | 8 | 983 |
| Region only (EMEA, Europe, EU, Worldwide, ...) | 300 | 1.8% | 283 | 107 | 144 | 7 | 0 | 5 | 295 |
| Remote limited to a named country (does not say a hire may live in Serbia) | 146 | 0.9% | 136 | 7 | 0 | 0 | 1 | 3 | 142 |
| Unreadable or missing place (not remote, no country read) | 890 | 5.5% | 867 | 610 | 0 | 0 | 2 | 2 | 886 |

**saved (n=3)**

| Category | Ads | Share | Unread | Blocked (any) | Names a country restriction (cue + country) | ... none of them in allowedLocations | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| Bare "Remote" (no place stated) | 0 | 0.0% | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Region only (EMEA, Europe, EU, Worldwide, ...) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Remote limited to a named country (does not say a hire may live in Serbia) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Unreadable or missing place (not remote, no country read) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

**keep (n=4)**

| Category | Ads | Share | Unread | Blocked (any) | Names a country restriction (cue + country) | ... none of them in allowedLocations | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| Bare "Remote" (no place stated) | 0 | 0.0% | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Region only (EMEA, Europe, EU, Worldwide, ...) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Remote limited to a named country (does not say a hire may live in Serbia) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Unreadable or missing place (not remote, no country read) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

**applied (n=11)**

| Category | Ads | Share | Unread | Blocked (any) | Names a country restriction (cue + country) | ... none of them in allowedLocations | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|---|---|---|
| Bare "Remote" (no place stated) | 0 | 0.0% | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Region only (EMEA, Europe, EU, Worldwide, ...) | 1 | 9.1% | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| Remote limited to a named country (does not say a hire may live in Serbia) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Unreadable or missing place (not remote, no country read) | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

### 5.4a Generic profile headings (Blocking third round, open item)

**window (n=198)**

| Category | Ads | Share | ... and names a language outside the declared list, not already Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Ad has a generic profile heading | 52 | 26.3% | 11 | 19 | 33 | 0 |

**active (n=16250)**

| Category | Ads | Share | ... and names a language outside the declared list, not already Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Ad has a generic profile heading | 3299 | 20.3% | 321 | 19 | 35 | 3245 |

**saved (n=3)**

| Category | Ads | Share | ... and names a language outside the declared list, not already Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Ad has a generic profile heading | 1 | 33.3% | 0 | 0 | 1 | 0 |

**keep (n=4)**

| Category | Ads | Share | ... and names a language outside the declared list, not already Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Ad has a generic profile heading | 2 | 50.0% | 0 | 0 | 0 | 2 |

**applied (n=11)**

| Category | Ads | Share | ... and names a language outside the declared list, not already Blocked by language | Match 90+ | Match 65-89 | Other bands |
|---|---|---|---|---|---|---|
| Ad has a generic profile heading | 2 | 18.2% | 0 | 2 | 0 | 0 |

4b. Copies of one posting (dedupe_jobs.posting_key) among the window: 0 of 198 window ads share their posting with another Active ad (0 other Active copies); copy groups in Active: 0

4b note: no copy group of one posting exists in the Active list by this key, so the nine hidden copies of the earlier measurement are not reproduced here.

### 5.5 After the build (2026-12-15)

The language and contract-wording readings moved into `python/job_scoring/ad_text_facts.py` (the app stamps them at scoring; this script imports them). No number of section 5 changes: the window still has 182 English, 13 other (fr / es / it / nl) and 3 unclassified of 198; with the profile languages (Serbian and English) the list switch would hide 13 of the 198 window ads, none looked wrongly detected on its ratios; 11 window ads have a generic heading and name a language outside the declared list.

Correction (2026-12-15, later): the language-name matcher read "Danske Bank" as Danish (a `\w*` stem). With whole language words only (`gates.LANGUAGES`), that ad no longer counts: the window figure of 5.4a is 10, not 11. The Active figure (321) was not re-measured and is an upper bound; no other number of section 5 uses the matcher.


# Holojob — Product Goal & Roadmap

**Date:** 2026-12-16
**Status:** Product direction. Not an implementation plan and not an authorization to build anything beyond section 3.
**Current focus:** Personal self-hosted instance on DS9, reachable from several devices.

## How to read this document

For current development decisions read **sections 1 to 7 only**. **Appendix A is the long-term vision and is not authorized for implementation.** Do not load this file by default; read it only when a task or an architectural decision touches product scope, ownership of data, accounts or sharing.

Implementation order, migration stages, gates and what is built live in the technical documents (section 6). Where this document and those disagree about implementation, the technical documents win. Decisions in this document are the owner's.

## 1. Product goal

Holojob helps people discover relevant jobs, understand how well they match job requirements, and manage their applications in one place. It reduces repetitive searching, unnecessary AI cost and the effort of deciding which jobs are worth applying for.

The immediate goal is a reliable personal application on the owner's DS9 server, usable from several devices. The long-term direction (Appendix A) is the same product as a public hosted application and as an independent self-hosted application, with a shared job catalog and reusable, candidate-independent job analysis next to private profiles, fit scores and application tracking.

No dates and no commercial commitments are implied.

## 2. Product principles

- Personal usefulness and reliability come before any public launch or scale.
- One codebase should in the long run serve hosted and self-hosted deployments; a self-hosted instance must not depend on DS9.
- Basic discovery, free scoring and application tracking should stay usable without registration in a future public product; registration adds persistence, richer information and cross-device access instead of locking basics.
- New paid AI operations require a configured, user-owned AI connection and respect the user's budget.
- Shared knowledge about a job is separate from private judgments about a candidate.
- Avoid duplicate jobs, duplicate paid analysis and unnecessary paid calls.
- **One authoritative store per piece of data.** A browser may cache; it is never a second master.
- Do not build speculative infrastructure because it may be needed later.

## 3. Current scope — personal self-hosted Holojob

### 3.1 Objective

The owner can sign in from different browsers and devices and continue working with the same data. There is no requirement for a public hosted application, open registration or anonymous traffic.

### 3.2 In scope

| Capability | Expected outcome |
|---|---|
| SQLite migration | Finish the staged migration with its verification and rollback gates. |
| Account and authentication | One account per instance (tables `accounts` and `sessions`); secure sign-in and sign-out; every private API route and operation requires authorization at the server boundary. |
| Server-side persistence (TD-02) | Authoritative personal data moves from browser storage to the server. |
| Existing data migration | Browser-held personal data is imported without loss or duplicates; an interrupted or repeated import is safe. |
| Cross-device access | The same account sees and updates the same data from different devices. |
| Existing workflows | Discovery, free scoring, AI scoring, applications, settings, schedules and current product rules keep working. |
| Backup and recovery | Verified recovery, including personal data and document references. |

Account rules for this phase:

- **One instance, one user, one account.** No `user_id` column is added to existing tables and no multi-tenant architecture is built now. That work belongs to the phase that enables more than one account per instance (Appendix A).
- Public registration is not offered, and the implementation must prevent creating additional unauthorized accounts. How the first account is provisioned is an implementation decision to settle before authentication is switched on.
- Access from another device assumes a secure network path to DS9 (transport security and how the instance is reached). The concrete solution is a separate technical decision; public internet exposure is not required by this goal.

### 3.3 Out of scope for now

- Public hosted product, open registration, guest mode.
- Multi-account instances and a full multi-user platform.
- A shared job catalog, shared AI analysis, DS9 sync API, cross-instance synchronization.
- Public discovery quotas and abuse management beyond what the personal instance needs.
- Subscriptions, payments, pricing, premium features.

### 3.4 Definition of success

- The owner creates the account and signs in on two different devices.
- Both devices show the same profile, jobs, scores, saved/rejected states, applications, notes, documents, search settings and other server-owned data. Changes appear after a normal refresh or fetch; real-time sync is not required.
- Existing browser-held records are imported without duplicates or loss; a repeated or interrupted import is safe.
- The server is authoritative afterwards; stale browser data cannot silently overwrite current server state.
- Signing out, or calling private APIs without authorization, exposes no personal data.
- **An automated test walks the API route table and fails if any private route is not adequately protected.**
- Discovery, scoring, application tracking and backup/restore keep working.
- No public or shared infrastructure and no additional paid AI processing is introduced to prepare for a future launch.

### 3.5 Required behaviour for this phase

| Scenario | Expected behaviour |
|---|---|
| Browser data on more than one device | Repeatable import without duplicates; conflicts detected and recoverable copies kept; newer server records never overwritten silently. |
| Interrupted migration | Server and browser data stay recoverable; the import can resume or be retried. Browser data is not removed until the import is verified. |
| Two devices edit the same record | Unrelated changes are not lost; competing edits of the same field have defined conflict handling. |
| Sign-out, expired session, direct API access | Private data and operations need valid authorization; no private browser cache is readable by another account after sign-out. |
| Job closed, archived or no longer discovered | Applications, notes and decisions are kept according to current product rules. |
| Profile change | Affected personal fit is recomputed or invalidated per existing rules; job-only analysis is not repeated needlessly. |
| Backup or restore | The database and the associated private files and configuration are restored consistently and verified. |

## 4. Data ownership and storage

SQLite on DS9 is the authoritative store for migrated structured data. Intentional file-backed or derived stores follow the SQLite migration plan; this document does not require moving every file into the database.

| Data | Target storage on the personal instance |
|---|---|
| Discovered jobs, job content, reusable job analysis | Server; per the SQLite migration plan. |
| Profile (with the CV text and the CV library) and the candidate intelligence | Server, SQLite (`candidate_docs`), one revision each and the intelligence tied to the profile revision it was built for; the JSON files under `data/profile` and `data/intelligence` are a derived projection for the readers that still read files. Built 2026-12-16 (TD-02), flag `candidate_data`. |
| Preferences, discovery settings, job state | Server, tied to the instance's account. |
| Fit, eligibility, recommendations, personalized AI results | Private, server-side. |
| Applications, notes, contacts, application history | Private, server-side. |
| CVs, cover letters, other documents | Server-managed files; ownership and references in the database (binary documents are not stored in the database). |
| AI credentials, provider settings, budgets, usage | Private, protected server-side records. |
| Jobs list filters and other interface preferences that carry the owner's choices | Server (`data/config/ui-prefs.json`, revision, compare-and-set). The browser's copy is a cache. |
| Session-only UI state (open tab, scroll, layout, the filter memory of one tab) | Browser, session storage; never a record of the owner's business. |

Rules:

- **Read cache allowed, writes server-only (owner decision 2026-12-16).** A browser may keep a disposable read cache of server data for speed, refreshed by revision (one per domain: job list, job state, applications, per-ad owner data); clearing it loses nothing. Every write goes to the server first; the browser keeps no local business write and no queue of unsent writes. A write the server did not take is shown as an error, the typed text stays in memory only, and the owner retries by hand (the retry first reads the server value). With the server unreachable the cached view is read-only. A browser may cache server data for speed; it must not become a second master. The profile and the intelligence follow this rule since 2026-12-16 (memory in the page, a cache written only after the server took a write, and none at all after the cleanup step). Existing browser data is not removed until migration is verified. Conflicting imports are handled explicitly, never silently.
- **Moving from browser storage to server storage is one-way.** After a successful, verified migration the database is the only master for that data. Export stays available; there is no return to the browser as master.
- Raw private data stays on the instance. Only the user's own AI provider receives the minimum needed, under the existing AI data rules.

## 5. Roadmap

Phases express relative priority, not deadlines.

| Phase | Objective | Status |
|---|---|---|
| 1 — Storage foundation | Finish the staged SQLite migration (stage numbering and gates in the migration plan) with verification and recovery, preserving behaviour. The Applications store cutover is **not** part of this phase's completion; it follows TD-02. | Current |
| 2 — Account, TD-02, cross-device | Remove the browser as second master (TD-02) with a one-time verified import, **then** cut over Applications and application settings, then account and authentication, and verify consistent use from several devices. Final cleanup (removing JSON paths) comes after the cutovers have run and been observed. | Current |
| 3 — Personal product quality | Stabilise and improve discovery, fit and scoring, applications, UX, performance and the independent self-hosted setup, driven by actual use. | Next, ongoing |
| 4 — Public product foundation | Hosted accounts, multi-user isolation, guest workflows, onboarding, privacy controls, public discovery safeguards. | Future, not authorized |
| 5 — Shared catalog and analysis reuse | Catalog growth across users, reusable candidate-independent analysis, private personalization. | Future, not authorized |
| 6 — Connected self-hosted mode | Opt-in catalog synchronization, offline fallback, reconciliation between instances and DS9. | Future, not authorized |

The exact order inside phases 1 and 2 is set by the technical roadmap and the migration plan, not by the phase numbers. Decisions in phase 2 should leave a reasonable path to later multi-user support without building tenants, synchronization or guest mode now.

### 5.1 Engineering guardrails

- Follow the SQLite migration plan and its parity, restore, cutover and performance checks.
- Preserve current scoring semantics, job states and discovery behaviour unless a product change is approved.
- **Preserve the current goal of one paid AI call per job for combined job reading and personalized fit scoring.** Do not change the order, number or cost of paid AI operations without the owner's approval. The current paid-call rules stay in force.
- No new browser/server dual-master state. Use verifiable, idempotent imports and scoped record updates.
- Authorization is enforced at the server boundary, not only in the UI. Secrets are kept out of logs and exports.
- Prefer the simplest implementation that serves the personal use case.

## 6. Relationship to other documents

| Document | Role |
|---|---|
| `docs/ROADMAP.md` | What is built and open; the only place that states status. This document does not replace it. |
| `docs/redesign/SQLITE_MIGRATION_PLAN.md` (section 9) and `docs/redesign/TECH_DEBT.md` (TD-02) | Implementation sequence and the browser-as-second-master problem. |
| `docs/redesign/DECISIONS.md` | Principles. Principle 15 (single user; server is master) stays and is consistent with this document. |
| `docs/GOALS.md`, `docs/VISION.md` | Personal goals and the evidence-based matching vision. This document adds the product-direction layer and does not restate them. |
| `docs/redesign/SHARED_JOB_DB_PLAN.md` | Draft plan for a shared catalog and multiple users; Appendix A points to it instead of repeating it. |
| `docs/redesign/BROWSER_STORAGE_POLICY.md` | Browser allowlist and policy. Its decision Q3 ("no application login") is **superseded for the personal instance** by the account and authentication decision in section 3.2. |

Documents changed by adopting this one: `docs/GOALS.md` (non-goals "multi-user accounts; multi-device later" becomes: one account, multi-device now; multi-user and public SaaS stay non-goals), `docs/redesign/BROWSER_STORAGE_POLICY.md` and `.claude/rules/request-guard.md` (the no-login decision is replaced for the personal instance once authentication is built).

## 7. Immediate next step

Continue the SQLite migration and TD-02, reconcile their dependencies (Applications after TD-02), and define the minimal account and authentication flow that lets the owner reach the same server-owned data from several devices. Validate migration and cross-device behaviour before expanding scope.

**The current milestone is a reliable personal Holojob on DS9. Everything below is the direction, not the product to build today.**

---

# Appendix A — Future, not authorized for implementation

Nothing here is approved. It exists so that current decisions do not close off the direction. Details of a shared catalog and multiple users are in `docs/redesign/SHARED_JOB_DB_PLAN.md`.

## A.1 Long-term data boundary

The only intended cross-user shared business data is public job information and candidate-independent analysis of it.

| Shared | Private to the user |
|---|---|
| Public job identity, source, canonical URL | Account and profile |
| Public job content and availability, subject to source rights | Search preferences and schedules |
| Extracted requirements, responsibilities, skills | Personalized fit, eligibility, recommendations |
| Explicit location, work mode, language requirements | Saved / Keep / Rejected states |
| Candidate-independent analysis and its version | Applications, notes, contacts, CVs, documents |
| Public job updates and source provenance | AI credentials, budgets, usage, personal AI outputs |

The catalog must not contain personal data submitted for fit evaluation. Source text and analysis are checked for accidentally included private information. A shared catalog gives no access to other users' applications or scores.

## A.2 Future user modes

| Capability | Hosted Guest | Registered (no AI) | Registered + AI | Self-hosted |
|---|---|---|---|---|
| Discovery and scraping | Yes | Yes | Yes | Yes |
| Free, non-AI scoring | Yes (see A.9) | Yes | Yes | Yes |
| Manual entry and job states | Yes | Yes | Yes | Yes |
| Applications, notes, contacts | Yes | Yes | Yes | Yes |
| Shared catalog | Yes | Yes | Yes | Optional connection |
| View existing shared job analysis | No | Yes | Yes | Local or optional connection |
| Richer filters from shared analysis | No | Where analysis exists | Yes | Where analysis exists |
| New paid AI job analysis | No | No | Yes | With configured AI |
| Personalized AI fit, AI eligibility | No | No | Yes | With configured AI |
| AI CV tailoring | No | No | Yes | With configured AI |
| Scheduled server-side discovery | No | Future account capability | Yes | Yes, locally |
| Authoritative personal storage | Browser | Server | Server | Own server |
| Cross-device access | No | Yes | Yes | Within own instance |

This is a capability boundary, not a pricing or entitlement plan.

## A.3 Guest, registered, registered + AI

- **Guest:** useful without an account: set search parameters and a basic profile, discover and scrape, get free scores, save/keep/reject/add jobs, manage applications and notes, import and export. Personal guest data stays browser-local (IndexedDB for records, localStorage for small UI preferences). Discovery runs on the server and eligible public discoveries feed the shared catalog; guest profiles and applications never become shared records. A guest must not meet an empty catalog. Browser storage can be cleared; the product must say so and offer export and migration to an account.
- **Guest to account is one-way:** an explicit, idempotent import; conflicts handled; after verification the server is the only master. Export stays available; there is no return to browser master.
- **Registered, no AI:** server persistence, cross-device access, existing shared job analyses and the filters they support, free scoring, discovery, tracking. No new AI processing and no new personalized AI fit. A shared analysis or another user's score is never shown as the current user's personalized fit.
- **Registered + AI (bring your own):** new job analysis when needed, personalized fit, AI eligibility and other supported workflows within the user's budget. Reuse a compatible shared analysis when one exists; otherwise analyse once and publish the validated, candidate-independent result where sharing is permitted; compute the user's own fit privately.

## A.4 Shared catalog

Discovery follows each user's own role, location and search preferences, so the catalog grows from real searches; the owner does not collect centrally. The long-term domain is IT/technology jobs. A user receives jobs relevant to their searches, not the whole catalog. Hosted users use the DS9 catalog directly; self-hosted instances keep their own database and may optionally connect, and stay fully usable without it.

## A.5 Two AI operations and the cost hypothesis

| Operation | Input | Output | Sharing |
|---|---|---|---|
| Job analysis | Job description and source metadata | Candidate-independent requirements | Reusable where permitted |
| Personalized AI fit | Job information or analysis, plus the candidate profile | Individual suitability | Private |

A valid shared analysis avoids repeating the first operation; it does not remove the candidate-specific fit. Free scoring stays non-AI and is never labelled AI fit.

**Savings are a hypothesis, not a fact.** A separate analysis step can add a paid call for the first user to analyse a job, and pays off only when the analysis is reused. Before any change to the pipeline, the quality and cost impact must be measured by benchmark against the current approach, and changes to paid operations need the owner's approval. Until then the current paid-call rules stay.

## A.6 Optional self-hosted synchronization flow

For an instance that explicitly enables shared connectivity: (1) pull relevant new and updated jobs and permitted analyses from DS9, bootstrapping on first sync and incrementally afterwards; (2) discover and scrape per local configuration; (3) deduplicate against the local database and the catalog by stable job identity, source aliases and content/version checks; (4) check for a compatible shared analysis, or one in progress elsewhere, before any paid analysis; (5) analyse if necessary under an analysis claim within the user's budget and validate the result; (6) push eligible new or updated public records and candidate-independent analyses to DS9, safe to repeat; (7) compute free scores and private fit locally; the profile and personal results never go to the catalog. A hosted deployment checks and writes the catalog directly. This describes data dependencies, not a mandated redesign of today's pipeline.

## A.7 Availability

DS9 is an optional enhancement for self-hosted instances, never a runtime dependency. If it is unreachable, discovery, scoring, tracking and locally configured AI continue; eligible unsent changes wait and retry. Duplicate paid analysis while disconnected is possible; coordination reduces it but cannot guarantee exactly-once external billing. If the hosted service is down, guests keep their browser-local data; hosted users depend on the service.

## A.8 Edge cases required before a public or shared launch

| Scenario | Expected behaviour or proposed rule |
|---|---|
| Guest registers or signs in to an existing account | Explicit, idempotent import; conflicts handled; server becomes the master. |
| Guest clears storage or switches browser | Local data may be lost; communicate it; support export and import. |
| Same job on several sources, or a repost | Reuse identity only on evidence; never collapse distinct vacancies or overwrite application history. |
| Job description changes | Invalidate shared analysis on meaningful change; tell metadata-only updates apart. |
| Analysis format, model or prompt changes | Track provenance and versions; reuse only compatible results; define the policy first. |
| Two users request the same analysis | Time-bounded claim; recheck the cache before a paid call; recover from abandoned claims. |
| Network fails after a provider processed a request | Reconcile where possible; no uncontrolled retries; accept possible duplicate billing. |
| No, invalid or exhausted AI credentials | Keep non-AI features and existing eligible results; never use another user's credentials. |
| Catalog unreachable | Connected self-hosted instances continue locally; queue and retry. |
| Shared analysis malformed, unsafe or incompatible | Reject or quarantine; validate content and provenance; treat scraped text as untrusted. |
| Manual entry contains private information | Default private; share only validated, eligible public content. |
| Job closes or a source requires removal | Update or withdraw shared content without destroying private application history. |
| Account deletion | Remove private data per a future retention policy; reusable public content is a separate matter. |
| Guest discovery abused | Bound scraping and server resources; source policies and fair use. |
| Source content cannot be redistributed | Do not store or expose it publicly without a basis; restrict the source or use links and metadata. |
| Self-hosted sharing disabled | No shared requests or uploads; everything works locally. |

## A.9 Open technical questions and risks (recorded, not solved now)

- **Guest free scoring.** Scoring today lives in Python, with a JavaScript twin for some rules. When a guest's profile and private data stay only in the browser, how free scoring runs (in the browser, or with the profile sent per request) is open and must be defined before guest mode.
- **Content rights.** Storing, sharing and redistributing job ads from external sources, LinkedIn above all, is a legal risk of a shared catalog and needs a decision before any sharing.
- **Secure access to DS9** from several devices (transport security, how the instance is reached) is a technical precondition of cross-device access, to be decided separately from this document.
- **Multi-account instances.** Adding `user_id` and isolation is deferred until more than one account per instance is enabled.

## A.10 Deferred decisions and non-goals

To be decided only when the relevant phase is reached: public hosting, scale, onboarding, account recovery, tenant isolation; guest and registered discovery limits, fair use, source policies; supported AI providers and credential handling beyond the personal need; catalog identity, analysis schema, version compatibility, sync API, conflict resolution, contribution validation; source permissions, privacy obligations, retention and redistribution; hosted offline access beyond guest-local tracking; monetization, subscriptions, pricing and premium packaging. No monetization model or launch date is approved, and none of these topics is prioritised over the owner's current workflow.

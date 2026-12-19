# Release tags (owner brief 2026-12-19)

Release tags were made until `release-20261201-single-path` and then lapsed, so the live commit was only inferred from the documents. From now on every deploy block creates a git tag **before** the build, on the commit that is built:

- Name: `release-YYYYMMDD-<short-name>` (the deploy date and a word or two for what it brings), for example `release-20261219-secrets-telegram`.
- Order in the block: merge (`--ff-only`), tag, build with `HOLOJOB_COMMIT`, stop, migrate, up, health check.
- The tag is made by the owner's deploy block, never by Code, and pushed by the owner with `main`.
- A second deploy on the same day takes another short name; a tag is never moved.
- A rollback goes back to the previous image tag (`localhost/holojob:rollback-...`); the git tags stay as the record of what was built.

The newest `release-*` tag is what was last built. Whether it is live is what `up` and the health check of that block said.

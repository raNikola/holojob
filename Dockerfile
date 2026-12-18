# Node line: 26 (ships node:sqlite for the SQLite plan, docs/redesign/SQLITE_MIGRATION_PLAN.md; fallback 24). The build stage, the runtime's NodeSource
# setup_26.x and the test image (CLAUDE.md) must name the same line; package.json engines is the floor (>=24).
# Stage 1: Build frontend (only what vite build reads: vite.config.js imports scripts/, src imports data/examples)
FROM node:26-bookworm AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY public ./public
COPY scripts ./scripts
COPY data/examples ./data/examples
COPY src ./src
# The commit the build is made from; the app links to the source of the running version (AGPL-3.0 section 13).
ARG HOLOJOB_COMMIT=unknown
ENV VITE_HOLOJOB_COMMIT=$HOLOJOB_COMMIT
RUN npm run build

# Stage 2: the JobDrop environment (the LinkedIn engine). Its own stage, so the layer depends on requirements-jobdrop.txt alone: a change to
# requirements.txt does not reinstall it and a change to it does not reinstall the main environment. JobDrop needs curl-cffi<0.8 and JobSpy
# needs >=0.16.2, so the two cannot share a virtualenv. The path is the same in this stage and in the runtime image (venv scripts hold it).
FROM python:3.12-slim-bookworm AS jobdrop
WORKDIR /app
COPY requirements-jobdrop.txt ./
RUN python -m venv .venv-jobdrop && .venv-jobdrop/bin/pip install --no-cache-dir -r requirements-jobdrop.txt

# Stage 2b: a fixed SQLite for the runtime's Python. Debian bookworm ships 3.40.1, which has the WAL-reset bug (https://sqlite.org/wal.html: SQLite 3.7.0 to 3.51.2, in WAL
# mode with two or more connections writing or checkpointing at once; fixed in 3.51.3 and the backports 3.50.7 and 3.44.6). Python's _sqlite3 links the system libsqlite3.so.0
# dynamically, so a newer library earlier on the loader path is what it really uses. Source: the autoconf tarball of sqlite.org (public domain), pinned by version AND SHA-256.
# Pinned release (owner, 2026-12-15, from sqlite.org/download.html, which lists only this one): sqlite-autoconf-3550000.tar.gz, SHA3-256 below. The URL is
# https://www.sqlite.org/<SQLITE_YEAR>/sqlite-autoconf-<SQLITE_NUM>.tar.gz; the year directory is NOT confirmed (no network here), so a wrong URL or a wrong hash fails the build in this
# stage (curl -f, then the checksum), before the deploy chain reaches `podman-compose stop`. If the year is wrong: pass SQLITE_YEAR=<year> to the build, or change the default.
FROM python:3.12-slim-bookworm AS sqlite
ARG SQLITE_VERSION=3.55.0
ARG SQLITE_NUM=3550000
ARG SQLITE_YEAR=2026
ARG SQLITE_HASH=21ba795069fe2197759d1622c281c299e1953c6640c327bc5604e2b0a8367a27
ARG SQLITE_HASH_KIND=sha3_256
RUN test -n "$SQLITE_HASH" || { echo "SQLITE_HASH is not set: copy the checksum of sqlite-autoconf-${SQLITE_NUM}.tar.gz from https://sqlite.org/download.html" >&2; exit 1; }
RUN apt-get update && apt-get install -y --no-install-recommends gcc make libc6-dev curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/sqlite.tar.gz "https://www.sqlite.org/${SQLITE_YEAR}/sqlite-autoconf-${SQLITE_NUM}.tar.gz" \
    && python3 -c "import hashlib, sys; got = hashlib.new('${SQLITE_HASH_KIND}', open('/tmp/sqlite.tar.gz', 'rb').read()).hexdigest(); print('${SQLITE_HASH_KIND}', got); sys.exit(0 if got == '${SQLITE_HASH}'.lower() else 1)" \
    && tar -xzf /tmp/sqlite.tar.gz -C /tmp \
    && cd /tmp/sqlite-autoconf-${SQLITE_NUM} \
    && CFLAGS="-O2 -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_RTREE -DSQLITE_ENABLE_COLUMN_METADATA -DSQLITE_ENABLE_DBSTAT_VTAB" ./configure --prefix=/opt/sqlite --disable-static \
    && make -j"$(nproc)" && make install
# the library really is the one asked for
RUN LD_LIBRARY_PATH=/opt/sqlite/lib python3 -c "import sqlite3, sys; sys.exit(0 if sqlite3.sqlite_version == '${SQLITE_VERSION}' else 1)"

# Stage 3: Runtime with Python + Node
FROM python:3.12-slim-bookworm
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    git curl ca-certificates \
    libxcb-shm0 libx11-xcb1 libxcb1 libx11-6 libxext6 libxrender1 \
    libxrandr2 libxcomposite1 libxcursor1 libxdamage1 libxi6 libxfixes3 \
    libgtk-3-0 libgdk-pixbuf-2.0-0 libpangocairo-1.0-0 libpango-1.0-0 \
    libcairo-gobject2 libcairo2 libatk1.0-0 libatk-bridge2.0-0 \
    libglib2.0-0 libdbus-1-3 libdbus-glib-1-2 libxt6 \
    libasound2 libfreetype6 libfontconfig1 \
    libnss3 libnspr4 libcups2 libdrm2 libgbm1 libxkbcommon0 \
    libatspi2.0-0 libxshmfence1 \
    && curl -fsSL https://deb.nodesource.com/setup_26.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Pinned like every other dependency (the app runs `claude -p`, python/llm/claude_code.py and python/job_scoring/llm_client.py).
RUN npm install -g @anthropic-ai/claude-code@2.1.352 && claude --version

# Dependencies first: this layer (pip + Playwright browsers) reruns only when requirements.txt
# or the setup script changes, not on a code edit.
COPY requirements.txt ./
COPY scripts/setup-job-discovery.sh ./scripts/
RUN HOLOJOB_SKIP_JOBDROP=1 bash scripts/setup-job-discovery.sh

# Read-only reference for Settings > System > Updates (the pinned versions it compares); the JobDrop environment itself comes from its stage below.
COPY requirements-jobdrop.txt ./

# The JobDrop environment comes from its own stage above (the setup script skips it here, so it is created exactly once). Holojob starts it as a
# subprocess (python/job_discovery/jobdrop_adapter.py); .venv-jobdrop is not on PATH.
COPY --from=jobdrop /app/.venv-jobdrop ./.venv-jobdrop

# The fixed SQLite (stage `sqlite`): first on the loader path, so Python's _sqlite3 binds to it instead of Debian's 3.40.1. Node uses its own bundled SQLite.
COPY --from=sqlite /opt/sqlite/lib /opt/sqlite/lib
ENV LD_LIBRARY_PATH=/opt/sqlite/lib

# Put the venv first so bare `python` (e.g. `podman exec holojob python ...`)
# sees the same dependencies as the app, which runs .venv/bin/python.
ENV PATH="/app/.venv/bin:${PATH}"

COPY python ./python
COPY db ./db
COPY scripts ./scripts
COPY companies ./companies
COPY data/examples ./data/examples
COPY --from=frontend /app/dist ./dist
COPY src ./src

# A bad build can never deploy silently: the Python AND the Node of this image must have a SQLite without the WAL-reset bug (the same numeric rule as the app's own check,
# python/storage/sqlite_guard.py and scripts/db/sqlite-guard.js, backport lines included).
RUN python -c "import importlib.util as u, sqlite3, sys; s = u.spec_from_file_location('g', '/app/python/storage/sqlite_guard.py'); m = u.module_from_spec(s); s.loader.exec_module(m); print('python SQLite', sqlite3.sqlite_version); sys.exit(1 if m.is_affected(sqlite3.sqlite_version) else 0)" \
    && node --input-type=module -e "import { isAffected } from '/app/scripts/db/sqlite-guard.js'; import { DatabaseSync } from 'node:sqlite'; const v = new DatabaseSync(':memory:').prepare('select sqlite_version() v').get().v; console.log('node SQLite', v); process.exit(isAffected(v) ? 1 : 0)"

RUN mkdir -p data/profile data/intelligence data/jobs data/resumes data/outreach data/cache data/analytics data/audits data/interviews

ENV PORT=5173
ENV CLAUDE_AUTO_LOGIN=0
EXPOSE 5173
VOLUME ["/app/data"]

CMD ["npm", "run", "start:server"]

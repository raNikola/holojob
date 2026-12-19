# Owner commands, 2026-12-19

## Deploy
The first part moves the six untracked raw result files aside (they are identical to the committed ones, and would otherwise block the merge).

```fish
git -C /mnt/storage/apps/holojob ls-files --error-unmatch docs/redesign/storage-baseline-raw/node-2026-12-18-stage7.json &>/dev/null; or mv /mnt/storage/apps/holojob/docs/redesign/storage-baseline-raw/*-2026-12-18-*.json (mktemp -d); and git -C /mnt/storage/apps/holojob merge --ff-only feature/notifications-telegram; and begin; podman image exists localhost/holojob:rollback-20261219; or podman tag localhost/holojob:latest localhost/holojob:rollback-20261219; end; and env HOLOJOB_COMMIT=(git -C /mnt/storage/apps/holojob rev-parse HEAD) podman-compose -f /mnt/storage/apps/holojob/docker-compose.yml build; and podman-compose -f /mnt/storage/apps/holojob/docker-compose.yml stop; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/migrate_sqlite.py; and podman-compose -f /mnt/storage/apps/holojob/docker-compose.yml up -d --force-recreate --no-build; and curl -fsS --retry 15 --retry-delay 2 --retry-all-errors -H 'Host: localhost:3073' http://127.0.0.1:3073/api/auth/status
```

## Rollback

```fish
podman tag localhost/holojob:rollback-20261219 localhost/holojob:latest; and podman-compose -f /mnt/storage/apps/holojob/docker-compose.yml up -d --force-recreate --no-build
```

## TD-18 measurement (after the merge)
Pass: the last lines say `Result: every criterion passed`.

```fish
mkdir -p /mnt/storage/apps/holojob/logs; and podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work:ro -v /mnt/storage/apps/holojob/data:/work/data:ro -w /work docker.io/library/node:26-bookworm node --expose-gc --max-old-space-size=12000 scripts/measure-storage-baseline.js > /mnt/storage/apps/holojob/logs/node-after-td18.json; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/measure_storage_baseline.py --root /mnt/storage/apps/holojob > /mnt/storage/apps/holojob/logs/python-after-td18.json; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/verify_sqlite.py --data-dir /mnt/storage/apps/holojob/data --database-only --json > /mnt/storage/apps/holojob/logs/verify-after-td18.json; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/compare_storage_baseline.py --before-node /mnt/storage/apps/holojob/docs/redesign/storage-baseline-raw/node-2026-12-18-stage7.json --before-python /mnt/storage/apps/holojob/docs/redesign/storage-baseline-raw/python-2026-12-18-stage7.json --after-node /mnt/storage/apps/holojob/logs/node-after-td18.json --after-python /mnt/storage/apps/holojob/logs/python-after-td18.json --verify /mnt/storage/apps/holojob/logs/verify-after-td18.json
```

## TD-17 measurement (after the merge)
Old tree: commit `bae298c`, so the run shows that no change of TD-18, TD-11, TD-10, TD-17 or the notifications alters a score. Pass: `differing rows: 0` and `digests equal: True`; the two pass times are the result. The private copy (under `logs/`) is removed at the end, also after a failure.

```fish
mkdir -p /mnt/storage/apps/holojob/logs; and set -l old (mktemp -d -p /mnt/storage/apps/holojob/logs); and set -l snap (mktemp -d -p /mnt/storage/apps/holojob/logs); and git -C /mnt/storage/apps/holojob archive bae298c python src db | tar -x -C $old; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/measure_scoring_pass.py snapshot $snap; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/measure_scoring_pass.py run before --python-src $old/python --data-snapshot $snap; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/measure_scoring_pass.py run after --data-snapshot $snap; and env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data /mnt/storage/apps/holojob/.venv/bin/python /mnt/storage/apps/holojob/scripts/measure_scoring_pass.py compare /mnt/storage/apps/holojob/logs/sp-before.json /mnt/storage/apps/holojob/logs/sp-after.json; rm -rf $old $snap
```

## Telegram, after the deploy
1. In Telegram, message @BotFather, send `/newbot`, keep the token.
2. Open your new bot and press Start. Then open `https://api.telegram.org/bot<token>/getUpdates` in your browser and take `message.chat.id`.
3. Holojob, Settings, Privacy and security, Secrets and keys: Telegram, Set up; enter both.
4. Settings, Notifications: Send test. The message "Holojob: test message." arrives and the list shows Sent.
5. Add a notification (or "Create notification" on the Jobs filters), "When a run finishes"; run "Recalculate scores". Within a minute a message with counts arrives (the first one counts every current match as new, so the number can be large); a second run with nothing new shows "Not sent: nothing new".

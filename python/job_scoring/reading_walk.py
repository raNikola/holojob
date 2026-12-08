"""Reading goes down the rank (owner spec 2026-12-08, replaces the 600-slot reading ceiling).

The ads come in rank order (the job-ops score). Walking down, an ad that needs a paid call gets it, and every ad is then counted if it belongs in the main
list. The walk ends when the target number of counted ads is reached, when the list ends, or when the per-run safety cap or the run's ads limit stops it.
An ad that already holds its answers costs nothing and is counted where it stands, so a later run starts from what is there. No model call here.
"""

from __future__ import annotations

SAFETY_CAP, ADS_LIMIT = "safety_cap", "ads_limit"


def walk(queue: list, *, needs_call, run_batch, counts, target: int | None = None, cap: int | None = None, ads_left: int | None = None,
         is_counted_ad=lambda item: False, batch_size: int = 8) -> dict:
    """{"found", "sent", "stopped", "waiting"}.

    `needs_call(item)`: a paid call would be made for it. `run_batch(items)` makes them and returns False when nothing more may be sent (a limit, a
    refusal). `counts(item)`: it belongs in the main list, asked only after its calls. `target` None: no target (the protected ads, all of them).
    `cap` bounds the ads sent in this walk; `ads_left` is the run's own ads limit, which an ad the run already counted (`is_counted_ad`) does not use."""
    found = sent = used = position = 0
    stopped = None
    while position < len(queue) and (target is None or found < target):
        seen, batch = [], []
        # never more calls in flight than ads still wanted, so the walk does not buy past its target
        room = batch_size if target is None else max(1, min(batch_size, target - found))
        while position < len(queue) and len(batch) < room and (target is None or found + len(batch) < target):
            item = queue[position]
            if needs_call(item):
                new_ad = not is_counted_ad(item)
                if cap is not None and sent >= cap:
                    stopped = SAFETY_CAP
                    break
                if ads_left is not None and new_ad and used >= ads_left:
                    stopped = ADS_LIMIT
                    break
                sent += 1
                used += new_ad
                batch.append(item)
            elif not batch:
                found += bool(counts(item))
                position += 1
                if target is not None and found >= target:
                    break
                continue
            seen.append(item)
            position += 1
        go_on = run_batch(batch) is not False if batch else True
        found += sum(bool(counts(item)) for item in seen)
        if stopped or not go_on:
            break
    waiting = sum(bool(needs_call(item)) for item in queue[position:])
    if target is not None:
        waiting = min(waiting, max(0, target - found))
    return {"found": found, "sent": sent, "stopped": stopped, "waiting": waiting}

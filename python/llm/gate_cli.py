"""The commands the Node side runs through scripts/ai-gate.js (`ai_gate.py <command>`); `gate` is the ai_gate module."""

from __future__ import annotations

import json
import sys


def run(gate, argv: list[str]) -> int:
    """`reserve`, `finish`, `cache-hit`, `usage`, `refuse`, `settings-put`, `pricing-put`, `selection-get`, `selection-put`: JSON on stdin, one JSON object on stdout."""
    command = argv[0] if argv else ""
    raw = sys.stdin.read() if command != "usage" else ""
    args = json.loads(raw) if raw.strip() else {}
    if command == "reserve":
        try:
            ticket = gate.reserve(args.get("provider") or "", args.get("model"), int(args.get("promptChars") or 0),
                                  base_url=args.get("baseUrl"), feature=args.get("feature"), job_id=args.get("jobId"),
                                  trigger=args.get("trigger"), output_tokens=args.get("outputTokens"),
                                  service_tier=args.get("serviceTier"))
        except gate.AiRefused as exc:
            print(json.dumps({"allowed": False, "reason": exc.reason, "id": exc.row.get("id")}))
            return 0
        print(json.dumps({"allowed": True, "id": ticket.id, "class": ticket.row["class"]}))
        return 0
    if command == "finish":
        # The CLI is a new process per step, so the reserved row is read back from the ledger.
        row = next((r for r in gate.read_ledger() if r.get("type") == "call" and r.get("id") == args.get("id")
                    and r.get("decision") == "allowed"), None)
        if row is None:
            print(json.dumps({"ok": False, "error": "unknown call id"}))
            return 1
        if any(r.get("type") == "result" and r.get("id") == row["id"] for r in gate.read_ledger()):
            print(json.dumps({"ok": False, "error": "call already finished"}))
            return 1
        price = gate.classify(row["provider"], row.get("model"), args.get("baseUrl"), tier=row.get("serviceTierRequested"))
        if price["class"] != row.get("class"):
            price = {**price, "priceKnown": False}
        gate.Ticket(row, price, gate._repricer(row, args.get("baseUrl"), price)).finish(
            bool(args.get("ok")), input_tokens=args.get("inputTokens"), output_tokens=args.get("outputTokens"),
            error=args.get("error"), cached_input_tokens=args.get("cachedInputTokens"),
            http_statuses=args.get("httpStatuses"), http_errors=args.get("httpErrors"),
            service_tier_actual=args.get("serviceTierActual"), flex_unavailable=args.get("flexUnavailable") is True)
        print(json.dumps({"ok": True}))
        return 0
    if command == "cache-hit":
        gate.record_cache_hit(args.get("provider") or "", args.get("model"), feature=args.get("feature"),
                              job_id=args.get("jobId"))
        print(json.dumps({"ok": True}))
        return 0
    if command == "usage":
        print(json.dumps(gate.usage_summary()))
        return 0
    if command == "refuse":
        # A call the app stopped itself (redaction failed): recorded as a refusal, no budget involved.
        gate.refuse(args.get("provider") or "", args.get("model"), args.get("reason") or "refused before the call",
                    base_url=args.get("baseUrl"), feature=args.get("feature"), job_id=args.get("jobId"))
        print(json.dumps({"ok": True}))
        return 0
    if command == "selection-get":
        import ai_selection
        print(json.dumps(ai_selection.get()))
        return 0
    if command == "selection-put":
        import ai_selection
        print(json.dumps(ai_selection.save(args.get("settings"), confirm=args.get("confirm") is True)))
        return 0
    if command == "settings-put":
        print(json.dumps(gate.save_settings(args.get("settings"), confirm=args.get("confirm") is True)))
        return 0
    if command == "pricing-put":
        print(json.dumps(gate.save_pricing_overrides(args.get("entries"), confirm=args.get("confirm") is True)))
        return 0
    print("usage: ai_gate.py reserve|finish|cache-hit|usage|refuse|settings-put|pricing-put|selection-get|selection-put  (JSON on stdin)", file=sys.stderr)
    return 2

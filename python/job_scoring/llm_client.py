"""LLM access for job-fact extraction.

Extraction asks one question -- "give me this JSON about this ad" -- and the
provider answering it is a configuration choice. Everything except the Claude
Code CLI speaks the OpenAI chat-completions shape, so a provider is a table
row (address, key variable, default model, how it enforces JSON) rather than
a code path.

Choosing one: Settings > AI Provider. The choice is stored once, in data/config/ai-settings.json, and the
browser path reads the same file (llm/ai_selection.py). Nothing else picks a provider: no environment key, no
HOLOJOB_LLM_PROVIDER, no CLI fallback. With no usable selection a call refuses. Every provider reads three
optional overrides, so a new endpoint needs no code:

    <PROVIDER>_API_KEY     <PROVIDER>_MODEL     <PROVIDER>_BASE_URL

Keys: the selected provider's key and pinned base URL come from the server secret store (data/secrets/, read-only
here, llm/secret_store.py; set in Settings > Privacy). Only when the store has no key for that provider does the
environment variable (OPENAI_API_KEY, ...) apply. A key is never an argument, never copied into os.environ, never
logged, never in an error or ledger row (exact-value masking), and never written to the jobs file.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass, replace
from pathlib import Path

_LLM_DIR = str(Path(__file__).resolve().parents[1] / "llm")
if _LLM_DIR not in sys.path:
    sys.path.insert(0, _LLM_DIR)
import ai_gate  # noqa: E402  the AI budget gate; every call below goes through it
import ai_selection  # noqa: E402  the one provider selection, shared with the Node path
import claude_code  # noqa: E402
import secret_store  # noqa: E402  read-only view of data/secrets/ (the Node store is the only writer)
from secret_store import Credential  # noqa: E402

log = logging.getLogger("llm_client")


class _MaskFilter(logging.Filter):
    """A resolved key never reaches a log line, whatever text a caller formats into it."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg, record.args = secret_store.mask(record.getMessage()), ()
        return True


log.addFilter(_MaskFilter())

CLI_MODEL = "haiku"
CLI_TIMEOUT = 240

HTTP_TIMEOUT = 90
HTTP_RETRIES = 3

# Sampling settings sent to OpenAI (ENGINE_CONTRACT.md section 6: "deterministic
# settings where the provider allows"). OpenAI's determinism is best effort, not
# a guarantee: the same seed and temperature 0 make repeated answers far more
# alike, but a backend change can still alter one. So this narrows the drift the
# stability test measures (match_engine/stability.py); it does not remove it,
# and nothing may depend on two answers being byte-identical.
DETERMINISTIC = {"temperature": 0, "seed": 20261025}
DETERMINISTIC_PROVIDERS = {"openai"}
# (provider, model, setting) a 400 has shown the model rejects, e.g. reasoning
# models that take no temperature; later calls leave it out.
_REJECTED: set[tuple[str, str, str]] = set()

_FENCE_RE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.I)


class LlmUnavailable(RuntimeError):
    """The provider could not be reached, timed out, or is not configured."""


class LlmRefused(RuntimeError):
    """The provider answered, but not with something usable."""


class GuardrailRefused(LlmUnavailable):
    """The AI budget gate refused the call before it was made (ai_gate.py). Recorded; never retry it.

    A subclass of LlmUnavailable, so a caller that only knows "no answer" still
    degrades instead of crashing; batch callers catch it first and stop sending.
    """

    def __init__(self, reason: str):
        super().__init__(f"AI call refused: {reason}")
        self.reason = reason


class CredentialRefused(LlmUnavailable):
    """The selected provider has no usable key, or the secret store file cannot be trusted. Nothing is sent."""


@dataclass(frozen=True)
class Provider:
    name: str
    base_url: str
    key_env: str
    default_model: str
    # "schema" enforces our JSON schema, "object" only guarantees valid JSON,
    # "none" leaves it to the prompt. _loose_json and _coerce cover all three.
    json_mode: str


# Model names last checked 2026-10-22 against each provider's own docs (OpenAI
# also against its models API). Compare against that date at the next check.
# Defaults, not promises: model names move. Override with <PROVIDER>_MODEL.
PROVIDERS: dict[str, Provider] = {
    "openai": Provider(
        name="openai",
        base_url="https://api.openai.com/v1",
        key_env="OPENAI_API_KEY",
        default_model="gpt-6-luna",
        json_mode="schema",
    ),
    "deepseek": Provider(
        name="deepseek",
        base_url="https://api.deepseek.com/v1",
        key_env="DEEPSEEK_API_KEY",
        default_model="deepseek-flash",
        json_mode="object",
    ),
    "openrouter": Provider(
        name="openrouter",
        base_url="https://openrouter.ai/api/v1",
        key_env="OPENROUTER_API_KEY",
        default_model="qwen/qwen-2.5-72b-instruct",
        json_mode="object",
    ),
    "groq": Provider(
        name="groq",
        base_url="https://api.groq.com/openai/v1",
        key_env="GROQ_API_KEY",
        default_model="openai/gpt-oss-120b",
        json_mode="object",
    ),
    "ollama": Provider(
        name="ollama",
        base_url="http://localhost:11434/v1",
        key_env="OLLAMA_API_KEY",  # unused by Ollama; kept for uniformity
        default_model="qwen2.5:7b",
        json_mode="object",
    ),
    # Point this one anywhere with LLM_BASE_URL / LLM_API_KEY / LLM_MODEL.
    "custom": Provider(
        name="custom",
        base_url="",
        key_env="LLM_API_KEY",
        default_model="",
        json_mode="object",
    ),
}

# Fit judgement weighs an ad against a candidate, which is harder than reading
# facts out of an ad, so it gets a stronger model where the provider has one.
# Override with <PROVIDER>_JUDGE_MODEL; providers not listed use their _MODEL.
JUDGE_MODELS = {
    "claude-code": "sonnet",
    "openai": "gpt-6.1-sol",
    "deepseek": "deepseek-v4-pro",
}

KEYLESS = {"ollama", "claude-code"}

def _env(provider: str, suffix: str) -> str | None:
    return os.environ.get(f"{provider.upper().replace('-', '_')}_{suffix}")


def resolve(name: str) -> Provider:
    base = PROVIDERS.get(name)
    if base is None:
        raise LlmUnavailable(
            f"unknown provider {name!r}; known: {', '.join(sorted(PROVIDERS))}, claude-code"
        )
    prefix = "LLM" if name == "custom" else name
    return Provider(
        name=base.name,
        base_url=(_env(prefix, "BASE_URL") or base.base_url).rstrip("/"),
        key_env=base.key_env,
        default_model=_env(prefix, "MODEL") or base.default_model,
        json_mode=base.json_mode,
    )


def credential_for(provider: Provider) -> Credential | None:
    """The key for the selected provider and nothing else: the store first, then that provider's own variable.

    A store file that cannot be trusted refuses; the variable is no fallback for that. No key at all refuses too,
    and no other provider is tried. Ollama and the CLI need none.
    """
    if provider.name in KEYLESS:
        return None
    try:
        found = secret_store.get_credential(provider.name)
    except secret_store.SecretStoreError as exc:
        raise CredentialRefused(str(exc)) from None
    if found:
        return found
    value = (os.environ.get(provider.key_env) or "").strip()
    if value:
        secret_store.register(value)
        return Credential(api_key=value, base_url=None, source="env")
    raise CredentialRefused(
        f"No API key for {provider.name}: set it in Settings > Privacy (or {provider.key_env} in .env). Nothing was sent."
    )


def resolve_call(name: str) -> tuple[Provider, Credential | None]:
    """The provider and its credential for one call. A stored key goes only to its pinned base URL, else to the
    provider's own address; the *_BASE_URL variable moves a key from .env, never one from the store."""
    provider = resolve(name)
    credential = credential_for(provider)
    if credential is not None and credential.source == "store":
        provider = replace(provider, base_url=(credential.base_url or PROVIDERS[name].base_url).rstrip("/"))
    return provider, credential


# Providers this module can run. The selection may name others (claude, gemini, mock are browser / Node only);
# those are refused here, never swapped for one that works.
RUNNABLE = set(PROVIDERS) | {"claude-code"}


class NoProviderSelected(LlmUnavailable):
    """Nothing is selected, the selection is unusable, or this path cannot run the selected provider."""


def active_provider() -> str:
    """The provider the owner selected in Settings (data/config/ai-settings.json); the same file the browser path reads.

    No environment key, no HOLOJOB_LLM_PROVIDER and no claude-code fallback picks one. When there is no usable
    selection, or this pipeline cannot run the selected provider, the refusal is logged and written to the ledger
    and NoProviderSelected is raised.
    """
    try:
        selected = ai_selection.require()
    except ai_selection.SelectionError as exc:
        _refuse_selection("", None, str(exc))
    name = selected["provider"]
    if name not in RUNNABLE:
        _refuse_selection(name, selected["model"],
                          f"{name} is selected but the Python pipeline cannot run it; select another provider in Settings. "
                          "Nothing was sent.")
    return name


def peek_provider() -> str:
    """The selected provider, or "" when there is none. Never raises, logs or records: for work that makes no call
    (a local re-score re-applies cached judgements keyed by provider)."""
    try:
        return ai_selection.require()["provider"]
    except ai_selection.SelectionError:
        return ""


def _refuse_selection(provider: str, model: str | None, reason: str):
    log.error("AI call refused: %s", reason)
    try:
        ai_gate.refuse(provider, model, reason)
    except OSError as exc:  # the ledger is unwritable; the refusal still stands
        log.error("could not record the refusal: %s", exc)
    raise NoProviderSelected(reason)


def judge_model(provider: str) -> str | None:
    """The model used for fit judgement; None means the provider default."""
    name = provider.lower()
    if name in ("claude", "cli"):
        name = "claude-code"
    prefix = "LLM" if name == "custom" else name
    return _env(prefix, "JUDGE_MODEL") or JUDGE_MODELS.get(name)


def describe_available() -> list[str]:
    """Which providers are configured right now -- for diagnostics only."""
    ready = []
    for name, provider in PROVIDERS.items():
        if name in KEYLESS or os.environ.get(provider.key_env):
            if name == "custom" and not _env("LLM", "BASE_URL"):
                continue
            ready.append(name)
    return ready + ["claude-code"]


# --- claude-code CLI -------------------------------------------------------


def _cli_json(prompt: str, model: str, usage: dict | None = None) -> dict:
    args = ["claude", "-p", "--output-format", "json", "--tools", ""]
    if model:
        args += ["--model", model]

    try:
        proc = subprocess.run(
            args, input=prompt, capture_output=True, text=True, timeout=CLI_TIMEOUT
        )
    except FileNotFoundError as exc:
        raise LlmUnavailable("claude CLI not found in PATH") from exc
    except subprocess.TimeoutExpired as exc:
        raise LlmUnavailable(f"claude CLI timed out after {CLI_TIMEOUT}s") from exc

    if not proc.stdout.strip():
        raise LlmUnavailable(proc.stderr.strip()[:300] or "claude CLI returned nothing")

    try:
        payload = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise LlmUnavailable(f"unparseable CLI output: {proc.stdout[:200]}") from exc

    if usage is not None:
        usage.update(claude_code.usage_of(payload))
    if payload.get("is_error"):
        raise LlmRefused(
            payload.get("result") or "claude CLI error -- run `claude` and /login once"
        )

    return _loose_json(payload.get("result") or "")



def _loose_json(text: str) -> dict:
    """Recover one JSON object from a reply that may be fenced or prefaced."""
    text = _FENCE_RE.sub("", text.strip())
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            pass
    raise LlmRefused(f"no JSON object in reply: {text[:200]}")


# --- OpenAI-compatible HTTP ------------------------------------------------


def _rejected_setting(error_text: str, body: dict) -> str | None:
    """The DETERMINISTIC setting a 400 names, when the body carries it."""
    try:
        error = json.loads(error_text).get("error") or {}
    except (json.JSONDecodeError, AttributeError):
        error = {}
    named = f"{error.get('param') or ''} {error.get('message') or ''}".lower()
    return next((k for k in DETERMINISTIC if k in body and k in named), None)


class FlexUnavailable(LlmUnavailable):
    """Flex processing had no capacity (HTTP 429 / 503). Never retried and never moved to standard: changing the tier
    is the owner's choice (Settings > AI Provider)."""


def _error_detail(response) -> str:
    """What the provider said about a rejected request: its error message and code, secrets and personal data removed,
    one line, at most 200 characters. For the log and the ledger; never the request."""
    try:
        err = response.json().get("error")
    except (ValueError, AttributeError):
        err = None
    if isinstance(err, dict):
        text = " ".join(str(err[k]) for k in ("message", "code") if err.get(k))
    else:
        text = str(err) if err else str(getattr(response, "text", ""))[:300]
    # A provider may echo part of the key it was sent ("sk-proj-****abcd"): none of it is kept.
    text = re.sub(r"sk-[\w*.\-]+", "[key]", secret_store.mask(text))
    return claude_code.safe_error(text)


def reasoning_options(model: str | None) -> dict:
    """What a reasoning model (gpt-6-luna, ...) is sent in place of temperature and seed: reasoning_effort and
    max_completion_tokens, from the stored selection (reasoningEffort, maxTokens), never below the floor in
    ai_selection. {} for a model that is not a reasoning model."""
    if not ai_selection.is_reasoning_model(model):
        return {}
    try:
        selection = ai_selection.read()["selection"] or {}
    except (KeyError, TypeError):
        selection = {}
    tokens = selection.get("maxTokens")
    tokens = tokens if isinstance(tokens, int) and not isinstance(tokens, bool) else 0
    return {
        "reasoning_effort": selection.get("reasoningEffort") or ai_selection.DEFAULTS["reasoningEffort"],
        "max_completion_tokens": max(tokens, ai_selection.REASONING_MIN_COMPLETION_TOKENS),
    }


def service_tier_for(provider_name: str, explicit: str | None = None) -> str | None:
    """The tier to request: the caller's, else the stored selection's serviceTier (standard when unset). Only OpenAI
    has tiers; every other provider gets None."""
    if provider_name != "openai":
        return None
    if explicit:
        return explicit
    try:
        return ai_selection.read()["selection"].get("serviceTier") or ai_gate.DEFAULT_TIER
    except (AttributeError, KeyError, TypeError):
        return ai_gate.DEFAULT_TIER


def _http_json(provider: Provider, prompt: str, schema: dict | None, model: str,
               usage: dict | None = None, credential: Credential | None = None,
               service_tier: str | None = None, *, system: str | None = None, raw: bool = False) -> dict:
    """One chat completion. Default: one user message, a JSON response_format where the provider has one, the reply parsed
    as JSON. `system` adds a system message before it; `raw` returns {"text": reply} unparsed and sends a response_format
    only when `schema` is given (complete_chat, for evaluation adapters whose original prompt asks for plain text)."""
    import requests

    if not provider.base_url:
        raise LlmUnavailable(
            f"{provider.name}: no base URL -- set {provider.name.upper()}_BASE_URL"
        )

    key = credential.api_key if credential else None
    safe = secret_store.mask

    messages = ([{"role": "system", "content": system}] if system is not None else []) + [{"role": "user", "content": prompt}]
    body: dict = {"model": model, "messages": messages}
    if schema and provider.json_mode == "schema":
        body["response_format"] = {"type": "json_schema", "json_schema": schema}
    elif provider.json_mode in ("schema", "object") and not raw:
        body["response_format"] = {"type": "json_object"}
    if provider.name == "openai" and service_tier:
        if ai_gate.api_tier(service_tier) is None:
            raise LlmRefused(f"unknown service tier {service_tier!r}")
        body["service_tier"] = ai_gate.api_tier(service_tier)
    reasoning = reasoning_options(model) if provider.name == "openai" else {}
    body.update(reasoning)
    if provider.name in DETERMINISTIC_PROVIDERS and not reasoning:
        # Not for a reasoning model: it takes no temperature or seed, so a request that carries them is a 400.
        body.update({k: v for k, v in DETERMINISTIC.items() if (provider.name, model, k) not in _REJECTED})

    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"

    url = f"{provider.base_url}/chat/completions"
    last_error = ""

    # A rejected DETERMINISTIC setting is asked again without it; that is not
    # one of the HTTP_RETRIES, which are for transient failures.
    attempt = 0
    while attempt < HTTP_RETRIES:
        if usage is not None:
            usage["attempts"] = usage.get("attempts", 0) + 1
        try:
            response = requests.post(
                url, headers=headers, json=body, timeout=HTTP_TIMEOUT
            )
        except requests.RequestException as exc:
            last_error = safe(str(exc))[:200]
            if usage is not None:
                usage.setdefault("http_statuses", []).append("connection error")
            attempt += 1
            time.sleep(2.0 * attempt)
            continue

        detail = ""
        if usage is not None:
            usage.setdefault("http_statuses", []).append(response.status_code)
            if not response.ok:
                detail = _error_detail(response)
                usage.setdefault("http_errors", []).append({"status": response.status_code, "message": detail})
        if response.status_code in (401, 403):
            raise LlmUnavailable(f"{provider.name} rejected the key ({response.status_code})"
                                 + (f": {detail}" if detail else ""))
        if response.status_code == 400 and (rejected := _rejected_setting(response.text, body)):
            # The model takes no such setting: ask again without it, and remember.
            _REJECTED.add((provider.name, model, rejected))
            body.pop(rejected)
            continue
        if response.status_code == 400:
            # A body the endpoint will not accept is our bug, not a blip.
            raise LlmRefused(f"{provider.name} rejected the request (400)" + (f": {detail or _error_detail(response)}"))
        if service_tier == "flex" and response.status_code in (429, 503):
            if usage is not None:
                usage["flex_unavailable"] = True
            raise FlexUnavailable(
                f"{provider.name} flex processing is unavailable right now (HTTP {response.status_code}, no charge). "
                "Not retried and not switched to standard; choose the standard tier in Settings to continue.")
        if response.status_code in (408, 429, 500, 502, 503, 529):
            last_error = f"HTTP {response.status_code}" + (f": {detail}" if detail else "")
            attempt += 1
            time.sleep(2.0 * attempt)
            continue
        if not response.ok:
            raise LlmUnavailable(f"{provider.name} HTTP {response.status_code}: {detail or _error_detail(response)}")

        data = response.json()
        if usage is not None:
            counted = data.get("usage") or {}
            if isinstance(counted.get("prompt_tokens"), int) and isinstance(counted.get("completion_tokens"), int):
                usage.update(input_tokens=counted["prompt_tokens"], output_tokens=counted["completion_tokens"])
                # cached_tokens is a SUBSET of prompt_tokens (as OpenAI documents), not an addition to it; the gate bills
                # it at the cached input rate and the rest of prompt_tokens at the full rate. Not proven on a hit yet.
                cached = (counted.get("prompt_tokens_details") or {}).get("cached_tokens")
                if isinstance(cached, int) and not isinstance(cached, bool):
                    usage["cached_input_tokens"] = cached
            if service_tier:
                usage["service_tier_actual"] = data.get("service_tier")
        choice = (data.get("choices") or [{}])[0]
        if choice.get("finish_reason") == "length":
            raise LlmRefused("reply was cut off before the JSON ended")
        content = (choice.get("message") or {}).get("content") or ""
        if not content.strip():
            raise LlmRefused(f"{provider.name} returned an empty message")
        return {"text": content} if raw else _loose_json(content)

    raise LlmUnavailable(
        f"{provider.name} unreachable after {HTTP_RETRIES} tries: {last_error}"
    )


# --- public ----------------------------------------------------------------


def complete_json(
    prompt: str,
    schema: dict | None = None,
    model: str | None = None,
    provider: str | None = None,
    service_tier: str | None = None,
) -> dict:
    """Ask for one JSON object.

    `schema` is enforced by providers that can and ignored by the rest, so
    callers pass it unconditionally and validate the result either way.
    `service_tier` overrides the stored selection's tier for this one call (OpenAI only; the gate reserves, records and
    prices the same tier, and a flex 429/503 is an error with no standard fallback).
    """
    name, model, resolved, credential = _target(provider, model)
    if name == "claude-code":
        return _gated(name, model, None, prompt, lambda usage: _cli_json(prompt, model, usage))

    tier = service_tier_for(name, service_tier or ai_gate.feature_service_tier())  # a caller's tier, else this feature's Settings tier, else the selection's
    return _gated(name, model, resolved.base_url, prompt,
                  lambda usage: _http_json(resolved, prompt, schema, model, usage, credential, tier), tier)


def complete_chat(
    prompt: str,
    *,
    system: str | None = None,
    schema: dict | None = None,
    model: str | None = None,
    provider: str | None = None,
    usage_out: dict | None = None,
    service_tier: str | None = None,
) -> str:
    """The reply text of one chat completion, unparsed: a system message when given, the user prompt, a JSON schema only
    when given (no response_format otherwise). For the benchmark adapters and the job-ops fit step, which send a benchmark's prompt
    verbatim and parse its reply with the benchmark's own parser. Same gate, ledger, tier and reasoning options as complete_json
    (`service_tier` overrides the tier for this call, as there; a flex 429 / 503 raises FlexUnavailable); the measured tokens are
    copied into `usage_out` when given. HTTP providers only."""
    name, model, resolved, credential = _target(provider, model)
    if name == "claude-code":
        raise LlmRefused("complete_chat needs an HTTP provider")
    tier = service_tier_for(name, service_tier or ai_gate.feature_service_tier())
    sent = (system or "") + prompt

    def call(usage: dict) -> dict:
        try:
            return _http_json(resolved, prompt, schema, model, usage, credential, tier, system=system, raw=True)
        finally:
            if usage_out is not None:
                usage_out.update(usage)

    return _gated(name, model, resolved.base_url, sent, call, tier)["text"]


def _target(provider: str | None, model: str | None) -> tuple[str, str, Provider | None, Credential | None]:
    """One resolution per call: the gate is told the same base URL the request is sent to. A missing key or an
    untrusted store file is a refusal: logged, a ledger row, and the call is never reserved or made."""
    name = (provider or active_provider()).lower()
    if name in ("claude-code", "claude", "cli"):
        return "claude-code", model or CLI_MODEL, None, None
    refusal = None
    try:
        resolved, credential = resolve_call(name)
    except CredentialRefused as exc:
        refusal = str(exc)
    if refusal is not None:  # outside the except block: the refusal chains nothing
        _refuse_selection(name, model, refusal)
    return name, model or resolved.default_model, resolved, credential


def call_target(provider: str | None = None, model: str | None = None) -> tuple[str, str, str | None]:
    """(provider, model, base URL) a complete_json call with these arguments would use; for the budget gate."""
    name, model, resolved, _ = _target(provider, model)
    return name, model, resolved.base_url if resolved else None


def preflight(prompt_chars: int, provider: str | None = None, model: str | None = None, service_tier: str | None = None):
    """ai_gate.check() for a batch about to call complete_json with these arguments; records nothing."""
    name, model, base_url = call_target(provider, model)
    return ai_gate.check(name, model, prompt_chars, base_url=base_url, service_tier=service_tier_for(name, service_tier or ai_gate.feature_service_tier()))


def _gated(provider: str, model: str, base_url: str | None, prompt: str, call, service_tier: str | None = None) -> dict:
    """Ask the budget gate first, then make the call once and record what it used.

    The HTTP retries inside one call are one ledger entry (`attempts` counts them).
    """
    try:
        ticket = ai_gate.reserve(provider, model, len(prompt), base_url=base_url, service_tier=service_tier)
    except ai_gate.AiRefused as exc:
        raise GuardrailRefused(exc.reason) from exc
    usage: dict = {}
    try:
        result = call(usage)
    except Exception as exc:
        ticket.finish(False, input_tokens=usage.get("input_tokens"), output_tokens=usage.get("output_tokens"),
                      error=secret_store.mask(str(exc)), attempts=usage.get("attempts"),
                      reported_cost_usd=usage.get("reported_cost_usd"), **_tier_usage(usage))
        raise
    ticket.finish(True, input_tokens=usage.get("input_tokens"), output_tokens=usage.get("output_tokens"),
                  attempts=usage.get("attempts"), reported_cost_usd=usage.get("reported_cost_usd"),
                  **_tier_usage(usage))
    return result


def _tier_usage(usage: dict) -> dict:
    return {"cached_input_tokens": usage.get("cached_input_tokens"),
            "service_tier_actual": usage.get("service_tier_actual"),
            "flex_unavailable": bool(usage.get("flex_unavailable")),
            "http_statuses": usage.get("http_statuses"), "http_errors": usage.get("http_errors")}


# --- embeddings (W5 step 4, an experiment: no pipeline step calls this) -------------------------------------------------------------------------

EMBEDDING_MODEL = "text-embedding-3-small"
EMBEDDING_FEATURE = "embedding-experiment"
# No tokenizer in the venv: a conservative character cap stands in for the model's 8191-token input limit. An input above it is truncated
# and reported by embed(), never silently.
EMBED_MAX_CHARS = 16000
EMBED_BATCH = 128  # one request for the whole experiment (OpenAI allows 2048 inputs and 300k tokens per request)


class EmbedInputRefused(ValueError):
    """embed() takes a list of cleaned public ad texts and nothing else; anything shaped otherwise is refused before the gate."""


def _check_embed_texts(texts) -> list[str]:
    if not isinstance(texts, list) or not texts:
        raise EmbedInputRefused("embed() takes a non-empty list of ad texts (strings)")
    for item in texts:
        if type(item) is not str or not item.strip():  # a dict or object (a profile, a label, an application) is never a text
            raise EmbedInputRefused("embed() takes only non-empty strings: cleaned public ad text")
    return texts


def embed_prepare(texts, max_chars: int = EMBED_MAX_CHARS) -> tuple[list[str], list[int]]:
    """(texts cut to max_chars, indexes of the texts that were cut). The caller reports the cut ones."""
    _check_embed_texts(texts)
    cut = [i for i, t in enumerate(texts) if len(t) > max_chars]
    return [t[:max_chars] for t in texts], cut


def embed_preflight(texts, model: str = EMBEDDING_MODEL, max_chars: int = EMBED_MAX_CHARS):
    """ai_gate.check() for embed() with these texts (no service tier: embeddings have none); records nothing, calls nothing."""
    cleaned, _ = embed_prepare(texts, max_chars)
    name, model, base_url = call_target("openai", model)
    return ai_gate.check(name, model, sum(len(t) for t in cleaned), base_url=base_url, feature=EMBEDDING_FEATURE, output_tokens=0)


def _embed_http(provider: Provider, batch: list[str], model: str, usage: dict, credential: Credential | None) -> list[list[float]]:
    import requests

    headers = {"Content-Type": "application/json"}
    if credential and credential.api_key:
        headers["Authorization"] = f"Bearer {credential.api_key}"
    body = {"model": model, "input": batch, "encoding_format": "float"}
    last_error = ""
    for attempt in range(1, HTTP_RETRIES + 1):
        usage["attempts"] = usage.get("attempts", 0) + 1
        try:
            response = requests.post(f"{provider.base_url}/embeddings", headers=headers, json=body, timeout=HTTP_TIMEOUT)
        except requests.RequestException as exc:
            last_error = secret_store.mask(str(exc))[:200]
            usage.setdefault("http_statuses", []).append("connection error")
            time.sleep(2.0 * attempt)
            continue
        usage.setdefault("http_statuses", []).append(response.status_code)
        detail = "" if response.ok else _error_detail(response)
        if not response.ok:
            usage.setdefault("http_errors", []).append({"status": response.status_code, "message": detail})
        if response.status_code in (401, 403):
            raise LlmUnavailable(f"{provider.name} rejected the key ({response.status_code})" + (f": {detail}" if detail else ""))
        if response.status_code == 400:
            raise LlmRefused(f"{provider.name} rejected the embedding request (400)" + (f": {detail}" if detail else ""))
        if response.status_code in (408, 429, 500, 502, 503, 529):
            last_error = f"HTTP {response.status_code}" + (f": {detail}" if detail else "")
            time.sleep(2.0 * attempt)
            continue
        if not response.ok:
            raise LlmUnavailable(f"{provider.name} HTTP {response.status_code}: {detail}")
        data = response.json()
        rows = sorted(data.get("data") or [], key=lambda r: r.get("index", 0))
        vectors = [r.get("embedding") for r in rows]
        if len(vectors) != len(batch) or not all(isinstance(v, list) and v for v in vectors):
            raise LlmRefused(f"{provider.name} returned {len(vectors)} vectors for {len(batch)} inputs")
        counted = data.get("usage") or {}
        tokens = counted.get("prompt_tokens", counted.get("total_tokens"))
        if isinstance(tokens, int):
            usage.update(input_tokens=tokens, output_tokens=0)
        return vectors
    raise LlmUnavailable(f"{provider.name} unreachable after {HTTP_RETRIES} tries: {last_error}")


def embed(texts, *, confirm: bool, max_usd: float, model: str = EMBEDDING_MODEL, max_chars: int = EMBED_MAX_CHARS) -> dict:
    """Embed cleaned public ad texts. {"vectors": [[float]], "truncated": [indexes cut to max_chars], "inputTokens": int, "costUsd": float}.

    Only a list of strings is accepted (no profile, label or application field can be passed). Sends nothing without confirm=True and a positive
    max_usd; refuses when the gate's estimate for ALL texts is above max_usd; every request is reserved through ai_gate (feature
    `embedding-experiment`, provider openai, no service tier, zero output tokens) and recorded with the tokens the provider reports."""
    if confirm is not True:
        raise LlmRefused("embed() sends ad text to the provider only with confirm=True")
    if not isinstance(max_usd, (int, float)) or isinstance(max_usd, bool) or max_usd <= 0:
        raise LlmRefused("embed() needs a positive max_usd")
    cleaned, cut = embed_prepare(texts, max_chars)
    name, model, resolved, credential = _target("openai", model)
    decision = ai_gate.check(name, model, sum(len(t) for t in cleaned), base_url=resolved.base_url, feature=EMBEDDING_FEATURE, output_tokens=0)
    if not decision.allowed:
        ai_gate.record_refused(decision)
        raise GuardrailRefused(decision.reason)
    if (decision.row.get("cost") or 0) > max_usd:
        raise LlmRefused(f"estimated cost {decision.row.get('cost'):.6f} USD is above max_usd {max_usd}")
    vectors: list[list[float]] = []
    tokens, cost = 0, 0.0
    for start in range(0, len(cleaned), EMBED_BATCH):
        batch = cleaned[start:start + EMBED_BATCH]
        try:
            ticket = ai_gate.reserve(name, model, sum(len(t) for t in batch), base_url=resolved.base_url, feature=EMBEDDING_FEATURE, output_tokens=0)
        except ai_gate.AiRefused as exc:
            raise GuardrailRefused(exc.reason) from exc
        usage: dict = {}
        try:
            vectors.extend(_embed_http(resolved, batch, model, usage, credential))
        except Exception as exc:
            ticket.finish(False, input_tokens=usage.get("input_tokens"), output_tokens=usage.get("output_tokens"), error=secret_store.mask(str(exc)),
                          attempts=usage.get("attempts"), http_statuses=usage.get("http_statuses"), http_errors=usage.get("http_errors"))
            raise
        ticket.finish(True, input_tokens=usage.get("input_tokens"), output_tokens=usage.get("output_tokens"), attempts=usage.get("attempts"),
                      http_statuses=usage.get("http_statuses"), http_errors=usage.get("http_errors"))
        tokens += int(usage.get("input_tokens") or 0)
        cost += float(ticket.price.get("inputPerMTok") or 0) * int(usage.get("input_tokens") or 0) / 1e6
    return {"vectors": vectors, "truncated": cut, "inputTokens": tokens, "costUsd": round(cost, 8)}
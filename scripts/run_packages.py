#!/usr/bin/env python3
"""Minimal package runner: the pending packages of docs/redesign/PACKAGES_PLAN.md, one fresh headless session each.

    scripts/run-packages                 all pending packages, in plan order
    scripts/run-packages --through M     pending packages in plan order up to package M
    scripts/run-packages N               package N only
    scripts/run-packages --regate N      run the full tier on the branch tip and record it as package N's pass
    scripts/run-packages --mark-tip N    package N (in progress) must add a commit after the current branch tip: use it
                                         after landing runner or plan commits on the branch mid-package
    --base REF                           where the branch starts if it does not exist yet (default main)

One feature branch for the whole list (owner decision 2026-11-26): every package is one or more commits on
`list-cleanup`, all in the one worktree /mnt/storage/apps/holojob/.claude/worktrees/list-cleanup. The runner keeps its state in
/mnt/storage/apps/holojob/.claude/package-runs/state.json (git-ignored, mode 600): per package the recorded tip, the base (the
previous package's recorded tip) and the full-tier pass; the last recorded tip; the package in progress.

Per package the runner:
  1. attaches the worktree (creates the branch from --base when it does not exist); the session reads
     /mnt/storage/apps/holojob/data directly. For the must-keep set it writes the application job ids
     (scripts/export-application-job-ids.js; Python does not read the store) to a temp file, ids only, mode 600,
     passed as HOLOJOB_APPLICATION_JOB_IDS and removed after the session;
  2. starts `claude -p "do package N from docs/redesign/PACKAGES_PLAN.md"` there with the owner's normal login, the
     model from the plan table, permission mode acceptEdits (edits in the worktree only), a small Bash allowlist and
     deny rules; in -p a call that would need approval is denied, never waited for (Claude Code docs, permission-modes);
  3. decides from files and git, never from the session's word or the exit code (owner decision 2026-11-27): the package
     is done when its report /mnt/storage/apps/holojob/.claude/package-runs/reports/NN-slug.md (git-ignored, never committed) exists
     with a valid Status line, the branch has at least one commit since the previous package's recorded tip (and since
     its `after` mark, when --mark-tip set one), the worktree is clean, and the full tier
     (`sh scripts/test-tier.sh full`) passed on the tip, which is the runner's job. The session writes `Status: done`
     when its own work is complete; `blocked` or `needs-review` stop the chain only with a reason stated under "Blocked
     or needs owner" (a report with None there does not stop it). The tip is then recorded in the state.
  4. a usage-limit stop ("You've hit your 5-hour limit · resets 12:50am") is not a failure: the run ends with
     "paused: usage limit, resets 00:50" (exit code 75), the package stays in progress, and the same command resumes it.
     The runner never waits for the reset.

Live progress: the session runs with `--output-format stream-json --verbose` (Claude Code docs, headless "Stream
responses"; the event shapes below were probed live on 2.1.331 on 2026-11-27). Per tool call one line (package n of
total, elapsed time, session turn count, last tool or file) goes to the terminal and to RUNS/progress.log (mode 600),
which can be followed with `tail -f`. The raw stream is kept in RUNS/NN-stamp.stream.jsonl, and the final `result`
event, the same object `--output-format json` printed, stays in RUNS/NN-stamp.json.

Benchmarks: /home/ranikola/holojob-eval/benchmarks is an --add-dir with Edit and Write denied there. Claude Code 2.1.331
has no Grep or Glob tool, so grep, ls and cat run in Bash, auto-allowed only inside working directories. Under
acceptEdits the Edit deny also refuses Bash writes there (touch, mkdir, cp, sed -i, a redirect: live probe 2026-11-27).
git there still needs approval, so it is denied in -p: the clones are untrusted.

Reports: Claude Code refuses headless writes under .claude/ ("sensitive file", even with --add-dir and an allow rule;
checked 2026-11-26), so the session writes the report to the git-ignored staging file <worktree>/logs/package-report-
NN-slug.md (path in HOLOJOB_PACKAGE_REPORT, seeded from scripts/package-report-template.md) and the runner moves it to
the reports directory after the session.

No sandbox, no token, no probes: see "What this cannot enforce" in the plan. Works from any cwd (absolute paths only).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

REPO = Path(os.environ.get("HOLOJOB_REPO", "/mnt/storage/apps/holojob"))
PLAN = "docs/redesign/PACKAGES_PLAN.md"
BRANCH = "list-cleanup"
WORKTREE = REPO / ".claude/worktrees" / BRANCH
RUNS = REPO / ".claude/package-runs"
REPORTS = RUNS / "reports"
STATE = RUNS / "state.json"
PROGRESS = RUNS / "progress.log"
PAUSED_EXIT = 75  # EX_TEMPFAIL: not a failure, run the same command again after the reset
TEMPLATE = "scripts/package-report-template.md"
NODE_IMAGE = "docker.io/library/node:26-bookworm"
MAX_TURNS = 400
VENV_PY = REPO / ".venv/bin/python"
# The trusted copy of scripts/node-sandbox, outside every worktree (headless writes under .claude/ are refused).
HELPER = RUNS / "bin/node-sandbox"
HELPER_SOURCE = Path(__file__).resolve().parent / "node-sandbox"
# The benchmark clones (working-rules.md): read-only for the sessions, outside every working directory.
BENCHMARKS = Path("/home/ranikola/holojob-eval/benchmarks")
IDS_FILE = "application-job-ids.txt"

# Tools the headless session may use without approval (everything else is denied in -p).
ALLOWED = (
    "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git show *)", "Bash(git add *)",
    "Bash(git commit *)", "Bash(git rm *)", "Bash(git mv *)", "Bash(git ls-files *)", "Bash(git grep *)",
    "Bash(git rev-parse *)", "Bash(git branch --show-current)",
    f"Bash({VENV_PY} *)", "Bash(graphify *)", f"Bash({HELPER} *)",
    f"Read(/{BENCHMARKS}/**)",
)
# Headless-only denies (owner decision 2026-11-26: podman only here, interactive sessions keep the node test container).
DISALLOWED = (
    "Bash(podman *)", "Bash(podman-compose *)", "Bash(git push *)", "Bash(git remote *)", "Bash(systemctl *)",
    "Bash(sh scripts/test-tier.sh *)", "AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "EnterWorktree",
    "ExitWorktree", "WebFetch", "WebSearch", f"Edit(/{BENCHMARKS}/**)", f"Write(/{BENCHMARKS}/**)",
)


@dataclass
class Row:
    n: int
    slug: str
    model: str
    needs: list[int]
    order: int

    @property
    def report_name(self) -> str:
        return f"{self.n:02d}-{self.slug}.md"

    def staging(self, worktree: Path = WORKTREE) -> Path:
        return worktree / "logs" / f"package-report-{self.report_name}"


TABLE = re.compile(r"<!-- packages:start -->\n(.*?)<!-- packages:end -->", re.S)


def parse_table(text: str) -> list[Row]:
    m = TABLE.search(text)
    if not m:
        raise SystemExit(f"run-packages: no package table in {PLAN}")
    rows = []
    for line in m.group(1).splitlines():
        c = [x.strip() for x in line.strip().strip("|").split("|")]
        if len(c) >= 5 and c[0].isdigit():
            rows.append(Row(int(c[0]), c[1], c[2], [int(x) for x in re.findall(r"\d+", c[3])], int(c[4])))
    return sorted(rows, key=lambda r: r.order)


def git(*args: str, repo: Path = REPO, check: bool = True) -> str:
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if check and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:3])}: {r.stderr.strip()[:300]}")
    return r.stdout.strip() if r.returncode == 0 else ""


def is_ancestor(a: str, b: str, repo: Path = REPO) -> bool:
    return subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", a, b],
                          capture_output=True).returncode == 0


def commits_between(base: str, tip: str, repo: Path = REPO) -> int:
    return int(git("rev-list", "--count", f"{base}..{tip}", repo=repo, check=False) or 0)


def branch_head(repo: Path = REPO) -> str:
    return git("rev-parse", "--verify", "-q", f"refs/heads/{BRANCH}^{{commit}}", repo=repo, check=False)


def load_state(path: Path = STATE) -> dict:
    st = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    st.setdefault("branch", BRANCH)
    st.setdefault("last", "")
    st.setdefault("current", None)
    st.setdefault("packages", {})
    if st["branch"] != BRANCH:
        raise SystemExit(f"run-packages: {path} belongs to branch {st['branch']}, not {BRANCH}")
    return st


def save_state(st: dict, path: Path = STATE) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        os.fchmod(fh.fileno(), 0o600)  # a restrictive or loose umask must not change the mode
        json.dump(st, fh, indent=2)
        fh.write("\n")
    tmp.replace(path)


def record_pass(st: dict, row: Row, tip: str, base: str, after: str = "") -> None:
    """Package N passed the full tier on `tip`; its commits are base..tip (its own ones after `after`, when a mark was
    set). The next package starts from `tip`."""
    st["packages"][str(row.n)] = {"tip": tip, "base": base, "gate": "full tier pass",
                                  "at": dt.datetime.now().isoformat(timespec="seconds")}
    if after:
        st["packages"][str(row.n)]["after"] = after
    st["last"] = tip
    st["current"] = None


def missing_commit(base: str, after: str, tip: str, repo: Path = REPO) -> str:
    """Why `tip` holds no commit of the package ('' when it does): none since its base, or none since its mark."""
    if commits_between(base, tip, repo) == 0:
        return f"no commit on {BRANCH} since {base[:12]}"
    if after and (not is_ancestor(after, tip, repo) or commits_between(after, tip, repo) == 0):
        return f"no commit on {BRANCH} since the mark {after[:12]} (runner or plan commits do not count)"
    return ""


def mark_tip(row: Row, repo: Path = REPO, state_path: Path = STATE) -> str:
    """Runner or plan commits landed on the branch while package N is in progress: record the branch head as N's
    `after` mark, so N is done only with a commit of its own after it. The base stays (N's range is unchanged)."""
    st = load_state(state_path)
    current = st.get("current") or {}
    if current.get("n") != row.n:
        return f"refused: package {row.n} is not the package in progress ({current.get('n', 'none')})"
    head = branch_head(repo)
    if not head or not is_ancestor(current["base"], head, repo):
        return f"refused: the {BRANCH} head does not descend from package {row.n}'s base {current['base'][:12]}"
    current["after"] = head
    save_state(st, state_path)
    return f"package {row.n} needs a commit after {head[:12]} (base {current['base'][:12]} kept)"


def report_status(text: str) -> str:
    lines = text.splitlines()
    m = re.fullmatch(r"Status:\s*(done|blocked|needs-review)\s*", lines[0].strip()) if lines else None
    return m.group(1) if m else ""


def blocker_is_none(text: str) -> bool:
    """True when the report's "Blocked or needs owner" section exists and says None (or n/a, nothing). A missing or
    empty section is not None: a blocked report without a stated reason still stops, so the owner looks."""
    m = re.search(r"^##[ \t]*Blocked or needs owner[ \t]*$(.*?)(?=^##[ \t]|\Z)", text, re.S | re.M | re.I)
    if not m:
        return False
    body = re.sub(r"<!--.*?-->", "", m.group(1), flags=re.S)
    flat = re.sub(r"[\s*_`>-]+", " ", body).strip(" .").lower()
    return flat in ("none", "n/a", "nothing", "no")


def effective_status(text: str) -> str:
    """The status the runner acts on: done | blocked | needs-review | '' (no valid Status line). A `blocked` or
    `needs-review` report whose "Blocked or needs owner" section says None is done: the session's own work is
    complete, and the runner's checks (commit, clean tree, full tier) decide. Owner decision 2026-11-27."""
    status = report_status(text)
    if status in ("blocked", "needs-review") and blocker_is_none(text):
        return "done"
    return status


def package_state(row: Row, repo: Path = REPO, reports: Path = REPORTS, worktree: Path = WORKTREE,
                  st: dict | None = None) -> tuple[str, str]:
    """(state, detail): done | blocked | needs-review | unfinished | absent. Done needs all four: the report file has a
    valid Status line that is not a stated blocker (see effective_status); a full-tier pass recorded for a tip that is on the branch; at least one commit from the previous
    package's recorded tip to that tip; a clean worktree while that tip is the branch head."""
    st = st if st is not None else load_state()
    entry = st["packages"].get(str(row.n))
    current = (st.get("current") or {}).get("n") == row.n
    report = reports / row.report_name
    if not report.is_file():
        return ("unfinished" if entry or current else "absent"), f"no report {report}"
    status = effective_status(report.read_text(encoding="utf-8", errors="replace"))
    if status != "done":
        return (status or "unfinished"), f"report says {status or 'no valid Status line'}"
    if not entry:
        return "unfinished", "no full-tier pass recorded"
    head = branch_head(repo)
    if not head:
        return "unfinished", f"no branch {BRANCH}"
    tip, base = entry["tip"], entry["base"]
    if not is_ancestor(tip, head, repo):
        return "unfinished", f"recorded tip {tip[:12]} is not on {BRANCH}"
    if commits_between(base, tip, repo) == 0:
        return "unfinished", "no commit since the previous package's tip"
    if missing_commit(base, entry.get("after", ""), tip, repo):
        return "unfinished", "no commit since the package's mark"
    if tip == head and worktree.exists() and git("status", "--porcelain", repo=worktree, check=False):
        return "unfinished", f"uncommitted changes in {worktree}"
    return "done", tip[:12]


def select(rows: list[Row], only: int | None, through: int | None) -> list[Row]:
    if only is not None:
        picked = [r for r in rows if r.n == only]
        if not picked:
            raise SystemExit(f"run-packages: no package {only}")
        return picked
    if through is not None:
        if through not in {r.n for r in rows}:
            raise SystemExit(f"run-packages: no package {through}")
        idx = next(i for i, r in enumerate(rows) if r.n == through)
        return rows[: idx + 1]
    return rows


def run_all(rows: list[Row], state, run_one) -> int:
    """Skip done packages, run the others in order, stop at the first one that does not end done."""
    for row in rows:
        st, detail = state(row)
        if st == "done":
            print(f"run-packages: {row.n} {row.slug}: done ({detail}), skipped")
            continue
        result = run_one(row)
        if result.startswith("paused"):
            print(f"run-packages: {result} (package {row.n} {row.slug} stays in progress; the same command resumes it)")
            return PAUSED_EXIT
        if result != "done":
            print(f"run-packages: stopped at package {row.n} {row.slug}: {result}")
            return 1
    return 0


def preflight(all_rows: list[Row], row: Row, st: dict, repo: Path = REPO, worktree: Path = WORKTREE,
              state=None) -> str:
    """'new' or 'resume' for `row`; refuses a dirty main checkout, another package in progress on the branch, a
    blocked or needs-review package (the owner decides those), a needed package that is not done, and for a new
    package: commits since the last recorded tip (they belong to no package) or a dirty worktree."""
    state = state or (lambda r: package_state(r, repo, worktree=worktree, st=st))
    problems = []
    if git("status", "--porcelain", repo=repo):
        problems.append(f"{repo} has a dirty tree")
    by_n = {r.n: r for r in all_rows}
    own = state(row)[0]
    current = (st.get("current") or {}).get("n")
    mode = "new"
    if own in ("blocked", "needs-review"):
        problems.append(f"package {row.n} is {own}: the owner decides first (see its report)")
    elif current == row.n:
        mode = "resume"  # continue in the worktree, uncommitted work kept
    elif current is not None:
        problems.append(f"package {current} is in progress on {BRANCH}: finish or regate it first")
    for need in row.needs:
        if need in by_n and state(by_n[need])[0] != "done":
            problems.append(f"package {row.n} needs {need}, which is not done")
    if mode == "new":
        head = branch_head(repo)
        if head and st["last"] and head != st["last"]:
            problems.append(f"{BRANCH} has commits since the last recorded tip {st['last'][:12]} that belong to no "
                            f"package (regate the package they belong to)")
        if worktree.exists() and git("status", "--porcelain", repo=worktree, check=False):
            problems.append(f"{worktree} has uncommitted changes and no package is in progress")
    if problems:
        raise SystemExit("run-packages: refused:\n  - " + "\n  - ".join(problems))
    return mode


def prompt_for(row: Row, resume: bool, ids_file: Path | str = "", after: str = "",
               worktree: Path = WORKTREE) -> str:
    """The package prompt: the owner's one line, then the headless rules the session cannot ask about, with the exact
    paths it may use (a denied call is wasted: 2026-11-27, package 3 tried printenv, .claude/ and /tmp)."""
    lines = [
        f"do package {row.n} from docs/redesign/PACKAGES_PLAN.md",
        "",
        "This is a headless run (scripts/run-packages): no human is available during the session.",
        "- Never ask the owner a question and never end the session with one. Any blocking case or open decision: write it",
        "  in the report, put `Status: blocked` on its first line, commit the work so far, and end the session.",
        f"- Commit on the current branch {BRANCH}, in this worktree. Never create or switch branches.",
        "- Paths you may use (do not look them up: printenv, env and ls of other dirs are denied):",
        f"  - report: {row.staging(worktree)} (also $HOLOJOB_PACKAGE_REPORT; seeded from the template, git-ignored).",
        f"    The runner moves it to {REPORTS / row.report_name} after the session. Never commit the report.",
    ]
    if ids_file:
        lines.append(f"  - application job ids (must-keep set, ids only): {ids_file} (also $HOLOJOB_APPLICATION_JOB_IDS).")
    lines += [
        f"  - scratch files: {worktree / 'logs'}/ (git-ignored). Writes to /tmp or anywhere outside this worktree are",
        "    denied (tests use pytest tmp_path). Never write under /mnt/storage/apps/holojob/data.",
        "  - real data: /mnt/storage/apps/holojob/data, read-only.",
        f"  - benchmarks: {BENCHMARKS}/, read-only: the Read tool and plain grep, ls, find and cat in Bash work there;",
        "    git and every write are denied there.",
        "  - Everything else under .claude/ is denied, the reports of earlier packages and the runner state included.",
        "- Bash: the cwd is already this worktree. One command per call: no `cd X;` prefix, no `; echo \"exit=$?\"`, no",
        "  `&&` chains (a compound command is denied as a whole when any part is not allowed).",
        "- podman is denied. Run Vitest, ESLint and node measurement scripts only through the helper:",
        f"  `{HELPER} vitest tests/js/FILE.test.js ...`, `{HELPER} lint [FILE ...]`, `{HELPER} node SCRIPT.js [ARG ...]`",
        "  (no network, this worktree read-write, /mnt/storage/apps/holojob/data read-only). Python: "
        f"`{VENV_PY} ...` (pytest: `{VENV_PY} -m pytest tests/python/... -q`).",
        "- The runner runs the full tier after you finish: it is not your condition. Write `Status: done` as soon as your own",
        "  work is complete and committed. `needs-review` or `blocked` only with a stated reason under \"Blocked or needs",
        "  owner\"; a report with None there does not stop the chain, a stated reason does.",
    ]
    if resume:
        lines += ["- RESUMED RUN: this worktree holds the previous session's uncommitted work and its report. Continue",
                  "  from there: read `git status`, `git diff` and the report first; do not discard or redo finished work."]
    if after:
        lines += [f"- Runner and plan commits landed on {BRANCH} during this package (up to {after[:12]}). The package is",
                  f"  done only with at least one commit of your own after {after[:12]}. Earlier sessions could not read",
                  "  the benchmarks: do every benchmark comparison the report lists as skipped, denied or not done now,",
                  "  update the report with the sources, and commit the resulting changes."]
    return "\n".join(lines)


def session_argv(row: Row, prompt: str, extra_allowed: tuple[str, ...] = (), max_turns: int = MAX_TURNS,
                 model: str | None = None) -> list[str]:
    """The one `claude -p` command line for a package session (the live permission probe uses it too)."""
    return ["claude", "-p", prompt, "--model", model or row.model, "--permission-mode", "acceptEdits",
            "--add-dir", str(BENCHMARKS), "--allowedTools", *ALLOWED, *extra_allowed, "--disallowedTools", *DISALLOWED, "--max-turns", str(max_turns),
            "--output-format", "stream-json", "--verbose"]


def install_helper(source: Path = HELPER_SOURCE, dest: Path = HELPER) -> Path:
    """Copy the runner's own node-sandbox (not a worktree's) to the trusted path the sessions may call."""
    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp")
    tmp.write_bytes(source.read_bytes())
    tmp.chmod(0o700)
    tmp.replace(dest)
    return dest


def ensure_worktree(base_ref: str, repo: Path = REPO, worktree: Path = WORKTREE) -> None:
    """The one run worktree on BRANCH: reused, re-attached, or created with the branch from base_ref."""
    if worktree.exists():
        on = git("branch", "--show-current", repo=worktree, check=False)
        if on != BRANCH:
            raise SystemExit(f"run-packages: {worktree} is on {on or 'a detached HEAD'}, not {BRANCH}")
    elif branch_head(repo):
        git("worktree", "add", "-q", str(worktree), BRANCH, repo=repo)
    else:
        base = git("rev-parse", "--verify", f"{base_ref}^{{commit}}", repo=repo)
        git("worktree", "add", "-q", "-b", BRANCH, str(worktree), base, repo=repo)


def gate(sha: str, log: Path, worktree: Path = WORKTREE) -> bool:
    """The full tier on `sha`, with the branch's own scripts/test-tier.sh."""
    env = {**os.environ, "HOLOJOB_NODE_MODULES": str(REPO / "node_modules"), "HOLOJOB_PYTHON": str(VENV_PY)}
    log.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        r = subprocess.run(["sh", str(worktree / "scripts/test-tier.sh"), "full", sha], cwd=worktree, stdout=fh,
                           stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env)
    return r.returncode == 0


def regate(row: Row, base_ref: str, repo: Path = REPO, worktree: Path = WORKTREE, state_path: Path = STATE,
           logdir: Path = RUNS, gate_fn=gate) -> str:
    """Run the full tier on the branch tip and record it as package N's pass. N must be the package in progress, the
    last recorded one, or (nothing in progress) the next one; its commits are from its base to the tip."""
    st = load_state(state_path)
    current = st.get("current") or {}
    if current and current.get("n") != row.n:
        return f"refused: package {current['n']} is in progress on {BRANCH}"
    ensure_worktree(base_ref, repo, worktree)
    if git("status", "--porcelain", repo=worktree, check=False):
        return f"refused: uncommitted changes in {worktree}"
    tip = git("rev-parse", "HEAD", repo=worktree)
    entry = st["packages"].get(str(row.n))
    if entry and st["last"] and entry["tip"] != st["last"]:
        return f"refused: package {row.n} is not the last recorded package (last tip {st['last'][:12]})"
    if current:
        base, after = current["base"], current.get("after", "")
    elif entry:
        base, after = entry["base"], entry.get("after", "")
    else:
        base, after = st["last"] or git("merge-base", f"{base_ref}^{{commit}}", BRANCH, repo=repo), ""
    missing = missing_commit(base, after, tip, repo)
    if missing:
        return f"refused: {missing} for package {row.n}"
    log = logdir / f"{row.n:02d}-{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}-regate.log"
    if not gate_fn(tip, log, worktree):
        return f"full tier red on {tip[:12]} (log {log}); nothing recorded"
    record_pass(st, row, tip, base, after)
    save_state(st, state_path)
    return f"full tier passed on {tip[:12]}, recorded for package {row.n} (base {base[:12]}, log {log})"


def export_application_ids(tmp: str) -> Path:
    """Application job ids, read-only on the store, ids only (the repo's sanctioned exporter)."""
    out = Path(tmp) / IDS_FILE
    subprocess.run(["podman", "run", "--rm", "--security-opt", "label=disable", "-v", f"{REPO}:/work:ro",
                    "-v", f"{tmp}:/out", "-w", "/work", NODE_IMAGE, "node", "scripts/export-application-job-ids.js",
                    f"/out/{out.name}"], check=True, capture_output=True)
    out.chmod(0o600)
    return out


def prepare_report(row: Row, resume: bool, reports: Path = REPORTS, worktree: Path = WORKTREE) -> Path:
    """Seed the staging report and return its path. On resume the previous report continues (moved back into the
    worktree); otherwise a fresh copy of the template, and a stray old report is kept aside, never trusted."""
    staging = row.staging(worktree)
    reports.mkdir(mode=0o700, parents=True, exist_ok=True)
    final = reports / row.report_name
    staging.parent.mkdir(mode=0o700, exist_ok=True)
    if resume and staging.is_file():
        pass  # left by an interrupted run: newer than anything in reports/
    elif resume and final.is_file():
        final.replace(staging)
    else:
        if final.exists():
            final.rename(final.with_name(f"{final.name}.old-{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}"))
        staging.write_text((worktree / TEMPLATE).read_text(encoding="utf-8"), encoding="utf-8")
    staging.chmod(0o600)
    return staging


def short(text, n: int = 70) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def describe_tool(block: dict, worktree: Path = WORKTREE) -> str:
    """`Edit python/x.py`, `Bash git status`: the tool and what it works on, for one progress line."""
    name, args = block.get("name") or "tool", block.get("input") or {}
    for key in ("file_path", "path", "notebook_path"):
        if isinstance(args.get(key), str) and args[key]:
            return f"{name} {short(args[key].removeprefix(str(worktree) + '/'))}"
    for key in ("command", "pattern", "description", "url", "prompt"):
        if isinstance(args.get(key), str) and args[key].strip():
            return f"{name} {short(args[key])}"
    return name


def clock_time(hour: int, minute: int, meridiem: str | None) -> str:
    if meridiem:
        hour = hour % 12 + (12 if meridiem.lower() == "pm" else 0)
    return f"{hour:02d}:{minute:02d}"


def usage_limit_reset(result: dict | None, event_reset: int | None = None) -> str | None:
    """None when the session did not stop on the account's usage limit; else when it resets, as `HH:MM` (with the
    zone Claude Code names, when it does). Read from the result event (seen in the log of package 3, 2026-11-27):
    is_error, api_error `usage_limit_reached`, result "You've hit your 5-hour limit · resets 12:50am (Europe/Belgrade)".
    A plain 429 without that code is a transient rate limit, not a pause. `event_reset` is the epoch `resetsAt` of a
    rejected rate_limit_event, the fallback when the text has no parsable time."""
    if not result or not result.get("is_error"):
        return None
    text = str(result.get("result") or "")
    if result.get("api_error") != "usage_limit_reached" and not re.search(r"hit your .{0,40}limit", text, re.I):
        return None
    m = re.search(r"resets\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)?(?:\s*\(([^)]+)\))?", text, re.I)
    if m:
        out = clock_time(int(m.group(1)), int(m.group(2) or 0), m.group(3))
        return f"{out} ({m.group(4)})" if m.group(4) else out
    if event_reset:
        return time.strftime("%H:%M", time.localtime(event_reset))
    tail = re.search(r"resets\s+(.{1,40})", text, re.I)
    return short(tail.group(1)) if tail else "at an unknown time"


class Progress:
    """Turns the stream-json events of one session into one line per tool call, on the terminal and in the progress
    file (`tail -f`). Events (probed live 2026-11-27, Claude Code 2.1.331): `system`/`init`; `assistant` with
    message.content blocks (`tool_use` has name and input; the blocks of one message share message.id, so a turn is a
    distinct id); `user` (tool results); `rate_limit_event` (rate_limit_info.status, resetsAt); `result`."""

    def __init__(self, row: Row, position: int, total: int, path: Path = PROGRESS, out=None,
                 worktree: Path = WORKTREE, now=time.monotonic):
        self.label = f"package {row.n} ({position} of {total}) {row.slug}"
        self.row, self.path, self.worktree, self.now = row, path, worktree, now
        self.out = out or (lambda line: print(line, flush=True))
        self.start = now()
        self.turn_ids: set[str] = set()
        self.result: dict | None = None
        self.limit_event: int | None = None
        self.last = "starting"

    def elapsed(self) -> str:
        s = int(self.now() - self.start)
        return f"{s // 3600}h{s % 3600 // 60:02d}m{s % 60:02d}s" if s >= 3600 else f"{s // 60}m{s % 60:02d}s"

    def write(self, text: str) -> None:
        line = f"{time.strftime('%H:%M:%S')}  {self.label}  +{self.elapsed()}  {text}"
        self.out(line)
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as fh:
            os.fchmod(fh.fileno(), 0o600)
            fh.write(line + "\n")

    def step(self, text: str) -> None:
        self.last = text
        self.write(f"turn {len(self.turn_ids)}  {text}")

    def feed(self, raw: str) -> None:
        try:
            ev = json.loads(raw)
        except ValueError:
            return
        if not isinstance(ev, dict):
            return
        kind = ev.get("type")
        if kind == "system" and ev.get("subtype") == "init":
            self.write(f"session started, model {ev.get('model', '?')}")
        elif kind == "assistant":
            msg = ev.get("message") or {}
            sub = ev.get("parent_tool_use_id") is not None
            if not sub and msg.get("id"):
                self.turn_ids.add(msg["id"])
            for block in msg.get("content") or []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    self.step(("subagent " if sub else "") + describe_tool(block, self.worktree))
        elif kind == "rate_limit_event":
            info = ev.get("rate_limit_info") or {}
            if info.get("status") == "rejected":
                self.limit_event = info.get("resetsAt")
                self.write("usage limit reached (rate_limit_event rejected)")
        elif kind == "result":
            self.result = ev
            turns = ev.get("num_turns", len(self.turn_ids))
            self.write(f"session ended: {ev.get('subtype', '?')}, {turns} turns, last: {self.last}")


def run_session(argv: list[str], cwd: Path, env: dict, stream: Path, errlog: Path, progress: Progress) -> int:
    """Run the session, tee the raw stream into `stream` (mode 600) and feed it to `progress` line by line. Stderr goes
    to `errlog`. Returns the exit code; the verdict never comes from it."""
    for path in (stream, errlog):
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600))
        os.chmod(path, 0o600)
    with open(stream, "w", encoding="utf-8") as raw, open(errlog, "w", encoding="utf-8") as err:
        proc = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err, env=env,
                                text=True, bufsize=1)
        try:
            for line in proc.stdout:
                raw.write(line)
                raw.flush()
                progress.feed(line)
            return proc.wait()
        finally:
            if proc.poll() is None:  # Ctrl-C or an error in the reader: the session must not outlive the runner
                proc.terminate()
                proc.wait()


def write_result_log(log: Path, progress: Progress, returncode: int) -> None:
    """The final result log, as before: the `result` event (the object `--output-format json` printed)."""
    body = progress.result or {"type": "result", "is_error": True, "subtype": "no_result_event",
                               "result": f"the session ended without a result event (exit code {returncode})"}
    fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(body, fh)
        fh.write("\n")


def verdict_before_gate(base: str, after: str, tip: str, final: Path, log: Path, repo: Path = REPO,
                        worktree: Path = WORKTREE) -> tuple[str, str]:
    """('ok'|'blocked'|'fail', text): the checks that precede the full tier. The report needs a valid Status line;
    blocked and needs-review count only with a stated reason (effective_status)."""
    missing = missing_commit(base, after, tip, repo)
    if missing:
        return "fail", f"{missing} (session log {log})"
    if git("status", "--porcelain", repo=worktree):
        return "fail", f"uncommitted changes left in {worktree} (session log {log})"
    if not final.is_file():
        return "fail", f"no report written (session log {log})"
    status = effective_status(final.read_text(encoding="utf-8", errors="replace"))
    if status in ("blocked", "needs-review"):
        return "blocked", f"{status}: see {final}"
    if status != "done":
        return "fail", f"not done: report {final} has no valid Status line (session log {log})"
    return "ok", ""


def run_one(row: Row, all_rows: list[Row], base_ref: str) -> str:
    st = load_state()
    mode = preflight(all_rows, row, st)
    ensure_worktree(base_ref)
    after = ""
    position = next((i for i, r in enumerate(all_rows, 1) if r.n == row.n), row.order)
    progress = Progress(row, position, len(all_rows))
    if mode == "resume":
        base_sha, after = st["current"]["base"], st["current"].get("after", "")
        progress.write(f"resuming on {BRANCH} (uncommitted work kept), model {row.model}")
    else:
        base_sha = st["last"] or git("rev-parse", "HEAD", repo=WORKTREE)
        st["current"] = {"n": row.n, "base": base_sha}
        save_state(st)
        progress.write(f"starting on {BRANCH} from {base_sha[:12]}, model {row.model}")
    staging = prepare_report(row, mode == "resume")
    install_helper()
    RUNS.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    log = RUNS / f"{row.n:02d}-{stamp}.json"
    with tempfile.TemporaryDirectory(prefix="holojob-app-ids-") as tmp:
        os.chmod(tmp, 0o700)
        ids = export_application_ids(tmp)
        # The ids file is outside the working directory: allow reading exactly that file, nothing else in /tmp.
        argv = session_argv(row, prompt_for(row, mode == "resume", ids, after), extra_allowed=(f"Read(/{ids})",))
        env = {**os.environ, "HOLOJOB_APPLICATION_JOB_IDS": str(ids), "HOLOJOB_PACKAGE_REPORT": str(staging)}
        code = run_session(argv, WORKTREE, env, RUNS / f"{row.n:02d}-{stamp}.stream.jsonl",
                           RUNS / f"{row.n:02d}-{stamp}.stderr", progress)
    write_result_log(log, progress, code)
    # Move the report out of the worktree to its git-ignored home; the verdict never comes from the exit code.
    final = REPORTS / row.report_name
    if staging.is_file():
        staging.replace(final)
        final.chmod(0o600)
    reset = usage_limit_reset(progress.result, progress.limit_event)
    tip = git("rev-parse", "HEAD", repo=WORKTREE)
    kind, text = verdict_before_gate(base_sha, after, tip, final, log)
    if reset is not None and kind == "fail":
        progress.write(f"paused: usage limit, resets {reset}")
        return f"paused: usage limit, resets {reset}"
    if kind != "ok":
        progress.write(text)
        return text
    gate_log = RUNS / f"{row.n:02d}-{stamp}-gate.log"
    progress.write(f"full tier running on {tip[:12]} (log {gate_log})")
    if not gate(tip, gate_log):
        text = f"not done: full tier red on {tip[:12]} (log {gate_log}; after a fix: scripts/run-packages --regate {row.n})"
        progress.write(text)
        return text
    st = load_state()
    record_pass(st, row, tip, base_sha, after)
    save_state(st)
    state_now, detail = package_state(row)
    progress.write(f"{state_now} ({detail})")
    return state_now


def refuse_inside_worktree(script: Path = Path(__file__), worktree: Path = WORKTREE) -> None:
    """The runner installs the node helper from its own directory; a copy inside the run worktree is one a session
    could have edited, so it never runs."""
    script, worktree = script.resolve(), worktree.resolve()
    if worktree in script.parents:
        raise SystemExit(f"run-packages: refused: this runner is inside the run worktree {worktree}, which sessions can "
                         f"edit; run it from a separate checkout")


def main(argv: list[str] | None = None) -> int:
    refuse_inside_worktree()
    ap = argparse.ArgumentParser(prog="run-packages", description=__doc__.split("\n\n")[0])
    ap.add_argument("package", nargs="?", type=int)
    ap.add_argument("--through", type=int)
    ap.add_argument("--regate", type=int, metavar="N")
    ap.add_argument("--mark-tip", type=int, metavar="N")
    ap.add_argument("--base", default="main")
    a = ap.parse_args(argv)
    if sum(x is not None for x in (a.package, a.through, a.regate, a.mark_tip)) > 1:
        raise SystemExit("run-packages: give one of N, --through M, --regate N, --mark-tip N")
    ref = BRANCH if branch_head() else a.base
    text = git("show", f"{ref}:{PLAN}", check=False)
    if not text:
        raise SystemExit(f"run-packages: {PLAN} not found at {ref}")
    rows = parse_table(text)
    if a.regate is not None:
        result = regate(select(rows, a.regate, None)[0], a.base)
        print(f"run-packages: --regate {a.regate}: {result}")
        return 0 if result.startswith("full tier passed") else 1
    if a.mark_tip is not None:
        result = mark_tip(select(rows, a.mark_tip, None)[0])
        print(f"run-packages: --mark-tip {a.mark_tip}: {result}")
        return 1 if result.startswith("refused") else 0
    return run_all(select(rows, a.package, a.through), package_state, lambda r: run_one(r, rows, a.base))


if __name__ == "__main__":
    sys.exit(main())

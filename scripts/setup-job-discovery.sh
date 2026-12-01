#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ ! -d ".venv" ]; then
  echo "Creating virtual environment..."
  python3 -m venv .venv
fi

# shellcheck disable=SC1091
source .venv/bin/activate

pip install --upgrade pip
pip install -r requirements.txt

# The LinkedIn engine JobDrop has its own environment (see requirements-jobdrop.txt). The Dockerfile builds it in a stage of its own and
# sets HOLOJOB_SKIP_JOBDROP=1 here, so it is created once.
if [ -z "${HOLOJOB_SKIP_JOBDROP:-}" ]; then
  if [ ! -d ".venv-jobdrop" ]; then
    python3 -m venv .venv-jobdrop
  fi
  .venv-jobdrop/bin/pip install -r requirements-jobdrop.txt
fi

echo "Installing Playwright Chromium (for PDF resume export)..."
playwright install chromium

echo "Installing Playwright Firefox (for LinkedIn contact discovery)..."
playwright install firefox

echo ""
echo "Setup Complete"
echo ""
echo "Activate:"
echo "  source .venv/bin/activate"
echo ""
echo "Discovery:"
echo "  python python/job_discovery/run_discovery.py --providers jobspy --country Serbia"
echo "  python python/job_discovery/run_discovery.py --providers serbia"
echo "  python python/job_discovery/run_discovery.py --providers all --country Serbia"
echo ""
echo "Scoring & tailoring (Modules 4–5):"
echo "  npm run score:jobs"
echo "  npm run tailor:resumes -- --limit 5"

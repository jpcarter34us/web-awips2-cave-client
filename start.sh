#!/bin/sh
# Set up on first run, build the client, then serve everything on http://localhost:8765
cd "$(dirname "$0")" || exit 1
[ -d .venv ] || { python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt; } || exit 1
[ -d web/node_modules ] || npm --prefix web install || exit 1
npm --prefix web run build || exit 1
exec .venv/bin/python server/run.py

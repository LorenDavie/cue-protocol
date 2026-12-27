#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Use a local virtualenv unless the user explicitly selects another Python.
if [[ -z "${PYTHON:-}" ]]; then
    PYTHON=.venv/bin/python
    if [[ ! -x "$PYTHON" ]]; then
        python3 -m venv .venv
    fi
    if ! "$PYTHON" -c 'import yaml' 2>/dev/null; then
        "$PYTHON" -m pip install -r requirements.txt
    fi
fi
"$PYTHON" -c 'import yaml'
"$PYTHON" seed.py

pids=()
cleanup() {
    for pid in "${pids[@]}"; do
        kill "$pid" 2>/dev/null || true
    done
    for pid in "${pids[@]}"; do
        wait "$pid" 2>/dev/null || true
    done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for peer in Alice Bob Carol; do
    "$PYTHON" -u server.py "$peer" &
    pids+=("$!")
done

# Keep the instances together; stop all of them if any instance exits.
while true; do
    for pid in "${pids[@]}"; do
        if ! kill -0 "$pid" 2>/dev/null; then
            echo "A demo server stopped. Shutting down." >&2
            exit 1
        fi
    done
    sleep 1
done

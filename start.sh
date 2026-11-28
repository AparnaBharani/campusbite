#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
if [[ -n "${PYTHON_BIN:-}" ]]; then
  : # Respect an explicitly selected interpreter.
elif command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="python3"
else
  PYTHON_BIN="python"
fi

"$PYTHON_BIN" -m pip install -r backend/requirements.txt
npm --prefix frontend install

"$PYTHON_BIN" -m uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000 &
BACKEND_PID=$!
cleanup() {
  kill "$BACKEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

cd "$ROOT/frontend"
npm run dev -- --host 0.0.0.0

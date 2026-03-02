#!/usr/bin/env bash
set -euo pipefail

PORT_VALUE="${PORT:-8080}"
UPDATE_ON_START="${OPENCLAW_AUTO_UPDATE_ON_START:-true}"

if [[ "${UPDATE_ON_START,,}" == "true" ]]; then
  echo "[railway-entrypoint] auto-update enabled: trying latest openclaw package"
  if pnpm dlx openclaw@latest --version >/tmp/openclaw-auto-update.log 2>&1; then
    echo "[railway-entrypoint] launching latest openclaw from npm"
    exec pnpm dlx openclaw@latest gateway --allow-unconfigured --bind lan --port "${PORT_VALUE}"
  fi

  echo "[railway-entrypoint] latest package bootstrap failed; fallback to bundled dist"
  tail -n 40 /tmp/openclaw-auto-update.log || true
fi

echo "[railway-entrypoint] launching bundled openclaw build"
exec node dist/index.js gateway --allow-unconfigured --bind lan --port "${PORT_VALUE}"

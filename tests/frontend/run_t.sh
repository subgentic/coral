cd tests/frontend && { [ -d node_modules/chrome-remote-interface ] || npm ci --no-audit --no-fund >/dev/null 2>&1; }
CORAL_TELEMETRY_DISABLED=1 node run_cdp_suites.mjs --only new_team_opens_orchestrator --timeout 240 --retries 0 2>&1 | grep -E "^(PASS|FAIL)|suites passed|DIAG|rror" | cut -c1-600

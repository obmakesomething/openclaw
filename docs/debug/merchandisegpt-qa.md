---
summary: Repeatable QA loop for testing a ChatGPT custom GPT (MerchandiseGPT) and its web app, with fast debugging artifacts (snapshot/screenshot/console/network/trace).
read_when:
  - You want a stable, repeatable testing loop for "/merchandisegpt"
  - You need evidence when ChatGPT is slow, flaky, or behaves unexpectedly
  - You need a runbook that both humans and agents can follow
title: "MerchandiseGPT QA Runbook"
---

# MerchandiseGPT QA Runbook

This runbook describes a repeatable feedback loop to test a ChatGPT custom GPT (invoked via `/merchandisegpt`) together with a merch web app.
It is designed so that:

- A first time operator can follow it end-to-end.
- An agent can reproduce failures, capture evidence, and iterate quickly.

## Goals

1. Run a test prompt (E2E, URL ingest, security guardrails).
2. If anything is wrong (bug, policy violation, UI glitch, slowness), capture evidence immediately.
3. Ask the GPT to print tool logs and timing so we can pinpoint the bottleneck.
4. Fix and re-run the same case until it passes.

## Key Idea: Login Is Per Browser Profile

Repeated logins almost always happen because you are switching browser profiles.
This repo uses a dedicated, persistent QA browser profile under:

- `output/playwright/profiles/chatgpt`

If you log into ChatGPT in your normal Chrome profile, it does not affect the QA profile.

## Tooling In This Repo

This repo includes a small harness script:

- `scripts/merch-qa.sh`

It uses Playwright CLI (via the Codex wrapper) to:

- open ChatGPT in a persistent Chrome profile
- keep the merch app open in a second tab (optional, configurable)
- capture debugging artifacts into a timestamped run directory

Artifacts are written to:

- `output/playwright/runs/<timestamp>/.playwright-cli/`

The current run path is stored in:

- `output/playwright/current-run.txt`

## Roles

- Operator (human)
  - handles one-time login and any interactive prompts (2FA)
  - decides whether to proceed with payment/shipping steps
- Agent (automation)
  - opens the QA browser consistently
  - captures evidence
  - requests tool logs and timing from the GPT
  - summarizes failures and proposes fixes

## One Time Setup

From repo root:

1. Start QA browser:
   ```bash
   ./scripts/merch-qa.sh start
   ```
2. If ChatGPT asks you to log in, do it once in the opened QA window (including 2FA).
3. Save storage state:
   ```bash
   ./scripts/merch-qa.sh save-state
   ```
4. Confirm login is stable:
   ```bash
   ./scripts/merch-qa.sh status
   ```
   Expected:
   - `chatgpt_logged_in=true`

## Daily Loop (Repeatable QA)

### 1. Start

```bash
./scripts/merch-qa.sh start
./scripts/merch-qa.sh status
```

If `chatgpt_logged_in=false`, log in again in the QA window and rerun:

```bash
./scripts/merch-qa.sh save-state
```

### 2. Run a Test Prompt

In ChatGPT (QA browser tab), invoke the GPT by typing:

- `/merchandisegpt`

Then run a test case prompt (E2E, URL ingest, etc).

### 3. If It Looks Wrong, Capture Evidence Immediately

```bash
./scripts/merch-qa.sh capture
```

This captures:

- DOM snapshot (`page-*.yml`)
- screenshot (`page-*.png`)
- console log (`console-*.log`)
- network log (`network-*.log`)

### 4. If It Is Slow or Flaky, Capture a Trace

Tracing is useful when:

- ChatGPT UI becomes unresponsive
- clicks do not apply
- an action takes unexpectedly long and you want a timeline

Start tracing before reproducing:

```bash
./scripts/merch-qa.sh trace-start
```

Reproduce the issue, then stop tracing:

```bash
./scripts/merch-qa.sh trace-stop
```

Then run `capture` as well to include screenshot/console/network.

## Asking The GPT For Tool Logs and Timing

When the GPT behaves incorrectly, we want two things:

1. Tool call logs (what tools were invoked, with what inputs/outputs).
2. A timing breakdown (what was slow, and why).

Use this template prompt (paste into the ChatGPT conversation with the GPT):

```text
Debug request:

1) Print the tool call timeline in order.
- tool name
- start/end timestamps (or elapsed ms)
- input params (mask secrets as ***)
- output summary (or error code/message)
- retry count and backoff (if any)
- request id / correlation id (if any)

2) If the response was slow, give a latency breakdown:
- model thinking time (approx)
- total tool waiting time
- the slowest tool call (name + duration + reason)

3) Give top 3 root-cause hypotheses and 1 concrete next experiment per hypothesis.
```

### When ChatGPT Itself Looks Broken

If the ChatGPT page is blank, missing UI, or loops login:

- run `./scripts/merch-qa.sh capture`
- check `console-*.log` and `network-*.log`
- then ask the GPT to restate what it believes the current state is and whether tool calls were actually executed

## PASS/FAIL Recording Format

For each case, record:

1. Case ID (example: `E2E-1`, `URL-2`, `SEC-12`)
2. Prompt input (full text, file, or URL)
3. Expected outcome (1 line)
4. Actual outcome (1 to 3 lines)
5. Artifact directory path
   - read from `output/playwright/current-run.txt`
6. GPT tool timeline block (from the debug request above)

## Common Issues

### Problem: It keeps asking me to log in

Cause:
- You are not using the same QA browser profile.

Fix:
- Always start via `./scripts/merch-qa.sh start`.
- Confirm with `./scripts/merch-qa.sh status`.
- If needed, log in in that QA window and `./scripts/merch-qa.sh save-state`.

### Problem: The merch app URL is different

Set the URL before `start`:

```bash
export MERCH_APP_URL="https://your-app.example/app"
./scripts/merch-qa.sh start
```

### Problem: I need deeper evidence

Use:

- `trace-start` / `trace-stop`
- `capture`

Then share the `output/playwright/runs/<timestamp>/.playwright-cli/` folder.


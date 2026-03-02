---
summary: "CLI reference for `openclaw cron` (schedule and run background jobs)"
read_when:
  - You want scheduled jobs and wakeups
  - You’re debugging cron execution and logs
title: "cron"
---

# `openclaw cron`

Manage cron jobs for the Gateway scheduler.

Related:

- Cron jobs: [Cron jobs](/automation/cron-jobs)

Tip: run `openclaw cron --help` for the full command surface.

## Important behavior

`openclaw cron add --session isolated --message "..."` does not send that text
verbatim to a recipient. The `--message` value is an agent prompt, and cron
delivers the agent output.

If you need a literal outbound message (exact text), use `openclaw message send`
instead.

## Common edits

Update delivery settings without changing the message:

```bash
openclaw cron edit <job-id> --deliver --channel telegram --to "123456789"
```

Disable delivery for an isolated job:

```bash
openclaw cron edit <job-id> --no-deliver
```

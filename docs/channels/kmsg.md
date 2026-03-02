---
summary: "KakaoTalk messaging through the kmsg macOS CLI"
read_when:
  - You want OpenClaw to send KakaoTalk messages
  - You are setting up the kmsg plugin channel
title: "KakaoTalk (kmsg)"
---

# KakaoTalk (plugin)

`kmsg` lets OpenClaw send KakaoTalk messages through a local macOS KakaoTalk app session.

Status: supported via plugin for outbound text and image delivery.

## Plugin required

Install the channel plugin:

```bash
openclaw plugins install ./extensions/kmsg
```

## Prerequisites

- macOS with KakaoTalk desktop app installed
- `kmsg` CLI installed and executable
- Accessibility permission granted for `kmsg`

Quick check:

```bash
kmsg --version
kmsg status
```

## Configure

Minimal config:

```json5
{
  channels: {
    kmsg: {
      enabled: true,
      cliPath: "kmsg",
      deepRecovery: false,
      traceAx: false,
      keepWindow: false,
    },
  },
}
```

Per-account config is also supported:

```json5
{
  channels: {
    kmsg: {
      accounts: {
        personal: {
          enabled: true,
          cliPath: "/Users/you/.local/bin/kmsg",
        },
      },
    },
  },
}
```

## Behavior and limitations

- Supports outbound text (`kmsg send`) and image (`kmsg send-image`) delivery.
- `mediaUrl` replies are downloaded to a temporary local file before sending.
- Inbound monitoring is not implemented yet. This channel currently focuses on sending.

## Troubleshooting

- `kmsg status` fails: confirm accessibility permission and KakaoTalk app state.
- `CHAT_NOT_FOUND`: verify the exact chat room name passed in `To`.
- `kmsg` not found: set `channels.kmsg.cliPath` to the absolute binary path.

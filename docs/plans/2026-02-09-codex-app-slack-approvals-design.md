# Codex App Integration With Slack Approvals

## Goal

Allow OpenClaw to run the Codex Desktop agent directly (not `codex` CLI) and route its approvals back to Slack so a Slack user can approve or deny command execution and file changes in real time.

## Non Goals

- Replacing OpenClaw embedded tool execution with Codex tools globally. This is a provider option, not a new default execution path.
- Streaming partial responses. Initial implementation returns the final Codex message when the turn completes.
- Cross device approvals. Approvals are intended to be handled by the initiating Slack user.

## User Experience

1. A Slack user messages OpenClaw in a DM or channel thread.
2. OpenClaw runs provider `codex-app/...` which spawns `codex app-server` and starts or resumes a Codex thread.
3. If Codex asks to run a command or apply a file change, OpenClaw posts an in thread Slack message with interactive buttons.
4. When the user clicks Approve or Deny, OpenClaw forwards that decision to Codex and continues.
5. When the turn completes, OpenClaw posts the final assistant message to Slack.

Optional: OpenClaw can include a `codex://threads/<threadId>` deep link in Slack output so the same thread can be opened in Codex Desktop UI.

## Architecture

### Provider

Introduce a new agent provider id `codex-app`. When selected, OpenClaw runs the Codex Desktop app server over stdio using newline delimited JSON messages.

Key requirements:

- Start a Codex thread with sandbox enabled for the current OpenClaw workspace.
- Use `approvalPolicy=untrusted` (when Slack context exists) so approvals are always requested and can be routed to Slack.
- Resume the existing Codex thread for the Slack conversation if one exists.

### Session Mapping

Persist the Codex `threadId` per OpenClaw `sessionKey` so Slack threads are stable across runs.

- Store the Codex thread id in `SessionEntry.cliSessionIds["codex-app"]`.
- Reuse `getCliSessionId` and `setCliSessionId` so storage is consistent with existing CLI backends.

### Slack Approval Bridge

Codex app server can send server initiated approval requests:

- `item/commandExecution/requestApproval`
- `item/fileChange/requestApproval`

OpenClaw should:

1. Create a short lived approval token and register a pending approval in memory.
2. Post a Slack message with blocks and buttons in the originating thread.
3. Wait for the button click, validate it is the initiating user, and resolve the pending approval.
4. Respond to Codex app server with the decision.

Timeouts:

- If no decision arrives within a fixed timeout, respond to Codex with `cancel` to avoid hanging runs.

### Auth Token Refresh

Codex app server may request ChatGPT auth tokens refresh via `account/chatgptAuthTokens/refresh`.

OpenClaw responds by reading Codex Desktop local auth state from `~/.codex/auth.json` and returning current `idToken` and `accessToken` when available.

## Error Handling

- Missing Codex Desktop: fail with a clear error telling the operator to install Codex.app or configure a different provider.
- Missing `~/.codex/auth.json` tokens: surface an error that the user must sign in to Codex Desktop.
- Slack interactive action expired or clicked by a different user: notify the clicker and keep waiting until timeout.

## Testing

Unit tests cover:

- NDJSON framing and request response correlation for app server messages.
- Approval registry lifecycle: create, resolve, expire, idempotency.
- Slack action value encoding and parsing, including user binding validation.

Integration testing is manual initially:

- Configure Slack to use `codex-app/default`.
- Send a prompt that triggers a command execution approval, verify Slack buttons control Codex execution.
- Confirm the thread is visible in Codex Desktop UI and can be opened via deep link.

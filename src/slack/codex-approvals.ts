import type { WebClient } from "@slack/web-api";
import { loadConfig } from "../config/config.js";
import {
  createCodexAppApproval,
  type CodexAppApprovalDecision,
} from "../infra/codex-app-approvals.js";
import { resolveSlackAccount } from "./accounts.js";
import { createSlackWebClient } from "./client.js";
import { parseSlackTarget } from "./targets.js";
import { resolveSlackBotToken } from "./token.js";

type SlackBlock = { type: string; [key: string]: unknown };

export const SLACK_CODEX_APPROVAL_ACTION_ID = "openclaw_codex_approval";
const SLACK_CODEX_APPROVAL_VALUE_PREFIX = "codexappr";

export type SlackCodexApprovalAction = {
  token: string;
  userId: string;
  decision: CodexAppApprovalDecision;
};

export function encodeSlackCodexApprovalValue(action: SlackCodexApprovalAction): string {
  return [
    SLACK_CODEX_APPROVAL_VALUE_PREFIX,
    encodeURIComponent(action.token),
    encodeURIComponent(action.userId),
    encodeURIComponent(action.decision),
  ].join("|");
}

export function parseSlackCodexApprovalValue(raw?: string | null): SlackCodexApprovalAction | null {
  if (!raw) {
    return null;
  }
  const parts = raw.split("|");
  if (parts.length !== 4 || parts[0] !== SLACK_CODEX_APPROVAL_VALUE_PREFIX) {
    return null;
  }
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  };
  const token = decode(parts[1] ?? "");
  const userId = decode(parts[2] ?? "");
  const decision = decode(parts[3] ?? "") as CodexAppApprovalDecision | null;
  if (!token || !userId || !decision) {
    return null;
  }
  if (!["accept", "acceptForSession", "decline", "cancel"].includes(decision)) {
    return null;
  }
  return { token, userId, decision };
}

async function resolveChannelId(
  client: WebClient,
  target: { kind: "user" | "channel"; id: string },
): Promise<string> {
  if (target.kind === "channel") {
    return target.id;
  }
  const response = await client.conversations.open({ users: target.id });
  const channelId = response.channel?.id;
  if (!channelId) {
    throw new Error("Failed to open Slack DM channel");
  }
  return channelId;
}

export async function sendSlackCodexApprovalRequest(params: {
  accountId: string;
  to: string;
  threadTs?: string;
  userId: string;
  title: string;
  body: string;
  details?: string;
  ttlMs?: number;
}): Promise<{
  token: string;
  message: { channelId: string; messageTs: string };
  decision: Promise<CodexAppApprovalDecision>;
}> {
  const ttlMs = params.ttlMs ?? 10 * 60_000;
  const approval = createCodexAppApproval({ ttlMs });

  const cfg = loadConfig();
  const account = resolveSlackAccount({ cfg, accountId: params.accountId });
  const token = resolveSlackBotToken(account.botToken);
  if (!token) {
    throw new Error(
      `Slack bot token missing for account "${account.accountId}" (set channels.slack.accounts.${account.accountId}.botToken or SLACK_BOT_TOKEN for default).`,
    );
  }

  const client = createSlackWebClient(token);
  const parsed = parseSlackTarget(params.to);
  if (!parsed) {
    throw new Error(`Invalid Slack target: ${params.to}`);
  }
  const channelId = await resolveChannelId(client, { kind: parsed.kind, id: parsed.id });

  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: { type: "mrkdwn", text: `*${params.title}*\n${params.body}` },
    },
  ];
  if (params.details?.trim()) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: params.details.trim() } });
  }
  blocks.push({
    type: "actions",
    elements: [
      {
        type: "button",
        text: { type: "plain_text", text: "Approve", emoji: true },
        style: "primary",
        action_id: SLACK_CODEX_APPROVAL_ACTION_ID,
        value: encodeSlackCodexApprovalValue({
          token: approval.token,
          userId: params.userId,
          decision: "accept",
        }),
      },
      {
        type: "button",
        text: { type: "plain_text", text: "Approve (Session)", emoji: true },
        action_id: SLACK_CODEX_APPROVAL_ACTION_ID,
        value: encodeSlackCodexApprovalValue({
          token: approval.token,
          userId: params.userId,
          decision: "acceptForSession",
        }),
      },
      {
        type: "button",
        text: { type: "plain_text", text: "Deny", emoji: true },
        style: "danger",
        action_id: SLACK_CODEX_APPROVAL_ACTION_ID,
        value: encodeSlackCodexApprovalValue({
          token: approval.token,
          userId: params.userId,
          decision: "decline",
        }),
      },
    ],
  });

  const response = await client.chat.postMessage({
    channel: channelId,
    text: params.title,
    blocks,
    thread_ts: params.threadTs,
  });
  const messageTs = response.ts;
  if (!messageTs) {
    throw new Error("Slack approval message did not return message ts");
  }

  return {
    token: approval.token,
    message: { channelId, messageTs },
    decision: approval.promise,
  };
}

import type { SlackActionMiddlewareArgs } from "@slack/bolt";
import type { SlackMonitorContext } from "../context.js";
import { resolveCodexAppApproval } from "../../../infra/codex-app-approvals.js";
import {
  parseSlackCodexApprovalValue,
  SLACK_CODEX_APPROVAL_ACTION_ID,
} from "../../codex-approvals.js";

type SlackBlock = { type: string; [key: string]: unknown };

function formatDecisionLabel(decision: string): string {
  if (decision === "accept") {
    return "Approved";
  }
  if (decision === "acceptForSession") {
    return "Approved for session";
  }
  if (decision === "decline") {
    return "Denied";
  }
  if (decision === "cancel") {
    return "Canceled";
  }
  return decision;
}

export function registerSlackCodexApprovalEvents(params: { ctx: SlackMonitorContext }) {
  const appWithAction = params.ctx.app as unknown as {
    action?: (actionId: string, cb: (args: SlackActionMiddlewareArgs) => Promise<void>) => void;
  };
  if (typeof appWithAction.action !== "function") {
    return;
  }
  (
    params.ctx.app as unknown as {
      action: NonNullable<(typeof params.ctx.app & { action?: unknown })["action"]>;
    }
  ).action(SLACK_CODEX_APPROVAL_ACTION_ID, async (args: SlackActionMiddlewareArgs) => {
    const { ack, body, respond } = args;
    const action = args.action as { value?: string };
    await ack();

    const respondFn =
      respond ??
      (async (payload: { text: string; response_type?: string }) => {
        const channelId = body.channel?.id;
        const userId = body.user?.id;
        if (!channelId || !userId) {
          return;
        }
        await params.ctx.app.client.chat.postEphemeral({
          token: params.ctx.botToken,
          channel: channelId,
          user: userId,
          text: payload.text,
        });
      });

    const parsed = parseSlackCodexApprovalValue(action?.value);
    if (!parsed) {
      await respondFn({ text: "Sorry, that approval button is no longer valid." });
      return;
    }

    const clickerId = body.user?.id ?? "";
    if (clickerId && parsed.userId !== clickerId) {
      await respondFn({ text: "That approval is for another user." });
      return;
    }

    const resolved = resolveCodexAppApproval(parsed.token, parsed.decision);
    if (!resolved) {
      await respondFn({ text: "That approval request has already been resolved or expired." });
      return;
    }

    const channelId = body.channel?.id;
    const messageTs =
      ("message" in body &&
      body.message &&
      typeof body.message === "object" &&
      "ts" in body.message &&
      typeof body.message.ts === "string"
        ? body.message.ts
        : undefined) ??
      ("container" in body &&
      body.container &&
      typeof body.container === "object" &&
      "message_ts" in body.container &&
      typeof body.container.message_ts === "string"
        ? body.container.message_ts
        : undefined);
    if (!channelId || !messageTs) {
      return;
    }

    const blocksRaw =
      "message" in body &&
      body.message &&
      typeof body.message === "object" &&
      "blocks" in body.message &&
      Array.isArray(body.message.blocks)
        ? (body.message.blocks as SlackBlock[])
        : [];
    const cleaned: SlackBlock[] = blocksRaw.filter((block) => block.type !== "actions");
    cleaned.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `${formatDecisionLabel(parsed.decision)} by <@${clickerId}>`,
        },
      ],
    });

    await params.ctx.app.client.chat.update({
      token: params.ctx.botToken,
      channel: channelId,
      ts: messageTs,
      text: formatDecisionLabel(parsed.decision),
      blocks: cleaned,
    });
  });
}

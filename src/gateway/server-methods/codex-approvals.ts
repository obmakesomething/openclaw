import type { GatewayRequestHandlers } from "./types.js";
import { sendSlackCodexApprovalRequest } from "../../slack/codex-approvals.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import { respondUnavailableOnThrow } from "./nodes.helpers.js";

function readNonEmptyString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  return typeof value === "string" ? value.trim() : "";
}

function readOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function clampTtlMs(value: unknown, fallbackMs: number): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? value : fallbackMs;
  const ms = Math.max(1, Math.floor(raw));
  // Keep requests bounded; Slack approvals are inherently interactive.
  return Math.min(ms, 15 * 60_000);
}

export const codexApprovalsHandlers: GatewayRequestHandlers = {
  "codex.approval.request": async ({ params, respond }) => {
    const obj = params;
    const accountId = readNonEmptyString(obj, "accountId");
    const to = readNonEmptyString(obj, "to");
    const userId = readNonEmptyString(obj, "userId");
    const title = readNonEmptyString(obj, "title");
    const body = readNonEmptyString(obj, "body");
    const threadTs = readOptionalString(obj, "threadTs");
    const details = readOptionalString(obj, "details");
    const ttlMs = clampTtlMs(obj.ttlMs, 10 * 60_000);

    if (!accountId || !to || !userId || !title || !body) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          "accountId,to,userId,title,body are required (non-empty strings)",
        ),
      );
      return;
    }

    await respondUnavailableOnThrow(respond, async () => {
      const approval = await sendSlackCodexApprovalRequest({
        accountId,
        to,
        threadTs,
        userId,
        title,
        body,
        details,
        ttlMs,
      });
      const decision = await approval.decision;
      respond(true, { decision }, undefined);
    });
  },
};

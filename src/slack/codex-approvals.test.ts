import { describe, expect, it } from "vitest";
import {
  encodeSlackCodexApprovalValue,
  parseSlackCodexApprovalValue,
  type SlackCodexApprovalAction,
} from "./codex-approvals.js";

describe("slack codex approvals action value", () => {
  it("round trips token userId and decision", () => {
    const action: SlackCodexApprovalAction = {
      token: "tok-123",
      userId: "U123",
      decision: "acceptForSession",
    };
    const encoded = encodeSlackCodexApprovalValue(action);
    expect(parseSlackCodexApprovalValue(encoded)).toEqual(action);
  });

  it("rejects malformed values", () => {
    expect(parseSlackCodexApprovalValue("")).toBeNull();
    expect(parseSlackCodexApprovalValue("other|x|y|z")).toBeNull();
    expect(parseSlackCodexApprovalValue("codexappr|only|two")).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCodexAppApproval,
  resolveCodexAppApproval,
  type CodexAppApprovalDecision,
} from "./codex-app-approvals.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("codex app approvals registry", () => {
  it("resolves an approval decision exactly once", async () => {
    vi.useFakeTimers();

    const { token, promise } = createCodexAppApproval({ ttlMs: 10_000 });
    const decision: CodexAppApprovalDecision = "accept";

    expect(resolveCodexAppApproval(token, decision)).toBe(true);
    expect(resolveCodexAppApproval(token, "decline")).toBe(false);

    await expect(promise).resolves.toBe("accept");
  });

  it("expires and resolves to cancel when no decision is provided", async () => {
    vi.useFakeTimers();

    const { token, promise } = createCodexAppApproval({ ttlMs: 100 });

    const resolved = expect(promise).resolves.toBe("cancel");
    vi.advanceTimersByTime(101);
    await vi.runOnlyPendingTimersAsync();

    await resolved;
    expect(resolveCodexAppApproval(token, "accept")).toBe(false);
  });
});

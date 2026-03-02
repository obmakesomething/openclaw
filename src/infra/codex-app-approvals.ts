import crypto from "node:crypto";

export type CodexAppApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

type PendingApproval = {
  token: string;
  createdAt: number;
  expiresAt: number;
  timeout: ReturnType<typeof setTimeout>;
  resolve: (decision: CodexAppApprovalDecision) => void;
};

const PENDING_APPROVALS = new Map<string, PendingApproval>();

export function createCodexAppApproval(params: { ttlMs: number }): {
  token: string;
  createdAt: number;
  expiresAt: number;
  promise: Promise<CodexAppApprovalDecision>;
} {
  const ttlMs = Math.max(1, Math.floor(params.ttlMs));
  const createdAt = Date.now();
  const expiresAt = createdAt + ttlMs;

  // Extremely defensive loop to avoid map collisions.
  let token = crypto.randomUUID();
  while (PENDING_APPROVALS.has(token)) {
    token = crypto.randomUUID();
  }

  let resolveFn: ((decision: CodexAppApprovalDecision) => void) | null = null;

  const promise = new Promise<CodexAppApprovalDecision>((resolve, reject) => {
    resolveFn = resolve;
    // Approvals expiring is expected; callers should treat it like a "cancel" decision.
    // Avoid rejections here to prevent unhandled rejections in long-lived processes.
    void reject;
  });

  const timeout = setTimeout(() => {
    const current = PENDING_APPROVALS.get(token);
    if (!current) {
      return;
    }
    PENDING_APPROVALS.delete(token);
    current.resolve("cancel");
  }, ttlMs);

  if (!resolveFn) {
    clearTimeout(timeout);
    throw new Error("Failed to create Codex approval promise");
  }

  PENDING_APPROVALS.set(token, {
    token,
    createdAt,
    expiresAt,
    timeout,
    resolve: resolveFn,
  });

  return { token, createdAt, expiresAt, promise };
}

export function resolveCodexAppApproval(
  token: string,
  decision: CodexAppApprovalDecision,
): boolean {
  const entry = PENDING_APPROVALS.get(token);
  if (!entry) {
    return false;
  }
  clearTimeout(entry.timeout);
  PENDING_APPROVALS.delete(token);
  entry.resolve(decision);
  return true;
}

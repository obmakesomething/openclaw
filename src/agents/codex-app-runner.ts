import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ThinkLevel } from "../auto-reply/thinking.js";
import type { OpenClawConfig } from "../config/config.js";
import type { NodeSession } from "../gateway/node-registry.js";
import type { CodexAppApprovalDecision } from "../infra/codex-app-approvals.js";
import type { EmbeddedPiRunResult } from "./pi-embedded-runner.js";
import { loadConfig } from "../config/config.js";
import {
  isNodeCommandAllowed,
  resolveNodeCommandAllowlist,
} from "../gateway/node-command-policy.js";
import { getCodexAppNodeRegistry } from "../infra/codex-app-node-registry.js";
import { sendSlackCodexApprovalRequest } from "../slack/codex-approvals.js";
import { VERSION } from "../version.js";
import { createNdjsonRpcPeer, type NdjsonRpcServerRequest } from "./codex-app/ndjson-rpc.js";

type CodexSandbox = "read-only" | "workspace-write" | "danger-full-access";
type CodexApprovalPolicy = "untrusted" | "on-failure" | "on-request" | "never";

type CodexThreadStartResult = {
  thread?: { id?: string };
  model?: string;
  modelProvider?: string;
  approvalPolicy?: string;
  sandbox?: unknown;
  cwd?: string;
};

type CodexTurnStartResult = { turn?: { id?: string } };

function resolveCodexDesktopBinary(): string {
  const override = process.env.OPENCLAW_CODEX_DESKTOP_BIN?.trim();
  if (override) {
    return override;
  }
  if (process.platform === "darwin") {
    const candidate = "/Applications/Codex.app/Contents/Resources/codex";
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "codex";
}

function homedirFile(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}

async function readCodexDesktopAuthTokens(): Promise<{ idToken: string; accessToken: string }> {
  const authPath = homedirFile(".codex", "auth.json");
  const raw = await fs.promises.readFile(authPath, "utf-8");
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid Codex auth.json format");
  }
  const rec = parsed as Record<string, unknown>;
  const tokens = rec.tokens ?? rec.token ?? rec.authTokens;
  const tokensRec =
    tokens && typeof tokens === "object" && !Array.isArray(tokens)
      ? (tokens as Record<string, unknown>)
      : null;
  const idToken =
    (typeof tokensRec?.id_token === "string" ? tokensRec.id_token : undefined) ??
    (typeof tokensRec?.idToken === "string" ? tokensRec.idToken : undefined) ??
    (typeof rec.id_token === "string" ? rec.id_token : undefined) ??
    (typeof rec.idToken === "string" ? rec.idToken : undefined);
  const accessToken =
    (typeof tokensRec?.access_token === "string" ? tokensRec.access_token : undefined) ??
    (typeof tokensRec?.accessToken === "string" ? tokensRec.accessToken : undefined) ??
    (typeof rec.access_token === "string" ? rec.access_token : undefined) ??
    (typeof rec.accessToken === "string" ? rec.accessToken : undefined);

  if (!idToken || !accessToken) {
    throw new Error("Codex Desktop auth tokens missing. Sign in to Codex Desktop and retry.");
  }
  return { idToken, accessToken };
}

function defaultApprovalPolicy(params: { surface?: string | null }): CodexApprovalPolicy {
  // Slack can render interactive buttons; default to untrusted so Codex asks.
  if (params.surface?.trim().toLowerCase() === "slack") {
    return "untrusted";
  }
  return "on-request";
}

function formatFileChangeDetails(params: { item: unknown; workspaceDir: string }): {
  title: string;
  body: string;
  details?: string;
} {
  const itemRec =
    params.item && typeof params.item === "object" && !Array.isArray(params.item)
      ? (params.item as Record<string, unknown>)
      : null;
  const changesRaw = itemRec?.changes;
  const changes = Array.isArray(changesRaw) ? changesRaw : [];
  const maxItems = 10;
  const summarized = changes.slice(0, maxItems).map((change) => {
    const c =
      change && typeof change === "object" && !Array.isArray(change)
        ? (change as Record<string, unknown>)
        : null;
    const absPath = typeof c?.path === "string" ? c.path : "";
    const rel =
      absPath && absPath.startsWith(params.workspaceDir)
        ? path.relative(params.workspaceDir, absPath)
        : absPath;
    let kindType = "";
    if (c?.kind && typeof c.kind === "object" && !Array.isArray(c.kind)) {
      const t = (c.kind as Record<string, unknown>).type;
      if (typeof t === "string") {
        kindType = t;
      } else if (typeof t === "number" || typeof t === "boolean") {
        kindType = String(t);
      }
    }
    const kindLabel = kindType ? kindType : "change";
    return rel ? `- ${kindLabel}: \`${rel}\`` : `- ${kindLabel}`;
  });
  const body = summarized.length > 0 ? summarized.join("\n") : "One or more file changes.";

  const detailsParts: string[] = [];
  for (const change of changes.slice(0, 3)) {
    const c =
      change && typeof change === "object" && !Array.isArray(change)
        ? (change as Record<string, unknown>)
        : null;
    const absPath = typeof c?.path === "string" ? c.path : "";
    const rel =
      absPath && absPath.startsWith(params.workspaceDir)
        ? path.relative(params.workspaceDir, absPath)
        : absPath;
    const diff = typeof c?.diff === "string" ? c.diff : "";
    if (!rel || !diff) {
      continue;
    }
    const trimmed = diff.length > 1500 ? `${diff.slice(0, 1500)}\n...` : diff;
    detailsParts.push(`*${rel}*\n\`\`\`\n${trimmed}\n\`\`\``);
  }
  const details = detailsParts.length > 0 ? detailsParts.join("\n\n") : undefined;

  return {
    title: "Codex wants to apply file changes",
    body,
    details,
  };
}

function formatCommandExecutionDetails(params: { item: unknown }): {
  title: string;
  body: string;
  details?: string;
} {
  const itemRec =
    params.item && typeof params.item === "object" && !Array.isArray(params.item)
      ? (params.item as Record<string, unknown>)
      : null;
  const command = typeof itemRec?.command === "string" ? itemRec.command : "";
  const cwd = typeof itemRec?.cwd === "string" ? itemRec.cwd : "";
  const body = command
    ? `Command: \`${command}\`${cwd ? `\nCwd: \`${cwd}\`` : ""}`
    : "Command run.";
  return { title: "Codex wants to run a command", body };
}

async function requestSlackApproval(params: {
  accountId: string;
  to: string;
  threadTs?: string;
  userId: string;
  title: string;
  body: string;
  details?: string;
  timeoutMs: number;
}): Promise<"accept" | "acceptForSession" | "decline" | "cancel"> {
  const approval = await sendSlackCodexApprovalRequest({
    accountId: params.accountId,
    to: params.to,
    threadTs: params.threadTs,
    userId: params.userId,
    title: params.title,
    body: params.body,
    details: params.details,
    ttlMs: params.timeoutMs,
  });
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const timer: Promise<CodexAppApprovalDecision> = new Promise((resolve) => {
    timeout = setTimeout(() => resolve("cancel"), params.timeoutMs);
  });
  const safeDecision: Promise<CodexAppApprovalDecision> = approval.decision.catch(
    (): CodexAppApprovalDecision => "cancel",
  );
  const decision = await Promise.race([safeDecision, timer]);
  if (timeout) {
    clearTimeout(timeout);
  }
  return decision;
}

function normalizeNodeKey(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "");
}

function pickCodexNodeId(nodes: NodeSession[], query?: string): string {
  const q = String(query ?? "").trim();
  if (!q) {
    if (nodes.length === 1) {
      return nodes[0].nodeId;
    }
    const darwin = nodes.filter((n) => (n.platform ?? "").toLowerCase().includes("darwin"));
    if (darwin.length === 1) {
      return darwin[0].nodeId;
    }
    const mac = nodes.filter((n) => (n.platform ?? "").toLowerCase().includes("mac"));
    if (mac.length === 1) {
      return mac[0].nodeId;
    }
    throw new Error(
      `codex-app node required (multiple nodes support codex.app.run). Set OPENCLAW_CODEX_APP_NODE to a node id/name.`,
    );
  }

  const qNorm = normalizeNodeKey(q);
  const matches = nodes.filter((n) => {
    if (n.nodeId === q) {
      return true;
    }
    if (typeof n.remoteIp === "string" && n.remoteIp === q) {
      return true;
    }
    const name = typeof n.displayName === "string" ? n.displayName.trim() : "";
    if (name && normalizeNodeKey(name) === qNorm) {
      return true;
    }
    if (q.length >= 6 && n.nodeId.startsWith(q)) {
      return true;
    }
    return false;
  });
  if (matches.length === 1) {
    return matches[0].nodeId;
  }
  if (matches.length === 0) {
    const known = nodes
      .map((n) => n.displayName || n.remoteIp || n.nodeId)
      .filter(Boolean)
      .join(", ");
    throw new Error(`unknown codex node: ${q}${known ? ` (known: ${known})` : ""}`);
  }
  throw new Error(
    `ambiguous codex node: ${q} (matches: ${matches
      .map((n) => n.displayName || n.remoteIp || n.nodeId)
      .join(", ")})`,
  );
}

function shouldDelegateToNode(): boolean {
  if (process.env.OPENCLAW_CODEX_APP_FORCE_NODE?.trim() === "1") {
    return true;
  }
  const overrideBin = process.env.OPENCLAW_CODEX_DESKTOP_BIN?.trim();
  if (overrideBin) {
    return false;
  }
  // Codex Desktop is currently macOS-first; remote gateways typically run on Linux.
  if (process.platform !== "darwin") {
    return true;
  }
  return false;
}

async function runCodexAppAgentViaNode(params: {
  sessionId: string;
  sessionKey?: string;
  sessionFile: string;
  workspaceDir: string;
  config?: OpenClawConfig;
  prompt: string;
  provider: string;
  model?: string;
  thinkLevel?: ThinkLevel;
  timeoutMs: number;
  runId: string;
  extraSystemPrompt?: string;
  codexThreadId?: string;
  surface?: string;
  accountId?: string;
  messageTo?: string;
  messageThreadId?: string | number;
  senderId?: string;
}): Promise<EmbeddedPiRunResult> {
  const registry = getCodexAppNodeRegistry();
  if (!registry) {
    throw new Error(
      "codex-app delegation unavailable (no gateway node registry). Start a gateway with a paired node host, or run codex-app on macOS.",
    );
  }
  const connected = registry.listConnected();
  const candidates = connected.filter((n) =>
    Array.isArray(n.commands) ? n.commands.includes("codex.app.run") : false,
  );
  if (candidates.length === 0) {
    throw new Error(
      "No connected node supports codex.app.run. Start/upgrade your node host, then retry.",
    );
  }
  const query = process.env.OPENCLAW_CODEX_APP_NODE?.trim() || "";
  const nodeId = pickCodexNodeId(candidates, query);
  const node = registry.get(nodeId);
  if (!node) {
    throw new Error(`Selected codex node not connected: ${nodeId}`);
  }
  const cfg = params.config ?? loadConfig();
  const allowlist = resolveNodeCommandAllowlist(cfg, node);
  const allowed = isNodeCommandAllowed({
    command: "codex.app.run",
    declaredCommands: node.commands,
    allowlist,
  });
  if (!allowed.ok) {
    throw new Error(`codex.app.run not allowed on node ${nodeId}: ${allowed.reason}`);
  }

  const invokeTimeoutMs = Math.min(params.timeoutMs + 30_000, 60 * 60_000);
  const res = await registry.invoke({
    nodeId,
    command: "codex.app.run",
    params: {
      sessionId: params.sessionId,
      sessionKey: params.sessionKey ?? null,
      sessionFile: params.sessionFile,
      workspaceDir: params.workspaceDir,
      prompt: params.prompt,
      provider: params.provider,
      model: params.model ?? null,
      timeoutMs: params.timeoutMs,
      runId: params.runId,
      extraSystemPrompt: params.extraSystemPrompt ?? null,
      codexThreadId: params.codexThreadId ?? null,
      surface: params.surface ?? null,
      accountId: params.accountId ?? null,
      messageTo: params.messageTo ?? null,
      messageThreadId: params.messageThreadId ?? null,
      senderId: params.senderId ?? null,
    },
    timeoutMs: invokeTimeoutMs,
    idempotencyKey: params.runId,
  });
  if (!res.ok) {
    throw new Error(res.error?.message ?? "node invoke failed");
  }
  const payload = res.payloadJSON ? (JSON.parse(res.payloadJSON) as unknown) : res.payload;
  return payload as EmbeddedPiRunResult;
}

export async function runCodexAppAgent(params: {
  sessionId: string;
  sessionKey?: string;
  sessionFile: string;
  workspaceDir: string;
  config?: OpenClawConfig;
  prompt: string;
  provider: string;
  model?: string;
  thinkLevel?: ThinkLevel;
  timeoutMs: number;
  runId: string;
  extraSystemPrompt?: string;
  codexThreadId?: string;
  surface?: string;
  accountId?: string;
  messageTo?: string;
  messageThreadId?: string | number;
  senderId?: string;
  approvalRequester?: (req: {
    title: string;
    body: string;
    details?: string;
    timeoutMs: number;
  }) => Promise<CodexAppApprovalDecision>;
}): Promise<EmbeddedPiRunResult> {
  if (shouldDelegateToNode()) {
    return await runCodexAppAgentViaNode(params);
  }

  const startedAt = Date.now();
  const codexBin = resolveCodexDesktopBinary();
  const child = spawn(codexBin, ["app-server"], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stderrChunks: string[] = [];
  child.stderr?.on("data", (chunk: Buffer) => {
    // Keep a bounded stderr buffer for debugging errors.
    stderrChunks.push(chunk.toString("utf8"));
    if (stderrChunks.length > 50) {
      stderrChunks.shift();
    }
  });

  const itemById = new Map<string, unknown>();
  let threadId = params.codexThreadId?.trim() || "";
  let turnId = "";
  let lastAgentText = "";
  let lastApprovalDecision: CodexAppApprovalDecision | null = null;
  let turnDoneResolve: ((value: { status: string; error?: unknown }) => void) | null = null;
  const turnDone = new Promise<{ status: string; error?: unknown }>((resolve) => {
    turnDoneResolve = resolve;
  });

  const input = child.stdout;
  const output = child.stdin;
  if (!input || !output) {
    child.kill("SIGKILL");
    throw new Error("Codex Desktop app-server stdio unavailable");
  }

  const peer = createNdjsonRpcPeer({
    input,
    output,
    onNotification: (note) => {
      if (note.method === "item/started" || note.method === "item/completed") {
        const p =
          note.params && typeof note.params === "object" && !Array.isArray(note.params)
            ? (note.params as Record<string, unknown>)
            : null;
        const item =
          p?.item && typeof p.item === "object" && !Array.isArray(p.item)
            ? (p.item as Record<string, unknown>)
            : null;
        const itemId = typeof item?.id === "string" ? item.id : "";
        if (itemId) {
          itemById.set(itemId, p?.item);
        }
        const itemType = typeof item?.type === "string" ? item.type : "";
        const nThreadId = typeof p?.threadId === "string" ? p.threadId : "";
        const nTurnId = typeof p?.turnId === "string" ? p.turnId : "";
        if (
          itemType === "agentMessage" &&
          note.method === "item/completed" &&
          nThreadId &&
          nThreadId === threadId &&
          nTurnId &&
          nTurnId === turnId
        ) {
          const text = typeof item?.text === "string" ? item.text : "";
          if (text.trim()) {
            lastAgentText = text;
          }
        }
      }

      if (note.method === "turn/completed") {
        const p =
          note.params && typeof note.params === "object" && !Array.isArray(note.params)
            ? (note.params as Record<string, unknown>)
            : null;
        const nThreadId = typeof p?.threadId === "string" ? p.threadId : "";
        const turn =
          p?.turn && typeof p.turn === "object" && !Array.isArray(p.turn)
            ? (p.turn as Record<string, unknown>)
            : null;
        const nTurnId = typeof turn?.id === "string" ? turn.id : "";
        const status = typeof turn?.status === "string" ? turn.status : "unknown";
        const error = turn?.error;
        if (nThreadId === threadId && nTurnId === turnId && turnDoneResolve) {
          turnDoneResolve({ status, error });
        }
      }
    },
    onServerRequest: async (req: NdjsonRpcServerRequest) => {
      if (req.method === "account/chatgptAuthTokens/refresh") {
        return await readCodexDesktopAuthTokens();
      }

      if (req.method === "item/fileChange/requestApproval") {
        const p =
          req.params && typeof req.params === "object" && !Array.isArray(req.params)
            ? (req.params as Record<string, unknown>)
            : null;
        const itemId = typeof p?.itemId === "string" ? p.itemId : "";
        const item = itemId ? itemById.get(itemId) : undefined;
        const formatted = formatFileChangeDetails({ item, workspaceDir: params.workspaceDir });
        const decision = await (async (): Promise<CodexAppApprovalDecision> => {
          if (params.approvalRequester) {
            return await params.approvalRequester({
              title: formatted.title,
              body: formatted.body,
              details: formatted.details,
              timeoutMs: Math.min(10 * 60_000, params.timeoutMs),
            });
          }
          const canSlack =
            params.surface?.trim().toLowerCase() === "slack" &&
            params.accountId &&
            params.messageTo &&
            params.senderId;
          if (!canSlack) {
            return "cancel";
          }
          const slackThreadTs =
            typeof params.messageThreadId === "string" ? params.messageThreadId : undefined;
          return await requestSlackApproval({
            accountId: params.accountId!,
            to: params.messageTo!,
            threadTs: slackThreadTs,
            userId: params.senderId!,
            title: formatted.title,
            body: formatted.body,
            details: formatted.details,
            timeoutMs: Math.min(10 * 60_000, params.timeoutMs),
          });
        })();
        lastApprovalDecision = decision;
        return { decision };
      }

      if (req.method === "item/commandExecution/requestApproval") {
        const p =
          req.params && typeof req.params === "object" && !Array.isArray(req.params)
            ? (req.params as Record<string, unknown>)
            : null;
        const itemId = typeof p?.itemId === "string" ? p.itemId : "";
        const item = itemId ? itemById.get(itemId) : undefined;
        const formatted = formatCommandExecutionDetails({ item });
        const decision = await (async (): Promise<CodexAppApprovalDecision> => {
          if (params.approvalRequester) {
            return await params.approvalRequester({
              title: formatted.title,
              body: formatted.body,
              details: formatted.details,
              timeoutMs: Math.min(10 * 60_000, params.timeoutMs),
            });
          }
          const canSlack =
            params.surface?.trim().toLowerCase() === "slack" &&
            params.accountId &&
            params.messageTo &&
            params.senderId;
          if (!canSlack) {
            return "cancel";
          }
          const slackThreadTs =
            typeof params.messageThreadId === "string" ? params.messageThreadId : undefined;
          return await requestSlackApproval({
            accountId: params.accountId!,
            to: params.messageTo!,
            threadTs: slackThreadTs,
            userId: params.senderId!,
            title: formatted.title,
            body: formatted.body,
            details: formatted.details,
            timeoutMs: Math.min(10 * 60_000, params.timeoutMs),
          });
        })();
        lastApprovalDecision = decision;
        return { decision };
      }

      return { decision: "cancel" };
    },
  });

  const kill = () => {
    child.kill("SIGKILL");
    peer.close();
  };
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      kill();
      reject(new Error(`Codex run timed out after ${params.timeoutMs}ms`));
    }, params.timeoutMs);
  });

  const runPromise = (async (): Promise<EmbeddedPiRunResult> => {
    await peer.request("initialize", {
      clientInfo: { name: "openclaw", version: VERSION },
    });

    const sandbox: CodexSandbox = "workspace-write";
    const approvalPolicy = defaultApprovalPolicy({ surface: params.surface });
    const modelId = params.model?.trim();
    const threadParamsBase: Record<string, unknown> = {
      cwd: params.workspaceDir,
      sandbox,
      approvalPolicy,
      ...(modelId && modelId !== "default" ? { model: modelId } : {}),
    };

    const threadResult = await (async () => {
      if (threadId) {
        try {
          return (await peer.request("thread/resume", {
            threadId,
            ...threadParamsBase,
          })) as CodexThreadStartResult;
        } catch {
          // Fall through to thread/start.
        }
      }
      const started = (await peer.request(
        "thread/start",
        threadParamsBase,
      )) as CodexThreadStartResult;
      return started;
    })();

    threadId = threadResult.thread?.id?.trim() || threadId;
    if (!threadId) {
      throw new Error("Codex thread id missing from app-server response");
    }
    const modelUsed = threadResult.model?.trim() || params.model?.trim() || "default";

    const turnStart = (await peer.request("turn/start", {
      threadId,
      input: [{ type: "text", text: params.prompt }],
    })) as CodexTurnStartResult;
    turnId = turnStart.turn?.id?.trim() || "";
    if (!turnId) {
      throw new Error("Codex turn id missing from app-server response");
    }

    const completed = await turnDone;
    const text = lastAgentText.trim();
    if (completed.status !== "completed") {
      // Codex uses "interrupted" for user-driven approval cancels/denies. Treat
      // that as a clean abort instead of throwing an error.
      if (
        completed.status === "interrupted" ||
        completed.status === "canceled" ||
        completed.status === "cancelled"
      ) {
        const interruptText = (() => {
          if (lastApprovalDecision === "decline") {
            return "Denied.";
          }
          if (lastApprovalDecision === "cancel") {
            return "Canceled.";
          }
          return "";
        })();
        return {
          payloads: interruptText ? [{ text: interruptText }] : undefined,
          meta: {
            durationMs: Date.now() - startedAt,
            aborted: true,
            agentMeta: {
              sessionId: threadId,
              provider: params.provider,
              model: modelUsed,
            },
            stopReason: completed.status,
          },
        };
      }
      const errMsg = completed.error ? JSON.stringify(completed.error) : completed.status;
      const stderrTail = stderrChunks.join("");
      throw new Error(
        `Codex turn failed: ${errMsg}${stderrTail ? `\n\ncodex stderr:\n${stderrTail}` : ""}`,
      );
    }

    return {
      payloads: text ? [{ text }] : undefined,
      meta: {
        durationMs: Date.now() - startedAt,
        agentMeta: {
          sessionId: threadId,
          provider: params.provider,
          model: modelUsed,
        },
        stopReason: "completed",
      },
    };
  })();

  try {
    return await Promise.race([runPromise, timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    kill();
  }
}

import type { OpenClawConfig } from "openclaw/plugin-sdk";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getFileExtension } from "openclaw/plugin-sdk";
import { resolveKmsgAccount } from "./accounts.js";
import { getKmsgRuntime } from "./runtime.js";

export type KmsgSendOpts = {
  cliPath?: string;
  accountId?: string;
  deepRecovery?: boolean;
  traceAx?: boolean;
  keepWindow?: boolean;
  timeoutMs?: number;
};

export type KmsgSendResult = {
  messageId: string;
  stdout?: string;
};

type KmsgResolvedOpts = {
  cfg: OpenClawConfig;
  accountId: string;
  cliPath: string;
  deepRecovery: boolean;
  traceAx: boolean;
  keepWindow: boolean;
  timeoutMs: number;
};

function buildCommonFlags(params: {
  deepRecovery: boolean;
  traceAx: boolean;
  keepWindow: boolean;
}): string[] {
  const flags: string[] = [];
  if (params.deepRecovery) {
    flags.push("--deep-recovery");
  }
  if (params.traceAx) {
    flags.push("--trace-ax");
  }
  if (params.keepWindow) {
    flags.push("--keep-window");
  }
  return flags;
}

function resolveMessageId(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return "ok";
  }
  const firstLine = trimmed.split(/\r?\n/)[0]?.trim();
  return firstLine || "ok";
}

function resolveSendOptions(opts: KmsgSendOpts): KmsgResolvedOpts {
  const runtime = getKmsgRuntime();
  const cfg = runtime.config.loadConfig();
  const account = resolveKmsgAccount({ cfg, accountId: opts.accountId });

  return {
    cfg,
    accountId: account.accountId,
    cliPath: opts.cliPath?.trim() || account.cliPath,
    deepRecovery: opts.deepRecovery ?? account.deepRecovery,
    traceAx: opts.traceAx ?? account.traceAx,
    keepWindow: opts.keepWindow ?? account.keepWindow,
    timeoutMs: opts.timeoutMs ?? account.sendTimeoutMs,
  };
}

async function runKmsg(
  argv: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  const runtime = getKmsgRuntime();
  const result = await runtime.system.runCommandWithTimeout(argv, {
    timeoutMs,
  });
  if (result.code !== 0) {
    throw new Error(
      result.stderr.trim() || result.stdout.trim() || `kmsg failed (exit ${result.code})`,
    );
  }
  return {
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

export async function sendMessageKmsg(
  to: string,
  text: string,
  opts: KmsgSendOpts = {},
): Promise<KmsgSendResult> {
  const target = to.trim();
  if (!target) {
    throw new Error("Kmsg recipient is required");
  }
  if (!text.trim()) {
    throw new Error("Kmsg message text is required");
  }

  const runtime = getKmsgRuntime();
  const resolved = resolveSendOptions(opts);
  const tableMode = runtime.channel.text.resolveMarkdownTableMode({
    cfg: resolved.cfg,
    channel: "kmsg",
    accountId: resolved.accountId,
  });
  const message = runtime.channel.text.convertMarkdownTables(text.trim(), tableMode);

  const argv = [
    resolved.cliPath,
    "send",
    target,
    message,
    ...buildCommonFlags({
      deepRecovery: resolved.deepRecovery,
      traceAx: resolved.traceAx,
      keepWindow: resolved.keepWindow,
    }),
  ];

  const { stdout } = await runKmsg(argv, resolved.timeoutMs);

  runtime.channel.activity.record({
    channel: "kmsg",
    accountId: resolved.accountId,
    direction: "outbound",
  });

  return {
    messageId: resolveMessageId(stdout),
    stdout,
  };
}

export async function sendImageKmsg(
  to: string,
  imagePath: string,
  opts: KmsgSendOpts = {},
): Promise<KmsgSendResult> {
  const target = to.trim();
  if (!target) {
    throw new Error("Kmsg recipient is required");
  }
  const localPath = imagePath.trim();
  if (!localPath) {
    throw new Error("Kmsg image path is required");
  }

  const runtime = getKmsgRuntime();
  const resolved = resolveSendOptions(opts);
  const argv = [
    resolved.cliPath,
    "send-image",
    target,
    localPath,
    ...buildCommonFlags({
      deepRecovery: resolved.deepRecovery,
      traceAx: resolved.traceAx,
      keepWindow: resolved.keepWindow,
    }),
  ];

  const { stdout } = await runKmsg(argv, resolved.timeoutMs);

  runtime.channel.activity.record({
    channel: "kmsg",
    accountId: resolved.accountId,
    direction: "outbound",
  });

  return {
    messageId: resolveMessageId(stdout),
    stdout,
  };
}

async function writeTempMediaFile(params: {
  buffer: Buffer;
  contentType?: string;
  fileName?: string;
}): Promise<string> {
  const extFromName = params.fileName ? path.extname(params.fileName) : "";
  const extFromMime = getFileExtension(params.contentType ?? undefined);
  const ext = extFromName || extFromMime || ".bin";
  const tempPath = path.join(os.tmpdir(), `openclaw-kmsg-${randomUUID()}${ext}`);
  await fs.writeFile(tempPath, params.buffer);
  return tempPath;
}

export async function sendKmsgMediaWithOptionalCaption(params: {
  to: string;
  mediaUrl: string;
  text?: string;
  accountId?: string | null;
}): Promise<KmsgSendResult> {
  const runtime = getKmsgRuntime();
  const media = await runtime.media.loadWebMedia(params.mediaUrl);
  const tempPath = await writeTempMediaFile({
    buffer: media.buffer,
    contentType: media.contentType ?? undefined,
    fileName: media.fileName ?? undefined,
  });

  try {
    const imageResult = await sendImageKmsg(params.to, tempPath, {
      accountId: params.accountId ?? undefined,
    });

    const caption = params.text?.trim();
    if (caption) {
      await sendMessageKmsg(params.to, caption, {
        accountId: params.accountId ?? undefined,
      });
    }

    return imageResult;
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

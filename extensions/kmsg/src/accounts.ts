import type { OpenClawConfig } from "openclaw/plugin-sdk";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk";
import type { KmsgAccountConfig } from "./config-schema.js";

export type ResolvedKmsgAccount = {
  accountId: string;
  enabled: boolean;
  name?: string;
  cliPath: string;
  deepRecovery: boolean;
  traceAx: boolean;
  keepWindow: boolean;
  sendTimeoutMs: number;
  statusTimeoutMs: number;
  textChunkLimit?: number;
  blockStreaming?: boolean;
  blockStreamingCoalesce?: KmsgAccountConfig["blockStreamingCoalesce"];
  config: KmsgAccountConfig;
};

const DEFAULT_SEND_TIMEOUT_MS = 45_000;
const DEFAULT_STATUS_TIMEOUT_MS = 8_000;

function listConfiguredAccountIds(cfg: OpenClawConfig): string[] {
  const accounts = cfg.channels?.kmsg?.accounts;
  if (!accounts || typeof accounts !== "object") {
    return [];
  }
  return Object.keys(accounts).filter(Boolean);
}

export function listKmsgAccountIds(cfg: OpenClawConfig): string[] {
  const ids = listConfiguredAccountIds(cfg);
  if (ids.length === 0) {
    return [DEFAULT_ACCOUNT_ID];
  }
  return ids.toSorted((a, b) => a.localeCompare(b));
}

export function resolveDefaultKmsgAccountId(cfg: OpenClawConfig): string {
  const ids = listKmsgAccountIds(cfg);
  if (ids.includes(DEFAULT_ACCOUNT_ID)) {
    return DEFAULT_ACCOUNT_ID;
  }
  return ids[0] ?? DEFAULT_ACCOUNT_ID;
}

function resolveAccountConfig(
  cfg: OpenClawConfig,
  accountId: string,
): KmsgAccountConfig | undefined {
  const accounts = cfg.channels?.kmsg?.accounts;
  if (!accounts || typeof accounts !== "object") {
    return undefined;
  }
  return accounts[accountId] as KmsgAccountConfig | undefined;
}

function mergeKmsgAccountConfig(cfg: OpenClawConfig, accountId: string): KmsgAccountConfig {
  const { accounts: _ignored, ...base } = (cfg.channels?.kmsg ?? {}) as KmsgAccountConfig & {
    accounts?: unknown;
  };
  const account = resolveAccountConfig(cfg, accountId) ?? {};
  return { ...base, ...account };
}

export function resolveKmsgAccount(params: {
  cfg: OpenClawConfig;
  accountId?: string | null;
}): ResolvedKmsgAccount {
  const accountId = normalizeAccountId(params.accountId);
  const baseEnabled = params.cfg.channels?.kmsg?.enabled !== false;
  const merged = mergeKmsgAccountConfig(params.cfg, accountId);
  const accountEnabled = merged.enabled !== false;

  return {
    accountId,
    enabled: baseEnabled && accountEnabled,
    name: merged.name?.trim() || undefined,
    cliPath: merged.cliPath?.trim() || "kmsg",
    deepRecovery: merged.deepRecovery ?? false,
    traceAx: merged.traceAx ?? false,
    keepWindow: merged.keepWindow ?? false,
    sendTimeoutMs: merged.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS,
    statusTimeoutMs: merged.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS,
    textChunkLimit: merged.textChunkLimit,
    blockStreaming: merged.blockStreaming,
    blockStreamingCoalesce: merged.blockStreamingCoalesce,
    config: merged,
  };
}

import {
  applyAccountNameToChannelSection,
  buildChannelConfigSchema,
  DEFAULT_ACCOUNT_ID,
  deleteAccountFromConfigSection,
  migrateBaseNameToDefaultAccount,
  normalizeAccountId,
  setAccountEnabledInConfigSection,
  type ChannelPlugin,
  type OpenClawConfig,
} from "openclaw/plugin-sdk";
import {
  listKmsgAccountIds,
  resolveDefaultKmsgAccountId,
  resolveKmsgAccount,
  type ResolvedKmsgAccount,
} from "./accounts.js";
import { KmsgConfigSchema } from "./config-schema.js";
import { probeKmsg } from "./probe.js";
import { getKmsgRuntime } from "./runtime.js";
import { sendKmsgMediaWithOptionalCaption, sendMessageKmsg } from "./send.js";

const meta = {
  id: "kmsg",
  label: "KakaoTalk",
  selectionLabel: "KakaoTalk (kmsg CLI)",
  detailLabel: "KakaoTalk",
  docsPath: "/channels/kmsg",
  docsLabel: "kmsg",
  blurb: "KakaoTalk delivery through the macOS kmsg CLI.",
  systemImage: "message.fill",
  aliases: ["kakao"],
  order: 95,
  quickstartAllowFrom: false,
} as const;

function normalizeTarget(raw: string): string {
  return raw
    .trim()
    .replace(/^kmsg:/i, "")
    .replace(/^kakao:/i, "");
}

export const kmsgPlugin: ChannelPlugin<ResolvedKmsgAccount> = {
  id: "kmsg",
  meta,
  capabilities: {
    chatTypes: ["direct", "group"],
    media: true,
    blockStreaming: true,
  },
  reload: { configPrefixes: ["channels.kmsg"] },
  configSchema: buildChannelConfigSchema(KmsgConfigSchema),
  config: {
    listAccountIds: (cfg) => listKmsgAccountIds(cfg),
    resolveAccount: (cfg, accountId) => resolveKmsgAccount({ cfg, accountId }),
    defaultAccountId: (cfg) => resolveDefaultKmsgAccountId(cfg),
    setAccountEnabled: ({ cfg, accountId, enabled }) =>
      setAccountEnabledInConfigSection({
        cfg,
        sectionKey: "kmsg",
        accountId,
        enabled,
        allowTopLevel: true,
      }),
    deleteAccount: ({ cfg, accountId }) =>
      deleteAccountFromConfigSection({
        cfg,
        sectionKey: "kmsg",
        accountId,
        clearBaseFields: ["cliPath", "name"],
      }),
    isConfigured: (account) => Boolean(account.cliPath?.trim()),
    describeAccount: (account) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: Boolean(account.cliPath?.trim()),
      cliPath: account.cliPath,
    }),
  },
  messaging: {
    normalizeTarget,
    targetResolver: {
      looksLikeId: (value) => /^(kmsg:|kakao:)/i.test(value.trim()),
      hint: "<chat room name>",
    },
  },
  outbound: {
    deliveryMode: "direct",
    textChunkLimit: 2000,
    sendText: async ({ to, text, accountId }) => {
      const result = await sendMessageKmsg(to, text, {
        accountId: accountId ?? undefined,
      });
      return {
        channel: "kmsg",
        messageId: result.messageId,
      };
    },
    sendMedia: async ({ to, text, mediaUrl, accountId }) => {
      if (!mediaUrl) {
        throw new Error("kmsg media send requires mediaUrl");
      }
      const result = await sendKmsgMediaWithOptionalCaption({
        to,
        mediaUrl,
        text,
        accountId,
      });
      return {
        channel: "kmsg",
        messageId: result.messageId,
      };
    },
  },
  status: {
    defaultRuntime: {
      accountId: DEFAULT_ACCOUNT_ID,
      running: false,
      lastError: null,
      lastProbeAt: null,
    },
    probeAccount: async ({ account, timeoutMs }) => {
      return await probeKmsg({
        cliPath: account.cliPath,
        timeoutMs,
        runCommandWithTimeout: getKmsgRuntime().system.runCommandWithTimeout,
      });
    },
    buildChannelSummary: ({ snapshot }) => ({
      configured: snapshot.configured ?? false,
      cliPath: snapshot.cliPath ?? null,
      probe: snapshot.probe,
      lastProbeAt: snapshot.lastProbeAt ?? null,
      lastError: snapshot.lastError ?? null,
    }),
    buildAccountSnapshot: ({ account, probe, runtime }) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: Boolean(account.cliPath?.trim()),
      cliPath: account.cliPath,
      probe,
      lastProbeAt: runtime?.lastProbeAt ?? null,
      lastError: runtime?.lastError ?? null,
      lastInboundAt: runtime?.lastInboundAt ?? null,
      lastOutboundAt: runtime?.lastOutboundAt ?? null,
    }),
    collectStatusIssues: (accounts) =>
      accounts.flatMap((account) => {
        const probe = account.probe as { ok?: boolean; error?: string } | undefined;
        if (probe?.ok !== false) {
          return [];
        }
        return [
          {
            channel: "kmsg",
            accountId: account.accountId,
            kind: "runtime" as const,
            message: probe.error || "kmsg status probe failed",
          },
        ];
      }),
  },
  setup: {
    resolveAccountId: ({ accountId }) => normalizeAccountId(accountId),
    applyAccountName: ({ cfg, accountId, name }) =>
      applyAccountNameToChannelSection({
        cfg,
        channelKey: "kmsg",
        accountId,
        name,
      }),
    applyAccountConfig: ({ cfg, accountId, input }) => {
      const namedConfig = applyAccountNameToChannelSection({
        cfg,
        channelKey: "kmsg",
        accountId,
        name: input.name,
      });
      const next =
        accountId !== DEFAULT_ACCOUNT_ID
          ? migrateBaseNameToDefaultAccount({
              cfg: namedConfig,
              channelKey: "kmsg",
            })
          : namedConfig;

      const patch = {
        enabled: true,
        ...(input.cliPath?.trim() ? { cliPath: input.cliPath.trim() } : {}),
      };

      if (accountId === DEFAULT_ACCOUNT_ID) {
        return {
          ...next,
          channels: {
            ...next.channels,
            kmsg: {
              ...((next.channels?.kmsg ?? {}) as Record<string, unknown>),
              ...patch,
            },
          },
        } as OpenClawConfig;
      }

      const base = (next.channels?.kmsg ?? {}) as {
        accounts?: Record<string, Record<string, unknown>>;
      };

      return {
        ...next,
        channels: {
          ...next.channels,
          kmsg: {
            ...((next.channels?.kmsg ?? {}) as Record<string, unknown>),
            accounts: {
              ...base.accounts,
              [accountId]: {
                ...base.accounts?.[accountId],
                ...patch,
              },
            },
          },
        },
      } as OpenClawConfig;
    },
  },
};

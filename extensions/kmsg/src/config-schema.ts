import { BlockStreamingCoalesceSchema, MarkdownConfigSchema } from "openclaw/plugin-sdk";
import { z } from "zod";

const KmsgAccountSchemaBase = z
  .object({
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    cliPath: z.string().optional(),
    deepRecovery: z.boolean().optional(),
    traceAx: z.boolean().optional(),
    keepWindow: z.boolean().optional(),
    sendTimeoutMs: z.number().int().positive().optional(),
    statusTimeoutMs: z.number().int().positive().optional(),
    textChunkLimit: z.number().int().positive().optional(),
    blockStreaming: z.boolean().optional(),
    blockStreamingCoalesce: BlockStreamingCoalesceSchema.optional(),
    markdown: MarkdownConfigSchema,
  })
  .strict();

export const KmsgConfigSchema = KmsgAccountSchemaBase.extend({
  accounts: z.record(z.string(), KmsgAccountSchemaBase.optional()).optional(),
});

export type KmsgAccountConfig = z.infer<typeof KmsgAccountSchemaBase>;

import { describe, expect, it } from "vitest";
import { OpenClawSchema } from "./zod-schema.js";

describe("config forward compatibility keys", () => {
  it("accepts keys written by newer OpenClaw builds", () => {
    const res = OpenClawSchema.safeParse({
      commands: {
        ownerDisplay: "raw",
      },
      channels: {
        whatsapp: {
          enabled: true,
        },
        discord: {
          streaming: "off",
        },
        slack: {
          streaming: "partial",
          nativeStreaming: true,
        },
      },
    });

    expect(res.success).toBe(true);
    if (!res.success) {
      return;
    }

    expect(res.data.commands?.ownerDisplay).toBe("raw");
    expect(res.data.channels?.whatsapp?.enabled).toBe(true);
    expect(res.data.channels?.discord?.streaming).toBe("off");
    expect(res.data.channels?.slack?.streaming).toBe("partial");
    expect(res.data.channels?.slack?.nativeStreaming).toBe(true);
  });
});

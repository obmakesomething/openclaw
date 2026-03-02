import type { PluginRuntime } from "openclaw/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setKmsgRuntime } from "./runtime.js";
import { sendImageKmsg, sendMessageKmsg } from "./send.js";

const runCommandWithTimeout = vi.fn();
const loadConfig = vi.fn();
const resolveMarkdownTableMode = vi.fn();
const convertMarkdownTables = vi.fn();
const recordActivity = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  loadConfig.mockReturnValue({ channels: { kmsg: {} } });
  resolveMarkdownTableMode.mockReturnValue("code");
  convertMarkdownTables.mockImplementation((text: string) => text);
  runCommandWithTimeout.mockResolvedValue({
    stdout: "ok",
    stderr: "",
    code: 0,
    signal: null,
    killed: false,
  });

  setKmsgRuntime({
    config: {
      loadConfig,
    },
    system: {
      runCommandWithTimeout,
    },
    channel: {
      text: {
        resolveMarkdownTableMode,
        convertMarkdownTables,
      },
      activity: {
        record: recordActivity,
      },
    },
  } as unknown as PluginRuntime);
});

describe("sendMessageKmsg", () => {
  it("runs kmsg send with default arguments", async () => {
    const result = await sendMessageKmsg("Family", "hello");

    expect(runCommandWithTimeout).toHaveBeenCalledWith(
      ["kmsg", "send", "Family", "hello"],
      expect.objectContaining({ timeoutMs: 45_000 }),
    );
    expect(result.messageId).toBe("ok");
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "kmsg", direction: "outbound" }),
    );
  });

  it("applies trace/deep-recovery/keep-window flags", async () => {
    loadConfig.mockReturnValue({
      channels: {
        kmsg: {
          cliPath: "/opt/bin/kmsg",
          deepRecovery: true,
          traceAx: true,
          keepWindow: true,
          sendTimeoutMs: 12_345,
        },
      },
    });

    await sendMessageKmsg("Team", "ping");

    expect(runCommandWithTimeout).toHaveBeenCalledWith(
      ["/opt/bin/kmsg", "send", "Team", "ping", "--deep-recovery", "--trace-ax", "--keep-window"],
      expect.objectContaining({ timeoutMs: 12_345 }),
    );
  });

  it("throws when kmsg exits with non-zero", async () => {
    runCommandWithTimeout.mockResolvedValue({
      stdout: "",
      stderr: "CHAT_NOT_FOUND",
      code: 2,
      signal: null,
      killed: false,
    });

    await expect(sendMessageKmsg("Unknown", "hello")).rejects.toThrow("CHAT_NOT_FOUND");
  });
});

describe("sendImageKmsg", () => {
  it("runs kmsg send-image", async () => {
    await sendImageKmsg("Family", "/tmp/photo.jpg", {
      cliPath: "kmsg",
      deepRecovery: true,
      traceAx: true,
      keepWindow: true,
      timeoutMs: 22_000,
    });

    expect(runCommandWithTimeout).toHaveBeenCalledWith(
      [
        "kmsg",
        "send-image",
        "Family",
        "/tmp/photo.jpg",
        "--deep-recovery",
        "--trace-ax",
        "--keep-window",
      ],
      expect.objectContaining({ timeoutMs: 22_000 }),
    );
  });
});

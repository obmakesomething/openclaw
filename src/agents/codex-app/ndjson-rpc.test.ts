import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createNdjsonRpcPeer } from "./ndjson-rpc.js";

async function readLine(stream: PassThrough): Promise<string> {
  return await new Promise((resolve, reject) => {
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx === -1) {
        return;
      }
      cleanup();
      resolve(buf.slice(0, idx));
    };
    const onError = (err: unknown) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      stream.off("data", onData);
      stream.off("error", onError);
    };
    stream.on("data", onData);
    stream.on("error", onError);
  });
}

describe("createNdjsonRpcPeer", () => {
  it("resolves responses to matching request ids", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const peer = createNdjsonRpcPeer({
      input,
      output,
      onServerRequest: async () => ({ ok: true }),
    });

    const resultPromise = peer.request("initialize", { clientInfo: { name: "t", version: "1" } });

    const outboundLine = await readLine(output);
    const outbound = JSON.parse(outboundLine) as { id: string | number };
    input.write(JSON.stringify({ id: outbound.id, result: { userAgent: "ua" } }) + "\n");

    await expect(resultPromise).resolves.toEqual({ userAgent: "ua" });
    peer.close();
  });

  it("dispatches server requests and writes result responses", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const peer = createNdjsonRpcPeer({
      input,
      output,
      onServerRequest: async (req) => {
        if (req.method !== "item/fileChange/requestApproval") {
          throw new Error(`unexpected method: ${req.method}`);
        }
        return { decision: "accept" };
      },
    });

    input.write(
      JSON.stringify({
        id: 0,
        method: "item/fileChange/requestApproval",
        params: { threadId: "t", turnId: "0", itemId: "i" },
      }) + "\n",
    );

    const responseLine = await readLine(output);
    const response = JSON.parse(responseLine) as { id: number; result?: unknown };
    expect(response.id).toBe(0);
    expect(response.result).toEqual({ decision: "accept" });
    peer.close();
  });

  it("writes error responses when server request handler is missing", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const peer = createNdjsonRpcPeer({
      input,
      output,
    });

    input.write(JSON.stringify({ id: 1, method: "unknown/method", params: {} }) + "\n");

    const responseLine = await readLine(output);
    const response = JSON.parse(responseLine) as { id: number; error?: { message?: string } };
    expect(response.id).toBe(1);
    expect(response.error?.message).toMatch(/unsupported/i);
    peer.close();
  });
});

import type { Readable, Writable } from "node:stream";

export type NdjsonRpcId = string | number;

export type NdjsonRpcResponseError = {
  code?: number;
  message: string;
};

export type NdjsonRpcServerRequest = {
  id: NdjsonRpcId;
  method: string;
  params?: unknown;
};

export type NdjsonRpcResponse = {
  id: NdjsonRpcId;
  result?: unknown;
  error?: NdjsonRpcResponseError;
};

export type NdjsonRpcNotification = {
  method: string;
  params?: unknown;
};

export type NdjsonRpcPeer = {
  request: (method: string, params?: unknown) => Promise<unknown>;
  close: () => void;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function toMethod(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function toId(value: unknown): NdjsonRpcId | null {
  if (typeof value === "string" || typeof value === "number") {
    return value;
  }
  return null;
}

export function createNdjsonRpcPeer(params: {
  input: Readable;
  output: Writable;
  onServerRequest?: (req: NdjsonRpcServerRequest) => Promise<unknown> | unknown;
  onNotification?: (note: NdjsonRpcNotification) => void;
}): NdjsonRpcPeer {
  const pending = new Map<
    NdjsonRpcId,
    { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
  >();
  let requestSeq = 0;
  let closed = false;
  let buf = "";

  const write = (value: unknown) => {
    if (closed) {
      return;
    }
    params.output.write(`${JSON.stringify(value)}\n`);
  };

  const failPending = (err: unknown) => {
    for (const { reject } of pending.values()) {
      reject(err);
    }
    pending.clear();
  };

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    params.input.off("data", onData);
    params.input.off("error", onError);
    params.input.off("end", onEnd);
    failPending(new Error("ndjson rpc peer closed"));
  };

  const respondError = (id: NdjsonRpcId, message: string, code?: number) => {
    const error: NdjsonRpcResponseError = code ? { code, message } : { message };
    write({ id, error } satisfies NdjsonRpcResponse);
  };

  const handleServerRequest = async (req: NdjsonRpcServerRequest) => {
    if (!params.onServerRequest) {
      respondError(req.id, `Unsupported server request: ${req.method}`);
      return;
    }
    try {
      const result = await params.onServerRequest(req);
      write({ id: req.id, result } satisfies NdjsonRpcResponse);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      respondError(req.id, message);
    }
  };

  const handleMessage = (raw: unknown) => {
    if (!isObject(raw)) {
      return;
    }
    const id = toId(raw.id);
    const method = toMethod(raw.method);

    // Server request: {id, method, params}
    if (id !== null && method) {
      void handleServerRequest({ id, method, params: raw.params });
      return;
    }

    // Response: {id, result|error}
    if (id !== null) {
      const waiter = pending.get(id);
      if (!waiter) {
        return;
      }
      pending.delete(id);
      if (isObject(raw.error)) {
        const message = typeof raw.error.message === "string" ? raw.error.message : "Unknown error";
        const code = typeof raw.error.code === "number" ? raw.error.code : undefined;
        const error: NdjsonRpcResponseError = code ? { code, message } : { message };
        waiter.reject(error);
        return;
      }
      waiter.resolve(raw.result);
      return;
    }

    // Notification: {method, params}
    if (method) {
      params.onNotification?.({ method, params: raw.params });
    }
  };

  const onData = (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    while (true) {
      const idx = buf.indexOf("\n");
      if (idx === -1) {
        return;
      }
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        handleMessage(JSON.parse(trimmed));
      } catch {
        // Ignore malformed lines; app-server may occasionally emit non-JSON.
      }
    }
  };

  const onError = (err: unknown) => {
    close();
    failPending(err);
  };

  const onEnd = () => {
    close();
  };

  params.input.on("data", onData);
  params.input.on("error", onError);
  params.input.on("end", onEnd);

  const request = async (method: string, reqParams?: unknown) => {
    if (closed) {
      throw new Error("ndjson rpc peer closed");
    }
    requestSeq += 1;
    const id = `openclaw-${requestSeq}`;
    const payload = reqParams === undefined ? { id, method } : { id, method, params: reqParams };
    write(payload);
    return await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
  };

  return {
    request,
    close,
  };
}

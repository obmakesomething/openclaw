import type { PluginRuntime } from "openclaw/plugin-sdk";

let runtime: PluginRuntime | null = null;

export function setKmsgRuntime(next: PluginRuntime): void {
  runtime = next;
}

export function getKmsgRuntime(): PluginRuntime {
  if (!runtime) {
    throw new Error("kmsg runtime not initialized");
  }
  return runtime;
}

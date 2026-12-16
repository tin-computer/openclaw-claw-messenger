import type { PluginRuntime } from "openclaw/plugin-sdk/channel-core";

let runtime: PluginRuntime | null = null;

export function setRuntime(next: PluginRuntime) {
  runtime = next;
}

export function getRuntime(): PluginRuntime {
  if (!runtime) {
    throw new Error("Claw Messenger runtime not initialized");
  }
  return runtime;
}

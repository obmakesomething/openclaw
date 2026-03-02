import type { NodeRegistry } from "../gateway/node-registry.js";

// Gateway-only dependency injection seam.
//
// The codex-app provider can run on a gateway host that does not have Codex Desktop
// installed (e.g. a remote gateway used for Slack). In that case we delegate the
// actual Codex Desktop execution to a paired node host (typically a Mac) via the
// gateway's NodeRegistry.
let CODEX_APP_NODE_REGISTRY: NodeRegistry | null = null;

export function setCodexAppNodeRegistry(registry: NodeRegistry | null) {
  CODEX_APP_NODE_REGISTRY = registry;
}

export function getCodexAppNodeRegistry(): NodeRegistry | null {
  return CODEX_APP_NODE_REGISTRY;
}

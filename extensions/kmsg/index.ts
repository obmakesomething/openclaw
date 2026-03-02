import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk";
import { kmsgPlugin } from "./src/channel.js";
import { setKmsgRuntime } from "./src/runtime.js";

const plugin = {
  id: "kmsg",
  name: "KakaoTalk (kmsg)",
  description: "KakaoTalk channel plugin via kmsg CLI",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    setKmsgRuntime(api.runtime);
    api.registerChannel({ plugin: kmsgPlugin });
  },
};

export default plugin;

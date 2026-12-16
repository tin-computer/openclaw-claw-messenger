const pluginSdkUrl = new URL("./openclaw-plugin-sdk.stub.mjs", import.meta.url).href;
const pluginSdkSubpaths = new Set([
  "openclaw/plugin-sdk/account-resolution",
  "openclaw/plugin-sdk/channel-plugin-common",
  "openclaw/plugin-sdk/plugin-entry",
]);

export async function resolve(specifier, context, nextResolve) {
  if (pluginSdkSubpaths.has(specifier)) {
    return { url: pluginSdkUrl, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

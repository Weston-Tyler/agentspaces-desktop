const { join } = require("node:path");
module.exports = async context => {
  if (context.electronPlatformName !== "darwin") throw Error("Notarization requires a native Mac build");
  const { notarizeMac } = await import("./installer-signing.mjs");
  notarizeMac(join(context.appOutDir, "AgentSpaces Desktop.app"), "app");
};

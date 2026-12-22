import { installHostRouter, refreshManagedRouter } from "../app/router-install.mjs";
const [host = "local", action = "preview"] = process.argv.slice(2);
if (host === "local" && ["check", "refresh"].includes(action)) {
  const result = refreshManagedRouter({ dryRun: action === "check" });
  console.log(JSON.stringify(result));
  if (result.status === "preserved") process.exitCode = 1;
} else {
  if (!["preview", "install"].includes(action)) throw new Error("Use: node scripts/install-router.mjs local|remote preview|install or local check|refresh");
  console.log(JSON.stringify(await installHostRouter(host, action === "preview"), null, 2));
}

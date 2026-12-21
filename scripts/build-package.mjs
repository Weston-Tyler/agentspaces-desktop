import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { assertReleaseSource, builderEnvironment, externalInput, finishSigning, signedConfiguration, validatePublisher } from "./installer-signing.mjs";
import { checkPolicy } from "../app/update-feed.mjs";

const request=process.argv[2],signed=request==="signed";
const target=signed?({win32:"win",linux:"linux",darwin:"mac"})[process.platform]:request;
if(process.argv.length!==3||!["dir","win","linux","mac"].includes(target)||target==="win"&&process.platform!=="win32"||target==="linux"&&process.platform!=="linux"||target==="mac"&&!signed)
  throw Error("Use dir, win, linux or signed on the matching build host. macOS distribution requires signed.");
const root = fileURLToPath(new URL("../", import.meta.url));
const cli = process.env.AGENTSPACES_PACKAGER_CLI ?? createRequire(import.meta.url).resolve("electron-builder/cli.js");
if (!isAbsolute(cli)) throw new Error("The isolated packager CLI override must be an absolute path.");
const builder = JSON.parse(readFileSync(join(dirname(cli), "package.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (builder.name !== "electron-builder" || builder.version !== pkg.devDependencies["electron-builder"]) throw new Error("Packager CLI differs from the repository's exact electron-builder pin.");
const env=process.env,arch=process.arch,platform=process.platform;
const args=target==="dir"?["--dir"]:target==="win"?["--win","nsis","--x64"]:target==="mac"?["--mac","dmg","--"+arch]:["--linux","tar.gz","--x64"];
const scratch=signed?mkdtempSync(join(tmpdir(),"as-signing-")):null;
try{
  let policy=null;
  if (signed) {
    const config=signedConfiguration(pkg.build,platform,arch,env);
    assertReleaseSource(root);
    if(existsSync(join(root,"dist","signed")))throw Error("Signed artifact directory already exists. Use a fresh checkout.");
    if(env.AGENTSPACES_UPDATE_POLICY_FILE){
      policy=checkPolicy(JSON.parse(externalInput(env.AGENTSPACES_UPDATE_POLICY_FILE,root)),platform);
      validatePublisher(policy,platform,env);
      // Serialize only the validated public fields, never copy arbitrary input.
      const policyFile=join(scratch,"update-policy.json");
      writeFileSync(policyFile,JSON.stringify(policy),{flag:"wx",mode:0o600});
      config.extraResources.push({from:policyFile,to:"update-policy.json"});
    }
    const configFile=join(scratch,"builder.json");
    writeFileSync(configFile,JSON.stringify(config),{flag:"wx",mode:0o600});
    args.push("--config",configFile);
  }
  const options={cwd:root,stdio:"inherit",env:builderEnvironment(env)};
  execFileSync(process.execPath,[fileURLToPath(new URL("./prepare-package.mjs",import.meta.url))],options);
  execFileSync(process.execPath,[cli,...args,"--publish","never"],{...options,env:builderEnvironment(env,signed&&platform==="darwin")});
  if(signed)finishSigning(root,pkg,platform,arch,env,policy);
} finally {
  if(scratch)rmSync(scratch,{recursive:true,force:true});
}

// Run only after package:signed on the same clean, protected build host.
// Nothing here uploads, publishes, schedules or installs a release.
import { createHash } from "node:crypto";
import { copyFileSync, constants, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { artifactName, assertReleaseSource, externalInput } from "./installer-signing.mjs";
import { checkPolicy, sha256File, verifyRelease } from "../app/update-feed.mjs";

export async function stageUpdate(repo,{env,platform,arch}) {
  const version=JSON.parse(readFileSync(join(repo,"package.json"),"utf8")).version;
  const signed=join(repo,"dist","signed"),stage=join(repo,"dist","verified");
  const name=artifactName(platform,arch,version),artifact=join(signed,name);
  const receipt=JSON.parse(readFileSync(join(signed,"signing-receipt.json"),"utf8"));
  const policy=checkPolicy(JSON.parse(externalInput(env.AGENTSPACES_UPDATE_POLICY_FILE,repo)),platform);
  if(receipt.version!==version||receipt.platform!==platform||receipt.arch!==arch||
      createHash("sha256").update(JSON.stringify(policy)).digest("hex")!==receipt.policySHA256||
      await sha256File(artifact,statSync(artifact).size)!==receipt.artifactSHA256)
    throw Error("Signed installer or its public update policy changed before staging");

  const file=new URL(policy.feed).pathname.split("/").pop();
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.json$/.test(file))throw Error("Use a dedicated .json feed per platform and architecture");
  const url=new URL(name,policy.feed).href;
  const sequence=env.AGENTSPACES_UPDATE_SEQUENCE;
  if(!/^[1-9]\d*$/.test(sequence))throw Error("An increasing positive update sequence is required");
  if(existsSync(stage))throw Error("Verified release directory already exists. Use a fresh checkout.");
  const temp=mkdtempSync(join(repo,"dist","candidate-"));
  try {
    const destination=join(temp,name),feed=join(temp,file);
    copyFileSync(artifact,destination,constants.COPYFILE_EXCL);
    if(platform==="linux"){
      copyFileSync(artifact+".sig",destination+".sig",constants.COPYFILE_EXCL);
      if(await sha256File(destination+".sig",64)!==receipt.signatureSHA256)throw Error("Detached signature changed before staging");
    }
    execFileSync(process.execPath,[fileURLToPath(new URL("./sign-update.mjs",import.meta.url)),"--artifact",destination,"--output",feed,
      "--version",version,"--sequence",sequence,"--url",url,"--platform",platform,"--arch",arch,"--channel",policy.channel],
      {cwd:repo,stdio:"inherit",env});
    const release=verifyRelease(policy,JSON.parse(readFileSync(feed,"utf8")),{platform,arch});
    if(release.sha256!==receipt.artifactSHA256||release.url!==url||release.version!==version||
       await sha256File(destination,release.size)!==release.sha256)
      throw Error("Release feed and signed artifact differ");
    renameSync(temp,stage);
  } finally { rmSync(temp,{force:true,recursive:true}); }
  console.log("Installer and signed update metadata staged for independent review. Nothing published.");
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const repo=fileURLToPath(new URL("../",import.meta.url));
  assertReleaseSource(repo);
  await stageUpdate(repo,process);
}

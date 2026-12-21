// The release path never imports private certificates into the worktree.
// Windows and macOS use the OS certificate store. Linux signs the final tarball.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstatSync, readFileSync, realpathSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const sha256 = input=>createHash("sha256").update(input).digest("hex");
const required=(env,field,pattern)=>{
  if(typeof env[field]!=="string" || !pattern.test(env[field]))throw Error(field+" required in the protected signing environment");
};
const digest=/^[a-f0-9]{64}$/i;

function supported(platform,arch) {
  if(!["win32","linux","darwin"].includes(platform)||!(arch==="x64"||platform==="darwin"&&arch==="arm64"))
    throw Error("Unsupported installer platform or architecture");
}

export function assertSigningInputs(platform,arch,env) {
  supported(platform,arch);
  if(platform==="win32"){
    // SHA-1 is the Windows store locator only. Trust is pinned independently to SHA-256.
    required(env,"AGENTSPACES_WINDOWS_CERT_SHA1",/^[a-f0-9]{40}$/i);
    required(env,"AGENTSPACES_WINDOWS_SIGNER_SHA256",digest);
  }else if(platform==="darwin"){
    required(env,"APPLE_TEAM_ID",/^[A-Z0-9]{10}$/);
    required(env,"AGENTSPACES_APPLE_NOTARY_PROFILE",/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/);
  }else{
    required(env,"AGENTSPACES_LINUX_KEY_FILE",/^.+$/);
    required(env,"AGENTSPACES_LINUX_PUBLIC_KEY_SHA256",digest);
  }
}

export function artifactName(platform,arch,version) {
  supported(platform,arch);
  if(!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/.test(version))throw Error("Invalid package version");
  if(platform==="win32")return "AgentSpaces-Desktop-Setup-"+version+"-"+arch+".exe";
  return "AgentSpaces-Desktop-"+version+"-"+(platform==="darwin"?"mac":"linux")+"-"+arch+(platform==="darwin"?".dmg":".tar.gz");
}

export function builderEnvironment(env,macSigning=false) {
  const clean={...env};
  for(const key of Object.keys(clean))if(/^(?:(?:WIN_)?CSC_|APPLE_|AGENTSPACES_|GH_TOKEN|GITHUB_TOKEN|SIGNTOOL_|AZURE_|AWS_|ELECTRON_BUILDER_)/i.test(key))delete clean[key];
  if(macSigning){
    clean.APPLE_TEAM_ID=env.APPLE_TEAM_ID;
    clean.AGENTSPACES_APPLE_NOTARY_PROFILE=env.AGENTSPACES_APPLE_NOTARY_PROFILE;
  }
  clean.CSC_IDENTITY_AUTO_DISCOVERY="false";
  clean.ELECTRON_BUILDER_COMPRESSION_LEVEL=env.ELECTRON_BUILDER_COMPRESSION_LEVEL??"3";
  return clean;
}

export function signedConfiguration(build,platform,arch,env) {
  assertSigningInputs(platform,arch,env);
  const config=structuredClone(build);
  config.directories.output="dist/signed";
  if(platform==="win32"){
    config.forceCodeSigning=true;
    config.win.signtoolOptions={certificateSha1:env.AGENTSPACES_WINDOWS_CERT_SHA1.toUpperCase(),
      signingHashAlgorithms:["sha256"],rfc3161TimeStampServer:"https://timestamp.digicert.com"};
  }else if(platform==="darwin"){
    config.forceCodeSigning=true;
    // Notarize the app in afterSign before the DMG is built. The final DMG
    // receives its own Developer ID signature, ticket and Gatekeeper check.
    config.mac={identity:env.APPLE_TEAM_ID,hardenedRuntime:true,notarize:false,
      target:[{target:"dmg",arch:[arch]}],category:"public.app-category.developer-tools",
      artifactName:"AgentSpaces-Desktop-${version}-mac-${arch}.${ext}"};
    config.dmg={sign:true};
    config.afterSign="scripts/notarize-app.cjs";
  }
  return config;
}

function regular(path) {
  const stat=lstatSync(path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1)throw Error("A nonempty unlinked regular file is required");
  return stat;
}
export function externalInput(path,root,privateKey=false) {
  if(!isAbsolute(path))throw Error("Release inputs must be absolute paths outside the source checkout");
  const rel=relative(realpathSync(root),realpathSync(path));
  if(!isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+sep))throw Error("Keep all release inputs outside the source checkout");
  const stat=regular(path);
  if(stat.size>16384)throw Error("Unexpected release input size");
  if(privateKey&&process.platform!=="win32"&&(stat.uid!==process.getuid()||stat.mode&0o077))throw Error("Use an owner-only private signing file");
  return readFileSync(path);
}
function pinnedKey(key,pin) {
  if(key.asymmetricKeyType!=="ed25519"||!digest.test(pin)||sha256(key.export({format:"der",type:"spki"}))!==pin.toLowerCase())
    throw Error("Signing key differs from the trusted Ed25519 public key pin");
}
export function signLinux(artifact,env,root) {
  assertSigningInputs("linux","x64",env);
  regular(artifact);
  const key=createPrivateKey(externalInput(env.AGENTSPACES_LINUX_KEY_FILE,root,true)),pub=createPublicKey(key);
  pinnedKey(pub,env.AGENTSPACES_LINUX_PUBLIC_KEY_SHA256);
  const bytes=readFileSync(artifact),signature=sign(null,bytes,key);
  if(!verify(null,bytes,pub,signature))throw Error("Detached installer signature verification failed");
  writeFileSync(artifact+".sig",signature,{flag:"wx",flush:true});
  if(!verify(null,readFileSync(artifact),pub,readFileSync(artifact+".sig")))throw Error("Final signed installer verification failed");
}
export function verifyLinux(artifact,publicFile,pin) {
  regular(artifact);regular(artifact+".sig");
  const pub=createPublicKey(readFileSync(publicFile));
  pinnedKey(pub,pin);
  if(!verify(null,readFileSync(artifact),pub,readFileSync(artifact+".sig")))throw Error("Detached installer signature verification failed");
  return true;
}

function tool(cmd,args) {
  // Discard the native diagnostic streams on failure. They can contain local
  // identities, filesystem paths, request IDs and signing profile names.
  try{return execFileSync(cmd,args,{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:1200000,maxBuffer:1048576});}
  catch{throw Error("Signing or verification failed at "+cmd.split(/[\\/]/).at(-1)+" "+args[0]);}
}
export function assertMacIdentity(report,team) {
  if(!report.split(/\r?\n/).includes("TeamIdentifier="+team)||!/^Authority=Developer ID Application: /m.test(report)||!/^Timestamp=.+$/m.test(report))
    throw Error("A timestamped Developer ID Application signature with the expected team identity is required");
}

export function notarizeMac(path,kind,env=process.env) {
  if(!["app","dmg"].includes(kind))throw Error("Unsupported notarization target");
  assertSigningInputs("darwin",process.arch,env);
  const app=kind==="app";
  const verifySignature=()=>{
    tool("/usr/bin/codesign",["--verify","--strict",...(app?["--deep"]:[]),path]);
    // codesign emits display output to stderr.
    const report=spawnSync("/usr/bin/codesign",["--display","--verbose=4",path],{stdio:["ignore","pipe","pipe"],encoding:"utf8",timeout:30000});
    if(report.status!==0)throw Error("Could not inspect Apple signing identity");
    assertMacIdentity(report.stderr,env.APPLE_TEAM_ID);
  };
  verifySignature();
  const zip=path+".notary.zip";
  if(app)tool("/usr/bin/ditto",["-c","-k","--keepParent",path,zip]);
  let response;
  try{response=JSON.parse(tool("/usr/bin/xcrun",["notarytool","submit",app?zip:path,"--keychain-profile",env.AGENTSPACES_APPLE_NOTARY_PROFILE,"--wait","--timeout","15m","--output-format","json"]));}
  finally{if(app)unlinkSync(zip);}
  if(response.status!=="Accepted")throw Error("Apple did not accept the notarization submission");
  tool("/usr/bin/xcrun",["stapler","staple",path]);
  tool("/usr/bin/xcrun",["stapler","validate",path]);
  verifySignature();
  tool("/usr/sbin/spctl",["--assess","--type",app?"execute":"open",...(!app?["--context","context:primary-signature"]:[]),path]);
}

export function verifyWindows(file,env) {
  assertSigningInputs("win32","x64",env);
  const shell=join(env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const script=fileURLToPath(new URL("./verify-authenticode.ps1",import.meta.url));
  tool(shell,["-NoProfile","-NonInteractive","-File",script,"-Path",file,"-Pin",env.AGENTSPACES_WINDOWS_SIGNER_SHA256]);
}
export function validatePublisher(policy,platform,env) {
  if(platform==="darwin"&&policy.publisher!==env.APPLE_TEAM_ID||
     platform==="win32"&&policy.publisher.toUpperCase()!==env.AGENTSPACES_WINDOWS_SIGNER_SHA256.toUpperCase())
    throw Error("The update publisher and installer signer differ");
  if(platform==="linux" && sha256(createPublicKey(policy.publicKey).export({type:"spki",format:"der"}))===env.AGENTSPACES_LINUX_PUBLIC_KEY_SHA256.toLowerCase())
    throw Error("Use independent release and update-feed signing keys");
}

export function finishSigning(root,pkg,platform,arch,env,policy=null) {
  const folder=join(root,"dist","signed"),file=join(folder,artifactName(platform,arch,pkg.version));
  regular(file);
  if(platform==="linux")signLinux(file,env,root);
  else if(platform==="win32"){
    verifyWindows(join(folder,"win-unpacked",pkg.build.productName+".exe"),env);
    verifyWindows(file,env);
  }else notarizeMac(file,"dmg",env);
  const receipt={platform,arch,version:pkg.version,artifactSHA256:sha256(readFileSync(file)),
    signatureSHA256:platform==="linux"?sha256(readFileSync(file+".sig")):null,
    policySHA256:policy?sha256(JSON.stringify(policy)):null};
  writeFileSync(join(folder,"signing-receipt.json"),JSON.stringify(receipt)+"\n",{flag:"wx",flush:true});
  console.log("Final installer signature verified on "+platform+"/"+arch+". SHA-256 "+receipt.artifactSHA256);
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length!==6||process.argv[2]!=="verify-linux")throw Error("Use verify-linux TARBALL PUBLIC_KEY_FILE TRUSTED_SPKI_SHA256");
  verifyLinux(...process.argv.slice(3));
  console.log("Verified signed Linux installer bytes.");
}

// A release starts from a clean, reviewed revision. Ignored files in a globbed
// bundle folder are just as dangerous as accidentally staged local settings.
export function assertReleaseSource(root) {
  const git=args=>execFileSync("git",args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","ignore"]});
  if(!/^[0-9a-f]{40}$/.test(git(["rev-parse","HEAD"]).trim())||git(["status","--porcelain","--untracked-files=all"]).trim()||
     git(["ls-files","--others","--ignored","--exclude-standard","--","app","ui","assets"]).trim())
    throw Error("Build a signed release from a clean checkout without ignored application files");
}

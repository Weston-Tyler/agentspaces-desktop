import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assertMacIdentity, assertSigningInputs, artifactName, builderEnvironment, signedConfiguration, signLinux, verifyLinux, finishSigning, validatePublisher } from "../scripts/installer-signing.mjs";
const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url)));
const fakeWindows={AGENTSPACES_WINDOWS_CERT_SHA1:"A".repeat(40),AGENTSPACES_WINDOWS_SIGNER_SHA256:"0f".repeat(32)};
const fakeMac={APPLE_TEAM_ID:"ABC1234567",AGENTSPACES_APPLE_NOTARY_PROFILE:"synthetic_notary"};

test("release signing cannot silently fall back to an unsigned preview, another architecture or environment credentials",()=>{
 for (const platform of ["win32","darwin","linux"]) {
   assert.throws(()=>assertSigningInputs(platform,"x64",{}),/required/i);
 }
 assert.throws(()=>assertSigningInputs("win32","arm64",fakeWindows),/architecture/);
 assert.throws(()=>assertSigningInputs("darwin","arm64",{...fakeMac,APPLE_TEAM_ID:"bad"}),/required/i);
 assert.throws(()=>assertSigningInputs("win32","x64",{...fakeWindows,AGENTSPACES_WINDOWS_SIGNER_SHA256:"g".repeat(64)}),/required/i);
 const clean=builderEnvironment({PATH:"system",CSC_LINK:"forbidden",WIN_CSC_LINK:"x",APPLE_ID:"x",AGENTSPACES_LINUX_KEY_FILE:"x",AGENTSPACES_UPDATE_SIGNER_FILE:"x",GH_TOKEN:"x"});
 for (const name of ["CSC_LINK","WIN_CSC_LINK","APPLE_ID","AGENTSPACES_LINUX_KEY_FILE","AGENTSPACES_UPDATE_SIGNER_FILE","GH_TOKEN"])assert.equal(clean[name],undefined);
 assert.equal(clean.PATH,"system");
 assert.equal(clean.CSC_IDENTITY_AUTO_DISCOVERY,"false");
});

test("OS package selection requires pinned certificates, SHA-256 timestamps and notarization before DMG creation",()=>{
 const win=signedConfiguration(pkg.build,"win32","x64",fakeWindows);
 assert.equal(win.forceCodeSigning,true);
 assert.deepEqual(win.win.signtoolOptions.signingHashAlgorithms,["sha256"]);
 assert.equal(win.win.signtoolOptions.certificateSha1,fakeWindows.AGENTSPACES_WINDOWS_CERT_SHA1);
 assert.match(win.win.signtoolOptions.rfc3161TimeStampServer,/^https:/);
 assert.equal(win.nsis.include,"assets/installer.nsh");
 const mac=signedConfiguration(pkg.build,"darwin","arm64",fakeMac);
 assert.equal(mac.forceCodeSigning,true);
 assert.equal(mac.mac.hardenedRuntime,true);
 assert.equal(mac.dmg.sign,true);
 assert.equal(mac.mac.identity,fakeMac.APPLE_TEAM_ID);
 assert.match(mac.afterSign,/notarize/);
 assert.equal(artifactName("darwin","arm64","1.2.3"),"AgentSpaces-Desktop-1.2.3-mac-arm64.dmg");
 assert.equal(artifactName("win32","x64","1.2.3"),"AgentSpaces-Desktop-Setup-1.2.3-x64.exe");
 assert.equal(artifactName("linux","x64","1.2.3"),"AgentSpaces-Desktop-1.2.3-linux-x64.tar.gz");
 assert.throws(()=>artifactName("linux","x64","../../etc"),/version/i);
 const identity="Authority=Developer ID Application: Example (ABC1234567)\nTeamIdentifier=ABC1234567\nTimestamp=fixture";
 assert.doesNotThrow(()=>assertMacIdentity(identity,fakeMac.APPLE_TEAM_ID));
 for(const invalid of [identity.replace("Timestamp","Other"),identity.replace("TeamIdentifier=A","TeamIdentifier=Z"),identity.replace("Developer ID Application","Apple Development")])
   assert.throws(()=>assertMacIdentity(invalid,fakeMac.APPLE_TEAM_ID),/identity/i);
});

test("Mac bundle resource layout is validated before the worker is started", async t=>{
 const {default:verify}=await import("../scripts/verify-package.cjs");
 const root=mkdtempSync(join(tmpdir(),"as-mac-test-"));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,"AgentSpaces Desktop.app","Contents","Resources","runtime");
 mkdirSync(dir,{recursive:true});writeFileSync(join(dir,"unexpected"),"synthetic");
 await assert.rejects(verify({appOutDir:root,electronPlatformName:"darwin"}),/unexpected entry/);
});

test("Linux release uses a distinct pinned Ed25519 key and rejects tampering, accidental overwrite or in-tree keys",t=>{
 const tmp=mkdtempSync(join(tmpdir(),"as-sign-"));t.after(()=>rmSync(tmp,{recursive:true,force:true}));
 const root=join(tmp,"repository");mkdirSync(root);
 const key=join(tmp,"private.pem"),pub=join(tmp,"public.pem"),artifact=join(root,"binary.tar.gz");
 const {publicKey,privateKey}=generateKeyPairSync("ed25519");
 writeFileSync(key,privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});
 writeFileSync(pub,publicKey.export({type:"spki",format:"pem"}));
 const pin=createHash("sha256").update(publicKey.export({type:"spki",format:"der"})).digest("hex");
 const env={AGENTSPACES_LINUX_KEY_FILE:key,AGENTSPACES_LINUX_PUBLIC_KEY_SHA256:pin};
 writeFileSync(artifact,Buffer.from("synthetic installer bytes"));
 assert.throws(()=>signLinux(artifact,{...env,AGENTSPACES_LINUX_PUBLIC_KEY_SHA256:"0".repeat(64)},root),/pin/i);
 const inTree=join(root,"bad.key");copyFileSync(key,inTree);
 assert.throws(()=>signLinux(artifact,{...env,AGENTSPACES_LINUX_KEY_FILE:inTree},root),/outside/);
 if(process.platform!=="win32"){
   chmodSync(key,0o644);assert.throws(()=>signLinux(artifact,env,root),/private/i);chmodSync(key,0o600);
 }
 assert.equal(existsSync(artifact+".sig"),false);
 signLinux(artifact,env,root);
 assert.equal(verifyLinux(artifact,pub,pin),true);
 assert.throws(()=>signLinux(artifact,env,root),/exist/);
 if(process.platform==="linux"){
    execFileSync("openssl",["pkeyutl","-verify","-rawin","-pubin","-inkey",pub,"-in",artifact,"-sigfile",artifact+".sig"]);
 }
 writeFileSync(artifact,"altered");assert.throws(()=>verifyLinux(artifact,pub,pin),/verification/);
});

test("update publication is atomic and bound to the signed artifact, detached signature, policy and publisher",async t=>{
 const {stageUpdate}=await import("../scripts/stage-signed-update.mjs");
 for(const [platform,env,publisher] of [["win32",fakeWindows,fakeWindows.AGENTSPACES_WINDOWS_SIGNER_SHA256],["darwin",fakeMac,fakeMac.APPLE_TEAM_ID]]){
   assert.doesNotThrow(()=>validatePublisher({publisher},platform,env));
   assert.throws(()=>validatePublisher({publisher:"different"},platform,env),/differ/);
 }
 const tmp=mkdtempSync(join(tmpdir(),"as-stage-"));t.after(()=>rmSync(tmp,{recursive:true,force:true}));
 const root=join(tmp,"checkout"),dist=join(root,"dist"),signed=join(dist,"signed"),stage=join(dist,"verified");
 mkdirSync(signed,{recursive:true});
 writeFileSync(join(root,"package.json"),JSON.stringify({version:pkg.version}));
 const artifactKey=generateKeyPairSync("ed25519"),updateKey=generateKeyPairSync("ed25519");
 const env={...process.env,AGENTSPACES_LINUX_KEY_FILE:join(tmp,"artifact.pem"),AGENTSPACES_UPDATE_SIGNER_FILE:join(tmp,"feed.pem"),
   AGENTSPACES_UPDATE_POLICY_FILE:join(tmp,"policy.json"),AGENTSPACES_UPDATE_SEQUENCE:"111",
   AGENTSPACES_LINUX_PUBLIC_KEY_SHA256:createHash("sha256").update(artifactKey.publicKey.export({type:"spki",format:"der"})).digest("hex")};
 for(const [key,path] of [[artifactKey,env.AGENTSPACES_LINUX_KEY_FILE],[updateKey,env.AGENTSPACES_UPDATE_SIGNER_FILE]])
   writeFileSync(path,key.privateKey.export({format:"pem",type:"pkcs8"}),{mode:0o600});
 const publicPem=key=>key.publicKey.export({format:"pem",type:"spki"});
 const policy={schema:1,feed:"https://updates.example.invalid/linux-x64.json",channel:"preview",publicKey:publicPem(updateKey)};
 assert.throws(()=>validatePublisher({...policy,publicKey:publicPem(artifactKey)},"linux",env),/independent/);
 validatePublisher(policy,"linux",env);
 const name=artifactName("linux","x64",pkg.version),file=join(signed,name);
 writeFileSync(file,"unpublished synthetic release");
 finishSigning(root,pkg,"linux","x64",env,policy);
 const run=()=>stageUpdate(root,{platform:"linux",arch:"x64",env});
 writeFileSync(env.AGENTSPACES_UPDATE_POLICY_FILE,JSON.stringify({...policy,feed:"https://elsewhere.example.invalid/a.json"}));
 await assert.rejects(run(),/policy changed/);
 writeFileSync(env.AGENTSPACES_UPDATE_POLICY_FILE,JSON.stringify(policy));
 for(const path of [file,file+".sig"]){
   const original=readFileSync(path);
   writeFileSync(path,Buffer.alloc(original.length));await assert.rejects(run(),/changed/);
   assert.equal(existsSync(stage),false);writeFileSync(path,original);
 }
 await run();
 assert.deepEqual(readFileSync(join(stage,name)),readFileSync(file));
 assert.deepEqual(readFileSync(join(stage,name+".sig")),readFileSync(file+".sig"));
 assert.ok(JSON.parse(readFileSync(join(stage,"linux-x64.json"))).signature);
 await assert.rejects(run(),/already exists/);
});

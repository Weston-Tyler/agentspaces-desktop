import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as router from "../app/router-install.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
function setup(t, install=true) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "guide-test-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const options={home, codexHome:join(home,".codex"), claudeHome:join(home,".claude")};
  const root=join(home,".agentspaces-desktop"), guide=join(root,"ROUTER.md"), manifest=join(root,"router-manifest.json");
  const reviews=join(root,"antigravity-reviews");
  if(install) {
    router.installRouter({...options,dryRun:false});
    const old = JSON.parse(readFileSync(manifest));
    delete old.guideRevision;
    writeFileSync(guide,"Prior managed guide");
    writeFileSync(manifest,JSON.stringify({...old, routerHash:hash("Prior managed guide")}));
  }
  return {options,home,root,guide,manifest,reviews};
}

test("the review directory stays private on explicit setup and automatic upgrades",t=>{
  const {home,options,root,guide,manifest,reviews}=setup(t);
  mkdirSync(reviews);
  for (const name of ["ask","review-clients","business"]) mkdirSync(join(root,name));
  writeFileSync(join(root,"inventory-hosts.json"),"opaque");
  const secret=join(reviews,"device.json");
  writeFileSync(secret,"synthetic-private-fixture");
  const identity=statSync(secret);
  const codex=join(options.codexHome,"AGENTS.md"), claude=join(options.claudeHome,"CLAUDE.md");
  writeFileSync(codex,"Personalized instructions"); rmSync(claude);
  assert(router.installRouter(options).files[0].changed);
  assert.equal(router.refreshManagedRouter({home,dryRun:true}).status,"update-available");
  assert.equal(readFileSync(guide,"utf8"),"Prior managed guide");
  assert.equal(router.refreshManagedRouter({home}).status,"updated");
  const before=statSync(manifest);
  assert.equal(router.refreshManagedRouter({home}).status,"current");
  assert.equal(statSync(manifest).mtimeMs,before.mtimeMs);
  assert.equal(readFileSync(guide,"utf8"),router.routerText());
  assert.equal(JSON.parse(readFileSync(manifest)).routerHash,hash(router.routerText()));
  assert.equal(readFileSync(codex,"utf8"),"Personalized instructions");
  assert(!existsSync(claude));
  assert.equal(statSync(secret).mtimeMs,identity.mtimeMs);
  assert.equal(readFileSync(secret,"utf8"),"synthetic-private-fixture");
  for(const file of [manifest,...readdirSync(join(root,"backups")).map(n=>join(root,"backups",n))])
    assert(!readFileSync(file,"utf8").includes("synthetic-private-fixture"));
  assert.equal(readFileSync(join(root,"backups","router-"+hash("Prior managed guide")+".md"),"utf8"),"Prior managed guide");
  assert.equal(router.installRouter({...options,dryRun:false}).files[0].changed,false);
});
test("startup never installs, recreates, downgrades or adopts manual instructions",t=>{
  const empty=setup(t,false);
  assert.equal(router.refreshManagedRouter({home:empty.home}).status,"not-installed");
  assert(!existsSync(empty.root));
  for(const situation of ["unmanaged","invalid","edited","deleted","newer","unrelated","linked","dangling","wrong-type"]) {
    const {home,root,manifest,guide,reviews,options}=setup(t);
    if(situation==="unmanaged")rmSync(manifest);
    if(situation==="invalid")writeFileSync(manifest,"{");
    if(situation==="edited")writeFileSync(guide,"User's guide");
    if(situation==="deleted")rmSync(guide);
    if(situation==="newer")writeFileSync(manifest,JSON.stringify({...JSON.parse(readFileSync(manifest)),guideRevision:999}));
    if(situation==="unrelated")writeFileSync(join(root,"other"),"keep");
    if(situation==="wrong-type")writeFileSync(reviews,"keep");
    if(["linked","dangling"].includes(situation)){
      const to=join(home,"elsewhere");mkdirSync(to);
      symlinkSync(to,reviews,process.platform==="win32"?"junction":"dir");
      if(situation==="dangling")rmSync(to,{recursive:true});
    }
    const snapshot=()=>[guide,manifest].map(p=>existsSync(p)?hash(readFileSync(p)):null);
    const before=snapshot();
    assert(["not-installed","preserved"].includes(router.refreshManagedRouter({home}).status),situation);
    if(["linked","dangling","wrong-type","newer"].includes(situation))assert.throws(()=>router.installRouter({...options,dryRun:false}));
    assert.deepEqual(snapshot(),before,situation);
  }
});

test("guide edits advance the release revision to protect against downgrades",()=>{
  const text=router.routerText();
  assert(text.includes("Managed companion guidance, revision 3."));
  assert.equal(hash(text),"6b061930e66a0d65ccf1279772549d235ffd98d6a95847b976bc0915c67fceb3","Bump GUIDE_REVISION and update the digest in this test");
});

test("a crash between guide replacement and manifest completion is recoverable",t=>{
  const {home,guide,manifest}=setup(t);
  const prior=JSON.parse(readFileSync(manifest));
  const next=router.routerText();
  writeFileSync(manifest,JSON.stringify({...prior,pendingHash:hash(next),pendingRevision:3}));
  writeFileSync(guide,next);
  assert.equal(router.refreshManagedRouter({home}).status,"updated");
  assert.equal(JSON.parse(readFileSync(manifest)).routerHash,hash(next));
  assert.equal(router.refreshManagedRouter({home}).status,"current");
});

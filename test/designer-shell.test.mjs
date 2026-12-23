import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startServer} from '../app/server.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('Desktop shell offers all 19 destinations, keyboard search and offline design assets',async t=>{
  const root=mkdtempSync(join(tmpdir(),'as-ui-'));
  const app=await startServer({root,port:0});
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true})});
  const page=await fetch(app.address+'/');
  const html=await page.text();
  assert.match(html,/id="jump"/);
  assert.match(html,/id="nav-open"/);
  assert.equal(new Set([...html.matchAll(/data-page="([^"]+)"/g)].map(m=>m[1])).size,19);
  assert.equal((html.split('<nav aria-label="Primary">')[1].split('</nav>')[0].match(/class="navicon"/g)||[]).length,19);
  assert.match(page.headers.get('content-security-policy'),/default-src 'self'/);
  for(const [file,type] of [['product.css','text/css'],['setup.css','text/css'],['setup.js','text/javascript'],['setup-guide.txt','text/plain'],['shell.js','text/javascript'],['inter-latin.woff2','font/woff2'],['optical-bridge.webp','image/webp']]){
    const res=await fetch(app.address+'/'+file);
    assert.equal(res.status,200);
    assert.ok(res.headers.get('content-type').startsWith(type));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),readFileSync(new URL('../ui/'+file,import.meta.url)));
  }
});

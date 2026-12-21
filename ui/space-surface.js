// Read-only A2UI basic catalog subset. No remote catalog fetch, markup,
// data binding, functions, action dispatch or implicit device permissions.
const catalog=v=>'https://a2ui.org/specification/'+(v==='1.0'?'v1_0':'v0_9')+'/catalogs/basic/catalog.json';
const requireValue=value=>{if(!value)throw Error('Use a basic A2UI column of plain text. Actions, links and data bindings are unsupported.')};
const exact=(x,keys)=>requireValue(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k)));
const name=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(s);
export function readSurface(data){
 requireValue(Array.isArray(data)&&data.length===2);
 const [a,b]=data;
 exact(a,['version','createSurface']);exact(b,['version','updateComponents']);
 const v=a.version;
 requireValue(['v0.9','v0.9.1','1.0'].includes(v)&&v===b.version);
 exact(a.createSurface,['surfaceId','catalogId']);exact(b.updateComponents,['surfaceId','components']);
 const {surfaceId,components}=b.updateComponents;
 requireValue(name(surfaceId)&&surfaceId===a.createSurface.surfaceId&&a.createSurface.catalogId===catalog(v));
 requireValue(Array.isArray(components)&&components.length>=2&&components.length<=33);
 const ids=new Map();
 for(const x of components){
   requireValue(name(x?.id)&&!ids.has(x.id));ids.set(x.id,x);
   if(x.id==='root'){
     exact(x,['component','id','children']);requireValue(x.component==='Column'&&Array.isArray(x.children));
   }else{
     exact(x,['component','id','text']);requireValue(x.component==='Text'&&typeof x.text==='string'&&x.text.length<=1000&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(x.text));
   }
 }
 const children=ids.get('root')?.children;
 requireValue(children?.length===ids.size-1&&new Set(children).size===children.length&&children.every(id=>id!=='root'&&ids.has(id)));
 return children.map(id=>ids.get(id).text);
}
export function networkSurface({total,registered}){
 const version='1.0',surfaceId='connections';
 return [{version,createSurface:{surfaceId,catalogId:catalog(version)}},{version,updateComponents:{surfaceId,components:[
   {component:'Column',id:'root',children:['title','coverage','limit']},
   {component:'Text',id:'title',text:'AgentSpaces connection report'},
   {component:'Text',id:'coverage',text:registered+' of '+total+' eligible threads have a registration.'},
   {component:'Text',id:'limit',text:'Delivery and native replies require separate confirmation.'}
 ]}}];
}

// Called by the local shell and headless owner CLI only. Never forward a
// bearer to a configured remote endpoint or follow an HTTP redirect.
export async function localDeviceControl(runtime,body,request=fetch){
  const {address,admin,instance,pid}=runtime;
  if(address!=='http://127.0.0.1:43127'||typeof admin!=='string'||!admin||
      typeof instance!=='string'||!instance||!Number.isSafeInteger(pid)||pid<1)
    throw Error('Invalid local companion identity.');
  const options={redirect:'error',headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'}};
  const check=await request(address+'/api/health',{...options,signal:AbortSignal.timeout(3000)});
  const health=await check.json();
  if(!check.ok||health.instance!==instance||health.pid!==pid)throw Error('Local companion identity changed.');
  const response=await request(address+'/api/device-pairing',{...options,method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  if(response.status===404||response.status===503)return {unavailable:true};
  const state=await response.json();
  if(!response.ok)return {error:response.status===400&&typeof state.error==='string'?state.error:'Pairing is unavailable on this computer.'};
  return state;
}

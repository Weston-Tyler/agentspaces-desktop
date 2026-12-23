// Available only to the packaged connection dialog, never to a companion page.
const {contextBridge,ipcRenderer}=require('electron');
const request=(method,...args)=>ipcRenderer.invoke('desktop:companion-link',method,...args);
contextBridge.exposeInMainWorld('companionLink',Object.freeze({
  pairHost:body=>request('pairHost',body),
  pairClient:body=>request('pairClient',body),
  copyInvite:()=>request('copyInvite'),
  openDevice:id=>request('openDevice',id),
  status:()=>request('status'),
  preview:value=>request('preview',value),
  copy:value=>request('copy',value),
  connect:(value,remember)=>request('connect',value,remember),
  forget:()=>request('forget'),
}));

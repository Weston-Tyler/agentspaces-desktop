// Available only to the packaged connection dialog, never to a companion page.
const {contextBridge,ipcRenderer}=require('electron');
const request=(method,...args)=>ipcRenderer.invoke('desktop:companion-link',method,...args);
contextBridge.exposeInMainWorld('companionLink',Object.freeze({
  status:()=>request('status'),
  preview:value=>request('preview',value),
  copy:value=>request('copy',value),
  connect:(value,remember)=>request('connect',value,remember),
  forget:()=>request('forget'),
}));

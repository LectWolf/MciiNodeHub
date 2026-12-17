const { contextBridge, ipcRenderer }=require('electron');

const methods={
  appearance:'appearance-get',setAppearance:'appearance-set',windowState:'window-state',windowAction:'window-action',
  auth:'auth',me:'me',logout:'logout',catalog:'catalog',details:'details',preview:'preview',ticket:'ticket',publish:'publish',
  unpublish:'unpublish',pull:'pull',report:'report',subscriptions:'subscriptions',save:'save',
  deleteSub:'delete-sub',engineStatus:'engine-status',install:'engine-install',test:'test',export:'export',copy:'copy'
};
const api=Object.fromEntries(Object.entries(methods).map(([name,channel])=>[name,async(...args)=>{
  const item=await ipcRenderer.invoke('mcii:'+channel,...args);
  if (!item.ok) throw new Error(item.error);
  return item.result;
}]));
api.onProgress=callback=>{
  const listener=(_,progress)=>callback(progress);
  ipcRenderer.on('mcii:progress',listener);
  return ()=>ipcRenderer.removeListener('mcii:progress',listener);
};
api.onWindowState=callback=>{
  const listener=(_,maximized)=>callback(maximized);
  ipcRenderer.on('mcii:window-state',listener);
  return ()=>ipcRenderer.removeListener('mcii:window-state',listener);
};

contextBridge.exposeInMainWorld('mcii',api);

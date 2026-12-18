const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('macrift', {
  status: () => ipcRenderer.invoke('macrift:status'),
  calibration: () => ipcRenderer.invoke('macrift:calibration'),
  action: (name, value) => ipcRenderer.invoke('macrift:action', name, value),
  listen: callback => { ipcRenderer.on('macrift:update', (_event, state) => callback(state)); },
});

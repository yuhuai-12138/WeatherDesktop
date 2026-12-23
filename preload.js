const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wd', {
  getState: () => ipcRenderer.invoke('app:state'),
  setConfig: (patch) => ipcRenderer.invoke('app:set-config', patch),
  hidePanel: () => ipcRenderer.invoke('app:hide-panel'),
  quit: () => ipcRenderer.invoke('app:quit'),
  refreshWeather: () => ipcRenderer.invoke('weather:refresh'),
  searchCity: (q) => ipcRenderer.invoke('weather:search-city', q),
  setLocation: (loc) => ipcRenderer.invoke('weather:set-location', loc),
  autoLocate: () => ipcRenderer.invoke('weather:auto-locate'),
  on: (channel, cb) => {
    const listener = (_, ...args) => cb(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
});

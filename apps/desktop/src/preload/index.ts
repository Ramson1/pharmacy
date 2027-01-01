import { contextBridge, ipcRenderer } from 'electron';

export interface VitaRxBridge {
  rpc: (method: string, params?: unknown) => Promise<unknown>;
  onEvent: (listener: (name: string, payload: unknown) => void) => () => void;
  platform: string;
}

const bridge: VitaRxBridge = {
  rpc: (method, params) => ipcRenderer.invoke('rpc', method, params),
  onEvent: (listener) => {
    const wrapped = (_e: unknown, name: string, payload: unknown) => listener(name, payload);
    ipcRenderer.on('event', wrapped);
    return () => ipcRenderer.removeListener('event', wrapped);
  },
  platform: process.platform,
};

contextBridge.exposeInMainWorld('vitarx', bridge);

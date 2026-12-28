interface IpcRenderer {
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: unknown, payload: any) => void): void;
  removeListener(channel: string, listener: (event: unknown, payload: any) => void): void;
}

/** Null when the page runs in a normal browser. index.html renames Electron's `require`. */
export const getIpc = (): IpcRenderer | null => {
  const { electronRequire } = window as { electronRequire?: (name: string) => { ipcRenderer?: IpcRenderer } };
  return electronRequire?.("electron").ipcRenderer ?? null;
};

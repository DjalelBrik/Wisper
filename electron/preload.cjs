const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wisperAPI", {
  transcribeBuffer: (arrayBuffer) => ipcRenderer.invoke("whisper:transcribe-buffer", arrayBuffer),
  transcribeFile: () => ipcRenderer.invoke("whisper:transcribe-file"),
  pasteText: (text) => ipcRenderer.invoke("ptt:paste-text", text),
  onPttStart: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("ptt:start", listener);
    return () => ipcRenderer.removeListener("ptt:start", listener);
  },
  onPttStop: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("ptt:stop", listener);
    return () => ipcRenderer.removeListener("ptt:stop", listener);
  },
  listHistory: () => ipcRenderer.invoke("history:list"),
  saveHistory: (entry) => ipcRenderer.invoke("history:save", entry),
  deleteHistory: (id) => ipcRenderer.invoke("history:delete", id),
  clearHistory: () => ipcRenderer.invoke("history:clear"),
  exportHistory: (items) => ipcRenderer.invoke("history:export", items),
});

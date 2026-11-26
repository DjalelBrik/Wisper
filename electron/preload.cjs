const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wisperAPI", {
  transcribeBuffer: (arrayBuffer) => ipcRenderer.invoke("whisper:transcribe-buffer", arrayBuffer),
  transcribeFile: () => ipcRenderer.invoke("whisper:transcribe-file"),
  listHistory: () => ipcRenderer.invoke("history:list"),
  saveHistory: (entry) => ipcRenderer.invoke("history:save", entry),
  deleteHistory: (id) => ipcRenderer.invoke("history:delete", id),
  clearHistory: () => ipcRenderer.invoke("history:clear"),
  exportHistory: (items) => ipcRenderer.invoke("history:export", items),
});

const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, session } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

let mainWindow = null;
let workerProcess = null;
let workerReadyPromise = null;
let pttProcess = null;
const pendingRequests = new Map();

function getHistoryFilePath() {
  return path.join(app.getPath("userData"), "transformations.json");
}

async function readHistory() {
  const filePath = getHistoryFilePath();
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

async function writeHistory(items) {
  const filePath = getHistoryFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(items, null, 2), "utf-8");
}

function ensureWorker() {
  if (workerReadyPromise && workerProcess && !workerProcess.killed) {
    return workerReadyPromise;
  }

  const scriptPath = path.join(__dirname, "..", "backend", "transcribe.py");
  workerProcess = spawn("python", [scriptPath, "--worker"], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdoutBuffer = "";
  let stderrBuffer = "";

  workerReadyPromise = new Promise((resolve, reject) => {
    let settled = false;

    workerProcess.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk.toString("utf-8");
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }

        if (msg.ready && !settled) {
          settled = true;
          resolve();
          continue;
        }

        if (msg.id && pendingRequests.has(msg.id)) {
          const { resolve: reqResolve, reject: reqReject } = pendingRequests.get(msg.id);
          pendingRequests.delete(msg.id);
          if (msg.ok) {
            reqResolve(msg);
          } else {
            reqReject(new Error(msg.error || "Transcription failed"));
          }
        }
      }
    });

    workerProcess.stderr.on("data", (chunk) => {
      stderrBuffer += chunk.toString("utf-8");
    });

    workerProcess.on("exit", (code) => {
      const err = new Error(`Whisper worker exited (code ${code})${stderrBuffer ? `: ${stderrBuffer}` : ""}`);
      if (!settled) {
        settled = true;
        reject(err);
      }
      for (const { reject: reqReject } of pendingRequests.values()) {
        reqReject(err);
      }
      pendingRequests.clear();
      workerProcess = null;
      workerReadyPromise = null;
    });

    workerProcess.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });

  return workerReadyPromise;
}

async function runTranscription(wavPath) {
  await ensureWorker();
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    workerProcess.stdin.write(`${JSON.stringify({ id, wavPath })}\n`);
  });
}

function startPttHelper() {
  if (pttProcess && !pttProcess.killed) {
    return;
  }

  const scriptPath = path.join(__dirname, "..", "backend", "ptt_helper.py");
  pttProcess = spawn("python", [scriptPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdoutBuffer = "";
  pttProcess.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf-8");
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }

      if (msg.event === "down" && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ptt:start");
      } else if (msg.event === "up" && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ptt:stop");
      } else if (msg.ready === false) {
        console.error("PTT helper failed to initialize:", msg.error);
      }
    }
  });

  pttProcess.stderr.on("data", (chunk) => {
    console.error("PTT helper stderr:", chunk.toString("utf-8"));
  });

  pttProcess.on("exit", () => {
    pttProcess = null;
  });
}

async function pasteTextToSelectedField(text) {
  if (!text || !pttProcess || pttProcess.killed) {
    return { ok: false };
  }

  const previousText = clipboard.readText();
  clipboard.writeText(text);
  pttProcess.stdin.write(`${JSON.stringify({ action: "paste" })}\n`);

  setTimeout(() => {
    if (previousText) {
      clipboard.writeText(previousText);
    }
  }, 180);

  return { ok: true };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: "#0A0A0A",
    title: "Wisper",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  Menu.setApplicationMenu(null);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === "media");
  });

  ensureWorker().catch((err) => {
    console.error("Failed to pre-warm Whisper worker:", err);
  });
  startPttHelper();

  ipcMain.handle("ptt:paste-text", async (_event, text) => {
    return pasteTextToSelectedField(text);
  });

  ipcMain.handle("whisper:transcribe-buffer", async (_event, arrayBuffer) => {
    const tempPath = path.join(os.tmpdir(), `wisper-${crypto.randomUUID()}.wav`);
    try {
      await fs.writeFile(tempPath, Buffer.from(arrayBuffer));
      return await runTranscription(tempPath);
    } finally {
      await fs.unlink(tempPath).catch(() => {});
    }
  });

  ipcMain.handle("whisper:transcribe-file", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose a WAV audio file",
      filters: [{ name: "WAV Audio", extensions: ["wav"] }],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = result.filePaths[0];
    const transcription = await runTranscription(filePath);
    return {
      canceled: false,
      fileName: path.basename(filePath),
      ...transcription,
    };
  });

  ipcMain.handle("history:list", async () => {
    return readHistory();
  });

  ipcMain.handle("history:save", async (_event, entry) => {
    const items = await readHistory();
    const record = {
      id: crypto.randomUUID(),
      text: entry.text,
      source: entry.source || "Microphone",
      duration: entry.duration ?? null,
      createdAt: new Date().toISOString(),
    };
    const updated = [record, ...items];
    await writeHistory(updated);
    return { saved: record, items: updated };
  });

  ipcMain.handle("history:delete", async (_event, id) => {
    const items = await readHistory();
    const updated = items.filter((item) => item.id !== id);
    await writeHistory(updated);
    return updated;
  });

  ipcMain.handle("history:clear", async () => {
    await writeHistory([]);
    return [];
  });

  ipcMain.handle("history:export", async (_event, items) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "Export Saved Transformations",
      defaultPath: "whisper-transformations.txt",
      filters: [{ name: "Text Files", extensions: ["txt"] }],
    });
    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }
    const content = items
      .map((item) => `[${new Date(item.createdAt).toLocaleString()}] (${item.source})\n${item.text}\n`)
      .join("\n---\n\n");
    await fs.writeFile(result.filePath, content, "utf-8");
    return { canceled: false, filePath: result.filePath };
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (workerProcess && !workerProcess.killed) {
    workerProcess.kill();
  }
  if (pttProcess && !pttProcess.killed) {
    pttProcess.kill();
  }
  if (process.platform !== "darwin") {
    app.quit();
  }
});

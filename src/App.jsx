import { useEffect, useMemo, useRef, useState } from "react";
import { encodeWav } from "./utils/wavEncoder.js";

const FALLBACK_STORAGE_KEY = "wisper_saved_transformations";
const WAVE_BAR_COUNT = 7;

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatDate(isoString) {
  return new Date(isoString).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function MicIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="3" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function BookmarkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

export default function App() {
  const [status, setStatus] = useState("idle"); // idle | recording | processing
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState(() => Array(WAVE_BAR_COUNT).fill(0.18));
  const [currentText, setCurrentText] = useState("");
  const [currentSource, setCurrentSource] = useState("");
  const [currentDuration, setCurrentDuration] = useState(null);
  const [isSaved, setIsSaved] = useState(false);
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");

  const [history, setHistory] = useState([]);
  const [sortOrder, setSortOrder] = useState("newest"); // newest | oldest
  const [searchQuery, setSearchQuery] = useState("");

  const audioCtxRef = useRef(null);
  const streamRef = useRef(null);
  const processorRef = useRef(null);
  const analyserRef = useRef(null);
  const rafRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const statusRef = useRef("idle");
  const startingRef = useRef(false);
  const pttTriggeredRef = useRef(false);
  const pttPendingStopRef = useRef(false);
  const elapsedRef = useRef(0);
  const isCapturingRef = useRef(false);

  const api = window.wisperAPI;

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    elapsedRef.current = elapsed;
  }, [elapsed]);

  useEffect(() => {
    async function loadInitialHistory() {
      if (api) {
        try {
          const items = await api.listHistory();
          setHistory(items);
          return;
        } catch (err) {
          setError(err.message || "Could not load your saved notes.");
        }
      }
      const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
      if (raw) {
        try {
          setHistory(JSON.parse(raw));
        } catch {
          setHistory([]);
        }
      }
    }
    loadInitialHistory();
    ensureAudioPipeline().catch(() => {});

    const unsubStart = api?.onPttStart?.(() => {
      if (statusRef.current !== "idle" || startingRef.current) return;
      pttTriggeredRef.current = true;
      pttPendingStopRef.current = false;
      handleStartWhisper();
    });

    const unsubStop = api?.onPttStop?.(() => {
      if (startingRef.current) {
        pttPendingStopRef.current = true;
        return;
      }
      if (statusRef.current === "recording") {
        handleStopWhisper();
      }
    });

    return () => {
      unsubStart?.();
      unsubStop?.();
      stopAudioCapture();
    };
  }, [api]);

  function stopRecordingOnly() {
    isCapturingRef.current = false;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setLevels(Array(WAVE_BAR_COUNT).fill(0.18));
  }

  function stopAudioCapture() {
    stopRecordingOnly();
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (analyserRef.current) {
      analyserRef.current.disconnect();
      analyserRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }

  async function ensureAudioPipeline() {
    if (audioCtxRef.current && streamRef.current && analyserRef.current && processorRef.current) {
      if (audioCtxRef.current.state === "suspended") {
        await audioCtxRef.current.resume();
      }
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioContextClass();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    const processor = audioCtx.createScriptProcessor(1024, 1, 1);

    processor.onaudioprocess = (event) => {
      if (!isCapturingRef.current) return;
      const input = event.inputBuffer.getChannelData(0);
      chunksRef.current.push(new Float32Array(input));
    };

    source.connect(analyser);
    analyser.connect(processor);
    processor.connect(audioCtx.destination);

    streamRef.current = stream;
    audioCtxRef.current = audioCtx;
    analyserRef.current = analyser;
    processorRef.current = processor;
  }

  async function handleStartWhisper() {
    startingRef.current = true;
    setError("");
    setIsSaved(false);
    chunksRef.current = [];
    setElapsed(0);
    elapsedRef.current = 0;

    try {
      await ensureAudioPipeline();

      const analyser = analyserRef.current;
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const updateLevels = () => {
        if (!analyserRef.current || !isCapturingRef.current) return;
        analyserRef.current.getByteFrequencyData(freqData);
        const next = [];
        const step = Math.max(1, Math.floor(freqData.length / WAVE_BAR_COUNT));
        for (let i = 0; i < WAVE_BAR_COUNT; i += 1) {
          const val = freqData[i * step] || 0;
          next.push(Math.max(0.16, Math.min(1, val / 170)));
        }
        setLevels(next);
        rafRef.current = requestAnimationFrame(updateLevels);
      };

      isCapturingRef.current = true;
      rafRef.current = requestAnimationFrame(updateLevels);

      statusRef.current = "recording";
      setStatus("recording");
      startingRef.current = false;
      timerRef.current = setInterval(() => {
        setElapsed((prev) => prev + 1);
      }, 1000);

      if (pttPendingStopRef.current) {
        pttPendingStopRef.current = false;
        handleStopWhisper();
      }
    } catch (err) {
      startingRef.current = false;
      pttTriggeredRef.current = false;
      pttPendingStopRef.current = false;
      stopAudioCapture();
      statusRef.current = "idle";
      setStatus("idle");
      setError(err.message || "Microphone access failed. Check your audio permissions.");
    }
  }

  async function handleStopWhisper() {
    if (statusRef.current !== "recording") return;

    const shouldPaste = pttTriggeredRef.current;
    pttTriggeredRef.current = false;
    pttPendingStopRef.current = false;

    const sampleRate = audioCtxRef.current?.sampleRate || 44100;
    stopRecordingOnly();
    const recordedChunks = chunksRef.current;

    if (recordedChunks.length === 0) {
      statusRef.current = "idle";
      setStatus("idle");
      setError("No audio was captured. Try speaking a little closer to your mic.");
      return;
    }

    statusRef.current = "processing";
    setStatus("processing");
    try {
      if (!api) {
        throw new Error("Electron Whisper bridge is unavailable in browser-only mode.");
      }
      const wavBuffer = encodeWav(recordedChunks, sampleRate, 16000);
      const result = await api.transcribeBuffer(wavBuffer);
      const rawText = (result.text || "").trim();
      const text = rawText || "(No speech detected)";
      setCurrentText(text);
      setCurrentSource(shouldPaste ? "CapsLock" : "Microphone");
      setCurrentDuration(result.duration ?? elapsedRef.current);
      setIsSaved(false);

      if (shouldPaste && rawText) {
        await api.pasteText(rawText);
      }
    } catch (err) {
      setError(err.message || "Transcription failed.");
    } finally {
      statusRef.current = "idle";
      setStatus("idle");
    }
  }

  async function handleSaveTransformation() {
    const trimmed = currentText.trim();
    if (!trimmed) return;

    if (api) {
      const res = await api.saveHistory({
        text: trimmed,
        source: currentSource || "Microphone",
        duration: currentDuration,
      });
      setHistory(res.items);
      setIsSaved(true);
      return;
    }

    const newItem = {
      id: crypto.randomUUID(),
      text: trimmed,
      source: currentSource || "Microphone",
      duration: currentDuration,
      createdAt: new Date().toISOString(),
    };
    const updated = [newItem, ...history];
    setHistory(updated);
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(updated));
    setIsSaved(true);
  }

  async function handleDeleteItem(id) {
    if (api) {
      const updated = await api.deleteHistory(id);
      setHistory(updated);
      return;
    }
    const updated = history.filter((item) => item.id !== id);
    setHistory(updated);
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(updated));
  }

  async function handleClearHistory() {
    if (api) {
      const updated = await api.clearHistory();
      setHistory(updated);
      return;
    }
    setHistory([]);
    localStorage.removeItem(FALLBACK_STORAGE_KEY);
  }

  async function handleExportHistory() {
    if (!api || visibleHistory.length === 0) return;
    await api.exportHistory(visibleHistory);
  }

  async function handleCopy(text, id) {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? "" : prev)), 1500);
  }

  const visibleHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? history.filter(
          (item) =>
            item.text.toLowerCase().includes(q) ||
            (item.source || "").toLowerCase().includes(q)
        )
      : [...history];

    filtered.sort((a, b) => {
      const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return sortOrder === "oldest" ? diff : -diff;
    });

    return filtered;
  }, [history, searchQuery, sortOrder]);

  const wordCount = useMemo(() => {
    const trimmed = currentText.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [currentText]);

  return (
    <div className="app-shell">
      <main className="studio-pane">
        <header className="studio-header">
          <div className="brand-row">
            <div className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <div>
              <h1>Wisper</h1>
              <p className="tagline">Speak naturally. Private, offline voice notes.</p>
            </div>
          </div>

          <div className={`status-pill ${status}`}>
            <span className="status-dot" />
            {status === "recording"
              ? `Listening · ${formatDuration(elapsed)}`
              : status === "processing"
                ? "Transcribing…"
                : "Ready"}
          </div>
        </header>

        <section className={`voice-stage ${status}`}>
          <div className="voice-stage-inner">
            <button
              type="button"
              className={`orb-button ${status}`}
              onClick={status === "recording" ? handleStopWhisper : handleStartWhisper}
              disabled={status === "processing"}
              aria-label={status === "recording" ? "Stop recording" : "Start recording"}
            >
              <span className="orb-ring" />
              <span className="orb-core">
                {status === "recording" ? <StopIcon /> : <MicIcon />}
              </span>
            </button>

            <div className="voice-prompt">
              <h2>
                {status === "recording"
                  ? "I'm listening…"
                  : status === "processing"
                    ? "Turning your voice into words…"
                    : "Tap to speak"}
              </h2>
              <p>
                {status === "recording"
                  ? "Tap the button or release CapsLock when you're done."
                  : status === "processing"
                    ? "Running Whisper locally on your device."
                    : "Tap to record, or hold CapsLock to dictate into any selected field."}
              </p>
            </div>

            <div className="waveform" aria-hidden="true">
              {levels.map((level, idx) => (
                <span
                  key={idx}
                  className={`wave-bar ${status}`}
                  style={{ transform: `scaleY(${level})` }}
                />
              ))}
            </div>
          </div>

          {error && (
            <div className="stage-footer">
              <div className="inline-error">{error}</div>
            </div>
          )}
        </section>

        <section className="note-sheet">
          <div className="note-sheet-header">
            <div className="note-meta">
              <span className="note-title">Transcript</span>
              {currentSource && <span className="meta-chip">{currentSource}</span>}
              {currentDuration != null && <span className="meta-chip">{currentDuration}s</span>}
              {wordCount > 0 && (
                <span className="meta-muted">
                  {wordCount} {wordCount === 1 ? "word" : "words"}
                </span>
              )}
            </div>

            <div className="note-actions">
              {currentText && (
                <>
                  <button
                    type="button"
                    className="pill-btn pill-ghost"
                    onClick={() => handleCopy(currentText, "current")}
                  >
                    {copiedId === "current" ? <CheckIcon /> : <CopyIcon />}
                    {copiedId === "current" ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    className="pill-btn pill-accent"
                    onClick={handleSaveTransformation}
                    disabled={isSaved}
                  >
                    {isSaved ? <CheckIcon /> : <BookmarkIcon />}
                    {isSaved ? "Saved" : "Save note"}
                  </button>
                </>
              )}
            </div>
          </div>

          <textarea
            className="note-editor"
            value={currentText}
            onChange={(e) => {
              setCurrentText(e.target.value);
              setIsSaved(false);
            }}
            placeholder="Your words will appear here — edit freely, copy, or save to your notes."
            rows={7}
          />
        </section>
      </main>

      <aside className="notes-drawer">
        <div className="drawer-header">
          <div>
            <h2>Saved Notes</h2>
            <span className="drawer-subtitle">
              {history.length} {history.length === 1 ? "entry" : "entries"}
            </span>
          </div>

          <div className="drawer-actions">
            <button
              type="button"
              className="pill-btn pill-small pill-ghost"
              onClick={() => setSortOrder((prev) => (prev === "oldest" ? "newest" : "oldest"))}
              title="Toggle newest or oldest first"
            >
              {sortOrder === "newest" ? "Newest" : "Oldest"}
            </button>
            {history.length > 0 && (
              <button
                type="button"
                className="pill-btn pill-small pill-ghost"
                onClick={handleExportHistory}
                title="Export notes to a text file"
              >
                <DownloadIcon />
                Export
              </button>
            )}
          </div>
        </div>

        <div className="search-row">
          <div className="search-field">
            <SearchIcon />
            <input
              type="search"
              placeholder="Search your notes..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          {history.length > 0 && (
            <button
              type="button"
              className="pill-btn pill-small pill-text"
              onClick={handleClearHistory}
            >
              Clear
            </button>
          )}
        </div>

        <div className="notes-list">
          {visibleHistory.length === 0 ? (
            <div className="empty-notes">
              <p>{searchQuery ? "No matching notes" : "Your notebook is quiet"}</p>
              <span>
                {searchQuery
                  ? "Try a different keyword."
                  : "Record a thought and save it here."}
              </span>
            </div>
          ) : (
            visibleHistory.map((item) => (
              <article key={item.id} className="note-card">
                <div className="note-card-top">
                  <span className="note-source">{item.source}</span>
                  <span className="note-date">{formatDate(item.createdAt)}</span>
                </div>
                <p className="note-card-body">{item.text}</p>
                <div className="note-card-footer">
                  {item.duration != null && (
                    <span className="note-duration">{item.duration}s</span>
                  )}
                  <div className="spacer" />
                  <button
                    type="button"
                    className="icon-action"
                    onClick={() => handleCopy(item.text, item.id)}
                    title="Copy note"
                  >
                    {copiedId === item.id ? <CheckIcon /> : <CopyIcon />}
                    <span>{copiedId === item.id ? "Copied" : "Copy"}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-action danger"
                    onClick={() => handleDeleteItem(item.id)}
                    title="Delete note"
                  >
                    <TrashIcon />
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}

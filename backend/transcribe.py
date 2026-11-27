import json
import os
import sys
from math import gcd
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import numpy as np
from faster_whisper import WhisperModel
from scipy.io import wavfile
from scipy.signal import resample_poly

TARGET_SAMPLE_RATE = 16000


def load_wav(path: Path) -> tuple[np.ndarray, float]:
    """Load a WAV file as a 16kHz mono float32 array and return (audio, duration_sec)."""
    sample_rate, data = wavfile.read(str(path))
    if np.issubdtype(data.dtype, np.integer):
        max_val = float(np.iinfo(data.dtype).max)
        audio = data.astype(np.float32) / max_val
    else:
        audio = data.astype(np.float32)

    if audio.ndim > 1:
        audio = audio.mean(axis=1)

    if sample_rate != TARGET_SAMPLE_RATE:
        g = gcd(sample_rate, TARGET_SAMPLE_RATE)
        audio = resample_poly(audio, TARGET_SAMPLE_RATE // g, sample_rate // g).astype(np.float32)

    duration = float(len(audio)) / TARGET_SAMPLE_RATE
    return audio, duration


def transcribe_wav(model: WhisperModel, wav_path: Path) -> dict:
    """Transcribe a WAV file using the loaded WhisperModel."""
    audio, duration = load_wav(wav_path)
    segments, _info = model.transcribe(
        audio,
        beam_size=1,
        vad_filter=False,
        condition_on_previous_text=False,
        without_timestamps=True,
    )
    text = " ".join(seg.text.strip() for seg in segments).strip()
    return {"ok": True, "text": text, "duration": round(duration, 2)}


def run_worker(model: WhisperModel) -> None:
    """Read JSON-line requests from stdin and write JSON-line responses to stdout."""
    print(json.dumps({"ready": True}), flush=True)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            req_id = payload.get("id")
            wav_path = Path(payload["wavPath"])
            result = transcribe_wav(model, wav_path)
            result["id"] = req_id
            print(json.dumps(result), flush=True)
        except Exception as exc:
            print(json.dumps({"id": req_id, "ok": False, "error": str(exc)}), flush=True)


def main() -> None:
    cpu_threads = min(8, os.cpu_count() or 4)
    model = WhisperModel("tiny.en", device="cpu", compute_type="int8", cpu_threads=cpu_threads)
    if len(sys.argv) > 1 and sys.argv[1] == "--worker":
        # Warm up ctranslate2 kernels so the first recording is instant
        list(
            model.transcribe(
                np.zeros(8000, dtype=np.float32),
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
                without_timestamps=True,
            )[0]
        )
        run_worker(model)
        return

    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Usage: transcribe.py <wav_path> | --worker"}), flush=True)
        sys.exit(1)

    wav_path = Path(sys.argv[1])
    print(json.dumps(transcribe_wav(model, wav_path)), flush=True)


if __name__ == "__main__":
    main()

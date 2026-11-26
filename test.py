import os
import sys
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import numpy as np
from faster_whisper import WhisperModel
from scipy.io import wavfile
from scipy.signal import resample_poly

AUDIO_PATH = Path(__file__).resolve().parent / "recording.wav"
TARGET_SAMPLE_RATE = 16000
model = WhisperModel("base", device="cpu", compute_type="int8")


def _load_wav(path):
    """Load a WAV file as a 16kHz mono float32 numpy array for faster-whisper."""
    sample_rate, data = wavfile.read(str(path))
    if np.issubdtype(data.dtype, np.integer):
        max_val = float(np.iinfo(data.dtype).max)
        audio = data.astype(np.float32) / max_val
    else:
        audio = data.astype(np.float32)

    if audio.ndim > 1:
        audio = audio.mean(axis=1)

    if sample_rate != TARGET_SAMPLE_RATE:
        from math import gcd

        g = gcd(sample_rate, TARGET_SAMPLE_RATE)
        audio = resample_poly(audio, TARGET_SAMPLE_RATE // g, sample_rate // g).astype(np.float32)

    return audio


def transcribe(audio):
    """Transcribe a WAV file path or float32 numpy array to text."""
    if isinstance(audio, (str, Path)):
        audio = _load_wav(audio)

    segments, _info = model.transcribe(audio, beam_size=5, vad_filter=True)
    return " ".join(seg.text.strip() for seg in segments).strip()


if __name__ == "__main__":
    if not AUDIO_PATH.exists():
        print(f"Error: {AUDIO_PATH} not found. Run record.py first.", file=sys.stderr)
        sys.exit(1)

    print(transcribe(AUDIO_PATH))
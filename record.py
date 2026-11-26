from pathlib import Path
import sounddevice as sd
from scipy.io.wavfile import write

SECONDS = 10
SAMPLE_RATE = 16000
OUTPUT_PATH = Path(__file__).resolve().parent / "recording.wav"

print("Speak now...")
audio = sd.rec(int(SECONDS * SAMPLE_RATE), samplerate=SAMPLE_RATE, channels=1, dtype="int16")
sd.wait()
write(str(OUTPUT_PATH), SAMPLE_RATE, audio)
print(f"Saved {OUTPUT_PATH}")
import io
import os
import threading
import wave
from typing import List

import numpy as np
import requests
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from scipy import signal
from tqdm import tqdm

HAS_FLUIDSYNTH = False
try:
    import fluidsynth

    HAS_FLUIDSYNTH = True
except (ImportError, OSError):
    print(
        "[WARNING] FluidSynth native library not available. "
        "Falling back to the Numpy physical piano engine."
    )

app = FastAPI(title="SAE Render Backend")

# 替換為免權限的 Archive.org 備用直鏈
SF2_URL = "https://archive.org/download/SalamanderGrandPianoV3/SalamanderGrandPianoV3.sf2"
# 利用雲端容器免費的 /tmp 暫存區，不污染唯讀環境
SF2_PATH = os.getenv("SF2_PIANO_PATH", "/tmp/SalamanderPiano.sf2")


def ensure_soundfont_exists():
    """
    啟動時執行：防損毀、防超時的重裝備空投程序。
    """
    if os.path.exists(SF2_PATH):
        # 檔案大小防禦：如果小於 10MB 代表上次下載失敗或中斷，強制重抓
        if os.path.getsize(SF2_PATH) > 10 * 1024 * 1024:
            print(f"✅ [FinOps] 真實採樣庫已就緒: {SF2_PATH}")
            return
        else:
            print("⚠️ 發現損毀的音色庫殘骸，執行清除重載...")
            os.remove(SF2_PATH)

    print("🌍 [FinOps] 啟動零成本重裝備空投 (從 Hugging Face 拉取)...")
    try:
        os.makedirs(os.path.dirname(SF2_PATH), exist_ok=True)
        # 設定 timeout 防止伺服器啟動無限期卡死
        response = requests.get(SF2_URL, stream=True, timeout=15)
        response.raise_for_status()

        total_size = int(response.headers.get("content-length", 0))

        with open(SF2_PATH, "wb") as f, tqdm(
            desc="Downloading SF2",
            total=total_size,
            unit="iB",
            unit_scale=True,
            unit_divisor=1024,
        ) as bar:
            # 1MB chunk size 高速寫入
            for chunk in response.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    f.write(chunk)
                    bar.update(len(chunk))
        print("✅ [FinOps] 採樣庫空投完畢！準備點火。")
    except Exception as e:
        print(
            f"🚨 [警告] 下載失敗 ({e})。"
            "系統將自動觸發防線，降級至 Numpy 數學引擎，絕不白屏！"
        )


# 🚀 在 SamplerEngine 實例化之前，強制執行下載檢查
ensure_soundfont_exists()

SAMPLE_RATE = 44100
CHUNK_SIZE = 512


class Note(BaseModel):
    pitch: int = Field(..., ge=36, le=84, description="MIDI Note")
    start_time: float
    duration: float
    velocity: float = Field(..., ge=0.0, le=1.0)


class DAWSession(BaseModel):
    notes: List[Note]
    base_gain: float
    start_cutoff_hz: float
    end_cutoff_hz: float
    bpm: float


def _build_filter_lut(order=2, min_hz=20, max_hz=20000, step=10):
    lut = {}
    for hz in range(min_hz, max_hz + step, step):
        nyq = 0.5 * SAMPLE_RATE
        normal_cutoff = hz / nyq
        b, a = signal.butter(order, normal_cutoff, btype="low", analog=False)
        lut[hz] = (b, a)
    return lut


FILTER_LUT = _build_filter_lut()


class SamplerEngine:
    def __init__(self, sample_rate=44100):
        self.sr = sample_rate
        self.is_ready = False
        self.fs = None
        self.sfid = None
        self._lock = threading.Lock()

        if HAS_FLUIDSYNTH and os.path.exists(SF2_PATH):
            try:
                self.fs = fluidsynth.Synth(samplerate=float(self.sr))
                self.sfid = self.fs.sfload(SF2_PATH)
                self.fs.program_select(0, self.sfid, 0, 0)
                self.is_ready = True
                print(f"[OK] SoundFont engine online: {SF2_PATH}")
            except Exception as exc:
                self.fs = None
                self.sfid = None
                print(
                    f"[WARNING] SoundFont load failed: {exc}. "
                    "Falling back to the Numpy physical piano engine."
                )
        else:
            print(
                "[WARNING] SF2 file missing or FluidSynth unavailable. "
                "Falling back to the Numpy physical piano engine."
            )

    def render_note(self, pitch: int, velocity: float, duration: float) -> np.ndarray:
        if duration <= 0:
            return np.zeros(0, dtype=np.float32)
        if not self.is_ready or self.fs is None:
            return self._fallback_numpy_synth(pitch, velocity, duration)

        try:
            with self._lock:
                return self._render_sf2_sample(pitch, velocity, duration)
        except Exception as exc:
            print(
                f"[WARNING] SoundFont note render failed: {exc}. "
                "Using Numpy fallback for this note."
            )
            return self._fallback_numpy_synth(pitch, velocity, duration)

    def _render_sf2_sample(
        self,
        pitch: int,
        velocity: float,
        duration: float,
    ) -> np.ndarray:
        vel_midi = max(1, min(127, int(velocity * 127)))
        total_samples = int((duration + 1.5) * self.sr)
        duration_samples = int(duration * self.sr)

        self.fs.noteon(0, pitch, vel_midi)
        sustain_audio = self.fs.get_samples(duration_samples)
        self.fs.noteoff(0, pitch)
        release_audio = self.fs.get_samples(total_samples - duration_samples)

        raw_audio = np.append(sustain_audio, release_audio)
        if raw_audio.size == 0:
            return np.zeros(0, dtype=np.float32)
        if raw_audio.size % 2 != 0:
            raw_audio = raw_audio[:-1]

        mono_audio = np.mean(raw_audio.reshape(-1, 2), axis=1)
        peak = float(np.max(np.abs(mono_audio))) if mono_audio.size else 0.0
        if peak > 2.0:
            mono_audio = mono_audio / 32768.0

        return mono_audio.astype(np.float32)

    def _fallback_numpy_synth(
        self,
        pitch: int,
        velocity: float,
        duration: float,
    ) -> np.ndarray:
        total_samples = int((duration + 1.5) * self.sr)
        t = np.linspace(0, total_samples / self.sr, total_samples, endpoint=False)
        freq = 440.0 * (2.0 ** ((pitch - 69) / 12.0))

        audio = (
            1.0 * np.sin(2 * np.pi * freq * t) * np.exp(-1.5 * t)
            + 0.5 * np.sin(2 * np.pi * freq * 2.01 * t) * np.exp(-3.0 * t)
            + 0.2 * np.sin(2 * np.pi * freq * 3.02 * t) * np.exp(-4.5 * t)
        )

        attack_samples = int(0.01 * self.sr)
        decay_samples = int(0.15 * self.sr)
        release_samples = int(1.5 * self.sr)
        sustain_level = 0.7

        note_samples = int(duration * self.sr)
        if note_samples < attack_samples + decay_samples:
            decay_samples = note_samples - attack_samples

        envelope = np.ones(total_samples, dtype=np.float32) * sustain_level
        if attack_samples > 0:
            envelope[:attack_samples] = np.linspace(0, 1, attack_samples)
        if decay_samples > 0:
            envelope[attack_samples : attack_samples + decay_samples] = (
                np.linspace(1, sustain_level, decay_samples) ** 2
            )

        release_start = note_samples
        if release_start + release_samples <= total_samples:
            envelope[release_start : release_start + release_samples] = (
                sustain_level * (np.linspace(1, 0, release_samples) ** 3)
            )
            envelope[release_start + release_samples :] = 0.0

        return (audio * envelope * velocity).astype(np.float32)


engine = SamplerEngine(sample_rate=SAMPLE_RATE)


def process_time_varying_filter(
    audio: np.ndarray,
    start_cutoff: float,
    end_cutoff: float,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    total_samples = len(audio)
    if total_samples == 0:
        return np.zeros(0, dtype=np.float32)

    safe_start = float(np.clip(start_cutoff, 20.0, 20000.0))
    safe_end = float(np.clip(end_cutoff, 20.0, 20000.0))
    output = np.zeros_like(audio)
    cutoff_curve = np.linspace(safe_start, safe_end, total_samples)

    b_init, a_init = FILTER_LUT.get(int(round(safe_start, -1)), (None, None))
    if b_init is None:
        b_init, a_init = signal.butter(2, safe_start / (0.5 * sr), btype="low")

    zi = signal.lfilter_zi(b_init, a_init) * audio[0]

    for i in range(0, total_samples, CHUNK_SIZE):
        chunk = audio[i : i + CHUNK_SIZE]
        current_cutoff = cutoff_curve[i]
        quantized_hz = max(20, min(20000, int(round(current_cutoff, -1))))
        b, a = FILTER_LUT.get(quantized_hz)
        filtered_chunk, zi = signal.lfilter(b, a, chunk, zi=zi)
        output[i : i + CHUNK_SIZE] = filtered_chunk
    return output.astype(np.float32)


def generate_808_bass(
    note: Note,
    drive: float = 3.0,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """
    純 Numpy 生成工業級 808 Sub-Bass。
    包含瞬態音高下墜 (Pitch Drop) 與非線性磁帶飽和 (Tanh Saturation)。
    """
    if note.duration <= 0:
        return np.zeros(0, dtype=np.float32)

    total_samples = int((note.duration + 1.0) * sr)  # 預留 1 秒尾音
    t = np.linspace(0, total_samples / sr, total_samples, endpoint=False)

    # 基礎頻率與音高包絡 (Pitch Envelope)
    base_freq = 440.0 * (2.0 ** ((note.pitch - 69) / 12.0))
    # 讓開頭的頻率瞬間提高 2.5 倍，然後在 0.1 秒內指數下墜，創造 "Kick" 打擊感
    pitch_envelope = base_freq + (base_freq * 2.5) * np.exp(-t * 30.0)

    # 積分計算相位 (因為頻率是隨時間變化的，不能直接乘 t)
    phase = np.cumsum(pitch_envelope) / sr * 2 * np.pi
    audio = np.sin(phase)

    # ADSR 振幅包絡 (短 Attack，長 Decay/Release)
    attack_samples = int(0.01 * sr)
    release_samples = int(1.0 * sr)

    note_samples = int(note.duration * sr)
    envelope = np.ones(total_samples, dtype=np.float32)

    if attack_samples > 0:
        envelope[:attack_samples] = np.linspace(0, 1, attack_samples)

    release_start = note_samples
    if release_start + release_samples <= total_samples:
        envelope[release_start : release_start + release_samples] = (
            np.linspace(1, 0, release_samples) ** 2
        )
        envelope[release_start + release_samples :] = 0.0

    audio = audio * envelope

    # 核心黑魔法：非線性磁帶飽和 (Tanh Distortion)
    # drive 參數越大，破音越嚴重，泛音越豐富
    drive_factor = max(1.0, drive)
    audio = np.tanh(audio * drive_factor) / np.tanh(drive_factor)

    return (audio * note.velocity).astype(np.float32)


@app.post("/api/v1/render/piano")
async def render_piano_track(session: DAWSession):
    try:
        if not session.notes:
            return StreamingResponse(io.BytesIO(), media_type="audio/wav")

        last_note = max(session.notes, key=lambda n: n.start_time + n.duration)
        total_length_sec = last_note.start_time + last_note.duration + 2.0
        master_audio = np.zeros(int(total_length_sec * SAMPLE_RATE), dtype=np.float32)

        for note in session.notes:
            note_audio = engine.render_note(note.pitch, note.velocity, note.duration)
            start_idx = int(note.start_time * SAMPLE_RATE)
            end_idx = start_idx + len(note_audio)
            if end_idx > len(master_audio):
                note_audio = note_audio[: len(master_audio) - start_idx]
            if len(note_audio) > 0:
                master_audio[start_idx : start_idx + len(note_audio)] += note_audio

        master_audio = process_time_varying_filter(
            master_audio,
            session.start_cutoff_hz,
            session.end_cutoff_hz,
        )

        master_audio = np.tanh(master_audio * session.base_gain)
        pcm_data = np.int16(np.clip(master_audio, -1.0, 1.0) * 32767)

        wav_io = io.BytesIO()
        with wave.open(wav_io, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(SAMPLE_RATE)
            wav_file.writeframes(pcm_data.tobytes())
        wav_io.seek(0)
        return StreamingResponse(wav_io, media_type="audio/wav")
    except Exception as exc:
        print(f"Render Error: {str(exc)}")
        return StreamingResponse(io.BytesIO(), status_code=500)


@app.post("/api/v1/render/bass")
async def render_bass_track(session: DAWSession):
    try:
        if not session.notes:
            return StreamingResponse(io.BytesIO(), media_type="audio/wav")

        last_note = max(session.notes, key=lambda n: n.start_time + n.duration)
        total_length_sec = last_note.start_time + last_note.duration + 1.5
        master_audio = np.zeros(int(total_length_sec * SAMPLE_RATE), dtype=np.float32)

        for note in session.notes:
            # 帶入 drive 參數 (可由前端 session.base_gain 放大映射)
            drive_amount = 2.0 + (session.base_gain * 5.0)
            note_audio = generate_808_bass(note, drive=drive_amount)

            start_idx = int(note.start_time * SAMPLE_RATE)
            end_idx = start_idx + len(note_audio)

            if end_idx > len(master_audio):
                note_audio = note_audio[: len(master_audio) - start_idx]

            master_audio[start_idx : start_idx + len(note_audio)] += note_audio

        # Bass 同樣過動態濾波器，讓使用者能把高頻破音悶住 (Lofi 感)
        master_audio = process_time_varying_filter(
            master_audio,
            session.start_cutoff_hz,
            session.end_cutoff_hz,
        )

        # AGC 與轉碼防線
        master_audio = master_audio * 0.8  # 給 Bass 留點 Headroom
        master_audio = np.clip(master_audio, -1.0, 1.0)
        pcm_data = np.int16(master_audio * 32767)

        wav_io = io.BytesIO()
        with wave.open(wav_io, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(SAMPLE_RATE)
            wav_file.writeframes(pcm_data.tobytes())

        wav_io.seek(0)
        return StreamingResponse(wav_io, media_type="audio/wav")

    except Exception as e:
        print(f"Bass Render Error: {str(e)}")
        return StreamingResponse(io.BytesIO(), status_code=500)

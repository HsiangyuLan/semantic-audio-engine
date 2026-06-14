# Semantic Audio Engine — 架構交接文件 (Architecture Handover)

> **文件版本：** Phase 6.4（2026-05）— 含 COOP/COEP 全域隔離修復  
> **用途：** 新對話 / 新開發者快速載入系統記憶，無需重述完整開發歷史。  
> **延伸閱讀：** [`01-semantic-brain.md`](./01-semantic-brain.md)、[`02-deterministic-engine.md`](./02-deterministic-engine.md)

---

## 1. 專案總覽

| 項目 | 說明 |
|------|------|
| Monorepo | `pnpm` workspaces + Turborepo |
| 主 App | `apps/main` — Next.js 15，全域 COOP/COEP + workspace Permissions-Policy |
| 引擎 App | `apps/engine` — WASM DSP + AudioWorklet；全域 COOP/COEP + CORP/CSP |
| 協定 SSOT | `packages/dsp-protocol` — SAB 佈局、DAWSession、AI Schema |
| 雲端渲染 | `services/render-backend` — FastAPI + dawdreamer（選用） |

### 三大絕對紅線（`.cursorrules`）

1. **禁止 JS 音訊迴圈：** Sample-level 運算只能在 C++/WASM（`dsp_core.cpp`）內完成。
2. **強制 AGC：** 輸出不得超過 0 dBFS；母線 `tanhf` + hard ceiling 雙保險。
3. **UI/DSP 解耦：** React 不可直接改 Web Audio；控制訊號經 SAB / MessagePort 無鎖傳遞。

---

## 2. Cross-Origin Isolation（SharedArrayBuffer 前置條件）

`SharedArrayBuffer` 僅在 `self.crossOriginIsolated === true` 時可用。主站與 engine iframe **兩者皆須**注入 COOP/COEP，否則握手失敗、主控台報 `[isolation] crossOriginIsolated is false`。

### 2.1 ISOLATION_HEADERS（SSOT 常數）

兩個 app 共用相同的核心隔離標頭：

```typescript
const ISOLATION_HEADERS = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
];
```

| Header | 值 | 作用 |
|--------|-----|------|
| `Cross-Origin-Opener-Policy` | `same-origin` | 隔離 browsing context group |
| `Cross-Origin-Embedder-Policy` | `credentialless` | 比 `require-corp` 寬鬆；允許跨域 iframe/CDN 資源 |

> **修改 `next.config.ts` 後必須重啟 dev server**，Next.js 的 `headers()` 不會 hot-reload。

### 2.2 `apps/main/next.config.ts`

| 路由匹配 | 標頭 |
|----------|------|
| `/(.*)` | `ISOLATION_HEADERS`（全域 COOP/COEP） |
| `/workspace/:path*` | `Permissions-Policy`（允許 engine origin 繼承 isolation）、`X-Content-Type-Options`、`Referrer-Policy` |

**Permissions-Policy（workspace 專用）：**

```typescript
`cross-origin-isolated=(self "${ENGINE_ORIGIN}"), midi=(self "${ENGINE_ORIGIN}")`
```

- 預設 `cross-origin-isolated` 只允許 `self`；engine 為不同 origin，必須**顯式**列入 engine origin，否則 iframe 內 `crossOriginIsolated` 仍為 `false`。
- 主站本身也會在 `new SharedArrayBuffer()` 時檢查 top-level isolation，故 COOP/COEP 改為**全域** `/(.*)` 而非僅 `/workspace/*`。

**必要環境變數：** `NEXT_PUBLIC_ENGINE_ORIGIN`（例：`http://localhost:3001`）

### 2.3 `apps/engine/next.config.ts`

| 路由匹配 | 標頭 |
|----------|------|
| `/(.*)` | `ISOLATION_HEADERS`（全域 COOP/COEP） |
| `/daw/:path*` | `SECURITY_HEADERS`（COOP/COEP + CORP + CSP `frame-ancestors` + nosniff） |
| `/workers/:path*` | `SECURITY_HEADERS`（Worklet 亦須 isolated context） |

**額外安全標頭（daw / workers）：**

- `Cross-Origin-Resource-Policy: cross-origin` — 允許主站 iframe embed
- `Content-Security-Policy: frame-ancestors ${PARENT_ORIGIN}` — 僅允許指定父 origin

**必要環境變數：** `NEXT_PUBLIC_PARENT_ORIGIN`（例：`http://localhost:3000`）

### 2.4 驗證清單

```javascript
// 主站 /workspace 頁面
self.crossOriginIsolated          // → true

// engine iframe 內
self.crossOriginIsolated          // → true
```

若仍為 `false`：

1. 確認已重啟 `pnpm dev`
2. 核對 `apps/main/.env.local` 的 `NEXT_PUBLIC_ENGINE_ORIGIN` 與 `apps/engine/.env.local` 的 `NEXT_PUBLIC_PARENT_ORIGIN` 互相對應
3. DevTools → Network → 文件回應標頭是否含 COOP/COEP

---

## 3. DSP C++ 架構

### 3.1 核心檔案

| 檔案 | 職責 |
|------|------|
| `apps/engine/src/dsp/dsp_core.cpp` | 唯一允許 sample-level 迴圈的 WASM 核心 |
| `apps/engine/public/workers/wasm-bypass-processor.js` | AudioWorklet：SAB → WASM memcpy 殼層 |
| `apps/engine/scripts/build-wasm.sh` | Emscripten Reactor 模式編譯 |
| `packages/dsp-protocol/src/dsp_parameters.ts` | TS ↔ C++ 記憶體 SSOT |

**修改 C++ 後必須重新編譯 WASM：**

```bash
bash apps/engine/scripts/build-wasm.sh
```

### 3.2 4-Track Polyphony 訊號鏈（每軌）

```
Square OSC + LCG Noise
  → DF1 Biquad (LPF/HPF, cutoff IIR 平滑)
  → ADSR Envelope (GATE 觸發)
  → SoftClipper.process()   ← Phase 6.3 新增
  → Macro Gain × Velocity
  → Master Bus 加總
  → tanhf 軟飽和 + hard ceiling
```

### 3.3 SoftClipper（多項式 Soft-Clip 失真器）

**位置：** `dsp_core.cpp`，每軌 `VoiceState` 內嵌一個 `SoftClipper clipper`。

**演算法：**

```cpp
void setDrive(float drive);  // clamp [1.0, 5.0]
// preGain  = drive
// postGain = 1.5 / sqrt(drive)

float process(float input) {
  x = clamp(input * preGain, -1, 1);
  y = x - (x³) / 3;           // 三次多項式 soft-clip
  return y * postGain;
}
```

**驅動時機：**

- Block 預計算（`process_audio_block` 的 `[C]` 段）：從 `g_param_buffer[track*9 + PARAM_ENUM_DRIVE]` 讀取 `drive`，呼叫 `v.clipper.setDrive(drive)`。
- Sample 迴圈：Biquad + envelope 之後、gain×velocity 混音之前：`y = v.clipper.process(y)`。

**語意：**

| drive | 聽感 |
|-------|------|
| 1.0 | 純淨不失真（預設） |
| 2.0–3.5 | 808 / Jersey Club 次諧波強化 |
| 5.0 | 最大飽和 |

### 3.4 SAB 記憶體佈局（256 Bytes SSOT）

```
┌─────────────────────────────────────────────────────────────┐
│ Bytes 0–31     TELEMETRY   (引擎→UI, Atomics int32)        │
│   [0] RATIO_SCALED    resample ratio × 1e9                  │
│   [1] BUFFER_FILL     ring buffer 水位                       │
├─────────────────────────────────────────────────────────────┤
│ Bytes 32–63    CONTROL     (雙向控制, Atomics int32)         │
│   [8] SIGNAL_FLAG     RESET_AND_PLAY 信號 (見 §5)            │
│   [9] OWNER_AI        AI / 使用者 Mutex                      │
├─────────────────────────────────────────────────────────────┤
│ Bytes 64–207   PARAMETER   (4 軌 × 36 bytes = 144 bytes)     │
│   每軌 9 × float32，stride = 36 bytes                        │
├─────────────────────────────────────────────────────────────┤
│ Bytes 208–255  RESERVED    (Phase 6+ 擴充)                     │
└─────────────────────────────────────────────────────────────┘
```

### 3.5 36 參數對齊方式（4 軌 × 9 floats）

**SSOT：** `packages/dsp-protocol/src/dsp_parameters.ts`

| 常數 | 值 | 說明 |
|------|-----|------|
| `MAX_TRACKS` | 4 | 同時發聲軌上限 |
| `TRACK_STRIDE_BYTES` | 36 | 每軌 byte stride |
| `PARAMS_PER_TRACK` | 9 | 每軌 float 數 |
| `PARAMETER_FORWARD_COUNT` | 36 | Worklet 一次 memcpy 的 float 數 |
| `PARAM_COUNT` (C++) | 36 | `g_param_buffer` 長度 |

**軌內 PARAM_ENUM（byte offset，TS 與 C++ 索引順序一致）：**

| Offset | 名稱 | 範圍 / 說明 |
|--------|------|-------------|
| +0 | GAIN | [0, 2] 線性增益 |
| +4 | CUTOFF | [0, 1] 對數 cutoff |
| +8 | FILTER_MODE | 0=LPF, 1=HPF |
| +12 | GATE | 0/1，Atomics.store 寫入 |
| +16 | RELEASE_MS | [10, 2000] ms |
| +20 | NOISE_MIX | [0, 0.1] |
| +24 | FREQ | Hz，6 kHz aliasing guard |
| +28 | VELOCITY | [0, 1] |
| +32 | DRIVE | [1.0, 5.0] SoftClipper |

**位址公式：**

```typescript
absoluteByte = 64 + (trackIndex × 36) + paramEnumOffset
// C++ float index = trackIndex × 9 + paramFloatIndex
```

**資料流（PARAMETER 區段）：**

```
SemanticBridge.commitTrackParam()
  → DataView.setFloat32(SAB byte offset)
    → AudioWorklet Step A: sabViewF32[16..52).set → wasmParamView[0..36)
      → C++ g_param_buffer[0..36)
        → process_audio_block() 每 block 讀取
```

**同步修改清單（新增 PARAM 時必做）：**

1. `dsp_parameters.ts` — `PARAM_ENUM`、`TRACK_STRIDE_BYTES`
2. `dsp_core.cpp` — `PARAM_ENUM_*` 巨集、`VoiceState`、sample loop
3. `wasm-bypass-processor.js` — `PARAM_FORWARD_COUNT` 硬編碼常數
4. `SemanticBridge.ts` — `compileTrackVibe`、clamp 邏輯
5. `ai_schema.ts` — `TrackSynthParams`、`clampSynthParams`
6. 重新執行 `build-wasm.sh`

---

## 4. 編譯器 API (`apps/main/src/app/api/compiler/route.ts`)

### 4.1 Runtime 與環境

```typescript
export const runtime = "nodejs";      // 非 Edge Runtime
export const dynamic = "force-dynamic";
export const maxDuration = 30;        // Vercel 最長 30 秒
```

> **注意：** 目前實際為 **Node.js Runtime**（非 Edge），以便使用完整 OpenAI SDK、`AbortController` 與 30 秒超時。若未來遷移至 Edge，需重新評估 SDK 相容性。

### 4.2 LLM 後端：Gemini → GPT-4o → Mock 降級鏈

| Provider | SDK | 環境變數 | 逾時 |
|----------|-----|----------|------|
| **Primary** Gemini 2.0 Flash | `@google/genai` | `GEMINI_API_KEY` | **5s** fail-fast → 降級 |
| **Fallback** GPT-4o | `openai` + GitHub Models | `GITHUB_TOKEN` | 30s |
| **Terminal** Mock | `getMockDAWSession()` | — | — |

MSC Critic Ring 1 仍使用 `GITHUB_TOKEN` + GPT-4o；Ring 2 Quantizer 為確定性後處理。

### 4.3 統一響應信封（Observability）

```json
{
  "success": true,
  "data": { "rationale": "...", "bpm": 120, "tracks": [] },
  "meta": {
    "engine": "gemini",
    "fallbackReason": "Gemini API Timeout (5000ms)"
  }
}
```

| 欄位 | 說明 |
|------|------|
| `meta.engine` | `"gemini"` \| `"gpt-4o"` \| `"mock"` — 最終成功來源 |
| `meta.fallbackReason` | 僅在曾觸發降級時提供；禁止靜默 mock |

**HTTP 策略：** 降級鏈完成（含 Mock）→ **200**；輸入錯誤 → 400/413 + `{ success: false, error }`；致命未捕捉 → 500。

**破壞性變更：** 已移除頂層 `session` / `mode`；消費者讀取 `data` + `meta`。

**前端：** `fetchCompiler.ts`（client 35s 上限）、`IntentConsole` 顯示 ENGINE / DEGRADED banner；`submitPrompt` 首行 `setCompileMeta(null)`（PF-1 狀態重置）。

### 4.4 SYSTEM_PROMPT 設計要點

| 區塊 | 內容 |
|------|------|
| 輸出契約 | `bpm` + `tracks[]`（**不含 rationale**，由中介層注入） |
| synthParams | 6D：`gain, cutoff, filterMode, releaseMs, noiseMix, drive` |
| notes | **Tuple 陣列** `[pitch, startBeat, durationBeats, velocity]`，節省 Token |
| GENRE FEATURE MATRIX | Jersey Club → `drive` 2.0–3.5；classical / lo-fi → `drive` 1.0 |
| PHYSICS CONSTRAINTS | 純減法合成器、無採樣、聲學模擬指南 |
| PERFORMANCE CONSTRAINTS | 最多 3 軌、每軌最多 16 音符 |
| CRITICAL JSON TEMPLATE | One-Shot 純 JSON 範本（含三和弦 Tuple 示例） |

### 4.5 曲風特徵矩陣（GENRE FEATURE MATRIX）

```
"jersey club":
  BPM 130–145
  Jersey Bass / Kick → drive ∈ [2.0, 3.5]（808 次諧波失真）

"classical", "lo-fi", 其他:
  synthParams.drive = 1.0（純淨不失真）
```

---

## 5. 無鎖重置機制 (`SIGNAL_RESET_AND_PLAY`)

**問題：** 載入新 DAWSession 時，C++ 時鐘與 ring buffer 讀取指標未歸零，導致舊狀態污染新曲目。

**解法：** 利用 SAB CONTROL 區 `SIGNAL_FLAG`（int32 index **8**，byte **32**）作為跨執行緒一次性信號。

> ⚠️ 不可使用 TELEMETRY index 1（`BUFFER_FILL`）— 該槽每 block 被 Worklet 覆寫。

### 信號鏈

```
① SemanticBridge.signalResetAndPlay()
     Atomics.store(sabI32, index 8, SIGNAL_RESET_AND_PLAY)  // 值 = 1

② AudioWorklet process() — Step A.1（每 ~2.67ms）
     flag = Atomics.exchange(sabI32, index 8, 0)   // 原子讀取並清零
     if (flag === 1) exports.set_reset_flag(1)

③ C++ process_audio_block() 開頭
     if (g_reset_pending) {
       g_reset_pending = 0;
       reset_voice × 4;           // osc / biquad / envelope / clipper
       g_write_ptr = 0;
       g_read_ptr  = target_lag;   // ring buffer 定錨
       g_error_integral = 0;
       g_resample_ratio = 1.0;
     }
```

**呼叫時機：** 前端完成新 session 參數寫入 SAB 後（例如 `playTestSequence` 開頭），呼叫 `bridge.signalResetAndPlay()`。

**相關常數：** `packages/dsp-protocol` → `SIGNAL_RESET_AND_PLAY = 1`、`CONTROL_INT32_INDEX_SIGNAL_FLAG = 8`

---

## 6. 資料還原中介層（Tuple → Object）

**位置：** `callLLMCompiler()` 內，`JSON.parse` 成功之後、`clampDAWSession()` 之前。

### 6.1 為何需要

LLM 以 **Tuple 陣列**輸出音符以節省 ~70% Token：

```json
"notes": [[60, 0.0, 1.0, 0.8], [64, 0.0, 1.0, 0.7]]
```

下游 `clampDAWSession` / 前端 / 雲端渲染期望 **Object 介面**：

```typescript
{ pitch: 60, startBeat: 0.0, durationBeats: 1.0, velocity: 0.8 }
```

### 6.2 還原邏輯

```typescript
if (parsed.tracks 存在 && notes[0] 是陣列) {
  track.notes = notes.map(([p, sb, db, vel]) => ({
    pitch:         Math.round(p ?? 60),
    startBeat:     Number(sb ?? 0),
    durationBeats: Number(db ?? 1),
    velocity:      Number(vel ?? 0.8),
  }));
}
```

- 若 LLM 仍輸出舊版 Object 格式（`notes[0]` 非陣列）→ **跳過轉換**，向下相容。

### 6.3 多層防禦管線

```
LLM rawText
  → Markdown code fence 剝離 (regex)
  → JSON.parse (try-catch，失敗印出 head/tail 100 字元)
  → Tuple → Object 還原
  → rationale ??= "Polyphonic sequence generated."
  → clampDAWSession()        // packages/dsp-protocol
  → POST 200 { session, mode }
```

**clampDAWSession 防禦（`ai_schema.ts`）：**

- 所有數值 NaN / 越界 → clamp 至合法範圍
- `drive` → `Math.max(1.0, Math.min(5.0, val))`，預設 1.0
- 空 `tracks` → 注入 Mock lo-fi session

---

## 7. 前端引擎整合速查

| 元件 / 模組 | 路徑 | 職責 |
|-------------|------|------|
| `SemanticBridge` | `apps/engine/src/lib/audio/SemanticBridge.ts` | SAB 參數寫入、MIDI、AI lock、reset 信號 |
| `useAudioEngine` | `apps/engine/src/lib/audio/useAudioEngine.ts` | React hook，AudioContext 生命週期 |
| `DspEngineRoot` | `apps/engine/src/components/DspEngineRoot.tsx` | 主 UI、編譯、播放、Piano Roll |
| `PianoRollCanvas` | `apps/engine/src/components/PianoRollCanvas.tsx` | Canvas 鋼琴卷（禁止 note 座標 useState） |

**Track 角色約定：**

- **Track 0：** 互動 / 監聽（KB、Web MIDI、滑桿、單音 AI）
- **Tracks 1–3：** DAW playback（多軌 session 排程）

---

## 8. 環境變數

| 變數 | App | 用途 |
|------|-----|------|
| `GEMINI_API_KEY` | `apps/main` | Primary compiler（Gemini 2.0 Flash，5s fail-fast） |
| `GITHUB_TOKEN` | `apps/main` | Fallback GPT-4o + MSC Critic |
| `NEXT_PUBLIC_ENGINE_ORIGIN` | `apps/main` | engine iframe origin；Permissions-Policy 允許列表 |
| `NEXT_PUBLIC_PARENT_ORIGIN` | `apps/engine` | 主站 origin；CSP `frame-ancestors` |
| `ALLOWED_ORIGIN` | `apps/main` | CORS |

---

## 9. 如何使用本文件（Vibe Coding 最佳實踐）

1. **開啟新對話**（Composer / Chat `+`），避免舊對話 Token 膨脹。
2. 使用 `@` 引用本文件載入架構記憶：
   ```
   @docs/ARCHITECTURE_HANDOVER.md
   @apps/engine/src/components/YourTarget.tsx
   ```
3. 直接下達新任務，無需重述 Phase 1–6 開發歷史。
4. 涉及 SAB / WASM / COOP/COEP 修改時，同步查閱 `@docs/02-deterministic-engine.md`。
5. 涉及 AI 語意 / 參數契約時，查閱 `@docs/01-semantic-brain.md`。

---

## 10. 已知限制與後續方向

| 項目 | 現狀 |
|------|------|
| Cross-Origin Isolation | ✅ 已修復：`/(.*)` 全域 COOP/COEP + workspace Permissions-Policy |
| 音符排程 | `setTimeout` 暫行方案，尚未 Lookahead Scheduling |
| 雲端渲染 | `render-backend` 尚未整合 `drive` 失真（僅 WASM 即時路徑） |
| WASM 編譯 | 修改 `dsp_core.cpp` 後需手動執行 `build-wasm.sh` |
| Compiler 可觀測性 | `meta.engine` + `meta.fallbackReason`；IntentConsole DEGRADED banner |

---

*本文件由 Phase 6.4 架構狀態整理。修改核心架構（含 COOP/COEP）時請同步更新此文件。*

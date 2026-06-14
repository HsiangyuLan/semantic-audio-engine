#!/usr/bin/env bash
# =============================================================================
#  Semantic Audio Engine — Phase 2.1 WASM 建置腳本（Reactor 模式）
#  build-wasm.sh
#
#  將 src/dsp/dsp_core.cpp 編譯為:
#    public/wasm/dsp_core.wasm   ← 唯一產物，AudioWorklet 直接 instantiate
#
#  ─── Reactor 模式 ───
#   • 不產出 Emscripten .js glue（worklet 無法使用，反而成為攻擊面）
#   • 僅 4 個必要 exports，binary 體積壓縮到極致
#   • STANDALONE_WASM 自含 wasi_snapshot_preview1 imports
#   • 記憶體三重鎖死：INITIAL=MAXIMUM=16MB，growth 永遠關閉
#
#  使用方式:
#    1. 安裝並啟用 emsdk:
#         git clone https://github.com/emscripten-core/emsdk
#         cd emsdk && ./emsdk install latest && ./emsdk activate latest
#         source ./emsdk_env.sh
#    2. 在專案根目錄執行:
#         bash apps/engine/scripts/build-wasm.sh
# =============================================================================

set -euo pipefail

# ── 路徑解析 ───────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
APP_ROOT="$(cd -- "$SCRIPT_DIR/.." &>/dev/null && pwd)"

SRC_CORE="$APP_ROOT/src/dsp/dsp_core.cpp"
SRC_SYNTH="$APP_ROOT/src/dsp/Synthesizer.cpp"
OUT_DIR="$APP_ROOT/public/wasm"
OUT_WASM="$OUT_DIR/dsp_core.wasm"

# ── 環境檢查 ───────────────────────────────────────────────────────────────
if ! command -v emcc &>/dev/null; then
  echo "❌ emcc 未在 PATH 中找到。" >&2
  echo "   請先安裝並啟用 Emscripten SDK:" >&2
  echo "     git clone https://github.com/emscripten-core/emsdk" >&2
  echo "     cd emsdk && ./emsdk install latest && ./emsdk activate latest" >&2
  echo "     source ./emsdk_env.sh" >&2
  exit 1
fi

if [[ ! -f "$SRC_CORE" ]]; then
  echo "❌ 找不到原始檔: $SRC_CORE" >&2
  exit 1
fi
if [[ ! -f "$SRC_SYNTH" ]]; then
  echo "❌ 找不到原始檔: $SRC_SYNTH" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

echo "▶ Emscripten 版本:"
emcc --version | head -1

echo ""
echo "▶ 編譯來源: $SRC_CORE $SRC_SYNTH"
echo "▶ 輸出位置: $OUT_DIR"
echo ""

# ─────────────────────────────────────────────────────────────────────────────
#  Reactor 模式 emcc 編譯區塊（Path B：SSOT + 動態取樣率綁定）
#
#  -O3                            極致最佳化（real-time DSP 必備）
#  --no-entry                     無 main()，純 library
#  -s STANDALONE_WASM=1           自含 wasi_snapshot_preview1 imports
#  -s EXPORTED_FUNCTIONS=[...]    7 個必要 export — 守住 SSOT：
#                                   • _init                  動態取樣率 + 平滑時間常數
#                                   • _process_audio_block   主 DSP 進入點
#                                   • _get_input_ptr         指標定錨
#                                   • _get_output_ptr        指標定錨
#                                   • _get_param_ptr         指標定錨
#                                   • _get_block_size        BLOCK_SIZE 唯一真相源
#                                   • _get_param_count       PARAM_COUNT 唯一真相源
#  -s INITIAL_MEMORY=16MB         16MB linear memory
#  -s MAXIMUM_MEMORY=16MB         與 INITIAL 一致，文件層雙重保險（emcc warning 預期，不刪）
#  -s ALLOW_MEMORY_GROWTH=0       三重保證 Memory.grow() 永不呼叫
#  -s ERROR_ON_UNDEFINED_SYMBOLS=0  允許未解析符號（C++ runtime stub 由瀏覽器忽略）
#  -o ${OUT_DIR}/dsp_core.wasm    直接輸出 .wasm（不產出 .js glue）
# ─────────────────────────────────────────────────────────────────────────────

emcc "${SRC_CORE}" "${SRC_SYNTH}" \
    -O3 \
    --no-entry \
    -s STANDALONE_WASM=1 \
    -s EXPORTED_FUNCTIONS='["_init", "_process_audio_block", "_get_input_ptr", "_get_output_ptr", "_get_param_ptr", "_get_block_size", "_get_param_count", "_get_resample_ratio", "_get_buffer_fill_level", "_set_reset_flag", "_set_start_beat_scaled", "_set_gate_open"]' \
    -s INITIAL_MEMORY=16777216 \
    -s MAXIMUM_MEMORY=16777216 \
    -s ALLOW_MEMORY_GROWTH=0 \
    -s ERROR_ON_UNDEFINED_SYMBOLS=0 \
    -o "${OUT_DIR}/dsp_core.wasm"

# ── 完成報告 ───────────────────────────────────────────────────────────────
if [[ ! -f "$OUT_WASM" ]]; then
  echo "❌ 編譯失敗：找不到輸出 $OUT_WASM" >&2
  exit 1
fi

echo ""
echo "✅ WASM 建置完成"
echo "   $OUT_WASM"
echo "   檔案大小：$(wc -c < "$OUT_WASM" | tr -d ' ') bytes ($(du -h "$OUT_WASM" | cut -f1))"
echo ""

# ── 列出 .wasm 的 imports / exports（驗證一致性）────────────────────────────
if command -v wasm-objdump &>/dev/null; then
  echo "▶ .wasm Imports:"
  wasm-objdump -j Import -x "$OUT_WASM" 2>/dev/null | sed -n 's/^.*func\[/  /p' | head -20 || true
  echo ""
  echo "▶ .wasm Exports:"
  wasm-objdump -j Export -x "$OUT_WASM" 2>/dev/null | sed -n 's/^.*func\[/  /p' | head -20 || true
else
  echo "ℹ️  安裝 wabt (brew install wabt) 可看到 .wasm imports/exports 摘要"
fi

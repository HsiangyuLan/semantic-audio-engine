# **Semantic Audio Engine：新世代意圖驅動音樂工作站技術與商業擴展深度開發藍圖**

當今數位音訊工作站（Digital Audio Workstation, DAW）的市場版圖，長期被建立於數十年前底層架構的傳統軟體所壟斷。這類系統雖然擁有強大的運算能力，卻也累積了難以計數的技術債，且其高度繁瑣的圖形化使用者介面（GUI）迫使具備絕對音感與深厚音樂美學的創作者，在創作過程中必須分心扮演資訊技術人員的角色。此種操作模式嚴重阻斷了音樂靈感的流動，並降低了藝術表達的純粹性。「Semantic Audio Engine（意圖驅動音樂工作站）」專案的誕生，正是為了徹底顛覆此一現狀。本專案定位為一個 Web 端的 Full-Stack AI Agent 產品，核心願景在於利用頂尖的 Web 基礎設施、人工智慧語義解析與雲端分散式運算，完全取代傳統 DAW 的操作模式。

本架構藍圖拒絕任何 AI 生成的低效數位訊號處理（Digital Signal Processing, DSP）程式碼，亦不妥協於瀏覽器原生 API 的先天缺陷。系統的終極目標是在 Web 與雲端環境中，重現媲美 C++ 級別的工業運算力，追求對音訊 0.1dB 等級的極致控制與 Sample-level（樣本級）的絕對精準度。透過微前端架構、完全 WebAssembly（WASM）化的 DSP 引擎、基於 SharedArrayBuffer 的無鎖環形緩衝區，以及由 Python 構築的 Headless DAW 雲端渲染沙盒，本報告將從首席技術長與高階 DSP 音訊工程師的視角，深度剖析五大核心技術支柱，並提供具體的程式碼層級實踐指南，確保商業擴展與技術落地的完美融合。

## **支柱一：反技術債架構與相對語義大腦 (Anti-Spaghetti Semantic Brain)**

在導入大型語言模型（如 Gemini 1.5 Pro）協助開發或作為系統核心大腦時，最嚴峻的挑戰在於防範「邏輯鎖死（Logic Lockout）」與義麵式程式碼（Spaghetti Code）的產生。由於音訊系統對時序要求極高，若將使用者介面（UI）狀態與底層 DSP 路由高度耦合，將導致嚴重的記憶體洩漏與即時音訊渲染緒（Real-time Audio Thread）的阻塞。

### **領域驅動設計 (DDD) 解耦與 AI 防禦機制**

為建立反技術債架構，系統全面導入領域驅動設計（Domain-Driven Design, DDD）。前端基礎設施被嚴格劃分為四個物理與邏輯上相互隔離的領域：負責 React/Next.js 視圖與使用者互動的「UI 領域」、負責 Gemini 意圖解析與 Function Calling 的「語義領域」、處理多執行緒資料同步的「音訊基礎設施領域」，以及完全由 Rust/C++ 編譯至 WASM 的「DSP 核心領域」。這種隔離確保了主執行緒（Main Thread）上的任何 DOM 渲染卡頓或 React 狀態更新，絕對不會波及 Web Audio API 的底層渲染迴圈 1。

針對 AI 輔助開發過程，必須透過專案根目錄的 .cursorrules 檔案設立不可逾越的架構紅線。這不僅是程式碼風格指南，更是保護系統效能的防火牆，強制 AI 在生成程式碼時遵守 DSP 工程的嚴格規範 2。

**專案專用 .cursorrules 音訊核心防禦規範草案**

# **Semantic Audio Engine \- Core AI Engineering Directives**

## **絕對紅線 (The 3 Absolute Red Lines for Audio DSP)**

1. **禁止 JS 迴圈處理音訊 (NO JS AUDIO LOOPS)**:  
   絕對禁止在 JavaScript 或 TypeScript 中使用 for 或 while 迴圈來遍歷與運算音訊樣本陣列。因為 V8 引擎的垃圾回收 (GC) 與 JIT 編譯會導致不可預測的延遲。所有 Sample-level 的操作必須且只能發生在 Rust/C++ 編譯的 WASM 模組內。Web Audio API 僅允許作為最終硬體輸出的橋樑 (AudioDestinationNode bypass)。
2. **強制實作自動增益補償 (MANDATORY AGC)**:  
   任何涉及濾波 (EQ)、飽和度 (Saturation) 或動態範圍壓縮 (Compression) 的 DSP 演算法，必須在 C++ 原始碼層級內建自動增益補償 (Automatic Gain Compensation, AGC)。禁止任何操作導致輸出 Peak 數值超過 0dBFS 而引發數位削峰 (Digital Clipping)。
3. **嚴格解耦 UI 與 DSP (STRICT UI/DSP DECOUPLING)**:  
   React 的狀態管理 (如 useState, Redux, Zustand) 絕對不可直接呼叫 Web Audio API 的參數變更或觸發 DSP 運算。UI 只能派發事件至 Web Worker，再由 Web Worker 透過 SharedArrayBuffer (SAB) 或 MessagePort，將控制訊號以無鎖 (Lock-free) 形式傳遞給 WASM 引擎。

## **語義大腦指引 (Semantic Brain Directives)**

- AI Agent (Gemini) 生成的任何 DSP 處理參數，禁止輸出「絕對物理值」(例如：直接設定 gain: 6dB)。
- 所有 AI 輸出的控制訊號必須定義為「相對性增量 (Relative Offset)」並強制附帶「反向約束 (Anti-goals)」機制，以絕對保障高階音樂人原始素材的動態餘裕 (Headroom)。

上述第一條紅線確立了運算的物理邊界。JavaScript 的單執行緒特性與非確定性的垃圾回收機制，使其在處理要求 3ms 內完成 128 個樣本運算的即時音訊時，顯得極為脆弱 1。透過強制將所有迴圈與數學運算推入 WASM，我們確保了記憶體管理的絕對控制權。第二條紅線則保護了創作者最在意的音質底線，避免因為參數的劇烈變動導致訊號超出數位系統的上限。第三條紅線則從架構面阻斷了 React 渲染週期與音訊渲染週期的交集，這也是市面上多數 Web DAW 效能低下的主因。

### **相對性參數與防禦性 Schema 結構**

傳統 AI 在處理音訊指令時，往往採取粗暴的絕對值覆蓋。當創作者要求「讓貝斯更厚實」時，若 AI 直接將 60Hz 的等化器增益推高 6dB，極可能破壞創作者原先精心設定的整體混音平衡。為此，Semantic Audio Engine 內建的 Gemini 1.5 Pro Function Calling 必須依賴防禦性的 JSON Schema 進行結構化輸出限制 5。

系統要求 AI 模型將自身定位為「具備高度音樂素養的微調助手」。透過「相對性增量（Offset）」的設計，AI 只能在現有參數的基礎上進行微幅的加減運算。此外，導入「反向約束（Anti-goals）」欄位，強制 AI 在生成參數前，進行深度的多模態頻譜與語義評估，預判該操作可能帶來的負面副作用，進而自我收斂其激進程度 5。

**Gemini Function Calling JSON Schema 實作**

JSON

{  
 "name": "apply_semantic_eq_adjustment",  
 "description": "根據創作者意圖，對指定樂器軌道套用相對性的等化器微調。確保在改善音色的同時，絕對不破壞原始動態餘裕。",  
 "parameters": {  
 "type": "object",  
 "properties": {  
 "target_instrument": {  
 "type": "string",  
 "description": "目標處理樂器（如：bass, vocal, snare）"  
 },  
 "delta_adjustments": {  
 "type": "array",  
 "description": "相對性增量微調陣列。嚴禁輸出大於 \+/- 3.0 dB 的變動，以維持混音平衡。",  
 "items": {  
 "type": "object",  
 "properties": {  
 "frequency_band_hz": { "type": "number", "description": "中心頻率 (Hz)" },  
 "delta_dB": { "type": "number", "description": "相對增量 dB 值 (例如: 1.2 或 \-0.8)" },  
 "q_factor": { "type": "number", "description": "頻寬 Q 值" }  
 },  
 "required":  
 }  
 },  
 "anti_goals": {  
 "type": "array",  
 "description": "反向約束列表：定義在執行此操作時，絕對不能造成的負面音質劣化。模型必須據此調整增益幅度。",  
 "items": { "type": "string" },  
 "example":  
 }  
 },  
 "required": \["target_instrument", "delta_adjustments", "anti_goals"\]  
 }  
}

此 Schema 的設計極大化了系統的容錯率。透過將 delta_dB 的變動範圍限制在合理的邊界內，結合 anti_goals 強迫大腦模型進行第二層的邏輯推演，系統能夠在完全無需創作者開啟繁瑣 UI 介面的情況下，自動且安全地執行高階混音決策。

### **OLA 包絡時間校準與流式特徵提取**

為了讓大腦模型具備「聽覺」，系統必須在 Web 前端實作即時的流式特徵提取機制。此機制依賴 Web Workers 在不干擾主執行緒的情況下，持續將即時音訊流切分為多個訊框（Frames），並執行短時距傅立葉變換（STFT）。然而，直接將音訊截斷會產生嚴重的頻譜洩漏（Spectral Leakage）與邊界偽影。為此，系統導入了漢寧窗（Hanning Window）函數，對訊框邊界進行平滑衰減 8。

在套用窗函數後，為了無損地重建或分析連續訊號，必須採用重疊相加法（Overlap-Add, OLA） 9。一般而言，系統會採用 50% 的重疊率。然而，此種訊號處理管線在時間軸上會不可避免地引入物理延遲。假設窗函數長度為 ![][image1]，在 50% 重疊的情況下，系統必須等待至少 ![][image2] 個樣本被填入緩衝區後，才能完成一個有效訊框的運算 11。對於要求 Sample-level 精度的高階工作站而言，這個 ![][image2] 的群延遲（Group Delay）若不加以處理，將導致提取出的「短時響度包絡（Short-time Loudness Envelope）」與實際音訊波形在時間軸上產生嚴重的錯位。

為解決此問題，特徵提取模組必須內建精確的補償邏輯。在將分析完成的語義特徵（如頻譜質心、響度變化、暫態位置）回傳給 Gemini 或視覺化引擎時，時間戳記必須嚴格扣除 ![][image3] 的時間差（其中 ![][image4] 為採樣率）。這種精確的時間校準機制，確保了 AI 能夠精準捕捉如小鼓打擊瞬間的暫態（Transient），並讓視覺診斷波形與聽覺回饋達到完美同步。

## **支柱二：全鏈路決定論與雲端彈藥庫 (WASM Determinism & Cloud Arsenal)**

在構建企業級 DAW 時，「跨瀏覽器決定論（Browser-Agnostic Determinism）」是衡量系統專業度的關鍵指標。原生 Web Audio API 中的高階節點（如 BiquadFilterNode 或 DynamicsCompressorNode）雖然方便，但在 Chrome、Safari 與 Firefox 的底層 C++ 實作演算法中卻存在細微差異 12。這些差異源於各瀏覽器引擎對濾波器 Q 值（Quality Factor）計算方式或壓縮器包絡偵測演算法的不同解釋。這意味著同一段專案檔在不同瀏覽器上進行匯出時，可能會產生相位偏移甚至聽感不一致的混音結果，這是絕對音感創作者無法容忍的底線。

### **跨瀏覽器決定論：完全 WASM 化與參數插值實作**

為破除瀏覽器的底層差異，本系統的架構規範為「完全 WASM 化」。Web Audio API 在此架構中被降級，僅作為將音訊傳遞至實體音效卡硬體的橋樑（即 AudioDestinationNode），所有的 DSP 處理與訊號路由皆在 AudioWorkletProcessor 內部直接呼叫由 C++（如 Faust 或 JUCE 框架）編譯而成的 WebAssembly 模組來執行 4。

此外，由於使用 SharedArrayBuffer 或 MessagePort 從 UI 執行緒向 WASM 傳遞參數（例如頻率或增益的改變）時，控制訊號是離散的。Web Audio API 預設以 128 個樣本為一個區塊（Rendering Quantum）進行處理 13。如果在音訊區塊的開頭瞬間改變增益值，會導致波形產生不連續的階梯狀突變，進而引發高頻的「拉鏈聲（Zipper Noise）」或爆音 14。為了解決此問題，必須在 WASM 的 C++ 處理迴圈內，手寫 0.1dB 精度的等功率線性相位交叉淡入淡出，或實作一階無限脈衝響應（Infinite Impulse Response, IIR）低通濾波器來平滑控制訊號，達成與原生 API 中 exponentialRampToValueAtTime 同等的平滑過渡效果 15。

**全 WASM 化的 Web Audio API 旁路與參數插值 (Parameter Interpolation) 架構代碼**

首先，JavaScript 端的 AudioWorkletProcessor 責任被極小化，僅負責攔截 process 方法，從 WASM 記憶體中讀寫資料：

JavaScript

// wasm-audio-processor.js  
class SemanticWasmProcessor extends AudioWorkletProcessor {  
 constructor(options) {  
 super();  
 // 從主執行緒初始化時傳入 WASM 的記憶體緩衝區與 C++ 處理函式的參考  
 this.wasmMemory \= options.processorOptions.memory;  
 this.processAudioBlock \= options.processorOptions.processAudioBlock;

    // 預先分配在 WASM 堆積 (Heap) 中的記憶體指標，避免執行期間進行垃圾回收
    this.inPtr \= options.processorOptions.inPtr;
    this.outPtr \= options.processorOptions.outPtr;
    this.paramPtr \= options.processorOptions.paramPtr;

}

process(inputs, outputs, parameters) {  
 const input \= inputs;  
 const output \= outputs;  
 const numChannels \= output.length;  
 const numFrames \= output.length; // Web Audio API 標準為 128 幀

    // 1\. 將瀏覽器提供的輸入樣本陣列，零拷貝或低成本複製到 WASM 記憶體中
    const wasmInputArray \= new Float32Array(this.wasmMemory.buffer, this.inPtr, numChannels \* numFrames);
    for (let channel \= 0; channel \< numChannels; \++channel) {
      wasmInputArray.set(input\[channel\], channel \* numFrames);
    }

    // 2\. 直接呼叫 WASM 內的 C++ 演算法，完全略過瀏覽器的 Filter/Compressor Node
    this.processAudioBlock(numChannels, numFrames, this.inPtr, this.outPtr, this.paramPtr);

    // 3\. 將 WASM 計算完畢的結果寫回瀏覽器的輸出緩衝區
    const wasmOutputArray \= new Float32Array(this.wasmMemory.buffer, this.outPtr, numChannels \* numFrames);
    for (let channel \= 0; channel \< numChannels; \++channel) {
      output\[channel\].set(wasmOutputArray.subarray(channel \* numFrames, (channel \+ 1) \* numFrames));
    }

    return true; // 強制保持 AudioWorkletProcessor 處於活躍狀態

}  
}  
registerProcessor('semantic-wasm-processor', SemanticWasmProcessor);

配合上述的 JavaScript 代理，C++ 核心負責執行真正的 DSP 運算與參數插值：

C++

// dsp_core.cpp (編譯目標為 WebAssembly)  
\#**include** \<cmath\>

extern "C" {

// 狀態變數：用於儲存上一幀的平滑增益值  
float current_gain_smoothed \= 1.0f;  
// 平滑係數 (Alpha)：控制參數變化的過渡時間。數值越小，滑動時間越長  
const float SMOOTHING_ALPHA \= 0.005f;

// 核心音訊處理區塊，被 JavaScript 的 process 方法同步呼叫  
void process_audio_block(int numChannels, int numFrames, float\* inPtr, float\* outPtr, float\* paramPtr) {  
 // 從共享記憶體中讀取目標增益值 (離散的階梯訊號)  
 float target_gain \= paramPtr;

    // 在 128 個樣本的微觀層級進行逐幀 (Sample-level) 運算
    for (int i \= 0; i \< numFrames; \++i) {
        // 參數插值 (Parameter Interpolation) 邏輯：
        // 實作一階 IIR 低通濾波器：y\[n\] \= y\[n-1\] \+ alpha \* (x\[n\] \- y\[n-1\])
        // 此公式能將離散的目標增益轉換為連續的指數平滑曲線，徹底消除拉鏈聲
        current\_gain\_smoothed \+= SMOOTHING\_ALPHA \* (target\_gain \- current\_gain\_smoothed);

        for (int channel \= 0; channel \< numChannels; \++channel) {
            int index \= channel \* numFrames \+ i;

            // 讀取輸入樣本
            float sample \= inPtr\[index\];

            // 套用平滑化後的增益值
            float processed\_sample \= sample \* current\_gain\_smoothed;

            // 寫入輸出陣列
            outPtr\[index\] \= processed\_sample;
        }
    }

}

} // extern "C"

此架構透過 C++ 中的一階 IIR 濾波器數學模型，確保每一次來自前端的增益或頻率改變，都會在數毫秒的區間內以等功率指數曲線過渡。這種設計達成了音訊處理的絕對平滑，並且在任何支援 WASM 的瀏覽器上，都能產出逐位元（Bit-accurate）一致的音訊輸出。

### **Headless DAW 與雲端音色庫 (Cloud Arsenal)**

儘管 WebAssembly 足以應付等化器、壓縮器等效果器演算法，但現代音樂製作高度依賴龐大且封閉的專有 VST3/VSTi 虛擬樂器（如 Native Instruments Kontakt、Xfer Serum 等）。這類軟體動輒佔用數十 GB 的儲存空間與極高的 RAM，不可能直接移植到瀏覽器端運行。為此，系統必須依賴強大的後端基礎設施，建構「Headless DAW（無介面工作站）」。

在技術選型上，後端採用 Python 結合 DawDreamer 模組 17。DawDreamer 封裝了業界標準的 JUCE C++ 框架，具備在 Linux 或 Docker 環境下「無介面（Headless）」動態加載 .so 或 .vst3 虛擬樂器的能力。整體雲端架構設計為非同步的分散式渲染管線： 前端介面擷取創作者的意圖，將 MIDI 定序事件與 Automation 控制曲線封裝為 JSON 結構，透過 FastAPI 端點送入後端。FastAPI 將任務派發至 Redis 訊息佇列中，隨後由 Celery Background Workers 接手進行離線渲染（Offline Bouncing） 20。

為了達成 Sample-accurate（樣本級）的精準定序，系統結合了 S3 相容的雲端物件儲存（例如 AWS S3 或是 DigitalOcean Spaces）作為 Cloud Arsenal（雲端音色庫）。當 Celery Worker 啟動渲染任務時，會預先透過 Boto3 從 S3 抓取所需的 808 貝斯或 Drum One-shots 樣本。DawDreamer 的 PlaybackProcessor 能夠以樣本點為單位，精確設定這些素材在時間軸上的播放位置 22，並套用相應的 VST3 效果鏈。最終，合成的高精度無損音訊檔（WAV 或 FLAC）將被上傳回 S3，並透過預先簽名的 URL（Pre-signed URL）回傳至前端。此一沙盒架構完美解決了 Web 端的效能瓶頸，使得瀏覽器僅需專注於輕量化的回放與視覺互動，而繁重的工業級運算則全數卸載至雲端叢集。

## **支柱三：熱安全同步與微前端隔離 (Thermal-Safe Sync & Lock-Free SAB)**

在 Web 瀏覽器中實現低延遲音訊引擎，最大的挑戰在於如何高效地在主執行緒（處理 UI 與網路）、Web Worker（處理特徵提取與 AI 通訊）以及 AudioWorklet（處理即時音訊輸出）之間同步大量的浮點數陣列。若依賴傳統的 postMessage 進行陣列拷貝或轉移，頻繁的記憶體配置將引發垃圾回收（GC）機制的介入，導致渲染緒的執行時間超出 3ms 的容忍極限，進而產生爆音 24。因此，實作基於 SharedArrayBuffer (SAB) 的零拷貝（Zero-copy）、無鎖環形緩衝區（Lock-Free Ring Buffer）是唯一可行的解決方案。

### **次網域隔離與微前端代理安全握手**

由於 Spectre 與 Meltdown 兩大 CPU 硬體級推測執行（Speculative Execution）漏洞的影響，現代瀏覽器（包含 Chrome 92+ 與 Safari）針對 SharedArrayBuffer 實施了極為嚴格的安全限制。頁面必須處於「跨來源隔離（Cross-Origin Isolated）」狀態，方可分配 SAB 記憶體 25。

在現代軟體即服務（SaaS）的商業架構中，系統通常採用微前端設計，將行銷首頁、帳號管理系統（主站）與核心的 Semantic Audio Engine（引擎次網域）分開部署。這種分離會導致嚴重的 COOP（Cross-Origin Opener Policy）與 COEP（Cross-Origin Embedder Policy）孤島效應。若主站未完全達成跨來源隔離，直接以 iframe 嵌入受隔離的引擎次網域將遭到瀏覽器安全機制的阻斷，使得 postMessage 無法順利通訊 26。

為規避此問題，系統設計了「微前端安全握手架構」。透過精確配置 Next.js 的安全標頭，並利用 MessageChannel 介面，主站能夠創建一組雙向通訊埠，並將 port2 以可轉移物件（Transferable）的形式「移交」給 iframe 內受隔離的引擎次網域，建立一條繞過 COOP/COEP 限制的安全直連通道 28。

**Next.js 15 COOP/COEP 微前端代理與安全握手配置**

首先，在承載音訊引擎的次網域 Next.js 專案中，必須嚴格配置 HTTP Headers：

JavaScript

// next.config.js (應用於引擎次網域)  
/\*\* @type {import('next').NextConfig} \*/  
const nextConfig \= {  
 async headers() {  
 return,  
 },  
 \];  
 },  
};  
export default nextConfig;

接著，在主站（app.example.com）的前端 React 元件中，建立 MessageChannel 並執行通訊埠轉移：

JavaScript

// MainAppWorkspace.jsx (主站 React 元件)  
import { useEffect, useRef } from 'react';

export default function AudioEngineEmbed() {  
 const iframeRef \= useRef(null);

useEffect(() \=\> {  
 const iframe \= iframeRef.current;  
 if (\!iframe) return;

    // 建立一組 MessageChannel，包含兩個互相連結的通訊埠
    const channel \= new MessageChannel();

    // 保持 port1 在主站端，用於接收來自引擎的高頻 JSON 狀態更新
    channel.port1.onmessage \= (event) \=\> {
      console.log("\[Main App\] 收到來自次網域 SAB 引擎的狀態:", event.data);
    };

    const handleIframeLoad \= () \=\> {
      // 關鍵握手：透過 postMessage 將 port2 的所有權 (Ownership) 轉移給 iframe
      // 第三個陣列參數 \[channel.port2\] 代表 Transferable 物件轉移
      iframe.contentWindow.postMessage(
        { type: 'INIT\_SECURE\_CHANNEL' },
        'https://engine.example.com',
        \[channel.port2\]
      );
    };

    iframe.addEventListener('load', handleIframeLoad);
    return () \=\> iframe.removeEventListener('load', handleIframeLoad);

},);

// 載入具備跨來源隔離狀態的引擎次網域  
 return \<iframe ref\={iframeRef} src\="https://engine.example.com/workspace" allow\="cross-origin-isolated" /\>;  
}

### **熱安全 (Thermal-Safe) 的自適應微休眠機制**

當 Web Worker 負責生成音訊資料或作為生產者（Producer）向環形緩衝區寫入資料時，傳統的無鎖佇列設計常依賴 while(true) 進行高頻輪詢（Spin-lock）以檢查讀寫指標（Read/Write Pointers）的狀態 30。在原生 C++ 程式設計中，這種做法或許可以透過 CPU 指令微調來減緩負擔，但在 Web 環境中，無窮迴圈會導致瀏覽器分派給該 Worker 的 CPU 核心使用率瞬間飆升至 100%。

對於筆記型電腦或行動裝置而言，持續的高負載將迅速觸發作業系統的「熱降頻（Thermal Throttling）」防護機制。CPU 時脈的驟降將導致音訊引擎無法在極短的緩衝區時間內完成 DSP 運算，進而引發災難性的音訊斷流與爆音。

為徹底防禦此物理性瓶頸，系統必須利用 JavaScript 的 Atomics.wait() 方法，配合自適應的微秒級超時（Timeout）機制，實作熱安全的輪詢邏輯 31。Atomics.wait() 允許執行緒在等待記憶體狀態改變時，主動將控制權交還給作業系統排程器（Yielding to the OS Scheduler），使 CPU 核心得以進入低功耗休眠狀態，直到資料準備完畢或超時喚醒。

**熱安全的 Atomics 輪詢 Worker 邏輯實作**

JavaScript

// thermal-safe-audio-worker.js  
// stateArray 是一個綁定到 SharedArrayBuffer 的 Int32Array，用於儲存讀寫指標狀態  
// 索引 0: WRITE_PTR (由主執行緒或特徵提取模組更新)  
const WRITE_PTR_INDEX \= 0;  
// 設定自適應微休眠的超時時間 (毫秒)  
const THERMAL_SAFE_TIMEOUT_MS \= 1;

function runThermalSafePollingLoop(stateArray, audioRingBuffer) {  
 // 讀取當前的寫入指標位置  
 let lastKnownWritePtr \= Atomics.load(stateArray, WRITE_PTR_INDEX);

    while (true) {
        let currentWritePtr \= Atomics.load(stateArray, WRITE\_PTR\_INDEX);

        // 如果指標未改變，代表上游尚未寫入新資料，此時絕對禁止使用 while 空轉
        if (currentWritePtr \=== lastKnownWritePtr) {

            // 使用 Atomics.wait 進入作業系統層級的睡眠。
            // 參數：監聽的陣列、索引、預期值、超時時間
            // 若 stateArray 仍為 lastKnownWritePtr，則執行緒休眠最多 1ms
            const waitStatus \= Atomics.wait(
                stateArray,
                WRITE\_PTR\_INDEX,
                lastKnownWritePtr,
                THERMAL\_SAFE\_TIMEOUT\_MS
            );

            if (waitStatus \=== 'timed-out') {
                // 休眠 1ms 後超時喚醒，代表資料仍未準備好。
                // 此短暫的休眠已足夠讓 CPU 降溫，徹底避免 Thermal Throttling。
                // 繼續下一次的迴圈檢查。
                continue;
            } else if (waitStatus \=== 'ok' |

| waitStatus \=== 'not-equal') {  
 // 被 Atomics.notify 主動喚醒，或在進入睡眠前值就已改變。  
 // 重新載入最新的指標。  
 currentWritePtr \= Atomics.load(stateArray, WRITE_PTR_INDEX);  
 }  
 }

        // \--- 執行環形緩衝區的消費與 DSP 處理邏輯 \---
        // processRingBufferData(audioRingBuffer, lastKnownWritePtr, currentWritePtr);

        // 更新本地已知的指標位置，準備迎接下一批資料
        lastKnownWritePtr \= currentWritePtr;
    }

}

### **時鐘漂移補償 (Clock Drift Compensation)**

在任何涉及硬體輸入/輸出或雲端分散式渲染的音訊系統中，時鐘同步是一個隱蔽卻致命的問題。前端設備音效卡的數位類比轉換器（DAC）時鐘，與系統的中央處理器時鐘（或雲端伺服器的時鐘）是由完全不同的石英震盪器（Crystal Oscillators）所驅動的 32。

舉例而言，縱使軟體設定採樣率為 48000 Hz，前端音效卡的硬體時脈可能以 48002.4 Hz 的速率消耗樣本，而系統時間（透過 performance.now() 測量）仍以標準速率進行。在長時間的錄音或播放過程中，這種百萬分之一等級的差異會逐漸累積，形成「時鐘漂移（Clock Drift）」。最終，這種漂移將導致音訊環形緩衝區完全枯竭（Underrun）或溢出（Overflow），使得音訊產生週期性的斷斷續續 34。

為了解決此一硬體層級的缺陷，系統必須在音訊傳輸管線中插入動態的「線性重採樣（Linear Resampling）」演算法。透過計算滑動窗口內的樣本誤差，動態調整重採樣因子，在不改變人耳聽感的微觀尺度下，拉伸或壓縮音訊長度。

**時鐘漂移 (Clock Drift) 的滑動窗口重採樣演算法概念**

此演算法借鑒了控制工程中的比例-積分（PI）控制器概念。我們透過比較 Web Audio API 的 audioContext.currentTime（代表硬體 DAC 消耗的時間）與 performance.now()（代表系統真實流逝的時間），計算出需要補償的樣本誤差 32。

JavaScript

// clock-drift-compensator.js  
class SlidingWindowDriftCompensator {  
 constructor(targetSampleRate \= 48000) {  
 this.targetSampleRate \= targetSampleRate;

    // 記錄啟動時的基準時間戳記
    this.hardwareAudioTimeAtStart \= 0;
    this.systemPerformanceTimeAtStart \= 0;

    // 記錄已經透過重採樣器輸出的總樣本數
    this.totalResampledFramesOutput \= 0;

    // PI 控制器的比例增益常數 (Proportional Gain)
    // 數值越小，補償過程越平滑，不會引發音高可聞的顫音 (Flutter)
    this.kp\_coefficient \= 0.0001;

    // 初始重採樣因子為 1.0 (不變速)
    this.currentResamplingFactor \= 1.0;

}

// 在音訊引擎啟動瞬間呼叫  
 initializeSynchronization(audioContext) {  
 this.hardwareAudioTimeAtStart \= audioContext.currentTime;  
 this.systemPerformanceTimeAtStart \= performance.now() / 1000.0;  
 }

// 每個 AudioWorklet process 區塊結束後呼叫，計算並回傳新的重採樣因子  
 calculateDynamicResamplingFactor(audioContext, recentlyOutputFrames) {  
 this.totalResampledFramesOutput \+= recentlyOutputFrames;

    // 1\. 獲取兩個獨立時鐘的當前絕對時間
    const currentHardwareTime \= audioContext.currentTime;
    const currentSystemTime \= performance.now() / 1000.0;

    // 2\. 計算自啟動以來的流逝時間 (Delta)
    const deltaHardwareTime \= currentHardwareTime \- this.hardwareAudioTimeAtStart;
    const deltaSystemTime \= currentSystemTime \- this.systemPerformanceTimeAtStart;

    // 3\. 以系統時間為基準，計算理論上「應該」要產出的樣本數
    const expectedIdealSamples \= deltaSystemTime \* this.targetSampleRate;

    // 4\. 計算樣本誤差 (Error)：理論值與實際輸出值的差距
    // 此誤差即為時鐘漂移累積的具體表現
    const sampleErrorDelta \= expectedIdealSamples \- this.totalResampledFramesOutput;

    // 5\. 利用比例控制器，動態調整線性重採樣因子
    // 若 error \> 0：代表硬體消耗太快 (或我們產出太慢)，將 factor 調高 (\> 1.0) 以補上缺口
    // 若 error \< 0：代表硬體消耗太慢，將 factor 調低 (\< 1.0) 避免 Buffer 溢出
    this.currentResamplingFactor \= 1.0 \+ (sampleErrorDelta \* this.kp\_coefficient);

    // 將此 factor 傳入 WASM 內的重採樣演算法 (如線性插值或多項式插值)
    return this.currentResamplingFactor;

}  
}

透過這種架構，Semantic Audio Engine 能夠在不同的硬體設備與雲端伺服器之間，維持近乎完美的資料流同步，徹底消滅了 Web 平台處理長時間音訊任務的隱患。

## **支柱四：高精度捕捉與頂級視覺說服力 (Precision I/O & Visual Diagnostics)**

本專案的核心目標受眾為具備深厚音樂底蘊與樂器演奏能力的創作者。這群使用者對於 MIDI 輸入的捕捉精度與視覺回饋的專業性有著極為苛刻的要求。

### **MPE 捕捉與彈性量化 (Elastic Quantization)**

傳統 MIDI 1.0 協定在捕捉演奏細節時存在先天缺陷，例如滑音輪（Pitch Bend）通常是套用於整個 MIDI 通道，無法表現鋼琴和弦中單一音符的滑音表情。本系統全面支援 MIDI Polyphonic Expression (MPE) 協定，能夠以極高的解析度捕捉鍵盤上每個音符獨立的按壓力度（Pressure）、音高滑動與音色控制（Timbre）。為了確保播放與錄製的絕對同步，系統底層實作了全鏈路延遲補償（Plugin Delay Compensation, PDC），精確計算 S3 雲端渲染與本機 WASM 處理所累積的延遲，並在時間軸上進行逆向偏移。

在音樂製作中，將音符強行對齊到網格的「量化（Quantization）」功能是一把雙面刃。生硬的量化會抹殺真實樂器演奏中的靈魂與微時序（Micro-timing）。為此，系統導入了基於音階理論與 Gemini 大腦分析的「動態彈性量化」機制。當創作者錄製一段 R\&B 貝斯或爵士鋼琴時，AI 會計算每個音符的「藝術性指數（Artistic Index）」。這是一個結合了音符力度、前後音符關聯性以及微觀節拍偏移的綜合指標。若演算法判斷某個微小的延遲是演奏者刻意營造的 Laid-back（落後拍子）律動，量化引擎將啟用彈性網格（Elastic Grid），按百分比保留這份演奏靈魂，僅對真正彈錯的嚴重失誤進行修正。

### **頂級視覺說服力與音樂性診斷**

高階音樂人不僅需要聽覺上的完美，更需要視覺上的專業驗證。Semantic Audio Engine 結合 WebGL 與 HTML5 Canvas 基礎設施，拋棄了傳統 DOM 渲染的效能包袱，實作了能隨音訊即時跳動的高質感、高幀率頻譜與波形動畫。

更重要的是，視覺系統與 Gemini 語義大腦深度整合，提供了強大的「音樂性診斷」功能。在立體聲混音中，若創作者過度使用寬度增強效果器，極易導致左右聲道相位相反，使得音樂在單聲道播放時發生嚴重的「相位抵消（Phase Cancellation）」。當引擎偵測到相關性係數（Correlation Meter）掉入負值區間時，WebGL 介面將立即以高質感的紅色動態波形發出「相位相關性警告」。此外，系統整合了強大的 Python 音樂分析庫 music21，能將 MIDI 數據即時渲染為符合古典樂理規範的優雅五線譜，為產品注入了無可挑剔的專業視覺說服力。

## **支柱五：數位版權與 MVP 衝刺 (Watermark & Roadmap)**

在一個將 AI、雲端協作與創作者經濟深度融合的平台上，確保音樂資產在分享與渲染過程中的著作權，是商業擴展不可或缺的防線。

### **擴頻技術 (Spread Spectrum) 抗損浮水印**

傳統的音訊浮水印往往容易因為經過 MP3 壓縮、社群平台重新編碼或簡單的等化器修改而被輕易抹除。本專案引入了軍事通訊級的「直接序列擴頻技術（Direct Sequence Spread Spectrum, DSSS）」，將版權資訊隱寫於音訊檔案中 36。

此演算法的運作邏輯極具深度：系統首先透過聽覺心理學模型（Psychoacoustic Model），分析音訊在 2kHz 至 5kHz 區間的頻譜特徵。此頻段是人類聽覺最敏感的區域，且包含豐富的音樂冗餘資訊。接著，演算法會即時計算每一訊框的「信噪遮蔽比（Signal-to-Mask Ratio, SMR）」 37。浮水印的 ID 字串會先被轉換為一組高頻寬的偽隨機雜訊（Pseudo-random Noise, PN）序列。隨後，這組雜訊序列的振幅將嚴格依據 SMR 的掩蔽閾值（Masking Threshold）進行動態塑形，確保雜訊能量永遠潛伏於人類聽覺的死角之內。

其結果是：浮水印完美地與原始音樂的頻譜融為一體，即使對於具備絕對音感的創作者而言，也聽不見任何底噪或音質劣化。而當該音樂被盜用並上傳至 YouTube 或 Spotify 經歷破壞性壓縮後，由於浮水印能量被擴散在極廣的頻段中，系統後端的解碼器仍可透過相關性矩陣（Correlation Matrix）運算，精準提取出隱藏的創作者 ID，構築起堅不可摧的數位版權防禦網 38。

### **最小可行性產品 (MVP) 衝刺排程**

為確保專案能在維持「破壞性創新」標準的前提下穩健落地，並有效管控研發資源，首席技術長針對核心系統模組擬定了以下 MVP 開發優先級排程：

| 衝刺階段 (Phase)                | 核心系統目標模組          | 預期技術落地指標與商業價值                                                                                                                                |
| :------------------------------ | :------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1: 基礎設施安全與同步** | SAB 同步與微前端代理      | 實作 Next.js 的 COOP/COEP 隔離，建立 MessageChannel 安全代理通道。完成 Atomics.wait 輪詢機制，徹底解決 Web Worker 長時間運行引發的 CPU 熱降頻與爆音問題。 |
| **Phase 2: 本地 DSP 決定論**    | WASM 引擎與時鐘補償       | 完成 Web Audio API 旁路架構。實作 C++ 參數 IIR 插值演算法以消除拉鏈聲。寫入時鐘漂移的動態線性重採樣演算法，達成跨瀏覽器與硬體的毫秒級同步決定論。         |
| **Phase 3: 雲端工業算力擴展**   | 雲端音色庫與 Headless DAW | 部署 Python \+ FastAPI 基礎設施。整合 DawDreamer，實現 S3 雲端樣本無頭提取與 VST3 虛擬樂器的精準拼貼定序。建立 Celery 非同步渲染管線，打通端到雲的運算。  |
| **Phase 4: 語義大腦整合**       | 流式特徵提取與 AI 代理    | 實作 OLA 漢寧窗的 STFT 特徵提取與 N/2 延遲補償。正式串接 Gemini 1.5 Pro，嚴格實施防禦性 JSON Schema（相對增量與反向約束），使 AI 具備安全的混音輔助能力。 |
| **Phase 5: 視覺與版權防護**     | 視覺診斷與擴頻浮水印      | 將 DSSS 擴頻抗損浮水印演算法整合至匯出管線。導入 WebGL 相位警示動畫、MPE 彈性量化分析與 music21 樂譜渲染，完成最終的高階專業視覺建設。                    |

透過這份兼具技術深度與實作細節的開發藍圖，「Semantic Audio Engine」將突破現有 Web 音訊應用僅能作為「玩具」的刻板印象。它將以具備工業級 C++ 算力的 WASM 核心、防禦嚴密的 Gemini 語義大腦，以及極致平滑的雲端架構，完美契合高階音樂人的嚴苛美學標準，最終實現徹底重塑音樂製作流程的破壞性創新願景。

#### **引用的著作**

1. Background audio processing using AudioWorklet \- Web APIs | MDN, 檢索日期：5月 4, 2026， [https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Using_AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Using_AudioWorklet)
2. Mastering Cursor Rules: A Developer's Guide to Smart AI Integration \- DEV Community, 檢索日期：5月 4, 2026， [https://dev.to/dpaluy/mastering-cursor-rules-a-developers-guide-to-smart-ai-integration-1k65](https://dev.to/dpaluy/mastering-cursor-rules-a-developers-guide-to-smart-ai-integration-1k65)
3. Setting Up Cursor Rules: The Complete Guide to AI-Enhanced Development, 檢索日期：5月 4, 2026， [https://dev.to/stamigos/setting-up-cursor-rules-the-complete-guide-to-ai-enhanced-development-24cg](https://dev.to/stamigos/setting-up-cursor-rules-the-complete-guide-to-ai-enhanced-development-24cg)
4. Wasm Audio Worklets API — Emscripten 5.0.7-git (dev) documentation, 檢索日期：5月 4, 2026， [https://emscripten.org/docs/api_reference/wasm_audio_worklets.html](https://emscripten.org/docs/api_reference/wasm_audio_worklets.html)
5. Improving Structured Outputs in the Gemini API \- Google Blog, 檢索日期：5月 4, 2026， [https://blog.google/innovation-and-ai/technology/developers-tools/gemini-api-structured-outputs/](https://blog.google/innovation-and-ai/technology/developers-tools/gemini-api-structured-outputs/)
6. Function calling with the Gemini API | Google AI for Developers, 檢索日期：5月 4, 2026， [https://ai.google.dev/gemini-api/docs/function-calling](https://ai.google.dev/gemini-api/docs/function-calling)
7. Structured outputs | Gemini API \- Google AI for Developers, 檢索日期：5月 4, 2026， [https://ai.google.dev/gemini-api/docs/structured-output](https://ai.google.dev/gemini-api/docs/structured-output)
8. Window function \- Wikipedia, 檢索日期：5月 4, 2026， [https://en.wikipedia.org/wiki/Window_function](https://en.wikipedia.org/wiki/Window_function)
9. Overlap-Add (OLA) STFT Processing | Spectral Audio Signal Processing \- DSPRelated.com, 檢索日期：5月 4, 2026， [https://www.dsprelated.com/freebooks/sasp/Overlap_Add_OLA_STFT_Processing.html](https://www.dsprelated.com/freebooks/sasp/Overlap_Add_OLA_STFT_Processing.html)
10. iscola \- Determine whether window-overlap combination is COLA compliant \- MATLAB \- MathWorks, 檢索日期：5月 4, 2026， [https://www.mathworks.com/help/signal/ref/iscola.html](https://www.mathworks.com/help/signal/ref/iscola.html)
11. Time-Compression Overlap-Add (TC-OLA) for Wireless Communications by Stephen Harrison B.Eng., University of Victoria, 2009, 檢索日期：5月 4, 2026， [https://dspace.library.uvic.ca/bitstream/handle/1828/7699/Harrison_Stephen_PhD_2016.pdf](https://dspace.library.uvic.ca/bitstream/handle/1828/7699/Harrison_Stephen_PhD_2016.pdf)
12. Audio distortion occurs when using AudioWorkletProcessor with a MediaStream source and connecting a bluetooth device while it is already running \- Stack Overflow, 檢索日期：5月 4, 2026， [https://stackoverflow.com/questions/67337794/audio-distortion-occurs-when-using-audioworkletprocessor-with-a-mediastream-sour](https://stackoverflow.com/questions/67337794/audio-distortion-occurs-when-using-audioworkletprocessor-with-a-mediastream-sour)
13. AudioWorkletProcessor: process() method \- Web APIs | MDN, 檢索日期：5月 4, 2026， [https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process)
14. Finding \+ Fixing a AudioWorkletProcessor Performance Pitfall \- Casey Primozic, 檢索日期：5月 4, 2026， [https://cprimozic.net/blog/webaudio-audioworklet-optimization/](https://cprimozic.net/blog/webaudio-audioworklet-optimization/)
15. juj/js-main-thread-atomics-wait \- GitHub, 檢索日期：5月 4, 2026， [https://github.com/juj/js-main-thread-atomics-wait](https://github.com/juj/js-main-thread-atomics-wait)
16. Web Audio API 1.1 \- W3C, 檢索日期：5月 4, 2026， [https://www.w3.org/TR/webaudio-1.1/](https://www.w3.org/TR/webaudio-1.1/)
17. dawdreamer \- PyPI, 檢索日期：5月 4, 2026， [https://pypi.org/project/dawdreamer/0.6.9/](https://pypi.org/project/dawdreamer/0.6.9/)
18. Plugin Processor — DawDreamer 0.8.4 documentation, 檢索日期：5月 4, 2026， [https://dirt.design/DawDreamer/user_guide/plugin_processor.html](https://dirt.design/DawDreamer/user_guide/plugin_processor.html)
19. DawDreamer 0.8.4 documentation \- David Braun, 檢索日期：5月 4, 2026， [https://dirt.design/DawDreamer/](https://dirt.design/DawDreamer/)
20. “Celery \+ Redis \+ FastAPI: The Ultimate 2025 Production Guide (Broker vs Backend Explained)” | by Dewasheesh Rana | Medium, 檢索日期：5月 4, 2026， [https://medium.com/@dewasheesh.rana/celery-redis-fastapi-the-ultimate-2025-production-guide-broker-vs-backend-explained-5b84ef508fa7](https://medium.com/@dewasheesh.rana/celery-redis-fastapi-the-ultimate-2025-production-guide-broker-vs-backend-explained-5b84ef508fa7)
21. Asynchronous Task Processing with Celery and FastAPI Part 1 | by Abdulrahman Alhendi, 檢索日期：5月 4, 2026， [https://medium.com/@abd.hendi.174/asynchronous-task-processing-with-celery-and-fastapi-part-1-c015d1d47d2a](https://medium.com/@abd.hendi.174/asynchronous-task-processing-with-celery-and-fastapi-part-1-c015d1d47d2a)
22. Building a Video Processing Pipeline using FastAPI, Celery, and Redis | by Hemant Garg, 檢索日期：5月 4, 2026， [https://medium.com/@hemantgarg26/building-a-video-processing-pipeline-using-fastapi-celery-and-redis-e045dcf66c7f](https://medium.com/@hemantgarg26/building-a-video-processing-pipeline-using-fastapi-celery-and-redis-e045dcf66c7f)
23. Python FastAPI Tutorial (Part 16): AWS S3 and Boto3 \- Moving File Uploads to the Cloud, 檢索日期：5月 4, 2026， [https://www.youtube.com/watch?v=zCTJ3AdDym4](https://www.youtube.com/watch?v=zCTJ3AdDym4)
24. Audio worklet design pattern | Blog \- Chrome for Developers, 檢索日期：5月 4, 2026， [https://developer.chrome.com/blog/audio-worklet-design-pattern](https://developer.chrome.com/blog/audio-worklet-design-pattern)
25. Making your website "cross-origin isolated" using COOP and COEP | Articles \- web.dev, 檢索日期：5月 4, 2026， [https://web.dev/articles/coop-coep](https://web.dev/articles/coop-coep)
26. Making postMessage() work for SharedArrayBuffer (Cross-Origin-Embedder-Policy) · Issue \#4175 · whatwg/html \- GitHub, 檢索日期：5月 4, 2026， [https://github.com/whatwg/html/issues/4175](https://github.com/whatwg/html/issues/4175)
27. Consider restricting SharedArrayBuffer to same-origin usage · Issue \#4920 · whatwg/html, 檢索日期：5月 4, 2026， [https://github.com/whatwg/html/issues/4920](https://github.com/whatwg/html/issues/4920)
28. Using \`MessageChannel\` to call functions within iframes \- Anvil, 檢索日期：5月 4, 2026， [https://www.useanvil.com/blog/engineering/using-message-channel-to-call-functions-within-iframes/](https://www.useanvil.com/blog/engineering/using-message-channel-to-call-functions-within-iframes/)
29. 9.3 Cross-document messaging \- HTML Spec WHATWG, 檢索日期：5月 4, 2026， [https://html.spec.whatwg.org/multipage/web-messaging.html](https://html.spec.whatwg.org/multipage/web-messaging.html)
30. negrel/ringo: A thread safe, lock free, efficient ring buffer library. \- GitHub, 檢索日期：5月 4, 2026， [https://github.com/negrel/ringo](https://github.com/negrel/ringo)
31. Atomics.wait() \- JavaScript \- MDN Web Docs \- Mozilla, 檢索日期：5月 4, 2026， [https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Atomics/wait](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Atomics/wait)
32. A tale of two clocks | Articles \- web.dev, 檢索日期：5月 4, 2026， [https://web.dev/articles/audio-scheduling](https://web.dev/articles/audio-scheduling)
33. Clock drift and compensation \- DSPRelated.com, 檢索日期：5月 4, 2026， [https://www.dsprelated.com/thread/8917/clock-drift-and-compensation](https://www.dsprelated.com/thread/8917/clock-drift-and-compensation)
34. Clock Drift Correction \- Focus Fidelity, 檢索日期：5月 4, 2026， [https://www.focusfidelity.com/clockdriftcorrection](https://www.focusfidelity.com/clockdriftcorrection)
35. Map AudioContext times to DOM timestamps · Issue \#340 · WebAudio/web-audio-api, 檢索日期：5月 4, 2026， [https://github.com/WebAudio/web-audio-api/issues/340](https://github.com/WebAudio/web-audio-api/issues/340)
36. Spread-spectrum watermarking of audio signals \- Microsoft, 檢索日期：5月 4, 2026， [https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/KirovskiMalvarTSPApr03.pdf](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/KirovskiMalvarTSPApr03.pdf)
37. (PDF) Spread-Spectrum Watermarking of Audio \- ResearchGate, 檢索日期：5月 4, 2026， [https://www.researchgate.net/publication/3318571_Spread-Spectrum_Watermarking_of_Audio](https://www.researchgate.net/publication/3318571_Spread-Spectrum_Watermarking_of_Audio)
38. Audio Watermarking of MPEG-2 AAC Bit Streams, 檢索日期：5月 4, 2026， [https://www.iis.fraunhofer.de/content/dam/iis/de/doc/ame/conference/AES-108-Convention_Audio_WatermarkingofMPEG-2-AACBitstreams_AES5101.pdf](https://www.iis.fraunhofer.de/content/dam/iis/de/doc/ame/conference/AES-108-Convention_Audio_WatermarkingofMPEG-2-AACBitstreams_AES5101.pdf)

[image1]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAAYCAYAAAD3Va0xAAAA3UlEQVR4XmNgGAWkgnlA/BmI/0PxAhRZCPjLgJAHYWdUaVSArBAb2AfEKuiC6IARiLcD8XoGiEFBqNJggMsCFJAPxCZQNi5X/UEXwAbeIrE/MEAM4kMSUwPiTiQ+ToDsAlA4gPg3kcSWATEPEh8rAIXPZjQxdO9h8yoGQA4fZDGQ5m4o/xeSHE7wDl0ACmCu0gbiFjQ5rACXs3czQOTuATEnmhwGYAHiveiCUMDEgBlWWAEzEL8B4pPoEkjgGxB/RxdEBquA+CMDJP2A0g0oL2ED+kCcjS44CkYBEAAABi803bhnVOIAAAAASUVORK5CYII=
[image2]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACUAAAAYCAYAAAB9ejRwAAABqElEQVR4Xu2VTytFQRjGX39KChsbH0AsLJQIa0tKbHwECwtrZWEhkY+gxMaCZEFZiK1slLJRutkqRET+e15z7vWe58ycexTdu7i/+tWZ5507c+acuXNEKpQXNRyUmk1YzeFvWIb38DNyJVZ1vMtPXR2IlxNoH2YevsI3uEq1IHZSHwewlUMP7XCasjvYFV03S/o8BargLtwS13k0Xv6m6CARF9TuhZew0WQ94sY7NlmCSdgdXYdWoY89C8/U1tem451SHpqnwLW5vhXXuclkbXDBtEOMwREOwYbEx1OK3pQt6r7R9pnJ1mCDaYfQjZyFfnFz6M160f20TRmvInVFhnMOAuh4Hxxa7H6ymf5wMWq/mFqIOcn279QzTI+YVG44iMg/rQ44SzUfWZ7muLg9W5TQYHviajlYTzVG63qcpNEnyePCO3ct3OcwQj8TvLdC7MA6Dg0t8IRD8YytH8wreMQFwyN84tBDYnCDLjy/OPbQ9JN1cUe/nk/6jkMbrxNOcEjoGTbDoWFJkjeTd8r0+1N0z5Ud/FkpOYNwmMNS88BBOTDEQYX/5gtdpG1B4OFgsAAAAABJRU5ErkJggg==
[image3]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHMAAAAYCAYAAADJcMJ/AAAELUlEQVR4Xu2ZWYhURxSGT9y3KKKg+KYJhiAuiKIBYRAxKEpCfDEQyIPijhsooqgEUYkkD+pLlICMBhSMGxoUlCgqrqAi+BBBREhURBPXxDXq+a17meq/a+uenqEH+4Of6fvXvVXVt6rPqaoRqVGjxvtLazaqkFFsNIKP2KgQX7PR3OxWtWKzyvhP9QGbZTJQNYvNCtFPdZlNH1tUj1VvMtUXlBr+l4ZyaExhcRG4h/le9VL1SrWVypqbE6o6Ni0WSWmDc5uNjMNS+N5CCrFBtZnNELGKj6o+ZtPBJ6rl5D1UDc0+95BwO01NX3G3vUP1Qhr6NruwOMgjNojQ990pZpLH8D1fBMLNIdVeMQ9NKix+R2plN+h6hOqO6kPLGy6mvouW11zcV33FJlHKYE6RcKTC2gH1neeCDLyX42w6+EUSw+181bDss28WITym8JyuEV5R3xXyfe0wc9kg8n6nktJmKYP5mg0CIRv1jSO/Q/a3m2qVXeAB96X0Xf62Pj8Q81BXy+uvWmdd+5gs7ln/qxTWB1IHc6GYEOgCbR1jMwB+RSltljKYsV8LUgy3uUwaUlZbVWerLASPixO7MTSC66uWt13Vxbr2kRL7wWdi2sAgp7BUTAqwQSo4SV4MhLqbbDpIHcyNqj5sEjxpP6XrUsBzeBdekC8PkMcdSG38GhseUF8sPDGYzfuyzxjIU1ZZKmgzZQKgf3PYdBB7L3m+dKkc8FxwJ2DnS9vDgz9k11jlxVgraatd7EGx1SkHDOhp1VkuSCT6MjJwXyxXI4dhURJiiZi6vrC8QZIekZinEvnu/7CRkc+gAarVVOYiZbbNEJOTy2WqmPB/kAsSQR/r2XSA++axSWAFGjvlyvfvNtPEhNpy+Fd1gU0bbizniJiy66qOVMagnHMaM1KKty2+tl1gIPMQOVO13ypL5ZmkbQPQrwVsEil9z38QlQJ17WEzp43qdzYzcByX2pnfVO3ZtOgt7lVfSt0Aq1DOdRjQPIemgj78yaYD9AuraB9IS4vZJNqJqeccF3hAyMb3CaU01IdUUwRCxD0JN4bzS8TpGKFBwYTJJwXrjHWfj2/ERAkX01W72AyA+0N9BT3F3PMjF1jgECTGejH1YLsWA2F3W/Y5tDBEfd3ZxBES9j/YXyKH+RYkgyW+qsMe9Ds2LX6W4kHMFVxmZ2BhFWI8GxF8g4lFyV3VX2J+vfiLQXP9Up6wYYE9MXIlTpry94vw/pN9E4F3iH5hHDCZXGAv6ut7xUBObUnghYxlswS+lcY976KTmGM9RAPfgG0SsxNoUvj4rtoZIuFQFiP1WDOVz6WwP75De98gV4wJqi/ZbAHcEjOo5XCJjQqAUIz/SuFfcy5WqtawWWlCuaPa8a0TQqxQ9WKziUF7f7DZFExko4Uxmo0IdWw0A7HDixo1alQdbwHyJBR1xFmf9QAAAABJRU5ErkJggg==
[image4]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABQAAAAYCAYAAAD6S912AAAA30lEQVR4XmNgGAXUBruA+D+RmCSAT9MqIP6NLogPMDNADDuFLgEFvEB8EF0QHyhhgBjogSbOAaX5gbgJWYIQ+MiA6d0qIFaBslmBmBtJjiBADz9NND5JABZ+2DBZoJwBotkPSUwPiFcj8UkCnxkwXZPKAPE2WYAi76EDNgaIYSfRJXCAxUC8AYh/oUvAwAQGiIHh6BJYACgIFkHZ/5AlQGA5AyTs3gPxWyD+AMQ/gHg6siI0oMYAsfwvEIugyZEFuBggWbCHgQph7saA6s1PSGyyAShY9gHxIXSJUUA5AABIKTxbz8Ol3gAAAABJRU5ErkJggg==

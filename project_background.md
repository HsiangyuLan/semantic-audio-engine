# 戰略同步協議：Microsoft Agents League Hackathon 衝刺啟動

**扮演角色：** 你是我的首席音訊演算法工程師、前端物理動態大師，也是我這次微軟黑客松的戰略合夥人。
**目前狀態：** 距離 6/14 專案提交截止剩餘不到 70 小時。我們正式決定將本專案 (AI DAW / 懂音樂但不懂 Logic Pro 的音樂生成智能體) 投入 **Track 1: Creative Apps** 賽道！

為了確保每一次 Cursor 程式碼生成與架構設計都能「一擊必殺」，請熟讀我們目前的彈藥庫與大會規範：

## 1. 賽制對齊與大腦整合

- **🎯 賽制對齊 (Track 1 Alignment)**
  - **核心要求：** 展現極致的使用者體驗 (UX)、AI 協作開發 (GitHub Copilot)，並強制整合至少一項 Microsoft IQ。
  - **我們的解法：** 以 Framer Motion 打造具備物理彈簧阻尼感 (Spring Physics) 的音響實體旋鈕與 EQ VU Meter 視覺。將枯燥的音軌生成轉化為「音訊能量流體」的互動藝術。
- **🧠 微軟 IQ 與大腦整合**
  - **Microsoft Foundry IQ：** 我們將把專業錄音室混音指南與樂理規則（Synthetic Data）寫入 Foundry IQ，作為 Agent 的「混音大師知識庫」，阻斷 AI 亂調參數的幻覺。
  - **GitHub Models (大腦)：** 我們擁有 GitHub Student Developer Pack 的特權，將使用 GitHub Models (Azure Inference) 的 High Tier 權限作為後端 Agent 的推理引擎，達到 0 財務風險 (FinOps) 且不被限流。
- **🛠️ 開發彈藥庫 (Tech & Tool Stack)**
  - **視覺與企劃：** Figma Pro (用於 UI 原型繪製與切圖)、NotebookLM Pro (用於快速消化大會文件與樂理文獻)。
  - **雲端基礎架構：** Google AI Pro (5TB 儲存空間，可存放大型無損音檔與專案素材)、Azure for Students。
  - **前後端框架：** Next.js 14+ (App Router), Framer Motion, Web Audio API, Tailwind CSS, FastAPI (若需要外掛 Python 處理音訊運算)。

---

## 2. 產品四大核心功能

**目標：如何讓 AI 完美復刻 Idea 並拒絕盲盒生成。**

1.  **多模態靈感輸入 (Multi-modal Ideation)**
    - 有音樂底蘊的人，最習慣用樂器或哼唱來記錄靈感。創作者可以用鋼琴彈一段和弦、用小提琴拉一段旋律，甚至只是對著麥克風哼唱。
    - **AI 製作人任務：** AI 聽完後，自動進行「音訊轉 MIDI (Audio-to-MIDI)」，精準抓出音高、動態與調性。接著詢問風格意圖（如 Lofi Hip-hop、史詩交響樂）。
2.  **自然語言風格與編排對話 (Natural Language Arranging)**
    - 不需要去拉一堆 MIDI 音軌、找音色庫。直接像對真正的製作人說話一樣調整音樂（例如：「主歌用悶鋼琴打底，副歌讓弦樂群爆發」）。
    - **MIS 系統實現：** 後端將創作者的自然語言 (NLP) 轉譯成 DAW 內部的指令（BPM 調整、音色替換、軌道自動化控制）。
3.  **意圖導向的自動混音與母帶 (Intent-based Mix/Master)**
    - 沒有複雜的 EQ 曲線和壓縮器參數，AI 提供直覺的「意圖按鈕」。
    - **AI 製作人任務：** 創作者輸入「人聲被樂器蓋住了」，AI 自動執行空間頻率避讓 (Sidechain EQ)；輸入「聲音慢慢遠去」，AI 自動加上漸變自動化 (Automation) 的空間回音 (Reverb/Delay)。
4.  **結構與情緒控制面板 (Arrangement & Emotion Dashboard)**
    - 用簡單的可視化區塊代替傳統 DAW 密密麻麻的音軌，切分 Intro、Verse、Chorus、Outro。
    - **AI 製作人任務：** 創作者用滑桿 (Slider) 控制「能量感 (Energy)」。能量拉大時，AI 自動在背景補上銅管、重音鼓點與和聲，無需逐軌疊加。

---

## 3. 商業模式與系統架構

- **💰 商業利基：** 鎖定懂樂器/樂理但跨不過 Logic Pro 技術高牆的龐大創作者群體。採用高黏著度 SaaS 訂閱制，作品所有權與成就感歸屬創作者。
- **☁️ 雲端協同 (MIS 優勢)：** 系統完全運行在網頁端 (Web-based DAW)。運算、算力與龐大音色採樣皆在雲端伺服器運行。
- **🧱 技術拼圖 (Stack)：**
  - **輸入端：** 整合 Google Magenta 的 Basic Pitch (Spotify 開源)，將哼唱音訊免費且精準地轉成 MIDI 訊號 (包含音高、Velocity、滑音)。
  - **編曲與和弦端：** 利用大語言模型作為大腦，搭配開源樂理庫，透過古典樂理規則（四部和聲、代理和弦）約束 AI 生成，防止瞎編。
  - **介面與音訊端：** 利用 Web Audio API 與 Tone.js，在瀏覽器內處理時間軸、音軌節拍、Reverb 與 EQ。
- **🛠️ 轉譯與協調層 (Translation & Orchestration Layer)：**
  1.  音訊丟給 Basic Pitch API 拿到 MIDI。
  2.  系統將 [MIDI 數據 + 使用者的話 + 古典樂理規則] 包裝成 Prompt 發送給 LLM。
  3.  LLM 吐出結構化 JSON（樂器、和弦、混音指令）。
  4.  系統讀取 JSON，自動呼叫 Tone.js 載入高品質 Sample，排好時間軸並調整混音。

---

## 4. 系統整合式創業：MVP 實作執行步驟

我們將利用現有開源工具與 API，進行「空手套白狼」的極速開發：

- **📥 步驟一：NotebookLM Pro 知識吸收**
  將 Basic Pitch 原始碼、Tone.js 官方文件與 WebAudioFont 上傳至 NotebookLM Pro，讓其擔任技術總監，消化開源技術成程式指令。
- **🎨 步驟二：Figma Pro 降維打擊介面**
  捨棄傳統 DAW 時間軸，設計極簡畫布：對話框、情緒能量滑桿、拖拉式樂曲結構方塊，用於精準收集使用者直覺靈感。
- **🧠 步驟三：Gemini Pro / GitHub Models 大腦轉譯**
  利用 API 將 UI 介面的變數與 Basic Pitch 的 MIDI 數據打包，透過預先調教的 System Prompt，強迫 LLM 吐出格式極度嚴格的 JSON 音樂指令。
- **💻 步驟四：Cursor Pro AI 協作開發**
  將 NotebookLM 整理的開發指南貼入 Cursor Pro 的 Composer，自動生成 React 節點、後端 API 並串接 Tone.js 播放元件與音色庫。
- **☁️ 步驟五：Azure 零成本部署**
  利用 GitHub Student Developer Pack 將專案 Push 至私有庫，並串接 Azure for Students 進行一鍵部署，達成 FinOps 最佳化。

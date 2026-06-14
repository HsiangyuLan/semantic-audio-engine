import { SemanticBridge } from "./SemanticBridge";

export type MidiAccessState = "off" | "pending" | "granted" | "denied";

export interface MidiControllerOptions {
  readonly onAccessState: (state: MidiAccessState) => void;
}

interface NoteStackEntry {
  readonly note: number;
  readonly velocity: number;
}

// =============================================================================
//  Web MIDI 實體設備控制器
// =============================================================================

/**
 * Web MIDI → SemanticBridge（Last-note priority、感壓平方映射、panic）。
 * 僅在主執行緒使用；與 OWNER_AI 無關。
 */
export class MidiController {
  private access: MIDIAccess | null = null;
  private readonly stack: NoteStackEntry[] = [];
  private readonly bridge: SemanticBridge;
  private readonly opts: MidiControllerOptions;

  constructor(bridge: SemanticBridge, opts: MidiControllerOptions) {
    this.bridge = bridge;
    this.opts = opts;
  }

  /** 需在 User Gesture 下呼叫；失敗時 onAccessState("denied")。 */
  async requestAccess(): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.requestMIDIAccess) {
      this.opts.onAccessState("denied");
      throw new DOMException("Web MIDI API 不可用", "NotSupportedError");
    }
    this.opts.onAccessState("pending");
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      this.access = access;
      access.onstatechange = (): void => {
        this.wireInputs();
        this.syncConnectionVisual();
      };
      this.wireInputs();
      this.syncConnectionVisual();
    } catch {
      this.access = null;
      this.opts.onAccessState("denied");
      throw new DOMException("requestMIDIAccess 被拒或失敗", "SecurityError");
    }
  }

  /** Stuck note 防禦：清空 stack + Gate 釋放 */
  panic(): void {
    this.stack.length = 0;
    this.bridge.releaseNote();
  }

  dispose(): void {
    if (this.access !== null) {
      this.access.onstatechange = null;
      for (const input of this.access.inputs.values()) {
        input.onmidimessage = null;
      }
    }
    this.access = null;
    this.stack.length = 0;
    this.bridge.releaseNote();
    this.opts.onAccessState("off");
  }

  private wireInputs(): void {
    if (this.access === null) return;
    for (const input of this.access.inputs.values()) {
      input.onmidimessage = (ev: MIDIMessageEvent): void => {
        this.onMidiMessage(ev);
      };
    }
  }

  private syncConnectionVisual(): void {
    if (this.access === null) { this.opts.onAccessState("off"); return; }
    for (const port of this.access.inputs.values()) {
      if (port.state === "connected") { this.opts.onAccessState("granted"); return; }
    }
    this.opts.onAccessState("off");
  }

  private onMidiMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (data === null || data.length < 1) return;
    const status = data[0] ?? 0;
    const cmd = status & 0xf0;
    const note = data[1] ?? 0;
    const velRaw = data[2] ?? 0;
    if (cmd === 0x90 && velRaw > 0) { this.noteOn(note, velRaw); return; }
    if (cmd === 0x80 || (cmd === 0x90 && velRaw === 0)) { this.noteOff(note); }
  }

  private noteOn(note: number, velocity127: number): void {
    const normalized = Math.max(0, Math.min(1, velocity127 / 127));
    const velocity = Math.pow(normalized, 2);
    const filtered = this.stack.filter((e) => e.note !== note);
    filtered.push({ note, velocity });
    this.stack.length = 0;
    this.stack.push(...filtered);
    this.applyTop();
  }

  private noteOff(note: number): void {
    const next = this.stack.filter((e) => e.note !== note);
    this.stack.length = 0;
    this.stack.push(...next);
    this.applyTop();
  }

  private applyTop(): void {
    if (this.stack.length === 0) { this.bridge.releaseNote(); return; }
    const top = this.stack[this.stack.length - 1] as NoteStackEntry;
    const freq = 440 * Math.pow(2, (top.note - 69) / 12);
    this.bridge.triggerNote(freq, top.velocity);
  }
}

// =============================================================================
//  QWERTY SIL (Software-in-the-Loop) 鍵盤控制器
//
//  將電腦鍵盤映射為 1 八度鋼琴觸發器：
//
//    白鍵 (主行)：a s d f g h j k  → C D E F G A B C（+1 octave）
//    黑鍵 (上行)：w e t y u        → C# D# F# G# A#
//    八度切換：   z = 八度下移，x = 八度上移
//
//  ─── 三道防禦 ───
//
//   1. event.repeat 阻斷：keydown 回呼首行 `if (event.repeat) return` —
//      阻止系統按鍵重複觸發，避免 note stack 溢位。
//
//   2. Blur Panic：window.blur 立即清空 stack 並 releaseNote —
//      防止使用者 Alt-Tab 或切換分頁時 Note Off 遺失，形成無限長音。
//
//   3. Modifier 過濾：Ctrl / Meta / Alt 組合鍵一律略過 —
//      避免意外攔截 Ctrl+A 等瀏覽器快捷鍵。
//
//  ─── SAB 寫入路徑 ───
//
//   bridge.triggerNote / releaseNote 在原生 EventListener Callstack 中
//   同步執行，直接寫 SAB DataView / Atomics，不經 React setState / rAF。
//   React onNotesChange / onOctaveChange 僅為 UI 視覺回饋，可非同步。
// =============================================================================

/** QWERTY key → 距根音的半音數 (0=C, 12=C+1 oct) */
const KB_NOTE_MAP: Readonly<Record<string, number>> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12,
};

const KB_OCTAVE_MIN = 0;
const KB_OCTAVE_MAX = 8;
const KB_DEFAULT_OCTAVE = 4;
const KB_DEFAULT_VELOCITY = 0.8;  // 固定力度（鍵盤無壓感）

export interface KbControllerOptions {
  /** 八度改變時回呼（供 React state 更新 UI 顯示） */
  readonly onOctaveChange: (octave: number) => void;
  /** 按下的 MIDI note set 改變時回呼（供虛擬鍵盤視覺高亮，非音訊路徑） */
  readonly onNotesChange: (notes: ReadonlySet<number>) => void;
}

export class KbController {
  private octave: number = KB_DEFAULT_OCTAVE;
  /**
   * 目前按下的鍵：key string → MIDI note number
   * Map 保留插入順序 → 最後一個值即 last-note priority
   */
  private readonly pressedKeys = new Map<string, number>();
  private readonly bridge: SemanticBridge;
  private readonly opts: KbControllerOptions;

  private readonly boundKeyDown: (e: KeyboardEvent) => void;
  private readonly boundKeyUp: (e: KeyboardEvent) => void;
  private readonly boundBlur: () => void;
  private isBound = false;

  constructor(bridge: SemanticBridge, opts: KbControllerOptions) {
    this.bridge = bridge;
    this.opts = opts;
    // 繫結 this，讓 removeEventListener 能使用同一個函式參考
    this.boundKeyDown = this.onKeyDown.bind(this);
    this.boundKeyUp = this.onKeyUp.bind(this);
    this.boundBlur = this.panic.bind(this);
  }

  /** 開始監聽 window 鍵盤事件 */
  bind(): void {
    if (this.isBound) return;
    window.addEventListener("keydown", this.boundKeyDown);
    window.addEventListener("keyup", this.boundKeyUp);
    window.addEventListener("blur", this.boundBlur);
    this.isBound = true;
  }

  /** 停止監聽並觸發 panic */
  unbind(): void {
    if (!this.isBound) return;
    window.removeEventListener("keydown", this.boundKeyDown);
    window.removeEventListener("keyup", this.boundKeyUp);
    window.removeEventListener("blur", this.boundBlur);
    this.isBound = false;
    this.panic();
  }

  /** 清空所有音符並強制 Gate = 0 */
  panic(): void {
    this.pressedKeys.clear();
    this.bridge.releaseNote();
    // 更新 React 視覺（非音訊路徑，deferred OK）
    this.opts.onNotesChange(new Set());
  }

  getOctave(): number { return this.octave; }

  // ── private handlers ──────────────────────────────────────────────────────

  private onKeyDown(e: KeyboardEvent): void {
    // 防禦一：阻止系統按鍵重複
    if (e.repeat) return;
    // 防禦三：略過修飾鍵組合
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const key = e.key.toLowerCase();

    if (key === "z") {
      this.octave = Math.max(KB_OCTAVE_MIN, this.octave - 1);
      this.opts.onOctaveChange(this.octave);
      return;
    }
    if (key === "x") {
      this.octave = Math.min(KB_OCTAVE_MAX, this.octave + 1);
      this.opts.onOctaveChange(this.octave);
      return;
    }

    const offset = KB_NOTE_MAP[key];
    if (offset === undefined) return;
    if (this.pressedKeys.has(key)) return; // 防禦：已按下（belt & suspenders）

    // MIDI note：根音 C 在 octave n 的 MIDI 號 = 12*(n+1)
    const note = 12 * (this.octave + 1) + offset;
    const freq = 440 * Math.pow(2, (note - 69) / 12);

    this.pressedKeys.set(key, note);

    // ── 直接在原生 EventListener Callstack 同步寫 SAB — 零 Jitter ──────────
    this.bridge.triggerNote(freq, KB_DEFAULT_VELOCITY);

    // 視覺回饋（React 排程，非音訊路徑）
    this.opts.onNotesChange(new Set(this.pressedKeys.values()));
  }

  private onKeyUp(e: KeyboardEvent): void {
    const key = e.key.toLowerCase();
    if (!this.pressedKeys.has(key)) return;

    this.pressedKeys.delete(key);

    if (this.pressedKeys.size === 0) {
      // ── 直接在原生 EventListener Callstack 同步釋放 ──────────────────────
      this.bridge.releaseNote();
    } else {
      // Last-note priority：Map 插入有序，最後一個值即最近按下的鍵
      let lastNote = 0;
      for (const n of this.pressedKeys.values()) lastNote = n;
      const freq = 440 * Math.pow(2, (lastNote - 69) / 12);
      // ── 直接在原生 EventListener Callstack 同步切換音符 ──────────────────
      this.bridge.triggerNote(freq, KB_DEFAULT_VELOCITY);
    }

    this.opts.onNotesChange(new Set(this.pressedKeys.values()));
  }
}
